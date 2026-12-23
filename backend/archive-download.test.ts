import { test } from "node:test";
import assert from "node:assert";
import { execFileSync } from "child_process";
import { randomBytes } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { cancelArchive, readArchive, startArchive } from "./archive-download";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dockge-archive-"));
test.after(() => fs.rmSync(root, { recursive: true }));

test("the parts make a complete archive, links are not followed", async () => {
    const folder = path.join(root, "-dati è");
    fs.mkdirSync(path.join(folder, "vuota"), { recursive: true });
    fs.mkdirSync(path.join(folder, ".zfs"));
    const big = randomBytes(3 * 1024 * 1024);
    fs.writeFileSync(path.join(folder, "grande"), big);
    fs.writeFileSync(path.join(folder, "avvia.sh"), "#!/bin/sh\n", { mode: 0o755 });
    fs.symlinkSync("/etc/passwd", path.join(folder, "link"));

    const { id, fileName } = startArchive(folder, "dati");
    assert.strictEqual(fileName, "dati.tar.gz");
    const parts : Buffer[] = [];
    for (;;) {
        const { data, done } = await readArchive(id);
        parts.push(data);
        if (done) {
            break;
        }
    }
    assert.ok(parts.length > 3);
    await assert.rejects(readArchive(id), /no longer active/);

    const out = path.join(root, "out");
    fs.mkdirSync(out);
    execFileSync("tar", [ "-xzf", "-", "-C", out ], { input: Buffer.concat(parts) });
    const extracted = path.join(out, "-dati è");
    assert.deepStrictEqual(fs.readdirSync(extracted).sort(), [ "avvia.sh", "grande", "link", "vuota" ]);
    assert.ok(fs.readFileSync(path.join(extracted, "grande")).equals(big));
    // From the list: some versions of tar do not extract links that lead outside
    const list = execFileSync("tar", [ "-tvzf", "-" ], { input: Buffer.concat(parts) }).toString();
    assert.match(list, /^l.*link -> \/etc\/passwd$/m);
    assert.strictEqual(fs.statSync(path.join(extracted, "avvia.sh")).mode & 0o777, 0o755);
});

test("a missing folder gives an error, not an empty archive", async () => {
    const { id } = startArchive(path.join(root, "assente"), "assente");
    await assert.rejects(readArchive(id), /not complete/);
});

test("a cancelled download cannot be read", async () => {
    const { id } = startArchive(root, "x");
    cancelArchive(id);
    await assert.rejects(readArchive(id), /no longer active/);
});
