import { DockgeServer } from "./dockge-server";
import { dockerApiGet } from "./docker-api";
import { log } from "./log";
import { Stack } from "./stack";
import { getStorageStatus } from "./zfs/storage";
import { getProvider } from "./zfs/provider";
import { getZfsSettings } from "./zfs/settings";

/**
 * Summary of the Docker resources of this host for the home page, read from the Docker API.
 * It covers the whole host, not only the stacks managed by Dockge.
 */

const PROJECT_LABEL = "com.docker.compose.project";
/** Created by Docker itself */
const PREDEFINED_NETWORKS = [ "bridge", "host", "none", "ingress", "docker_gwbridge" ];

/** An element of the lists. stack: compose project it belongs to (the stack name, when it is a stack of Dockge) */
export interface SummaryItem {
    name : string;
    stack : string | null;
    /** e.g. "Exited (0) 2 hours ago" */
    detail? : string;
    size? : number | null;
}

export interface HostSummary {
    containers : { total : number, running : number, stopped : SummaryItem[], unhealthy : SummaryItem[] };
    volumes : { total : number, unused : SummaryItem[] };
    networks : { total : number, unused : SummaryItem[] };
    images : { total : number, unused : SummaryItem[] };
}

/** The slow part: Docker reads the files of every volume, TrueNAS lists the snapshots */
export interface HostSummaryDetails {
    /** Bytes, null when not known */
    imagesSize : number | null;
    volumesSize : number | null;
    /** Sizes of the volumes by name */
    volumeSizes : Record<string, number>;
    /**
     * null when the stacks folder is not on ZFS. used: with the child datasets and the snapshots. There is no total: the
     * one of statfs() does not count the other datasets of the pool.
     */
    zfs : { dataset : string | null, available : number | null, used : number | null, datasets : number | null, snapshots : number | null } | null;
}

type Labels = Record<string, string> | null;

export interface SummaryInput {
    containers : {
        Names : string[],
        ImageID : string,
        State : string,
        Status : string,
        Labels : Labels,
        Mounts : { Type : string, Name? : string }[] | null,
        NetworkSettings? : { Networks? : Record<string, unknown> | null } | null,
    }[];
    volumes : { Name : string, Labels : Labels }[];
    networks : { Name : string, Labels : Labels }[];
    images : { Id : string, RepoTags : string[] | null, RepoDigests : string[] | null, Size : number }[];
    /** Compose project => stack name, for the stacks whose project has another name */
    stackNames : Map<string, string>;
}

export function buildHostSummary({ containers, volumes, networks, images, stackNames } : SummaryInput) : HostSummary {
    const stackOf = (labels : Labels) => {
        const project = labels?.[PROJECT_LABEL];
        return project ? stackNames.get(project) ?? project : null;
    };
    const sorted = (items : SummaryItem[]) => items.sort((a, b) => a.name.localeCompare(b.name));
    const containerItem = (container : SummaryInput["containers"][number]) : SummaryItem => ({
        name: container.Names[0]?.replace(/^\//, "") ?? "?",
        stack: stackOf(container.Labels),
        detail: container.Status,
    });

    const usedVolumes = new Set<string>();
    const usedNetworks = new Set<string>();
    const usedImages = new Set<string>();
    for (const container of containers) {
        usedImages.add(container.ImageID);
        for (const mount of container.Mounts ?? []) {
            if (mount.Type === "volume" && mount.Name) {
                usedVolumes.add(mount.Name);
            }
        }
        for (const name of Object.keys(container.NetworkSettings?.Networks ?? {})) {
            usedNetworks.add(name);
        }
    }

    const running = containers.filter((container) => container.State === "running");
    // Restarting in a loop is a problem too
    const unhealthy = containers.filter((container) => container.State === "restarting" || (container.State === "running" && container.Status.includes("(unhealthy)")));
    const stopped = containers.filter((container) => container.State !== "running" && container.State !== "restarting");
    const ownNetworks = networks.filter((network) => !PREDEFINED_NETWORKS.includes(network.Name));

    return {
        containers: {
            total: containers.length,
            running: running.length,
            stopped: sorted(stopped.map(containerItem)),
            unhealthy: sorted(unhealthy.map(containerItem)),
        },
        volumes: {
            total: volumes.length,
            unused: sorted(volumes.filter((volume) => !usedVolumes.has(volume.Name)).map((volume) => ({
                name: volume.Name,
                stack: stackOf(volume.Labels),
            }))),
        },
        networks: {
            total: ownNetworks.length,
            unused: sorted(ownNetworks.filter((network) => !usedNetworks.has(network.Name)).map((network) => ({
                name: network.Name,
                stack: stackOf(network.Labels),
            }))),
        },
        images: {
            total: images.length,
            unused: sorted(images.filter((image) => !usedImages.has(image.Id)).map((image) => ({
                name: imageName(image),
                stack: null,
                size: image.Size,
            }))),
        },
    };
}

/** Tag, or repository and short id when the tag has moved to a newer image */
function imageName(image : SummaryInput["images"][number]) : string {
    const tag = image.RepoTags?.find((item) => item !== "<none>:<none>");
    if (tag) {
        return tag;
    }
    const id = image.Id.replace(/^sha256:/, "").slice(0, 12);
    const repository = image.RepoDigests?.[0]?.split("@")[0];
    return repository && repository !== "<none>" ? `${repository} (${id})` : id;
}

export async function getHostSummary(server : DockgeServer) : Promise<HostSummary> {
    const [ containers, volumes, networks, images, stacks ] = await Promise.all([
        dockerApiGet<SummaryInput["containers"]>("/containers/json?all=1"),
        dockerApiGet<{ Volumes : SummaryInput["volumes"] | null }>("/volumes"),
        dockerApiGet<SummaryInput["networks"]>("/networks"),
        dockerApiGet<SummaryInput["images"]>("/images/json"),
        Stack.getStackList(server, true),
    ]);
    const stackNames = new Map<string, string>();
    for (const stack of stacks.values()) {
        if (stack.isManagedByDockge) {
            stackNames.set(stack.projectName, stack.name);
        }
    }
    return buildHostSummary({
        containers,
        volumes: volumes.Volumes ?? [],
        networks,
        images,
        stackNames,
    });
}

const DETAILS_CACHE_MS = 5 * 60 * 1000;
let details : { time : number, promise : Promise<HostSummaryDetails> } | null = null;

/**
 * Sizes and ZFS counts. Slow, so the answer is kept for some minutes and shared by the open pages.
 * @param server Server
 * @param refresh Do not use the kept answer (a request still running is always shared)
 */
export function getHostSummaryDetails(server : DockgeServer, refresh = false) : Promise<HostSummaryDetails> {
    // time 0: still running
    if (details && (details.time === 0 || (!refresh && Date.now() - details.time < DETAILS_CACHE_MS))) {
        return details.promise;
    }
    const current = {
        time: 0,
        promise: readDetails(server),
    };
    current.promise.then(() => {
        current.time = Date.now();
    }, () => {
        details = null;
    });
    details = current;
    return current.promise;
}

async function readDetails(server : DockgeServer) : Promise<HostSummaryDetails> {
    const failed = (what : string) => (e : unknown) => {
        log.warn("summary", `Cannot read ${what}: ${e instanceof Error ? e.message : e}`);
        return null;
    };
    const [ usage, zfs ] = await Promise.all([
        dockerApiGet<{ LayersSize? : number, Volumes? : { Name : string, UsageData? : { Size : number } | null }[] | null }>("/system/df?type=image&type=volume", {
            timeoutMs: 60 * 1000,
        }).catch(failed("the disk usage of Docker")),
        readZfs(server).catch(failed("the datasets")),
    ]);

    const volumeSizes : Record<string, number> = {};
    for (const volume of usage?.Volumes ?? []) {
        // -1: not known
        if (volume.UsageData && volume.UsageData.Size >= 0) {
            volumeSizes[volume.Name] = volume.UsageData.Size;
        }
    }
    return {
        imagesSize: usage?.LayersSize ?? null,
        volumesSize: usage ? Object.values(volumeSizes).reduce((sum, size) => sum + size, 0) : null,
        volumeSizes,
        zfs,
    };
}

async function readZfs(server : DockgeServer) : Promise<HostSummaryDetails["zfs"]> {
    const status = await getStorageStatus(server);
    if (!status.zfs) {
        return null;
    }
    const result : NonNullable<HostSummaryDetails["zfs"]> = {
        dataset: status.dataset,
        available: status.space?.available ?? null,
        used: null,
        datasets: null,
        snapshots: null,
    };
    // Only when the stacks folder is a dataset of its own: otherwise the others are not of the stacks
    const provider = status.canCreate && status.stacksIsDatasetRoot ? getProvider(await getZfsSettings()) : null;
    if (provider && status.dataset) {
        try {
            const datasets = await provider.getDatasets(status.dataset, true);
            const names = datasets.map((dataset) => dataset.name);
            const used = datasets.find((dataset) => dataset.name === status.dataset)?.rawProperties.used;
            result.used = used && Number.isFinite(Number(used)) ? Number(used) : null;
            result.datasets = names.filter((name) => name !== status.dataset).length;
            result.snapshots = (await provider.listSnapshots(names)).length;
        } catch (e) {
            log.warn("summary", `Cannot read the datasets of the stacks: ${e instanceof Error ? e.message : e}`);
        }
    }
    return result;
}
