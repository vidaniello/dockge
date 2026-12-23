import { DockgeServer } from "./dockge-server";
import fs, { promises as fsAsync } from "fs";
import { log } from "./log";
import yaml from "yaml";
import { DockgeSocket, fileExists, ValidationError } from "./util-server";
import path from "path";
import {
    acceptedComposeFileNames,
    COMBINED_TERMINAL_COLS,
    COMBINED_TERMINAL_ROWS,
    CREATED_FILE,
    getCombinedTerminalName,
    getComposeTerminalName, getContainerExecTerminalName,
    getServiceLogTerminalName, getStackConsoleTerminalName, isValidServiceName,
    PROGRESS_TERMINAL_ROWS,
    RUNNING, TERMINAL_ROWS,
    UNKNOWN
} from "../common/util-common";
import { ContainerTerminal, MainTerminal, Terminal } from "./terminal";
import childProcessAsync from "promisify-child-process";
import { Settings } from "./settings";
import { deleteIn, setStringIn } from "./yaml-text-edit";
import { analyzeBindMounts, BindMountAnalysis, bindMountWarnings, rewriteBindMounts } from "./bind-mounts";
import { imageUpdateChecker } from "./image-update-checker";
import { getMappedFolder, renameMappedStack, setMappedFolder, syncFolderMap } from "./stack-folder-map";
import { interpolate, interpolateConfig, readVariables } from "../common/compose-interpolation";
import { bindDevice } from "./stack-volumes";
import { EXITED_CONTAINERS_ARGS, parseFailedProjects, statusConvert } from "./stack-status";

/**
 * Command of a shell in a container. Many images (Alpine, busybox) do not have bash: sh is used instead.
 */
export function shellCommand(shell : string) : string[] {
    return shell === "bash" ? [ "sh", "-c", "command -v bash >/dev/null 2>&1 && exec bash || exec sh" ] : [ shell ];
}

/** The project name inside the name of a volume, e.g. name: ${COMPOSE_PROJECT_NAME}_data */
const PROJECT_VARIABLE = /\$\{COMPOSE_PROJECT_NAME(?::?[-?][^{}]*)?\}|\$COMPOSE_PROJECT_NAME(?![A-Za-z0-9_])/g;

export interface DeleteResult {
    datasetsKept : string[];
    volumesRemoved : string[];
    volumesFailed : { name : string, error : string }[];
}

export interface SaveOptions {
    /** Create the folder of a new stack as a ZFS dataset (undefined: default of the settings) */
    dataset? : boolean;
}

export interface DeployOptions {
    /** What to do with the missing ./xxx volumes, see MissingVolumesChoice in zfs/volumes.ts */
    missingVolumes? : unknown;
    /** The caller can show a dialog: "ask" is allowed, bind mounts into other stacks are confirmed */
    interactive? : boolean;
    /** The user confirmed the bind mounts into other stacks */
    acceptOtherStacks? : boolean;
    /** update(): recursive snapshot before recreating the containers (undefined: the ZFS settings) */
    snapshot? : boolean;
}

export class Stack {

    name: string;
    protected _status: number = UNKNOWN;
    protected _composeYAML?: string;
    protected _composeENV?: string;
    protected _configFilePath?: string;
    protected _composeFileName: string = "compose.yaml";
    protected server: DockgeServer;

    protected combinedTerminal? : Terminal;

    /** Set by the API to collect the output of the next operations */
    public outputListener? : (data : string) => void;

    protected static managedStackList: Map<string, Stack> = new Map();

    constructor(server : DockgeServer, name : string, composeYAML? : string, composeENV? : string, skipFSOperations = false) {
        this.name = name;
        this.server = server;
        this._composeYAML = composeYAML;
        this._composeENV = composeENV;

        if (!skipFSOperations) {
            // Check if compose file name is different from compose.yaml
            for (const filename of acceptedComposeFileNames) {
                if (fs.existsSync(path.join(this.path, filename))) {
                    this._composeFileName = filename;
                    break;
                }
            }
        }
    }

    async toJSON(endpoint : string) : Promise<object> {

        // Since we have multiple agents now, embed primary hostname in the stack object too.
        let primaryHostname = await Settings.get("primaryHostname");
        if (!primaryHostname) {
            if (!endpoint) {
                primaryHostname = "localhost";
            } else {
                // Use the endpoint as the primary hostname
                try {
                    primaryHostname = (new URL("https://" + endpoint).hostname);
                } catch (e) {
                    // Just in case if the endpoint is in a incorrect format
                    primaryHostname = "localhost";
                }
            }
        }

        let obj = this.toSimpleJSON(endpoint);
        return {
            ...obj,
            composeYAML: this.composeYAML,
            composeENV: this.composeENV,
            primaryHostname,
        };
    }

    toSimpleJSON(endpoint : string) : object {
        const isManagedByDockge = this.isManagedByDockge;
        return {
            name: this.name,
            status: this._status,
            tags: [],
            isManagedByDockge,
            composeFileName: this._composeFileName,
            endpoint,
            folder: isManagedByDockge ? this.folder : "",
            folderMismatch: isManagedByDockge && this.folderMismatch,
            imageUpdates: isManagedByDockge ? (imageUpdateChecker.get(this.name) ?? null) : null,
        };
    }

    protected _folderCache? : { yaml: string, folder: string };

    /**
     * Virtual folder of the stack in the sidebar: the one of the compose file or, if missing there, the copy in the
     * database (see stack-folder-map.ts)
     */
    get folder() : string {
        return this.composeFolder || getMappedFolder(this.name);
    }

    /** The compose file does not have the folder any more, only the database does */
    get folderMismatch() : boolean {
        return !this.composeFolder && getMappedFolder(this.name) !== "";
    }

    /**
     * Virtual folder of the stack in the sidebar, stored in the compose file as
     *   x-dockge:
     *     folder: media/arr
     * The folder only exists in Dockge's UI: the stack stays in <stacks dir>/<name> on disk.
     */
    get composeFolder() : string {
        const composeYAML = this.composeYAML;
        if (this._folderCache && this._folderCache.yaml === composeYAML) {
            return this._folderCache.folder;
        }

        let folder = "";
        try {
            const value = yaml.parse(composeYAML)?.["x-dockge"]?.folder;
            if (typeof(value) === "string") {
                folder = Stack.normalizeFolder(value);
            }
        } catch (e) {
            // Invalid YAML: no folder
        }

        this._folderCache = {
            yaml: composeYAML,
            folder,
        };
        return folder;
    }

    /**
     * "  media / arr/ " => "media/arr"
     * @param folder Folder path
     */
    static normalizeFolder(folder : string) : string {
        return folder.split("/")
            .map((part) => part.trim())
            .filter((part) => part !== "")
            .join("/");
    }

    /**
     * Move the stack to a virtual folder ("" = no folder). Only x-dockge.folder is changed in the compose file, and its copy in the database.
     * @param folder Folder path, e.g. "media/arr"
     */
    async setFolder(folder : string) {
        if (!this.isManagedByDockge) {
            throw new ValidationError("Only stacks managed by Dockge can be moved to a folder");
        }

        folder = Stack.normalizeFolder(folder);

        // eslint-disable-next-line no-control-regex
        if (folder.length > 200 || /[\x00-\x1f]/.test(folder)) {
            throw new ValidationError("Invalid folder name");
        }

        const filePath = path.join(this.path, this._composeFileName);
        const content = await fsAsync.readFile(filePath, "utf-8");
        const doc = yaml.parseDocument(content);

        if (doc.errors.length > 0) {
            throw new ValidationError("The compose file contains errors, fix it first");
        }

        // Only the folder line is touched, the rest of the file is kept as written
        let updated : string;
        if (folder) {
            updated = setStringIn(content, [ "x-dockge", "folder" ], folder);
        } else if (doc.hasIn([ "x-dockge", "folder" ])) {
            updated = deleteIn(content, [ "x-dockge", "folder" ]);
        } else {
            await setMappedFolder(this.name, "");
            return;
        }

        await fsAsync.writeFile(filePath, updated);
        this._composeYAML = undefined;
        await setMappedFolder(this.name, folder);
    }

    /**
     * Get the status of the stack from `docker compose ps --format json`
     */
    async ps() : Promise<object> {
        let res = await childProcessAsync.spawn("docker", this.getComposeOptions("ps", "--format", "json"), {
            cwd: this.path,
            encoding: "utf-8",
        });
        if (!res.stdout) {
            return {};
        }
        return JSON.parse(res.stdout.toString());
    }

    get isManagedByDockge() : boolean {
        return fs.existsSync(this.path) && fs.statSync(this.path).isDirectory();
    }

    get status() : number {
        return this._status;
    }

    validate() {
        // Check name, allows [a-z][0-9] _ - only
        if (!this.name.match(/^[a-z0-9_-]+$/)) {
            throw new ValidationError("Stack name can only contain [a-z][0-9] _ - only");
        }

        // Check YAML format
        yaml.parse(this.composeYAML);

        let lines = this.composeENV.split("\n");

        // Check if the .env is able to pass docker-compose
        // Prevent "setenv: The parameter is incorrect"
        // It only happens when there is one line and it doesn't contain "="
        if (lines.length === 1 && !lines[0].includes("=") && lines[0].length > 0) {
            throw new ValidationError("Invalid .env format");
        }
    }

    get composeYAML() : string {
        if (this._composeYAML === undefined) {
            try {
                this._composeYAML = fs.readFileSync(path.join(this.path, this._composeFileName), "utf-8");
            } catch (e) {
                this._composeYAML = "";
            }
        }
        return this._composeYAML;
    }

    get composeENV() : string {
        if (this._composeENV === undefined) {
            try {
                this._composeENV = fs.readFileSync(path.join(this.path, ".env"), "utf-8");
            } catch (e) {
                this._composeENV = "";
            }
        }
        return this._composeENV;
    }

    /** Global .env, used by compose for every stack */
    get globalENV() : string {
        try {
            return fs.readFileSync(path.join(this.server.stacksDir, "global.env"), "utf-8");
        } catch (e) {
            return "";
        }
    }

    /**
     * Compose project: COMPOSE_PROJECT_NAME, "name" of the compose file or, normally, the name of the stack
     */
    get projectName() : string {
        const variables = readVariables(this.globalENV, this.composeENV);
        if (variables.COMPOSE_PROJECT_NAME) {
            return variables.COMPOSE_PROJECT_NAME;
        }
        try {
            const name = yaml.parse(this.composeYAML)?.name;
            if (typeof name === "string" && name) {
                return interpolate(name, variables);
            }
        } catch (e) {
            // Invalid YAML
        }
        return this.name;
    }

    /** The project gets the new name when the stack is renamed */
    private get projectFollowsName() : boolean {
        if (readVariables(this.globalENV, this.composeENV).COMPOSE_PROJECT_NAME) {
            return false;
        }
        const name = yaml.parse(this.composeYAML)?.name;
        return !name || name === this.name;
    }

    get path() : string {
        return path.join(this.server.stacksDir, this.name);
    }

    get fullPath() : string {
        let dir = this.path;

        // Compose up via node-pty
        let fullPathDir;

        // if dir is relative, make it absolute
        if (!path.isAbsolute(dir)) {
            fullPathDir = path.join(process.cwd(), dir);
        } else {
            fullPathDir = dir;
        }
        return fullPathDir;
    }

    /**
     * Save the stack to the disk
     * @param isAdd
     * @param options dataset: create the folder of a new stack as a ZFS dataset (default: the ZFS settings)
     * @returns lostKeys: entries of x-dockge (e.g. "urls") that were in the file and are not in the new content
     */
    async save(isAdd : boolean, options : SaveOptions = {}) : Promise<{ lostKeys : string[] }> {
        this.validate();

        let dir = this.path;

        // Check if the name is used if isAdd
        if (isAdd) {
            const zfs = await import("./zfs/datasets");
            if (await fileExists(dir)) {
                // An empty dataset created before the stack (e.g. from TrueNAS) is used as its folder
                if (!await zfs.isEmptyDatasetFolder(dir)) {
                    throw new ValidationError("Stack name already exists");
                }
                log.info("stack", `Using the empty dataset at ${dir} for the new stack ${this.name}`);
            } else if (await this.shouldCreateDataset(options.dataset)) {
                await zfs.createStackDataset(this.server, this.name);
            } else {
                // Create the stack folder
                await fsAsync.mkdir(dir);
            }
        } else {
            if (!await fileExists(dir)) {
                throw new ValidationError("Stack not found");
            }
        }

        if (isAdd) {
            // Not the folder of an old stack with this name
            await setMappedFolder(this.name, "");
        }

        const lostKeys = isAdd ? [] : await this.lostDockgeKeys();

        // Write or overwrite the compose.yaml
        fs.writeFileSync(path.join(dir, this._composeFileName), this.composeYAML);

        // Write or overwrite the .env (it was edited in the UI but never saved).
        // If .env does not exist and the content is empty, do not create it.
        const envPath = path.join(dir, ".env");
        const envExists = await fileExists(envPath);
        if (envExists || this.composeENV.trim() !== "") {
            fs.writeFileSync(envPath, this.composeENV);
        }

        if (process.env.PUID && process.env.PGID) {
            const uid = Number(process.env.PUID);
            const gid = Number(process.env.PGID);
            fs.lchownSync(dir, uid, gid);
            fs.chownSync(path.join(dir, this._composeFileName), uid, gid);
            if (await fileExists(envPath)) {
                fs.chownSync(envPath, uid, gid);
            }
        }

        return { lostKeys };
    }

    /**
     * Entries of x-dockge in the compose file on disk that are missing in the content to save. Without the folder: it
     * has a copy in the database.
     */
    private async lostDockgeKeys() : Promise<string[]> {
        const keys = (content : string) => {
            const value = yaml.parse(content)?.["x-dockge"];
            return value && typeof value === "object" ? Object.keys(value) : [];
        };
        try {
            const current = await fsAsync.readFile(path.join(this.path, this._composeFileName), "utf-8");
            const next = keys(this.composeYAML);
            return keys(current).filter((key) => key !== "folder" && !next.includes(key));
        } catch (e) {
            // No file, or not valid
            return [];
        }
    }

    /**
     * Whether the folder of a new stack is created as a dataset
     * @param requested true / false from the caller, undefined for the default of the settings
     */
    async shouldCreateDataset(requested : boolean | undefined) : Promise<boolean> {
        if (requested === false) {
            return false;
        }
        const { getStorageStatus } = await import("./zfs/storage");
        const status = await getStorageStatus(this.server);
        if (!status.canCreate) {
            if (requested === true) {
                throw new ValidationError(status.zfs ? "The stack cannot be created as a dataset: see Settings → Storage" : "The stacks folder is not on ZFS: the stack cannot be created as a dataset");
            }
            return false;
        }
        if (requested === true) {
            return true;
        }
        const { getZfsSettings } = await import("./zfs/settings");
        return (await getZfsSettings()).newStacksAsDatasets;
    }

    /**
     * Before docker compose up: create the missing ./xxx volumes as datasets or folders (only when the stack is a
     * ZFS dataset and Dockge can create datasets). Throws MissingVolumesError when the user must choose.
     */
    async prepareVolumes(options : DeployOptions = {}) {
        const { prepareStackVolumes } = await import("./zfs/volumes");
        const result = await prepareStackVolumes(this.server, this, options);
        for (const item of result.plan) {
            const message = `${item.path} created as ${item.type === "dataset" ? "dataset " + item.datasets[item.datasets.length - 1] : "folder"}`;
            log.info("stack", `${this.name}: ${message}`);
            this.outputListener?.(message + "\n");
        }
        for (const warning of result.warnings) {
            log.warn("stack", `${this.name}: ${warning}`);
            this.outputListener?.("Warning: " + warning + "\n");
        }
        return result;
    }

    async deploy(socket? : DockgeSocket, options : DeployOptions = {}) : Promise<number> {
        await this.checkNoJob("deploy");
        await this.prepareVolumes(options);
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("up", "-d", "--remove-orphans"), this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error("Failed to deploy, please check the terminal output for more information.");
        }
        return exitCode;
    }

    /**
     * Named volumes declared by this stack whose real name depends on the project name
     * (not external, no explicit "name:"). Docker names them "<project>_<volume>", so after a rename
     * compose would create new, empty volumes.
     */
    getProjectScopedVolumes() : string[] {
        let config;
        try {
            config = yaml.parse(this.composeYAML) ?? {};
        } catch (e) {
            return [];
        }
        const volumes = config.volumes;
        // With a project name that does not come from the folder, the volumes keep their names
        if (!volumes || typeof volumes !== "object" || !this.projectFollowsName) {
            return [];
        }
        return Object.keys(volumes).filter((key) => {
            const volume = volumes[key];
            if (!volume || typeof volume !== "object") {
                return true;
            }
            // External volumes keep their name; "name" does too, unless it contains the project name
            return !volume.external && (!volume.name || String(volume.name).search(PROJECT_VARIABLE) !== -1);
        });
    }

    /**
     * Name in Docker of a volume of getProjectScopedVolumes(), to keep its data under another project name
     */
    private pinnedVolumeName(volume : string, project : string) : string {
        const name = yaml.parse(this.composeYAML)?.volumes?.[volume]?.name;
        return typeof name === "string" ? name.replace(PROJECT_VARIABLE, project) : `${project}_${volume}`;
    }

    /**
     * Named volumes that are a bind on a folder of this stack: Docker keeps the old path when the stack is renamed
     */
    getVolumesBoundToStackFolder() : string[] {
        try {
            const { config } = interpolateConfig(yaml.parse(this.composeYAML), readVariables(this.globalENV, this.composeENV));
            return Object.entries((config?.volumes ?? {}) as Record<string, { driver_opts? : unknown } | null>)
                .filter(([ , volume ]) => {
                    const device = bindDevice(volume?.driver_opts);
                    return device !== null && !path.relative(path.resolve(this.path), device).startsWith("..");
                })
                .map(([ key ]) => key);
        } catch (e) {
            return [];
        }
    }

    /**
     * Bind mounts with an absolute path into this stack's folder (rewritten to relative paths on rename),
     * and the bind sources with variables that cannot be checked.
     */
    getBindMountsInStackFolder() : BindMountAnalysis {
        return analyzeBindMounts(this.composeYAML, this.path);
    }

    /**
     * Rename the stack: stop it, rename its folder, start it again if it was running.
     * @param socket Socket
     * @param newName New stack name
     * @param keepVolumes Pin the names of project scoped named volumes (name: <old project>_<volume>) so the data is kept
     * @returns The renamed stack, and warnings about what could not be updated
     */
    async rename(socket : DockgeSocket | undefined, newName: string, keepVolumes: boolean) : Promise<{ stack : Stack, warnings : string[] }> {
        if (!this.isManagedByDockge) {
            throw new ValidationError("Only stacks managed by Dockge can be renamed");
        }

        if (newName === this.name) {
            throw new ValidationError("The new name is the same as the current one");
        }
        await this.checkNoJob("rename");

        // A stack that is a dataset is renamed by renaming its dataset (the children follow, mountpoints are inherited);
        // a folder that contains datasets cannot be renamed (EBUSY on the mount points)
        const zfs = await import("./zfs/datasets");
        const datasets = zfs.datasetsInside(this.path);
        const datasetRename = datasets.length > 0 ? await zfs.planStackDatasetRename(this.server, this.name, newName) : null;

        const newStack = new Stack(this.server, newName, undefined, undefined, true);
        newStack._composeYAML = "services: {}";
        newStack._composeENV = "";
        newStack.validate();

        if (await fileExists(newStack.path)) {
            throw new ValidationError("Stack name already exists");
        }

        // Also refuse names already used by a compose project not managed by Dockge
        const statusList = await Stack.getStatusList();
        if (statusList.has(newName)) {
            throw new ValidationError("A compose project with this name already exists");
        }

        await this.updateStatus();
        const wasRunning = this.status === RUNNING;
        const exists = this.status !== UNKNOWN;
        const oldName = this.name;

        // Update the compose file before moving it (surgical edits, the rest of the file is kept as written)
        let content = this.composeYAML;
        const originalContent = content;

        // A top-level "name:" equal to the folder name would keep the old project name
        if (yaml.parse(content)?.name === oldName) {
            content = setStringIn(content, [ "name" ], newName);
        }

        if (keepVolumes) {
            for (const volume of this.getProjectScopedVolumes()) {
                content = setStringIn(content, [ "volumes", volume, "name" ], this.pinnedVolumeName(volume, oldName));
            }
        }

        // Absolute bind mounts into the stack folder would point to the old folder (and Docker would create it again, empty):
        // make them relative so they follow this and later renames. Sources with variables are only reported.
        const binds = analyzeBindMounts(content, this.path);
        content = rewriteBindMounts(content, binds.rewrites);
        const warnings = bindMountWarnings(binds.skipped);
        for (const volume of this.getVolumesBoundToStackFolder()) {
            warnings.push(`The volume ${volume} is a bind on a folder of the stack with an absolute path: correct "device" in compose.yaml and create the volume again`);
        }
        for (const rewrite of binds.rewrites) {
            log.info("stack", `Rename ${oldName}: bind mount ${rewrite.from} of service ${rewrite.service} changed to ${rewrite.to}`);
        }

        const changed = content !== originalContent;

        // Remove the containers and networks of the old project. Volumes are never removed.
        if (exists) {
            const terminalName = getComposeTerminalName(socket?.endpoint ?? "", oldName);
            const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("down", "--remove-orphans"), this.path, this.outputListener);
            if (exitCode !== 0) {
                throw new Error("Failed to stop the stack, please check the terminal output for more information.");
            }
        }

        if (datasetRename) {
            await zfs.renameStackDataset(this.server, datasetRename);
        } else {
            await fsAsync.rename(this.path, newStack.path);
        }

        const renamed = await Stack.getStack(this.server, newName);
        if (changed) {
            fs.writeFileSync(path.join(renamed.path, renamed._composeFileName), content);
            renamed._composeYAML = undefined;
        }
        await renameMappedStack(oldName, newName);

        if (wasRunning) {
            const terminalName = getComposeTerminalName(socket?.endpoint ?? "", newName);
            const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", renamed.getComposeOptions("up", "-d", "--remove-orphans"), renamed.path, this.outputListener);
            if (exitCode !== 0) {
                throw new Error("The stack was renamed but failed to start, please check the terminal output for more information.");
            }
        }

        log.info("stack", `Renamed stack ${oldName} to ${newName}`);
        for (const warning of warnings) {
            log.warn("stack", warning);
        }
        return {
            stack: renamed,
            warnings,
        };
    }

    /**
     * @param socket Socket
     * @param options destroyDatasets: when the stack is a ZFS dataset, destroy it with its children and snapshots;
     * removeVolumes: names in Docker of the volumes to delete ("all": all those that belong only to this stack)
     * @returns datasetsKept: not empty when only the containers were removed, because the stack folder is (or contains)
     * these datasets and destroyDatasets was not set. The stack still exists. volumesRemoved / volumesFailed: result of
     * removeVolumes.
     */
    async delete(socket? : DockgeSocket, options : { destroyDatasets? : boolean, removeVolumes? : string[] | "all" } = {}) : Promise<DeleteResult> {
        await this.checkNoJob("delete");
        const { datasetsInside, destroyStackDatasets } = await import("./zfs/datasets");
        const requested = options.removeVolumes ?? [];
        if (requested.length > 0 && !options.destroyDatasets && datasetsInside(this.path).length > 0) {
            throw new ValidationError("The volumes can be deleted only with the stack, and this stack is kept");
        }
        const { checkRemovableVolumes, removeVolumes } = await import("./stack-volumes");
        const volumes = requested.length > 0 ? await checkRemovableVolumes(this.server, this, requested) : [];

        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("down", "--remove-orphans"), this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error("Failed to delete, please check the terminal output for more information.");
        }

        // A dataset is kept: rm -rf would empty it (and its child datasets) and fail on the mount points
        const datasets = datasetsInside(this.path);
        if (datasets.length > 0 && !options.destroyDatasets) {
            return {
                datasetsKept: datasets,
                volumesRemoved: [],
                volumesFailed: [],
            };
        }

        if (datasets.length > 0) {
            await destroyStackDatasets(this.server, this.name);
        } else {
            // Remove the stack folder
            await fsAsync.rm(this.path, {
                recursive: true,
                force: true
            });
        }
        await setMappedFolder(this.name, "");

        // Last: if the deletion of the stack fails, its volumes are still there
        const volumesFailed = await removeVolumes(volumes);
        return {
            datasetsKept: [],
            volumesRemoved: volumes.filter((name) => !volumesFailed.some((failed) => failed.name === name)),
            volumesFailed,
        };
    }

    async updateStatus() {
        let statusList = await Stack.getStatusList();
        let status = statusList.get(this.name);

        if (status) {
            this._status = status;
        } else {
            this._status = UNKNOWN;
        }
    }

    /**
     * Checks if a compose file exists in the specified directory.
     * @async
     * @static
     * @param {string} stacksDir - The directory of the stack.
     * @param {string} filename - The name of the directory to check for the compose file.
     * @returns {Promise<boolean>} A promise that resolves to a boolean indicating whether any compose file exists.
     */
    static async composeFileExists(stacksDir : string, filename : string) : Promise<boolean> {
        let filenamePath = path.join(stacksDir, filename);
        // Check if any compose file exists
        for (const filename of acceptedComposeFileNames) {
            let composeFile = path.join(filenamePath, filename);
            if (await fileExists(composeFile)) {
                return true;
            }
        }
        return false;
    }

    static async getStackList(server : DockgeServer, useCacheForManaged = false) : Promise<Map<string, Stack>> {
        let stacksDir = server.stacksDir;
        let stackList : Map<string, Stack>;

        // Use cached stack list?
        if (useCacheForManaged && this.managedStackList.size > 0) {
            stackList = this.managedStackList;
        } else {
            stackList = new Map<string, Stack>();

            // Scan the stacks directory, and get the stack list
            let filenameList = await fsAsync.readdir(stacksDir);

            for (let filename of filenameList) {
                try {
                    // Check if it is a directory
                    let stat = await fsAsync.stat(path.join(stacksDir, filename));
                    if (!stat.isDirectory()) {
                        continue;
                    }
                    // Copy kept by a conversion to dataset (zfs/migrate.ts): not a stack
                    if (filename.includes(".dockge-backup-")) {
                        continue;
                    }
                    // If no compose file exists, skip it
                    if (!await Stack.composeFileExists(stacksDir, filename)) {
                        continue;
                    }
                    let stack = await this.getStack(server, filename);
                    stack._status = CREATED_FILE;
                    stackList.set(filename, stack);
                } catch (e) {
                    if (e instanceof Error) {
                        log.warn("getStackList", `Failed to get stack ${filename}, error: ${e.message}`);
                    }
                }
            }

            // Cache by copying
            this.managedStackList = new Map(stackList);

            await syncFolderMap(stackList.values());
        }

        // Get status from docker compose ls
        let res = await childProcessAsync.spawn("docker", [ "compose", "ls", "--all", "--format", "json" ], {
            encoding: "utf-8",
        });

        if (!res.stdout) {
            return stackList;
        }

        let composeList = JSON.parse(res.stdout.toString());
        const statusList = await this.convertComposeList(composeList);

        for (let composeStack of composeList) {
            let stack = stackList.get(composeStack.Name);

            // This stack probably is not managed by Dockge, but we still want to show it
            if (!stack) {
                // Skip the dockge stack if it is not managed by Dockge
                if (composeStack.Name === "dockge") {
                    continue;
                }
                stack = new Stack(server, composeStack.Name);
                stackList.set(composeStack.Name, stack);
            }

            stack._status = statusList.get(composeStack.Name) ?? UNKNOWN;
            stack._configFilePath = composeStack.ConfigFiles;
        }

        return stackList;
    }

    /**
     * Get the status list, it will be used to update the status of the stacks
     * Not all status will be returned, only the stack that is deployed or created to `docker compose` will be returned
     */
    static async getStatusList() : Promise<Map<string, number>> {
        let res = await childProcessAsync.spawn("docker", [ "compose", "ls", "--all", "--format", "json" ], {
            encoding: "utf-8",
        });

        if (!res.stdout) {
            return new Map<string, number>();
        }

        return this.convertComposeList(JSON.parse(res.stdout.toString()));
    }

    /**
     * Convert the output of `docker compose ls` to the status number of each project.
     * `docker compose ls` does not tell the exit codes: they are read only if a project has both exited and running containers.
     */
    private static async convertComposeList(composeList : { Name : string, Status : string }[]) : Promise<Map<string, number>> {
        let failedProjects : Set<string> | undefined;

        if (composeList.some(({ Status }) => Status.includes("exited") && Status.includes("running"))) {
            try {
                const res = await childProcessAsync.spawn("docker", EXITED_CONTAINERS_ARGS, {
                    encoding: "utf-8",
                });
                failedProjects = parseFailedProjects(res.stdout?.toString() ?? "");
            } catch (e) {
                // Exit codes unknown: the stacks with an exited container are shown as exited
                log.warn("convertComposeList", `Failed to read the exit codes: ${e instanceof Error ? e.message : e}`);
            }
        }

        return new Map(composeList.map(({ Name, Status }) => [
            Name,
            statusConvert(Status, failedProjects !== undefined && !failedProjects.has(Name)),
        ]));
    }

    static async getStack(server: DockgeServer, stackName: string, skipFSOperations = false) : Promise<Stack> {
        let dir = path.join(server.stacksDir, stackName);

        if (!skipFSOperations) {
            if (!await fileExists(dir) || !(await fsAsync.stat(dir)).isDirectory()) {
                // Maybe it is a stack managed by docker compose directly
                let stackList = await this.getStackList(server, true);
                let stack = stackList.get(stackName);

                if (stack) {
                    return stack;
                } else {
                    // Really not found
                    throw new ValidationError("Stack not found");
                }
            }
        } else {
            //log.debug("getStack", "Skip FS operations");
        }

        let stack : Stack;

        if (!skipFSOperations) {
            stack = new Stack(server, stackName);
        } else {
            stack = new Stack(server, stackName, undefined, undefined, true);
        }

        stack._status = UNKNOWN;
        stack._configFilePath = path.resolve(dir);
        return stack;
    }

    getComposeOptions(command : string, ...extraOptions : string[]) {
        //--env-file ./../global.env --env-file .env
        let options = [ "compose", command, ...extraOptions ];
        if (fs.existsSync(path.join(this.server.stacksDir, "global.env"))) {
            if (fs.existsSync(path.join(this.path, ".env"))) {
                options.splice(1, 0, "--env-file", "./.env");
            }
            options.splice(1, 0, "--env-file", "../global.env");
        }
        console.log(options);
        return options;
    }

    async start(socket? : DockgeSocket, options : DeployOptions = {}) {
        await this.checkNoJob("start");
        await this.prepareVolumes(options);
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("up", "-d", "--remove-orphans"), this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error("Failed to start, please check the terminal output for more information.");
        }
        return exitCode;
    }

    /** Set by a ZFS job (conversion) on its own instance: it may stop and start the stack it holds */
    insideJob = false;

    /**
     * Refuse to act on the stack while a ZFS job (conversion, ...) works on it
     */
    async checkNoJob(action : string) {
        if (this.insideJob) {
            return;
        }
        const { assertNoJob } = await import("./zfs/jobs");
        assertNoJob(this.name, action);
    }

    /**
     * docker compose up -d without the volume checks (after a change made by Dockge itself, e.g. an adoption)
     */
    async composeUp(socket? : DockgeSocket) : Promise<number> {
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("up", "-d", "--remove-orphans"), this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error("Failed to start, please check the terminal output for more information.");
        }
        return exitCode;
    }

    get composeFileName() : string {
        return this._composeFileName;
    }

    /**
     * docker compose start: start the existing containers again, as they were (no recreation, no volume checks).
     * Used after a snapshot taken with the containers stopped, and after a rollback.
     */
    async startContainers(socket? : DockgeSocket) : Promise<number> {
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("start"), this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error("Failed to start the containers, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async stop(socket? : DockgeSocket) : Promise<number> {
        await this.checkNoJob("stop");
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("stop"), this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error("Failed to stop, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async restart(socket? : DockgeSocket) : Promise<number> {
        await this.checkNoJob("restart");
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("restart"), this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error("Failed to restart, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async down(socket? : DockgeSocket) : Promise<number> {
        await this.checkNoJob("down");
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("down"), this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error("Failed to down, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async update(socket? : DockgeSocket, options : DeployOptions = {}) {
        await this.checkNoJob("update");
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("pull"), this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error("Failed to pull, please check the terminal output for more information.");
        }

        // If the stack is not running, we don't need to restart it
        await this.updateStatus();
        log.debug("update", "Status: " + this.status);
        if (this.status !== RUNNING) {
            return exitCode;
        }

        await this.prepareVolumes(options);

        // Automatic recursive snapshot of the stack dataset before the containers are recreated
        const { snapshotBeforeUpdate } = await import("./zfs/snapshots");
        const snapshot = await snapshotBeforeUpdate(this.server, this, options.snapshot);
        if (snapshot) {
            this.outputListener?.(`Snapshot ${snapshot.snapshot} taken before the update\n`);
            for (const warning of snapshot.warnings) {
                log.warn("stack", `${this.name}: ${warning}`);
                this.outputListener?.("Warning: " + warning + "\n");
            }
        }

        exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("up", "-d", "--remove-orphans"), this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error("Failed to restart, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async joinCombinedTerminal(socket: DockgeSocket) {
        const terminalName = getCombinedTerminalName(socket.endpoint, this.name);
        const terminal = Terminal.getOrCreateTerminal(this.server, terminalName, "docker", this.getComposeOptions("logs", "-f", "--tail", "100"), this.path);
        terminal.enableKeepAlive = true;
        terminal.bufferLimit = 1000;
        terminal.rows = COMBINED_TERMINAL_ROWS;
        terminal.cols = COMBINED_TERMINAL_COLS;
        terminal.join(socket);
        terminal.start();
    }

    /**
     * Follow the logs of the whole stack (serviceName = "") or of a single service
     * @param socket Socket
     * @param serviceName Service name, empty for all services
     */
    async joinLogTerminal(socket: DockgeSocket, serviceName: string = "") {
        if (!serviceName) {
            return this.joinCombinedTerminal(socket);
        }

        if (!isValidServiceName(serviceName)) {
            throw new ValidationError("Invalid service name");
        }

        const terminalName = getServiceLogTerminalName(socket.endpoint, this.name, serviceName);
        const terminal = Terminal.getOrCreateTerminal(this.server, terminalName, "docker", this.getComposeOptions("logs", "-f", "--tail", "500", "--no-log-prefix", serviceName), this.path);
        terminal.enableKeepAlive = true;
        terminal.bufferLimit = 1000;
        terminal.join(socket);
        terminal.start();
    }

    async leaveLogTerminal(socket: DockgeSocket, serviceName: string = "") {
        if (!serviceName) {
            return this.leaveCombinedTerminal(socket);
        }

        if (!isValidServiceName(serviceName)) {
            throw new ValidationError("Invalid service name");
        }

        const terminal = Terminal.getTerminal(getServiceLogTerminalName(socket.endpoint, this.name, serviceName));
        if (terminal) {
            terminal.leave(socket);
        }
    }

    async leaveCombinedTerminal(socket: DockgeSocket) {
        const terminalName = getCombinedTerminalName(socket.endpoint, this.name);
        const terminal = Terminal.getTerminal(terminalName);
        if (terminal) {
            terminal.leave(socket);
        }
    }

    /**
     * Shell in the container of a service
     * @param socket Socket
     * @param serviceName Service name
     * @param shell "bash" (or sh, if the image does not have bash), or another shell
     * @param options index: number of the session (more sessions can be open); user: user of the container ("" = default)
     */
    async joinContainerTerminal(socket: DockgeSocket, serviceName: string, shell : string = "sh", options : { index? : number, user? : string } = {}) {
        const { index = 0, user = "" } = options;
        if (!isValidServiceName(serviceName)) {
            throw new ValidationError("Invalid service name");
        }
        if (!Number.isInteger(index) || index < 0 || index >= 100) {
            throw new ValidationError("Invalid session");
        }
        if (user && !/^[A-Za-z0-9_][A-Za-z0-9_.-]*(:[A-Za-z0-9_][A-Za-z0-9_.-]*)?$/.test(user)) {
            throw new ValidationError("Invalid user");
        }

        const terminalName = getContainerExecTerminalName(socket.endpoint, this.name, serviceName, index);
        let terminal = Terminal.getTerminal(terminalName);

        if (!terminal) {
            const args = this.getComposeOptions("exec", ...(user ? [ "--user", user ] : []), serviceName, ...shellCommand(shell));
            terminal = new ContainerTerminal(this.server, terminalName, args, this.path, {
                endpoint: socket.endpoint,
                stackName: this.name,
                serviceName,
                index,
                user,
            });
            terminal.rows = TERMINAL_ROWS;
            log.debug("joinContainerTerminal", "Terminal created");
        }

        terminal.join(socket);
        terminal.start();
    }

    /**
     * Console of Dockge that starts in the folder of the stack
     */
    async joinConsole(socket : DockgeSocket) {
        if (!this.isManagedByDockge) {
            throw new ValidationError("Stack is not managed by Dockge.");
        }
        const terminalName = getStackConsoleTerminalName(socket.endpoint, this.name);
        const terminal = Terminal.getTerminal(terminalName) ?? new MainTerminal(this.server, terminalName, this.path);
        terminal.join(socket);
        terminal.start();
    }

    async getServiceStatusList() {
        let statusList = new Map<string, Array<object>>();

        try {
            let res = await childProcessAsync.spawn("docker", this.getComposeOptions("ps", "--format", "json"), {
                cwd: this.path,
                encoding: "utf-8",
            });

            if (!res.stdout) {
                return statusList;
            }

            let lines = res.stdout?.toString().split("\n");

            const addLine = (obj: { Service: string, State: string, Name: string, Health: string }) => {
                if (!statusList.has(obj.Service)) {
                    statusList.set(obj.Service, []);
                }
                statusList.get(obj.Service)?.push({
                    status: obj.Health || obj.State,
                    name: obj.Name
                });
            };

            for (let line of lines) {
                try {
                    let obj = JSON.parse(line);
                    if (obj instanceof Array) {
                        obj.forEach(addLine);
                    } else {
                        addLine(obj);
                    }
                } catch (e) {
                }
            }

            return statusList;
        } catch (e) {
            log.error("getServiceStatusList", e);
            return statusList;
        }
    }

    async startService(socket : DockgeSocket | undefined, serviceName: string) {
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "up", "-d", serviceName ], this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error(`Failed to start service ${serviceName}, please check logs for more information.`);
        }

        return exitCode;
    }

    async stopService(socket : DockgeSocket | undefined, serviceName: string): Promise<number> {
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "stop", serviceName ], this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error(`Failed to stop service ${serviceName}, please check logs for more information.`);
        }

        return exitCode;
    }

    async restartService(socket : DockgeSocket | undefined, serviceName: string): Promise<number> {
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "restart", serviceName ], this.path, this.outputListener);
        if (exitCode !== 0) {
            throw new Error(`Failed to restart service ${serviceName}, please check logs for more information.`);
        }

        return exitCode;
    }
}
