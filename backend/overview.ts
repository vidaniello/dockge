import crypto from "crypto";
import { DockgeServer } from "./dockge-server";
import { dockerApiGet } from "./docker-api";
import { Stack } from "./stack";
import { describeDriver, DockerVolume, StackVolumeType } from "./stack-volumes";

/**
 * How the stacks, networks and volumes of this host are connected (page "Map", get_overview in the API). Read only.
 *
 * The containers come from the Docker API. The compose file is read (docker compose config) only for the stacks managed
 * by Dockge that have no containers, or stopped ones: Docker does not report the ports of a stopped container.
 */

const PROJECT_LABEL = "com.docker.compose.project";
const SERVICE_LABEL = "com.docker.compose.service";
const ONE_OFF_LABEL = "com.docker.compose.oneoff";
const ANONYMOUS_LABEL = "com.docker.volume.anonymous";
const PREDEFINED_NETWORKS = [ "bridge", "host", "none" ];
/** Mounted by many containers only for the time zone: sharing them means nothing */
const SYSTEM_PATHS = [ "/etc/localtime", "/etc/timezone" ];

export type ServiceState = "running" | "unhealthy" | "stopped" | "none";

export interface OverviewPort {
    /** Empty: all the addresses of the host */
    ip : string;
    /** Port of the host, or range "8000-8010" */
    published : string;
    target : number;
    protocol : string;
}

export interface OverviewService {
    name : string;
    /** none: no container */
    state : ServiceState;
    /** From Docker, e.g. "Exited (0) 2 hours ago" */
    detail : string;
    networks : string[];
    /** It uses the network of this service (or container) */
    networkOf : string | null;
    /** source: id of a volume */
    mounts : { source : string, target : string, readOnly : boolean }[];
    ports : OverviewPort[];
}

export interface OverviewStack {
    /** Empty: containers that do not belong to a compose project */
    name : string;
    managed : boolean;
    folder : string;
    services : OverviewService[];
    /** The compose file could not be read: the data may be incomplete */
    error : string | null;
}

export interface OverviewNetwork {
    name : string;
    driver : string;
    /** Compose project that created it */
    stack : string | null;
    /** bridge, host, none */
    predefined : boolean;
    exists : boolean;
}

export interface OverviewVolume {
    /** "bind:/path" or "volume:name", unique */
    id : string;
    /** bind mounts are "bind", like the named volumes that are only a folder of the host */
    type : StackVolumeType;
    name : string;
    /** Folder on the host, or address on another server */
    location : string | null;
    /** Compose project that created it */
    stack : string | null;
    exists : boolean;
    /** e.g. /etc/localtime */
    system : boolean;
}

export interface PortConflict {
    published : string;
    protocol : string;
    users : { stack : string, service : string, ip : string }[];
}

export interface Overview {
    stacks : OverviewStack[];
    networks : OverviewNetwork[];
    volumes : OverviewVolume[];
    portConflicts : PortConflict[];
}

type Labels = Record<string, string> | null;

export interface OverviewContainer {
    Id : string;
    Names : string[];
    State : string;
    Status : string;
    Labels : Labels;
    Ports : { IP? : string, PrivatePort : number, PublicPort? : number, Type : string }[] | null;
    HostConfig? : { NetworkMode? : string } | null;
    NetworkSettings? : { Networks? : Record<string, unknown> | null } | null;
    Mounts : { Type : string, Name? : string, Source? : string, Destination : string, RW : boolean }[] | null;
}

export interface OverviewInput {
    containers : OverviewContainer[];
    networks : { Name : string, Driver : string, Labels : Labels }[];
    volumes : DockerVolume[];
    /** Stacks managed by Dockge. config: output of docker compose config, when it was read */
    managed : { name : string, project : string, folder : string, config? : Record<string, unknown> | null, error? : string }[];
}

type ComposeService = {
    networks? : Record<string, unknown> | null,
    network_mode? : unknown,
    volumes? : { type? : string, source? : string, target? : string, read_only? : boolean }[],
    tmpfs? : string | string[],
    ports? : { host_ip? : string, published? : string | number, target? : number, protocol? : string }[],
};

function normalizeIP(ip : string | undefined) : string {
    return !ip || ip === "0.0.0.0" || ip === "::" ? "" : ip;
}

function stateOf(container : OverviewContainer) : ServiceState {
    if (container.State === "restarting" || (container.State === "running" && container.Status.includes("(unhealthy)"))) {
        return "unhealthy";
    }
    return container.State === "running" ? "running" : "stopped";
}

export function buildOverview({ containers, networks, volumes, managed } : OverviewInput) : Overview {
    const networkMap = new Map<string, OverviewNetwork>();
    const volumeMap = new Map<string, OverviewVolume>();
    const stackMap = new Map<string, OverviewStack>();
    const byProject = new Map(managed.map((stack) => [ stack.project, stack ]));
    const stackName = (labels : Labels) => {
        const project = labels?.[PROJECT_LABEL];
        return project ? byProject.get(project)?.name ?? project : null;
    };

    for (const network of networks) {
        networkMap.set(network.Name, {
            name: network.Name,
            driver: network.Driver,
            stack: stackName(network.Labels),
            predefined: PREDEFINED_NETWORKS.includes(network.Name),
            exists: true,
        });
    }
    for (const volume of volumes) {
        const { type, location } = describeDriver(volume.Driver, volume.Options);
        volumeMap.set("volume:" + volume.Name, {
            id: "volume:" + volume.Name,
            type: volume.Labels?.[ANONYMOUS_LABEL] !== undefined ? "anonymous" : type,
            name: volume.Name,
            location: location ?? (type === "volume" ? volume.Mountpoint : null),
            stack: stackName(volume.Labels),
            exists: true,
            system: false,
        });
    }

    const bind = (source : string) => {
        const id = "bind:" + source;
        if (!volumeMap.has(id)) {
            volumeMap.set(id, {
                id,
                type: "bind",
                name: source,
                location: source,
                stack: null,
                exists: true,
                system: SYSTEM_PATHS.includes(source),
            });
        }
        return id;
    };
    /** Volumes that are not shared by definition: one for each service and path */
    const own = (type : StackVolumeType, stack : string, service : string, target : string) => {
        const id = `${type}:${stack}/${service}:${target}`;
        volumeMap.set(id, {
            id,
            type,
            name: target,
            location: null,
            stack,
            exists: type === "tmpfs",
            system: false,
        });
        return id;
    };
    const useNetwork = (name : string, driver : string, owner : string | null) => {
        if (!networkMap.has(name)) {
            networkMap.set(name, {
                name,
                driver,
                stack: owner,
                predefined: PREDEFINED_NETWORKS.includes(name),
                exists: false,
            });
        }
        return name;
    };

    for (const { name, folder, error } of managed) {
        stackMap.set(name, {
            name,
            managed: true,
            folder,
            services: [],
            error: error ?? null,
        });
    }

    // Containers
    const names = new Map(containers.map((container) => [ container.Id, container.Labels?.[SERVICE_LABEL] ?? container.Names[0]?.replace(/^\//, "") ?? "?" ]));
    for (const container of containers) {
        if (container.Labels?.[ONE_OFF_LABEL] === "True") {
            continue;
        }
        const stackKey = stackName(container.Labels) ?? "";
        let stack = stackMap.get(stackKey);
        if (!stack) {
            stack = {
                name: stackKey,
                managed: false,
                folder: "",
                services: [],
                error: null,
            };
            stackMap.set(stackKey, stack);
        }
        const serviceName = names.get(container.Id) as string;
        const state = stateOf(container);
        let service = stack.services.find((item) => item.name === serviceName);
        if (!service) {
            service = {
                name: serviceName,
                state,
                detail: container.Status,
                networks: [],
                networkOf: null,
                mounts: [],
                ports: [],
            };
            stack.services.push(service);
        } else if (state === "unhealthy" || (state === "running" && service.state === "stopped")) {
            // Several containers of the same service: a problem wins, then a running one
            service.state = state;
            service.detail = container.Status;
        }

        const mode = container.HostConfig?.NetworkMode ?? "";
        if (mode.startsWith("container:")) {
            const target = mode.slice("container:".length);
            service.networkOf = names.get(target) ?? target.slice(0, 12);
        }
        for (const network of Object.keys(container.NetworkSettings?.Networks ?? {})) {
            addUnique(service.networks, useNetwork(network, "", null));
        }
        for (const mount of container.Mounts ?? []) {
            let source : string;
            if (mount.Type === "volume" && mount.Name && volumeMap.has("volume:" + mount.Name)) {
                source = "volume:" + mount.Name;
            } else if (mount.Type === "bind" && mount.Source) {
                source = bind(mount.Source);
            } else {
                source = own(mount.Type === "tmpfs" ? "tmpfs" : "other", stackKey, serviceName, mount.Destination);
            }
            addMount(service, source, mount.Destination, !mount.RW);
        }
        for (const port of container.Ports ?? []) {
            if (port.PublicPort) {
                addPort(service, {
                    ip: normalizeIP(port.IP),
                    published: String(port.PublicPort),
                    target: port.PrivatePort,
                    protocol: port.Type,
                });
            }
        }
    }

    // Services without containers, and ports of the stopped ones
    for (const { name, project, config } of managed) {
        const stack = stackMap.get(name) as OverviewStack;
        const networkDefinitions = (config?.networks ?? {}) as Record<string, { name? : string, driver? : string, external? : unknown } | null>;
        const volumeDefinitions = (config?.volumes ?? {}) as Record<string, { name? : string, driver? : string, driver_opts? : unknown, external? : unknown } | null>;
        for (const [ serviceName, definition ] of Object.entries((config?.services ?? {}) as Record<string, ComposeService | null>)) {
            let service = stack.services.find((item) => item.name === serviceName);
            if (service && service.state !== "stopped") {
                continue;
            }
            const ports = (definition?.ports ?? []).filter((port) => port.published);
            const isNew = !service;
            if (!service) {
                service = {
                    name: serviceName,
                    state: "none",
                    detail: "",
                    networks: [],
                    networkOf: null,
                    mounts: [],
                    ports: [],
                };
                stack.services.push(service);
            }
            for (const port of ports) {
                addPort(service, {
                    ip: normalizeIP(port.host_ip),
                    published: String(port.published),
                    target: Number(port.target),
                    protocol: port.protocol ?? "tcp",
                });
            }
            if (!isNew) {
                continue;
            }

            const mode = typeof definition?.network_mode === "string" ? definition.network_mode : "";
            if (/^(service|container):/.test(mode)) {
                service.networkOf = mode.slice(mode.indexOf(":") + 1);
            } else if (mode) {
                addUnique(service.networks, useNetwork(mode, mode, null));
            }
            for (const key of Object.keys(definition?.networks ?? {})) {
                const network = networkDefinitions[key];
                addUnique(service.networks, useNetwork(network?.name ?? `${project}_${key}`, network?.driver ?? "", network?.external ? null : name));
            }
            for (const mount of definition?.volumes ?? []) {
                const target = mount.target ?? "";
                let source : string;
                if (mount.type === "bind" && mount.source) {
                    source = bind(mount.source);
                } else if (mount.type === "volume" && mount.source) {
                    const volume = volumeDefinitions[mount.source];
                    const volumeName = volume?.name ?? `${project}_${mount.source}`;
                    source = "volume:" + volumeName;
                    if (!volumeMap.has(source)) {
                        const { type, location } = describeDriver(volume?.driver ?? "local", volume?.driver_opts);
                        volumeMap.set(source, {
                            id: source,
                            type,
                            name: volumeName,
                            location,
                            stack: volume?.external ? null : name,
                            exists: false,
                            system: false,
                        });
                    }
                } else {
                    source = own(mount.type === "volume" ? "anonymous" : mount.type === "tmpfs" ? "tmpfs" : "other", name, serviceName, target);
                }
                addMount(service, source, target, mount.read_only === true);
            }
            const tmpfs = definition?.tmpfs;
            for (const item of Array.isArray(tmpfs) ? tmpfs : tmpfs ? [ tmpfs ] : []) {
                const target = item.split(":")[0];
                addMount(service, own("tmpfs", name, serviceName, target), target, false);
            }
        }
    }

    const stacks = [ ...stackMap.values() ].sort((a, b) => Number(b.managed) - Number(a.managed) || Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name));
    for (const stack of stacks) {
        stack.services.sort((a, b) => a.name.localeCompare(b.name));
    }
    return {
        stacks,
        networks: [ ...networkMap.values() ].sort((a, b) => a.name.localeCompare(b.name)),
        volumes: [ ...volumeMap.values() ].sort((a, b) => a.name.localeCompare(b.name)),
        portConflicts: findPortConflicts(stacks),
    };
}

function addUnique(list : string[], value : string) {
    if (!list.includes(value)) {
        list.push(value);
    }
}

function addMount(service : OverviewService, source : string, target : string, readOnly : boolean) {
    if (!service.mounts.some((mount) => mount.source === source && mount.target === target)) {
        service.mounts.push({
            source,
            target,
            readOnly,
        });
    }
}

/** Docker reports the same port twice, for IPv4 and IPv6 */
function addPort(service : OverviewService, port : OverviewPort) {
    if (!service.ports.some((other) => other.ip === port.ip && other.published === port.published && other.target === port.target && other.protocol === port.protocol)) {
        service.ports.push(port);
    }
}

/**
 * Ports of the host wanted by more than one service, on the same address. Only one of them can run at a time.
 */
export function findPortConflicts(stacks : OverviewStack[]) : PortConflict[] {
    const users = new Map<string, PortConflict["users"]>();
    for (const stack of stacks) {
        for (const service of stack.services) {
            for (const { published, protocol, ip } of service.ports) {
                // A range is given to the containers one by one ("8000-8010:80"): Docker picks a free one
                if (!/^\d+$/.test(published)) {
                    continue;
                }
                const key = `${published}/${protocol}`;
                users.set(key, [ ...(users.get(key) ?? []), {
                    stack: stack.name,
                    service: service.name,
                    ip,
                }]);
            }
        }
    }
    const result : PortConflict[] = [];
    for (const [ key, list ] of users) {
        const conflicting = list.filter((user) => list.some((other) => (other.stack !== user.stack || other.service !== user.service) &&
            (other.ip === user.ip || !other.ip || !user.ip)));
        if (conflicting.length > 0) {
            const [ published, protocol ] = key.split("/");
            result.push({
                published,
                protocol,
                users: conflicting,
            });
        }
    }
    return result.sort((a, b) => Number(a.published) - Number(b.published));
}

/**
 * For the API: only the stacks managed by Dockge, with the networks and volumes they use or own. The other users are
 * only counted.
 */
export function managedOverview(overview : Overview) {
    const stacks = overview.stacks.filter((stack) => stack.managed);
    const managed = new Set(stacks.map((stack) => stack.name));
    const usersOf = (uses : (service : OverviewService) => boolean) => {
        const usedBy : string[] = [];
        let otherUsers = 0;
        for (const stack of overview.stacks) {
            for (const service of stack.services.filter(uses)) {
                if (stack.managed) {
                    usedBy.push(`${stack.name}/${service.name}`);
                } else {
                    otherUsers++;
                }
            }
        }
        return {
            usedBy,
            otherUsers,
        };
    };
    const visible = <T extends { stack : string | null, usedBy : string[] }>(item : T) => item.usedBy.length > 0 || (item.stack !== null && managed.has(item.stack));
    const hideOwner = <T extends { stack : string | null }>(item : T) : T => ({
        ...item,
        stack: item.stack !== null && managed.has(item.stack) ? item.stack : null,
    });
    // The name of a container outside the managed stacks must not appear
    const serviceNames = new Set(stacks.flatMap((stack) => stack.services.map((service) => service.name)));

    return {
        stacks: stacks.map(({ name, folder, services, error }) => ({
            name,
            folder,
            error,
            services: services.map((service) => ({
                ...service,
                networkOf: service.networkOf !== null && !serviceNames.has(service.networkOf) ? "(other container)" : service.networkOf,
            })),
        })),
        networks: overview.networks.map((network) => ({
            ...network,
            ...usersOf((service) => service.networks.includes(network.name)),
        })).filter(visible).map(hideOwner),
        volumes: overview.volumes.map((volume) => ({
            ...volume,
            ...usersOf((service) => service.mounts.some((mount) => mount.source === volume.id)),
        })).filter(visible).map(hideOwner),
        portConflicts: overview.portConflicts.map((conflict) => {
            const users = conflict.users.filter((user) => managed.has(user.stack));
            return {
                ...conflict,
                users,
                otherUsers: conflict.users.length - users.length,
            };
        }).filter((conflict) => conflict.users.length > 0),
    };
}

/** docker compose config takes some tenths of a second: kept until the files change */
const configCache = new Map<string, { hash : string, config : Record<string, unknown> }>();
const PARALLEL_CONFIGS = 4;

async function readConfig(stack : Stack) : Promise<Record<string, unknown>> {
    const hash = crypto.createHash("sha256").update(JSON.stringify([ stack.composeYAML, stack.composeENV, stack.globalENV ])).digest("hex");
    const cached = configCache.get(stack.name);
    // Files outside the two known ones may change without being noticed
    const complete = !/^\s*(include|extends)\s*:/m.test(stack.composeYAML);
    if (cached?.hash === hash && complete) {
        return cached.config;
    }
    const { loadComposeConfig } = await import("./zfs/storage");
    const config = await loadComposeConfig(stack);
    configCache.set(stack.name, {
        hash,
        config,
    });
    return config;
}

async function readOverview(server : DockgeServer) : Promise<Overview> {
    const [ containers, networks, volumes, stackList ] = await Promise.all([
        dockerApiGet<OverviewContainer[]>("/containers/json?all=1"),
        dockerApiGet<OverviewInput["networks"]>("/networks"),
        dockerApiGet<{ Volumes : DockerVolume[] | null }>("/volumes"),
        Stack.getStackList(server, true),
    ]);
    const stacks = [ ...stackList.values() ].filter((stack) => stack.isManagedByDockge);
    const managed : OverviewInput["managed"] = stacks.map((stack) => ({
        name: stack.name,
        project: stack.projectName,
        folder: stack.folder,
    }));

    const queue = managed.map((item, index) => ({
        item,
        stack: stacks[index],
    })).filter(({ item }) => {
        const own = containers.filter((container) => container.Labels?.[PROJECT_LABEL] === item.project);
        return own.length === 0 || own.some((container) => stateOf(container) === "stopped");
    });
    await Promise.all(Array.from({ length: PARALLEL_CONFIGS }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
            try {
                next.item.config = await readConfig(next.stack);
            } catch (e) {
                const stderr = (e as { stderr? : unknown }).stderr?.toString().trim();
                next.item.error = stderr || (e instanceof Error ? e.message : String(e));
            }
        }
    }));

    return buildOverview({
        containers,
        networks,
        volumes: volumes.Volumes ?? [],
        managed,
    });
}

let running : Promise<Overview> | null = null;

/** Requests at the same time share the answer */
export function getOverview(server : DockgeServer) : Promise<Overview> {
    running ??= readOverview(server).finally(() => {
        running = null;
    });
    return running;
}
