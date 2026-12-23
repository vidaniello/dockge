import childProcessAsync from "promisify-child-process";
import path from "path";
import yaml from "yaml";
import { interpolateConfig, readVariables } from "../common/compose-interpolation";
import { DockgeServer } from "./dockge-server";
import { dockerApiGet } from "./docker-api";
import { log } from "./log";
import { Stack } from "./stack";
import { ValidationError } from "./util-server";

/**
 * Volumes of a stack that are not bind mounts: named volumes, anonymous volumes and tmpfs.
 * (Bind mounts, and the named volumes that are only a bind on a host folder, are also in zfs/storage.ts.)
 *
 * The data of these volumes is outside the stack folder: it is not in the snapshots of the stack, and docker compose
 * down leaves it on the disk.
 */

const PROJECT_LABEL = "com.docker.compose.project";
const SERVICE_LABEL = "com.docker.compose.service";
const ANONYMOUS_LABEL = "com.docker.volume.anonymous";

/** GET /volumes */
export interface DockerVolume {
    Name : string;
    Driver : string;
    Mountpoint : string;
    Labels : Record<string, string> | null;
    Options : Record<string, string> | null;
}

/** GET /containers/json */
export interface DockerContainer {
    Names : string[];
    Labels : Record<string, string> | null;
    Mounts : { Type : string, Name? : string, Destination : string, RW : boolean }[] | null;
}

/**
 * - volume: data stored by Docker
 * - bind: named volume that is a folder of the host (driver_opts type none, o bind)
 * - network: folder of another server (NFS, CIFS)
 * - anonymous: volume without a name
 * - tmpfs: in memory
 * - other: another driver, or a mount type not handled by Dockge
 */
export type StackVolumeType = "volume" | "bind" | "network" | "anonymous" | "tmpfs" | "other";

export interface StackVolume {
    /** Name in the compose file, null for anonymous volumes, tmpfs and volumes that are no longer in the compose file */
    key : string | null;
    /** Name in Docker, null for tmpfs and for anonymous volumes not created yet */
    name : string | null;
    type : StackVolumeType;
    driver : string | null;
    /** Created outside the stack (external: true) */
    external : boolean;
    /** Still in the compose file: false for the volumes left by an older version of it */
    declared : boolean;
    /** Created in Docker */
    exists : boolean;
    /** Folder on the host, or address on the other server */
    location : string | null;
    /** Bytes, null when not known */
    size : number | null;
    uses : { service : string, target : string, readOnly : boolean }[];
    /** Other stacks, projects or containers that use it */
    usedBy : string[];
    /** It belongs only to this stack: it can be deleted with it */
    removable : boolean;
}

export interface BuildInput {
    /** Output of docker compose config, null if the compose file is not valid */
    config : Record<string, unknown> | null;
    /** Compose project of the stack */
    project : string;
    volumes : DockerVolume[];
    containers : DockerContainer[];
    /** Volumes (names in Docker) written in the compose files of the other stacks */
    otherStacks : Map<string, string[]>;
    /** Compose projects that exist besides this one (stacks and containers) */
    otherProjects : Set<string>;
}

type VolumeDefinition = { name? : unknown, external? : unknown, driver? : unknown, driver_opts? : unknown } | null;

/**
 * Host folder of a "local" volume that is only a bind mount. Docker needs an absolute path here.
 * @param options driver_opts of the compose file, or Options of the volume
 */
export function bindDevice(options : unknown) : string | null {
    const { o, device } = (options ?? {}) as { o? : unknown, device? : unknown };
    if (typeof device !== "string" || typeof o !== "string" || !path.isAbsolute(device)) {
        return null;
    }
    return o.split(",").some((option) => [ "bind", "rbind" ].includes(option.trim())) ? device : null;
}

/** Address of an NFS / CIFS volume */
function networkLocation(options : unknown) : string | null {
    const { type, o, device } = (options ?? {}) as { type? : unknown, o? : unknown, device? : unknown };
    if (typeof type !== "string" || !/^(nfs\d?|cifs|smb\d?)$/i.test(type)) {
        return null;
    }
    // The options may contain a password: only the address is shown
    const address = typeof o === "string" ? /(?:^|,)addr=([^,]+)/.exec(o)?.[1] : undefined;
    const target = typeof device === "string" ? device : "";
    return target.startsWith(":") ? (address ?? "") + target : target;
}

export function describeDriver(driver : string, options : unknown) : { type : StackVolumeType, location : string | null } {
    if (driver !== "local") {
        return {
            type: "other",
            location: null,
        };
    }
    const network = networkLocation(options);
    if (network !== null) {
        return {
            type: "network",
            location: network,
        };
    }
    const device = bindDevice(options);
    return {
        type: device ? "bind" : "volume",
        location: device,
    };
}

export function buildStackVolumes({ config, project, volumes, containers, otherStacks, otherProjects } : BuildInput) : StackVolume[] {
    const byName = new Map(volumes.map((volume) => [ volume.Name, volume ]));
    const definitions = (config?.volumes ?? {}) as Record<string, VolumeDefinition>;
    const own = containers.filter((container) => container.Labels?.[PROJECT_LABEL] === project);

    const usersOf = (name : string) => {
        const users = new Set(otherStacks.get(name) ?? []);
        for (const container of containers) {
            const other = container.Labels?.[PROJECT_LABEL];
            if (other !== project && container.Mounts?.some((mount) => mount.Type === "volume" && mount.Name === name)) {
                users.add(other ?? container.Names[0]?.replace(/^\//, "") ?? "?");
            }
        }
        return [ ...users ].sort();
    };

    const describe = (key : string | null, name : string, declared : boolean) : StackVolume => {
        const definition = key !== null ? definitions[key] : null;
        const docker = byName.get(name);
        const external = !!definition?.external;
        const driver = docker?.Driver ?? (typeof definition?.driver === "string" ? definition.driver : "local");
        const { type, location } = describeDriver(driver, docker ? docker.Options : definition?.driver_opts);
        const label = docker?.Labels?.[PROJECT_LABEL];
        const usedBy = usersOf(name);
        return {
            key,
            name,
            type,
            driver,
            external,
            declared,
            exists: docker !== undefined,
            location: location ?? (type === "volume" ? docker?.Mountpoint ?? null : null),
            size: null,
            uses: [],
            usedBy,
            // Created by compose for this stack, or for its old name when the volumes were kept by a rename
            removable: docker !== undefined && !external && usedBy.length === 0 && label !== undefined &&
                (label === project || (declared && !otherProjects.has(label))),
        };
    };

    const result : StackVolume[] = [];
    const named = new Map<string, StackVolume>();
    const add = (volume : StackVolume) => {
        result.push(volume);
        if (volume.name !== null) {
            named.set(volume.name, volume);
        }
        return volume;
    };
    const keyToVolume = new Map<string, StackVolume>();
    for (const [ key, definition ] of Object.entries(definitions)) {
        keyToVolume.set(key, add(describe(key, typeof definition?.name === "string" ? definition.name : `${project}_${key}`, true)));
    }

    const special = (type : StackVolumeType, name : string | null, use : StackVolume["uses"][number]) => add({
        key: null,
        name,
        type,
        driver: null,
        external: false,
        declared: true,
        exists: name !== null,
        location: null,
        size: null,
        uses: [ use ],
        usedBy: [],
        removable: false,
    });

    // As declared by the services
    const anonymousMounts = new Set<string>();
    for (const [ service, definition ] of Object.entries((config?.services ?? {}) as Record<string, { volumes? : unknown, tmpfs? : unknown } | null>)) {
        const mounts = definition?.volumes;
        for (const mount of Array.isArray(mounts) ? mounts : []) {
            const use = {
                service,
                target: String(mount?.target ?? ""),
                readOnly: mount?.read_only === true,
            };
            if (mount?.type === "bind") {
                continue;
            } else if (mount?.type === "volume" && mount.source) {
                keyToVolume.get(mount.source)?.uses.push(use);
            } else if (mount?.type === "volume") {
                anonymousMounts.add(service + "\0" + use.target);
            } else {
                special(mount?.type === "tmpfs" ? "tmpfs" : "other", null, use);
            }
        }
        const tmpfs = definition?.tmpfs;
        for (const item of Array.isArray(tmpfs) ? tmpfs : (typeof tmpfs === "string" ? [ tmpfs ] : [])) {
            special("tmpfs", null, {
                service,
                target: String(item).split(":")[0],
                readOnly: false,
            });
        }
    }

    // Anonymous volumes in use: from the compose file ("- /data") or from the image (VOLUME)
    for (const container of own) {
        const service = container.Labels?.[SERVICE_LABEL] ?? "";
        for (const mount of container.Mounts ?? []) {
            const docker = mount.Type === "volume" && mount.Name ? byName.get(mount.Name) : undefined;
            if (!docker || named.has(docker.Name) || docker.Labels?.[ANONYMOUS_LABEL] === undefined) {
                continue;
            }
            anonymousMounts.delete(service + "\0" + mount.Destination);
            const usedBy = usersOf(docker.Name);
            Object.assign(special("anonymous", docker.Name, {
                service,
                target: mount.Destination,
                readOnly: !mount.RW,
            }), {
                driver: docker.Driver,
                location: docker.Mountpoint,
                usedBy,
                removable: usedBy.length === 0,
            });
        }
    }
    for (const key of anonymousMounts) {
        const [ service, target ] = key.split("\0");
        special("anonymous", null, {
            service,
            target,
            readOnly: false,
        });
    }

    // Created for this project and not found above: the compose file has changed, does not use them, or is not valid
    for (const docker of volumes) {
        if (docker.Labels?.[PROJECT_LABEL] === project && !named.has(docker.Name)) {
            const volume = add(describe(null, docker.Name, false));
            for (const container of own) {
                for (const mount of container.Mounts ?? []) {
                    if (mount.Type === "volume" && mount.Name === docker.Name) {
                        volume.uses.push({
                            service: container.Labels?.[SERVICE_LABEL] ?? "",
                            target: mount.Destination,
                            readOnly: !mount.RW,
                        });
                    }
                }
            }
        }
    }
    return result;
}

/**
 * Names in Docker of the volumes in a compose file, without running docker compose
 */
export function volumeNames(composeYAML : string, project : string, ...envFiles : string[]) : string[] {
    try {
        const variables = readVariables(...envFiles);
        const { config } = interpolateConfig(yaml.parse(composeYAML), {
            COMPOSE_PROJECT_NAME: project,
            ...variables,
        });
        return Object.entries((config?.volumes ?? {}) as Record<string, VolumeDefinition>).map(([ key, definition ]) => {
            if (typeof definition?.name === "string") {
                return definition.name;
            }
            return definition?.external ? key : `${project}_${key}`;
        });
    } catch (e) {
        return [];
    }
}

/**
 * Volumes of a stack that are not bind mounts
 * @param sizes Also read the sizes: Docker reads every file of every volume, it can take long
 */
export async function getStackVolumes(server : DockgeServer, stack : Stack, sizes = false) : Promise<{ volumes : StackVolume[], configError : string | null }> {
    const { loadComposeConfig } = await import("./zfs/storage");
    let configError : string | null = null;
    const [ config, volumeList, containers, stacks ] = await Promise.all([
        loadComposeConfig(stack).catch((e) => {
            const stderr = (e as { stderr? : unknown }).stderr?.toString().trim();
            configError = stderr || (e instanceof Error ? e.message : String(e));
            return null;
        }),
        dockerApiGet<{ Volumes : DockerVolume[] | null }>("/volumes"),
        dockerApiGet<DockerContainer[]>("/containers/json?all=1"),
        Stack.getStackList(server, true),
    ]);

    const project = typeof config?.name === "string" ? config.name : stack.projectName;
    const otherStacks = new Map<string, string[]>();
    const otherProjects = new Set<string>();
    for (const container of containers) {
        otherProjects.add(container.Labels?.[PROJECT_LABEL] ?? "");
    }
    for (const other of stacks.values()) {
        if (other.name === stack.name || !other.isManagedByDockge) {
            continue;
        }
        otherProjects.add(other.projectName);
        for (const name of volumeNames(other.composeYAML, other.projectName, other.globalENV, other.composeENV)) {
            otherStacks.set(name, [ ...(otherStacks.get(name) ?? []), other.name ]);
        }
    }
    otherProjects.delete(project);

    const volumes = buildStackVolumes({
        config,
        project,
        volumes: volumeList.Volumes ?? [],
        containers,
        otherStacks,
        otherProjects,
    });

    if (sizes && volumes.some((volume) => volume.exists)) {
        try {
            const usage = await dockerApiGet<{ Volumes : { Name : string, UsageData? : { Size : number } | null }[] | null }>("/system/df?type=volume", {
                timeoutMs: 60 * 1000,
            });
            const byName = new Map((usage.Volumes ?? []).map((volume) => [ volume.Name, volume.UsageData?.Size ?? -1 ]));
            for (const volume of volumes) {
                const size = volume.name !== null ? byName.get(volume.name) : undefined;
                // For the other types the size is not the one of the data
                if (size !== undefined && size >= 0 && (volume.type === "volume" || volume.type === "anonymous")) {
                    volume.size = size;
                }
            }
        } catch (e) {
            log.warn("volumes", `Cannot read the sizes of the volumes: ${e instanceof Error ? e.message : e}`);
        }
    }

    return {
        volumes,
        configError,
    };
}

/**
 * Check the volumes to delete with a stack. To be called before removing its containers.
 * @param requested Names in Docker, or "all"
 * @returns Names
 */
export async function checkRemovableVolumes(server : DockgeServer, stack : Stack, requested : string[] | "all") : Promise<string[]> {
    const { volumes } = await getStackVolumes(server, stack);
    const removable = volumes.filter((volume) => volume.removable).map((volume) => volume.name as string);
    if (requested === "all") {
        return removable;
    }
    const refused = requested.filter((name) => !removable.includes(name));
    if (refused.length > 0) {
        throw new ValidationError(`These volumes do not belong only to the stack ${stack.name}, or no longer exist: ${refused.join(", ")}`);
    }
    return requested;
}

/**
 * Delete volumes checked before. Docker refuses the ones used by a container.
 * @returns Volumes not deleted, with the reason
 */
export async function removeVolumes(names : string[]) : Promise<{ name : string, error : string }[]> {
    const failed : { name : string, error : string }[] = [];
    for (const name of names) {
        try {
            await childProcessAsync.spawn("docker", [ "volume", "rm", "--", name ], {
                encoding: "utf-8",
                timeout: 5 * 60 * 1000,
            });
            log.info("volumes", `Deleted the volume ${name}`);
        } catch (e) {
            const error = (e as { stderr? : unknown }).stderr?.toString().trim() || (e instanceof Error ? e.message : String(e));
            log.error("volumes", `Volume ${name} not deleted: ${error}`);
            failed.push({
                name,
                error,
            });
        }
    }
    return failed;
}
