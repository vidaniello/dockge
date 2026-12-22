import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { interpolate, interpolateConfig, readVariables } from "../common/compose-interpolation";
import { splitImage } from "../common/util-common";

const SET = { A: "1",
    B: "b" };
const EMPTY = { A: "",
    B: "b" };
const UNSET = { B: "b" };

describe("interpolate", () => {
    // Text, then the result with A set, empty and not set (checked against docker compose config)
    const cases : [string, string, string, string][] = [
        [ "$A", "1", "", "" ],
        [ "${A}", "1", "", "" ],
        [ "${A:-def}", "1", "def", "def" ],
        [ "${A-def}", "1", "", "def" ],
        [ "${A:+alt}", "alt", "", "" ],
        [ "${A+alt}", "alt", "alt", "" ],
        [ "${A:?msg}", "1", "", "" ],
        [ "${A?msg}", "1", "", "" ],
        [ "${A:-${B}}", "1", "b", "b" ],
        [ "${A:-${C:-c}}x", "1x", "cx", "cx" ],
        [ "x$A-y", "x1-y", "x-y", "x-y" ],
        [ "$$A $${A}", "$A ${A}", "$A ${A}", "$A ${A}" ],
        [ "${A:-http://x:80/?a=b}", "1", "http://x:80/?a=b", "http://x:80/?a=b" ],
    ];
    for (const [ text, set, empty, unset ] of cases) {
        it(text, () => {
            assert.equal(interpolate(text, SET), set);
            assert.equal(interpolate(text, EMPTY), empty);
            assert.equal(interpolate(text, UNSET), unset);
        });
    }

    it("does not read the properties of Object", () => {
        assert.equal(interpolate("${constructor:-x}", {}), "x");
    });
});

describe("interpolateConfig", () => {
    it("replaces the values of nested lists and objects, and reports the problems", () => {
        const { config, problems } = interpolateConfig({
            services: {
                web: {
                    image: "${IMAGE:?set IMAGE}:${TAG:-latest}",
                    ports: [{ target: 80,
                        published: "${PORT}" }],
                    volumes: [ "${NONE}:/data" ],
                    command: "echo ${1}",
                },
            },
        }, { PORT: "8080" });
        assert.deepEqual(config.services.web, {
            image: ":latest",
            ports: [{ target: 80,
                published: "8080" }],
            volumes: [ ":/data" ],
            command: "echo ${1}",
        });
        assert.deepEqual(problems.map(({ type, name, message }) => [ type, name, message ]), [
            [ "required", "IMAGE", "set IMAGE" ],
            [ "unset", "NONE", "" ],
            [ "invalid", "", "${1}" ],
        ]);
        assert.deepEqual(problems[0].path, [ "services", "web", "image" ]);
    });
});

describe("readVariables", () => {
    it("the .env of the stack overrides the global one and can use its variables", () => {
        assert.deepEqual(readVariables("ROOT=/mnt/pool\nTAG=1", "TAG=2\nDATA=${ROOT}/app\nRAW='${ROOT}'\nPASS=\"a\\$b\""), {
            ROOT: "/mnt/pool",
            TAG: "2",
            DATA: "/mnt/pool/app",
            RAW: "${ROOT}",
            PASS: "a$b",
        });
    });
});

describe("splitImage", () => {
    it("finds the tag after the last slash", () => {
        assert.deepEqual(splitImage("nginx"), { name: "nginx",
            tag: "" });
        assert.deepEqual(splitImage("registry.local:5000/team/app"), { name: "registry.local:5000/team/app",
            tag: "" });
        assert.deepEqual(splitImage("registry.local:5000/team/app:1.2@sha256:abc"), { name: "registry.local:5000/team/app",
            tag: "1.2" });
    });
});
