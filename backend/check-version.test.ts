import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readBuildInfo } from "./build-info";
import { findNewBuild } from "./check-version";

const A = "a".repeat(40);
const B = "b".repeat(40);
const env = {
    DOCKGE_BUILD_NUMBER: "22",
    DOCKGE_BUILD_COMMIT: A,
    DOCKGE_BUILD_DATE: "2026-01-01T00:00:00Z",
    DOCKGE_BUILD_REPOSITORY: "owner/dockge",
};
const current = {
    number: 22,
    commit: A,
    date: "2026-01-01T00:00:00Z",
    repository: "owner/dockge",
};

function answer(body : unknown, status = 200) : typeof fetch {
    return async () => new Response(JSON.stringify(body), { status });
}

describe("readBuildInfo", () => {
    it("reads the values of the image, null without them", () => {
        assert.deepEqual(readBuildInfo(env), current);
        assert.equal(readBuildInfo({}), null);
        // Defaults of the Dockerfile (local build)
        assert.equal(readBuildInfo({ DOCKGE_BUILD_NUMBER: "",
            DOCKGE_BUILD_COMMIT: "",
            DOCKGE_BUILD_REPOSITORY: "" }), null);
        assert.equal(readBuildInfo({ ...env,
            DOCKGE_BUILD_REPOSITORY: "evil.example/x/y" }), null);
    });
});

describe("findNewBuild", () => {
    const run = (run_number : number, head_sha : string) => answer({ workflow_runs: [{ run_number,
        head_sha }] });

    it("only a later build of another commit is new", async () => {
        assert.deepEqual(await findNewBuild(current, run(23, B)), { number: 23,
            commit: B });
        assert.equal(await findNewBuild(current, run(22, A)), null);
        assert.equal(await findNewBuild(current, run(23, A)), null);
        assert.equal(await findNewBuild(current, run(21, B)), null);
    });

    it("refuses errors and unexpected answers", async () => {
        await assert.rejects(findNewBuild(current, answer({}, 404)), /HTTP 404/);
        await assert.rejects(findNewBuild(current, answer({ workflow_runs: [] })), /Unexpected/);
    });
});
