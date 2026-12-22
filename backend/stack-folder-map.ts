import { Settings } from "./settings";

/**
 * Copy in Dockge's database of the sidebar folder of each stack ({ "<stack>": "<folder>" }).
 *
 * The folder is written in the compose file (x-dockge.folder), and the compose file wins. The copy is used when the
 * compose file has lost it, e.g. because it was replaced with another version: the stack stays in its folder and the
 * UI proposes to write it again.
 */

const SETTING_KEY = "stackFolderMap";

export type FolderMap = Map<string, string>;

let folderMap : FolderMap = new Map();

/**
 * Read the copy from the database. To be called once, before the first use.
 */
export async function loadFolderMap() {
    const value = await Settings.get(SETTING_KEY);
    folderMap = new Map(Object.entries(value && typeof value === "object" ? value as Record<string, unknown> : {})
        .filter((entry) : entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""));
}

export function getMappedFolder(stackName : string) : string {
    return folderMap.get(stackName) ?? "";
}

/** One write at a time, each with the whole map: the last one is always the current state */
let writing : Promise<void> = Promise.resolve();

function save() : Promise<void> {
    writing = writing.catch(() => {}).then(() => Settings.set(SETTING_KEY, Object.fromEntries(folderMap), "stackFolders"));
    return writing;
}

/**
 * @param stackName Stack name
 * @param folder Folder, "" to forget it
 */
export async function setMappedFolder(stackName : string, folder : string) {
    if (getMappedFolder(stackName) === folder) {
        return;
    }
    if (folder) {
        folderMap.set(stackName, folder);
    } else {
        folderMap.delete(stackName);
    }
    await save();
}

export async function renameMappedStack(oldName : string, newName : string) {
    const folder = getMappedFolder(oldName);
    folderMap.delete(oldName);
    folderMap.delete(newName);
    if (folder) {
        folderMap.set(newName, folder);
    }
    await save();
}

/**
 * Copy the folders found in the compose files. A stack without folder keeps its copy.
 */
export async function syncFolderMap(stacks : Iterable<{ name : string, composeFolder : string }>) {
    let changed = false;
    for (const { name, composeFolder } of stacks) {
        if (composeFolder && getMappedFolder(name) !== composeFolder) {
            folderMap.set(name, composeFolder);
            changed = true;
        }
    }
    if (changed) {
        await save();
    }
}
