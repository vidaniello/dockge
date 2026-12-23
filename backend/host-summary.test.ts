import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildHostSummary, SummaryInput } from "./host-summary";

const label = (project : string) => ({ "com.docker.compose.project": project });

function container(name : string, more : Partial<SummaryInput["containers"][number]> = {}) : SummaryInput["containers"][number] {
    return {
        Names: [ "/" + name ],
        ImageID: "sha256:used",
        State: "running",
        Status: "Up 2 hours",
        Labels: label("web"),
        Mounts: null,
        ...more,
    };
}

function build(input : Partial<SummaryInput>) {
    return buildHostSummary({
        containers: [],
        volumes: [],
        networks: [],
        images: [],
        stackNames: new Map(),
        ...input,
    });
}

describe("buildHostSummary", () => {
    it("containers: running, stopped, unhealthy", () => {
        const { containers } = build({
            containers: [
                container("ok", { Status: "Up 2 hours (healthy)" }),
                container("ill", { Status: "Up 2 hours (unhealthy)" }),
                container("loop", {
                    State: "restarting",
                    Status: "Restarting (1) 3 seconds ago",
                }),
                container("done", {
                    State: "exited",
                    Status: "Exited (0) 2 hours ago",
                    Labels: null,
                }),
            ],
            stackNames: new Map([[ "web", "my-web" ]]),
        });
        assert.equal(containers.total, 4);
        assert.equal(containers.running, 2);
        assert.deepEqual(containers.unhealthy.map((item) => [ item.name, item.stack ]), [[ "ill", "my-web" ], [ "loop", "my-web" ]]);
        assert.deepEqual(containers.stopped, [{
            name: "done",
            stack: null,
            detail: "Exited (0) 2 hours ago",
        }]);
    });

    it("unused resources: a stopped container still uses them", () => {
        const summary = build({
            containers: [ container("c", {
                State: "exited",
                Mounts: [{
                    Type: "volume",
                    Name: "v1",
                }],
                NetworkSettings: { Networks: { "n1": {} } },
            }) ],
            volumes: [ "v1", "v2" ].map((Name) => ({
                Name,
                Labels: label("old"),
            })),
            networks: [ "bridge", "n1", "n2" ].map((Name) => ({
                Name,
                Labels: null,
            })),
            images: [
                {
                    Id: "sha256:used",
                    RepoTags: [ "a:1" ],
                    RepoDigests: null,
                    Size: 1,
                },
                {
                    Id: "sha256:0123456789abcdef",
                    RepoTags: null,
                    RepoDigests: [ "ghcr.io/a/b@sha256:x" ],
                    Size: 5,
                },
            ],
        });
        assert.deepEqual(summary.volumes, {
            total: 2,
            unused: [{
                name: "v2",
                stack: "old",
            }],
        });
        assert.equal(summary.networks.total, 2);
        assert.deepEqual(summary.networks.unused.map((item) => item.name), [ "n2" ]);
        assert.deepEqual(summary.images.unused, [{
            name: "ghcr.io/a/b (0123456789ab)",
            stack: null,
            size: 5,
        }]);
    });
});
