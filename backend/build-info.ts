/**
 * Which build of the Docker image is running. The workflow docker-image.yml passes these values to docker/Dockerfile.
 */
export interface BuildInfo {
    /** Run number of the workflow: it grows with every build */
    number : number;
    /** Full commit hash */
    commit : string;
    /** ISO date */
    date : string;
    /** GitHub repository, "owner/name" */
    repository : string;
}

/**
 * @returns Build, null when the image was not built by the workflow (or Dockge runs from the sources)
 */
export function readBuildInfo(env : Record<string, string | undefined>) : BuildInfo | null {
    const number = Number(env.DOCKGE_BUILD_NUMBER);
    const commit = env.DOCKGE_BUILD_COMMIT ?? "";
    const repository = env.DOCKGE_BUILD_REPOSITORY ?? "";
    // The values end up in links and in the address of the update check
    if (!Number.isInteger(number) || number <= 0 || !/^[0-9a-f]{40}$/.test(commit) || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
        return null;
    }
    return {
        number,
        commit,
        date: env.DOCKGE_BUILD_DATE ?? "",
        repository,
    };
}

export const buildInfo = readBuildInfo(process.env);
