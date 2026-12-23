import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildOverview, managedOverview, OverviewContainer, OverviewInput } from "./overview";

function container(project : string | null, service : string, more : Partial<OverviewContainer> = {}) : OverviewContainer {
    return {
        Id: `${project}-${service}`,
        Names: [ `/${project}-${service}-1` ],
        State: "running",
        Status: "Up 1 hour",
        Labels: project ? {
            "com.docker.compose.project": project,
            "com.docker.compose.service": service,
        } : null,
        Ports: null,
        NetworkSettings: { Networks: { proxy: {} } },
        Mounts: null,
        ...more,
    };
}

const port = (PublicPort : number, IP : string) => ({
    IP,
    PublicPort,
    PrivatePort: 80,
    Type: "tcp",
});

function build(input : Partial<OverviewInput>) {
    return buildOverview({
        containers: [],
        networks: [],
        volumes: [],
        managed: [],
        ...input,
    });
}

const managed = (name : string, config? : Record<string, unknown>) => ({
    name,
    project: name,
    folder: "",
    config,
});

const composeConfig = {
    networks: {
        default: { name: "off_default" },
        proxy: {
            name: "proxy",
            external: true,
        },
    },
    volumes: { data: { name: "off_data" } },
    services: {
        app: {
            networks: {
                default: null,
                proxy: null,
            },
            ports: [{
                target: 80,
                published: "8080",
                protocol: "tcp",
            }],
            volumes: [
                {
                    type: "volume",
                    source: "data",
                    target: "/data",
                },
                {
                    type: "bind",
                    source: "/mnt/media",
                    target: "/media",
                    read_only: true,
                },
            ],
        },
        vpn: { network_mode: "service:app" },
    },
};

describe("buildOverview", () => {
    it("a stack without containers comes from its compose file", () => {
        const overview = build({
            managed: [ managed("off", composeConfig) ],
            networks: [{
                Name: "proxy",
                Driver: "bridge",
                Labels: null,
            }],
        });
        const [ app, vpn ] = overview.stacks[0].services;
        assert.equal(app.state, "none");
        assert.deepEqual(app.networks, [ "off_default", "proxy" ]);
        assert.deepEqual(app.mounts, [
            {
                source: "volume:off_data",
                target: "/data",
                readOnly: false,
            },
            {
                source: "bind:/mnt/media",
                target: "/media",
                readOnly: true,
            },
        ]);
        assert.equal(vpn.networkOf, "app");
        assert.deepEqual(overview.networks.map(({ name, stack, exists }) => [ name, stack, exists ]), [
            [ "off_default", "off", false ],
            [ "proxy", null, true ],
        ]);
    });

    it("stopped containers get the ports from the compose file, running ones do not", () => {
        const stopped = build({
            managed: [ managed("off", composeConfig) ],
            containers: [ container("off", "app", {
                State: "exited",
                Status: "Exited (0)",
            }) ],
        }).stacks[0].services.find(({ name }) => name === "app");
        assert.equal(stopped?.state, "stopped");
        assert.deepEqual(stopped?.networks, [ "proxy" ]);
        assert.equal(stopped?.ports[0].published, "8080");
        const running = build({
            managed: [ managed("off", composeConfig) ],
            containers: [ container("off", "app") ],
        }).stacks[0].services.find(({ name }) => name === "app");
        assert.deepEqual(running?.ports, []);
    });

    it("port conflicts: same address, or all the addresses", () => {
        const conflicts = (a : string, b : string) => build({
            containers: [
                container("a", "x", { Ports: [ port(80, a) ] }),
                container("b", "y", { Ports: [ port(80, b) ] }),
            ],
        }).portConflicts.length;
        assert.equal(conflicts("10.0.0.1", "10.0.0.2"), 0);
        assert.equal(conflicts("10.0.0.1", "10.0.0.1"), 1);
        assert.equal(conflicts("0.0.0.0", "10.0.0.1"), 1);
        // The same container on IPv4 and IPv6
        const single = build({ containers: [ container("a", "x", { Ports: [ port(80, "0.0.0.0"), port(80, "::") ] }) ] });
        assert.equal(single.portConflicts.length, 0);
        assert.equal(single.stacks[0].services[0].ports.length, 1);
    });
});

describe("managedOverview", () => {
    it("never names what is not managed", () => {
        const secretMount = [{
            Type: "bind",
            Source: "/mnt/secret",
            Destination: "/s",
            RW: true,
        }];
        const overview = build({
            managed: [ managed("web") ],
            networks: [ "proxy", "secret_net" ].map((Name) => ({
                Name,
                Driver: "bridge",
                Labels: { "com.docker.compose.project": "secret" },
            })),
            volumes: [{
                Name: "secret_vol",
                Driver: "local",
                Mountpoint: "/x",
                Labels: null,
                Options: null,
            }],
            containers: [
                container("web", "app", {
                    Ports: [ port(80, "") ],
                    HostConfig: { NetworkMode: "container:secret-vpn" },
                }),
                container("secret", "vpn", {
                    Ports: [ port(80, "") ],
                    Mounts: secretMount,
                }),
                container(null, "secret"),
            ],
        });
        assert.equal(overview.stacks.length, 3);
        const result = managedOverview(overview);
        assert.doesNotMatch(JSON.stringify(result), /secret|vpn/);
        assert.deepEqual(result.networks.map(({ name, usedBy, otherUsers }) => [ name, usedBy, otherUsers ]), [[ "proxy", [ "web/app" ], 2 ]]);
        assert.equal(result.portConflicts[0].otherUsers, 1);
    });
});
