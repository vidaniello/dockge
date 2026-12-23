import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bindSourcesFromYAML } from "./storage";

describe("bindSourcesFromYAML", () => {
    it("named volumes count only when they are a bind on a host folder", () => {
        const sources = bindSourcesFromYAML(`
services:
  app:
    volumes:
      - ./config:/config
      - data:/data
      - media:/media:ro
      - type: volume
        source: media
        target: /media2
volumes:
  data:
  media:
    driver_opts:
      type: none
      o: bind
      device: /mnt/tank/media
`);
        assert.deepEqual(sources, [
            { service: "app",
                source: "./config" },
            { service: "app",
                source: "/mnt/tank/media",
                volumeName: "media" },
            { service: "app",
                source: "/mnt/tank/media",
                volumeName: "media" },
        ]);
    });
});
