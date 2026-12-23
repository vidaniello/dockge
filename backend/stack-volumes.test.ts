import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bindDevice, buildStackVolumes, BuildInput, DockerVolume, volumeNames } from "./stack-volumes";

const project = "com.docker.compose.project";
const service = "com.docker.compose.service";

function volume(Name : string, label? : string, more : Partial<DockerVolume> = {}) : DockerVolume {
    return {
        Name,
        Driver: "local",
        Mountpoint: `/docker/volumes/${Name}/_data`,
        Labels: label ? { [project]: label } : null,
        Options: null,
        ...more,
    };
}

function build(input : Partial<BuildInput>) {
    return buildStackVolumes({
        config: null,
        project: "web",
        volumes: [],
        containers: [],
        otherStacks: new Map(),
        otherProjects: new Set(),
        ...input,
    });
}

function container(label : string, name : string, Destination : string) {
    return {
        Names: [ `/${label}-1` ],
        Labels: { [project]: label,
            [service]: "app" },
        Mounts: [{ Type: "volume",
            Name: name,
            Destination,
            RW: true }],
    };
}

const declared = (definition : object = {}) => ({
    config: {
        services: { app: { volumes: [{ type: "volume",
            source: "data",
            target: "/data" }] } },
        volumes: { data: { name: "web_data",
            ...definition } },
    },
});

describe("buildStackVolumes: what can be deleted", () => {
    const removable = (input : Partial<BuildInput>) => build(input).filter((item) => item.removable).map((item) => item.name);

    it("a volume created for this stack", () => {
        const [ data ] = build({ ...declared(),
            volumes: [ volume("web_data", "web") ],
            containers: [ container("web", "web_data", "/data") ] });
        assert.equal(data.removable, true);
        assert.equal(data.location, "/docker/volumes/web_data/_data");
        assert.deepEqual(data.uses, [{ service: "app",
            target: "/data",
            readOnly: false }]);
    });

    it("never an external one, one not created by compose or one used elsewhere", () => {
        assert.deepEqual(removable({ ...declared({ external: true }),
            volumes: [ volume("web_data", "web") ] }), []);
        assert.deepEqual(removable({ ...declared(),
            volumes: [ volume("web_data") ] }), []);
        assert.deepEqual(removable({ ...declared(),
            volumes: [ volume("web_data", "web") ],
            containers: [ container("other", "web_data", "/x") ] }), []);
        // Stopped stack that only declares it
        assert.deepEqual(removable({ ...declared(),
            volumes: [ volume("web_data", "web") ],
            otherStacks: new Map([[ "web_data", [ "db" ]]]) }), []);
    });

    it("a volume kept by a rename, unless its project still exists", () => {
        const input = { ...declared({ name: "old_data" }),
            volumes: [ volume("old_data", "old") ] };
        assert.deepEqual(removable(input), [ "old_data" ]);
        assert.deepEqual(removable({ ...input,
            otherProjects: new Set([ "old" ]) }), []);
    });

    it("volumes no longer in the compose file, also when it is not valid", () => {
        const [ left ] = build({ volumes: [ volume("web_old", "web"), volume("db_data", "db") ] });
        assert.deepEqual([ left.name, left.declared, left.removable ], [ "web_old", false, true ]);
    });

    it("anonymous volumes of its containers", () => {
        const id = "a".repeat(64);
        const input = {
            config: { services: { app: { volumes: [{ type: "volume",
                target: "/anon" }, { type: "volume",
                target: "/later" }] } } },
            volumes: [ volume(id, undefined, { Labels: { "com.docker.volume.anonymous": "" } }), volume("by_hand") ],
            containers: [ container("web", id, "/anon"), container("web", "by_hand", "/hand") ],
        };
        assert.deepEqual(removable(input), [ id ]);
        assert.deepEqual(build(input).map((item) => [ item.type, item.exists, item.uses[0].target ]), [
            [ "anonymous", true, "/anon" ],
            [ "anonymous", false, "/later" ],
        ]);
    });
});

describe("types", () => {
    it("bind, network, tmpfs and other drivers", () => {
        const list = build({ config: {
            services: { app: { tmpfs: [ "/run:size=1m" ],
                volumes: [{ type: "tmpfs",
                    target: "/tmp" }, { type: "bind",
                    source: "/x",
                    target: "/x" }] } },
            volumes: {
                b: { name: "b",
                    driver_opts: { type: "none",
                        o: "bind",
                        device: "/mnt/x" } },
                n: { name: "n",
                    driver_opts: { type: "nfs",
                        o: "addr=10.0.0.5,rw",
                        device: ":/export" } },
                c: { name: "c",
                    driver_opts: { type: "cifs",
                        o: "username=u,password=secret",
                        device: "//nas/share" } },
                d: { name: "d",
                    driver: "rclone" },
            },
        } });
        assert.deepEqual(list.map((item) => [ item.type, item.location ]), [
            [ "bind", "/mnt/x" ],
            [ "network", "10.0.0.5:/export" ],
            [ "network", "//nas/share" ],
            [ "other", null ],
            [ "tmpfs", null ],
            [ "tmpfs", null ],
        ]);
    });

    it("bindDevice needs an absolute path", () => {
        assert.equal(bindDevice({ o: "bind",
            device: "./data" }), null);
        assert.equal(bindDevice(null), null);
    });
});

describe("volumeNames", () => {
    it("names in Docker, with variables", () => {
        assert.deepEqual(volumeNames("volumes:\n  a:\n  b:\n    external: true\n  c:\n    name: ${P}_c\n  d:\n    name: ${COMPOSE_PROJECT_NAME}_d\n", "web", "P=x"), [ "web_a", "b", "x_c", "web_d" ]);
        assert.deepEqual(volumeNames("a: [", "web"), []);
    });
});
