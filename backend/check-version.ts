import { log } from "./log";
import { Settings } from "./settings";
import { BuildInfo, buildInfo } from "./build-info";

// How much time in ms to wait between update checks
const UPDATE_CHECKER_INTERVAL_MS = 1000 * 60 * 60 * 12;

export interface NewBuild {
    number : number;
    commit : string;
}

/**
 * The last image published by the workflow of the repository, if it is newer than the running one.
 * The version number cannot be compared: this fork publishes an image for every change, with the same version.
 * @param current Running build
 * @returns null if the running build is the last one
 */
export async function findNewBuild(current : BuildInfo, fetcher : typeof fetch = fetch) : Promise<NewBuild | null> {
    const url = `https://api.github.com/repos/${current.repository}/actions/workflows/docker-image.yml/runs?branch=master&status=success&per_page=1`;
    const res = await fetcher(url, {
        headers: { Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(30 * 1000),
    });
    if (!res.ok) {
        throw new Error(`GitHub answered HTTP ${res.status}`);
    }
    const run = (await res.json() as { workflow_runs? : { run_number? : unknown, head_sha? : unknown }[] }).workflow_runs?.[0];
    if (typeof run?.run_number !== "number" || typeof run.head_sha !== "string" || !/^[0-9a-f]{40}$/.test(run.head_sha)) {
        throw new Error("Unexpected answer from GitHub");
    }
    // Same commit: the image was only built again
    if (run.run_number <= current.number || run.head_sha === current.commit) {
        return null;
    }
    return {
        number: run.run_number,
        commit: run.head_sha,
    };
}

class CheckVersion {
    newBuild : NewBuild | null = null;
    interval? : NodeJS.Timeout;

    async startInterval() {
        const check = async () => {
            // Not an image of the workflow: nothing to compare with
            if (!buildInfo) {
                return;
            }
            if (await Settings.get("checkUpdate") === false) {
                this.newBuild = null;
                return;
            }

            log.debug("update-checker", "Retrieving the latest build");

            try {
                this.newBuild = await findNewBuild(buildInfo);
            } catch (e) {
                log.info("update-checker", "Failed to check for new versions: " + (e instanceof Error ? e.message : e));
            }
        };

        await check();
        this.interval = setInterval(check, UPDATE_CHECKER_INTERVAL_MS);
    }
}

const checkVersion = new CheckVersion();
export default checkVersion;
