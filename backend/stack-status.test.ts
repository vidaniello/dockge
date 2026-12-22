import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseFailedProjects, statusConvert } from "./stack-status";
import { CREATED_STACK, EXITED, RUNNING, UNKNOWN } from "../common/util-common";

describe("statusConvert", () => {
    it("is running when the exited containers ended well and others are running", () => {
        assert.equal(statusConvert("exited(1), running(2)", true), RUNNING);
    });

    it("is exited when an exited container failed", () => {
        assert.equal(statusConvert("exited(1), running(2)", false), EXITED);
        assert.equal(statusConvert("exited(1), running(2)"), EXITED);
    });

    it("is exited when nothing is running, even with exit code 0", () => {
        assert.equal(statusConvert("exited(3)", true), EXITED);
        assert.equal(statusConvert("exited(1), paused(1)", true), EXITED);
    });

    it("keeps the other statuses", () => {
        assert.equal(statusConvert("running(2)"), RUNNING);
        assert.equal(statusConvert("created(1)"), CREATED_STACK);
        assert.equal(statusConvert("restarting(1)"), UNKNOWN);
    });
});

describe("parseFailedProjects", () => {
    it("returns the projects with a non-zero exit code", () => {
        const output = [
            "ok\tExited (0) 3 hours ago",
            "mixed\tExited (0) 3 hours ago",
            "mixed\tExited (1) 2 minutes ago",
            "killed\tExited (137) 5 days ago",
            "",
        ].join("\n");
        assert.deepEqual([ ...parseFailedProjects(output) ].sort(), [ "killed", "mixed" ]);
    });

    it("is empty without exited containers", () => {
        assert.equal(parseFailedProjects("").size, 0);
    });
});
