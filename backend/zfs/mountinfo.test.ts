import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseMountInfo, zfsDatasetsInside } from "./mountinfo";

const MOUNTS = parseMountInfo([
    // The same datasets twice at the same path: bind of the stacks folder and bind of /mnt
    "100 90 0:50 / /mnt/pool/stacks/web rw,noatime master:1 - zfs pool/stacks/web rw,xattr",
    "101 100 0:51 / /mnt/pool/stacks/web/db rw,noatime master:2 - zfs pool/stacks/web/db rw,xattr",
    "102 91 0:50 / /mnt/pool/stacks/web rw,noatime master:1 - zfs pool/stacks/web rw,xattr",
    "103 102 0:51 / /mnt/pool/stacks/web/db rw,noatime master:2 - zfs pool/stacks/web/db rw,xattr",
    "104 90 0:52 / /mnt/pool/stacks/web2 rw,noatime master:3 - zfs pool/stacks/web2 rw,xattr",
    "105 100 0:53 / /mnt/pool/stacks/web/tmp rw - tmpfs tmpfs rw",
].join("\n"));

describe("zfsDatasetsInside", () => {
    it("lists each dataset once, parents first", () => {
        assert.deepEqual(zfsDatasetsInside(MOUNTS, "/mnt/pool/stacks/web"), [ "pool/stacks/web", "pool/stacks/web/db" ]);
    });

    it("ignores other folders", () => {
        assert.deepEqual(zfsDatasetsInside(MOUNTS, "/mnt/pool/stacks/other"), []);
    });
});
