import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { Settings } from "./settings";
import { getMappedFolder, loadFolderMap, renameMappedStack, setMappedFolder, syncFolderMap } from "./stack-folder-map";

describe("stack folder map", () => {
    let stored : unknown;

    beforeEach(async () => {
        stored = {
            web: "media",
            db: "media/arr",
        };
        mock.method(Settings, "get", async () => stored);
        mock.method(Settings, "set", async (_key : string, value : unknown) => {
            stored = value;
        });
        await loadFolderMap();
    });

    afterEach(() => mock.restoreAll());

    it("the compose file wins, a missing folder keeps the copy", async () => {
        await syncFolderMap([
            { name: "web",
                composeFolder: "" },
            { name: "db",
                composeFolder: "other" },
            { name: "new",
                composeFolder: "x" },
            { name: "top",
                composeFolder: "" },
        ]);
        assert.deepEqual(stored, {
            web: "media",
            db: "other",
            new: "x",
        });
    });

    it("follows moves, renames and deletions", async () => {
        await setMappedFolder("web", "");
        await renameMappedStack("db", "db2");
        assert.deepEqual(stored, { db2: "media/arr" });
        assert.equal(getMappedFolder("db"), "");
    });

    it("parallel changes are all saved", async () => {
        await Promise.all([ setMappedFolder("a", "1"), setMappedFolder("b", "2"), setMappedFolder("web", "") ]);
        assert.deepEqual(stored, {
            db: "media/arr",
            a: "1",
            b: "2",
        });
    });

    it("ignores a damaged setting", async () => {
        stored = [ 1, "x", null ];
        await loadFolderMap();
        assert.equal(getMappedFolder("0"), "");
        stored = null;
        await loadFolderMap();
        assert.equal(getMappedFolder("web"), "");
    });
});
