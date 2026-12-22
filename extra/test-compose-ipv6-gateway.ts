/*
 * Does this version of docker compose read the networks of TrueNAS SCALE?
 *
 * The Docker daemon of TrueNAS returns the IPv6 gateway of a network with its prefix ("fd..::1/64"). From v5.1.0
 * docker compose stops with: ParseAddr("...::1/64"): unexpected character, want colon. The version in
 * docker/Dockerfile is pinned for this reason.
 *
 * A fake Docker Engine API returns such a network of the project, then "docker compose up" runs against it. No Docker
 * daemon is needed. Creating the container always fails: when compose gets there, it has read the network.
 *
 * Usage: tsx extra/test-compose-ipv6-gateway.ts <docker-compose binary>
 * Exit code: 0 compatible, 1 not compatible, 2 the test did not work (e.g. compose uses the API in another way)
 */
import { spawn } from "child_process";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";

const PROJECT = "gatewaytest";
const NETWORK = `${PROJECT}_default`;
const GATEWAY = "fdfe:b4b:2e4b:c::1/64";
const STOP = "stop here: the network was read";

const network = {
    Name: NETWORK,
    Id: "a".repeat(64),
    Created: "2025-01-01T00:00:00Z",
    Scope: "local",
    Driver: "bridge",
    EnableIPv4: true,
    EnableIPv6: true,
    IPAM: {
        Driver: "default",
        Options: null,
        Config: [
            { Subnet: "172.16.12.0/24",
                Gateway: "172.16.12.1" },
            { Subnet: "fdfe:b4b:2e4b:c::/64",
                Gateway: GATEWAY },
        ],
    },
    Internal: false,
    Attachable: false,
    Ingress: false,
    ConfigFrom: { Network: "" },
    ConfigOnly: false,
    Containers: {},
    Options: {},
    Labels: {
        "com.docker.compose.network": "default",
        "com.docker.compose.project": PROJECT,
        "com.docker.compose.version": "5.0.2",
    },
};

const image = {
    Id: "sha256:" + "b".repeat(64),
    RepoTags: [ "test:latest" ],
    RepoDigests: [],
    Created: "2025-01-01T00:00:00Z",
    Architecture: "amd64",
    Os: "linux",
    Size: 1,
    Config: {},
    RootFS: { Type: "layers",
        Layers: [] },
};

let networkSent = false;
const requests : string[] = [];

const server = http.createServer((req, res) => {
    const url = (req.url ?? "").replace(/^\/v\d+\.\d+/, "").split("?")[0];
    requests.push(`${req.method} ${url}`);
    const send = (body : unknown, status = 200) => {
        res.writeHead(status, {
            "Content-Type": "application/json",
            "Api-Version": "1.51",
            "Ostype": "linux",
        });
        res.end(req.method === "HEAD" ? undefined : JSON.stringify(body));
    };

    if (url === "/_ping") {
        send("OK");
    } else if (url === "/version") {
        send({
            Version: "28.3.0",
            ApiVersion: "1.51",
            MinAPIVersion: "1.24",
            Os: "linux",
            Arch: "amd64",
        });
    } else if (url === "/info") {
        send({
            ID: "test",
            OSType: "linux",
            Architecture: "x86_64",
            ServerVersion: "28.3.0",
            Swarm: { LocalNodeState: "inactive" },
        });
    } else if (url === "/networks") {
        networkSent = true;
        send([ network ]);
    } else if (url.startsWith("/networks/") && req.method === "GET") {
        networkSent = true;
        send(network);
    } else if (url === "/containers/json" || url === "/images/json") {
        send([]);
    } else if (url === "/volumes") {
        send({ Volumes: [] });
    } else if (url.startsWith("/images/") && url.endsWith("/json")) {
        send(image);
    } else if (url === "/containers/create") {
        send({ message: STOP }, 500);
    } else {
        send({ message: `not found: ${url}` }, 404);
    }
});

async function main() : Promise<number> {
    const binary = process.argv[2];
    if (!binary) {
        console.error("Usage: tsx extra/test-compose-ipv6-gateway.ts <docker-compose binary>");
        return 2;
    }

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "compose-gateway-"));
    try {
        const socket = path.join(dir, "docker.sock");
        await new Promise<void>((resolve) => server.listen(socket, resolve));
        fs.writeFileSync(path.join(dir, "compose.yaml"), `name: ${PROJECT}\nservices:\n  test:\n    image: test:latest\n`);

        const output = await new Promise<string>((resolve, reject) => {
            let text = "";
            const child = spawn(path.resolve(binary), [ "up", "-d", "--pull", "never" ], {
                cwd: dir,
                timeout: 60 * 1000,
                env: {
                    PATH: process.env.PATH,
                    HOME: dir,
                    DOCKER_HOST: `unix://${socket}`,
                },
            });
            child.stdout.on("data", (data) => text += data);
            child.stderr.on("data", (data) => text += data);
            child.on("error", reject);
            child.on("close", () => resolve(text));
        });

        if (/ParseAddr/.test(output)) {
            console.log("NOT COMPATIBLE: docker compose does not read an IPv6 gateway with its prefix");
            console.log(output.trim());
            return 1;
        }
        if (networkSent && output.includes(STOP)) {
            console.log("COMPATIBLE: docker compose read the network");
            return 0;
        }
        console.log("UNKNOWN: docker compose stopped before the end of the test");
        console.log(output.trim());
        console.log("Requests:\n" + requests.join("\n"));
        return 2;
    } finally {
        server.close();
        server.closeAllConnections();
        fs.rmSync(dir, {
            recursive: true,
            force: true,
        });
    }
}

main().then((code) => {
    process.exitCode = code;
}, (e) => {
    console.error(e);
    process.exitCode = 2;
});
