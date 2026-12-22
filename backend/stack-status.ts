import { CREATED_STACK, EXITED, RUNNING, UNKNOWN } from "../common/util-common";

/**
 * Convert the status string from `docker compose ls` to the status number
 * Input Example: "exited(1), running(1)"
 * @param status
 * @param exitedOk All the exited containers of the stack ended with exit code 0 (e.g. init / migration containers):
 * they do not count as stopped, as long as something else is running
 */
export function statusConvert(status : string, exitedOk = false) : number {
    if (status.startsWith("created")) {
        return CREATED_STACK;
    } else if (status.includes("exited")) {
        // If one of the service is exited, we consider the stack is exited.
        // A stack stopped by the user has only exited containers, often with exit code 0: it stays exited.
        return exitedOk && status.includes("running") ? RUNNING : EXITED;
    } else if (status.startsWith("running")) {
        // If there is no exited services, there should be only running services
        return RUNNING;
    } else {
        return UNKNOWN;
    }
}

/** `docker ps` arguments whose output is read by parseFailedProjects() */
export const EXITED_CONTAINERS_ARGS = [
    "ps", "--all",
    // Same containers as `docker compose ls`
    "--filter", "label=com.docker.compose.project",
    "--filter", "label=com.docker.compose.config-hash",
    "--filter", "status=exited",
    "--format", "{{.Label \"com.docker.compose.project\"}}\t{{.Status}}",
];

/**
 * Compose projects with at least one container that ended with an error
 * @param output Lines like "myproject\tExited (1) 3 hours ago"
 */
export function parseFailedProjects(output : string) : Set<string> {
    const failed = new Set<string>();
    for (const line of output.split("\n")) {
        const [ project, status ] = line.trim().split("\t");
        // An unexpected status counts as an error
        if (project && !status?.startsWith("Exited (0)")) {
            failed.add(project);
        }
    }
    return failed;
}
