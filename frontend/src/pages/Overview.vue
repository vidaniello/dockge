<template>
    <transition name="slide-fade" appear>
        <div class="container-fluid px-4 pb-4">
            <div class="d-flex align-items-center gap-2 mb-3">
                <h1 class="mb-0 flex-grow-1">{{ $t("overview") }}</h1>
                <button class="btn btn-sm btn-normal" :disabled="loading" :title="$t('summaryRefresh')" :aria-label="$t('summaryRefresh')" @click="load">
                    <font-awesome-icon icon="arrows-rotate" :spin="loading" />
                </button>
            </div>

            <!-- Networks and volumes belong to one host -->
            <div v-if="endpoints.length > 1" class="d-flex flex-wrap gap-2 mb-3">
                <router-link v-for="item in endpoints" :key="item.endpoint" :to="item.endpoint ? `/overview/${item.endpoint}` : '/overview'" class="btn btn-sm" :class="item.endpoint === endpoint ? 'btn-primary' : 'btn-normal'">{{ item.title }}</router-link>
            </div>

            <div v-if="message" class="alert rounded-3" :class="failed ? 'alert-danger' : 'alert-secondary'">{{ message }}</div>

            <template v-if="overview">
                <!-- Views -->
                <div class="d-flex flex-wrap gap-2 mb-3" role="tablist">
                    <button v-for="item in views" :key="item.id" type="button" role="tab" class="btn btn-sm" :class="view === item.id ? 'btn-primary' : 'btn-normal'" :aria-selected="view === item.id" @click="view = item.id">
                        {{ item.label }}
                        <span v-if="item.count" class="badge bg-danger ms-1">{{ item.count }}</span>
                    </button>
                </div>

                <!-- Filters -->
                <div class="d-flex flex-wrap align-items-center gap-3 mb-3">
                    <select v-if="folders.length > 0" v-model="folder" class="form-select filter" :aria-label="$t('overviewAllFolders')" @change="stackName = ''">
                        <option value="">{{ $t("overviewAllFolders") }}</option>
                        <option v-for="item in folders" :key="item" :value="item">{{ item }}</option>
                    </select>
                    <select v-model="stackName" class="form-select filter" :aria-label="$t('overviewAllStacks')">
                        <option value="">{{ $t("overviewAllStacks") }}</option>
                        <option v-for="item in selectableStacks" :key="item.name" :value="item.name">{{ item.name }}</option>
                    </select>
                    <div v-if="view !== 'ports'" class="form-check">
                        <input id="shared-only" v-model="sharedOnly" class="form-check-input" type="checkbox">
                        <label class="form-check-label" for="shared-only">{{ $t("overviewSharedOnly") }}</label>
                    </div>
                    <div v-if="hasUnmanaged" class="form-check">
                        <input id="show-unmanaged" v-model="showUnmanaged" class="form-check-input" type="checkbox" @change="stackName = ''">
                        <label class="form-check-label" for="show-unmanaged">{{ $t("overviewShowUnmanaged") }}</label>
                    </div>
                </div>

                <!-- Map -->
                <div v-if="view === 'map'" class="shadow-box big-padding">
                    <div class="d-flex flex-wrap gap-3 small muted mb-3">
                        <span v-for="state in [ 'running', 'unhealthy', 'stopped', 'none' ]" :key="state" class="d-inline-flex align-items-center gap-1"><span class="dot" :class="state"></span>{{ $t("overviewState_" + state) }}</span>
                        <span>{{ $t("overviewMapHint") }}</span>
                    </div>
                    <div v-if="mapStacks.length === 0" class="muted">{{ $t("overviewNothing") }}</div>
                    <OverviewMap
                        v-else
                        :stacks="mapStacks" :networks="mapNetworks" :volumes="mapVolumes"
                        :stack-url="stackUrl" :volume-name="volumeName" :port-text="portText" :is-conflict="isConflict"
                    />
                </div>

                <!-- Networks / volumes: who uses each one -->
                <div v-else-if="view === 'networks' || view === 'volumes'" class="shadow-box big-padding">
                    <div v-if="resourceRows.length === 0" class="muted">{{ $t("overviewNothing") }}</div>
                    <div v-for="row in resourceRows" :key="row.id" class="row-item">
                        <div class="d-flex flex-wrap align-items-center gap-2">
                            <strong class="break">{{ view === "volumes" ? volumeName(row) : row.name }}</strong>
                            <span v-if="row.type || row.driver" class="badge bg-secondary">{{ row.type ? $t("volumeType_" + row.type) : row.driver }}</span>
                            <span v-if="row.stackCount > 1" class="badge bg-primary">{{ $t("overviewSharedBy", [ row.stackCount ]) }}</span>
                            <span v-if="!row.exists" class="badge bg-secondary">{{ $t("volumeNotCreated") }}</span>
                            <span v-if="row.stack && row.type !== 'tmpfs' && row.type !== 'anonymous'" class="small muted">{{ $t("overviewCreatedBy", [ row.stack ]) }}</span>
                        </div>
                        <div v-if="row.location && row.location !== row.name" class="small muted break">{{ row.location }}</div>
                        <div v-if="row.users.length === 0 && row.hiddenUsers === 0" class="small muted">{{ $t("overviewUnused") }}</div>
                        <div v-for="user in row.users" :key="user.key" class="small user">
                            <span class="dot" :class="user.state"></span>
                            <router-link v-if="user.stack" :to="stackUrl(user.stack)">{{ user.stack }}</router-link>
                            <span>{{ user.service }}</span>
                            <span v-for="mount in user.mounts" :key="mount.target" class="muted break">{{ mount.target }}<template v-if="mount.readOnly"> ({{ $t("volumeReadOnly") }})</template></span>
                        </div>
                        <div v-if="row.hiddenUsers > 0" class="small muted">{{ $t("overviewHiddenUsers", [ row.hiddenUsers ]) }}</div>
                    </div>
                </div>

                <!-- Ports -->
                <div v-else class="shadow-box big-padding">
                    <div v-if="conflicts.length > 0" class="alert alert-danger rounded-3">
                        <div class="mb-1">{{ $t("overviewConflictHint") }}</div>
                        <div v-for="conflict in conflicts" :key="conflict.published + conflict.protocol">
                            <strong>{{ conflict.published }}/{{ conflict.protocol }}</strong>:
                            {{ conflict.users.map((user) => (user.stack ? user.stack + " / " : "") + user.service).join(", ") }}
                        </div>
                    </div>
                    <div v-if="portRows.length === 0" class="muted">{{ $t("overviewNothing") }}</div>
                    <div v-for="row in portRows" :key="row.key" class="port-row">
                        <span class="port-text" :class="{ conflict: row.conflict }">{{ portText(row.port) }}</span>
                        <span class="user">
                            <span class="dot" :class="row.service.state"></span>
                            <router-link v-if="row.stack.name" :to="stackUrl(row.stack.name)">{{ row.stack.name }}</router-link>
                            <span>{{ row.service.name }}</span>
                        </span>
                    </div>
                </div>
            </template>
        </div>
    </transition>
</template>

<script>
import OverviewMap from "../components/OverviewMap.vue";

// An older Dockge on the other side does not know the request and never answers
const ANSWER_TIMEOUT = 60 * 1000;

/**
 * How stacks, networks, volumes and ports of a host are connected. Information only.
 */
export default {
    components: {
        OverviewMap,
    },
    data() {
        return {
            overview: null,
            loading: false,
            message: "",
            failed: false,
            // The map needs a wide screen
            view: window.innerWidth < 768 ? "networks" : "map",
            folder: "",
            stackName: "",
            sharedOnly: false,
            showUnmanaged: false,
            timer: null,
        };
    },
    computed: {
        endpoint() {
            return this.$route.params.endpoint || "";
        },

        endpoints() {
            return [ "", ...Object.keys(this.$root.agentList).filter((item) => item !== "") ].map((endpoint) => ({
                endpoint,
                title: this.$root.endpointDisplayFunction(endpoint) || this.$t("currentEndpoint"),
            }));
        },

        views() {
            return [
                {
                    id: "map",
                    label: this.$t("overviewSchema"),
                },
                {
                    id: "networks",
                    label: this.$t("overviewNetworks"),
                },
                {
                    id: "volumes",
                    label: this.$t("overviewVolumes"),
                },
                {
                    id: "ports",
                    label: this.$t("overviewPorts"),
                    count: this.overview.portConflicts.length,
                },
            ];
        },

        hasUnmanaged() {
            return this.overview.stacks.some((stack) => !stack.managed);
        },

        /** Folders of the sidebar, with their parents */
        folders() {
            const result = new Set();
            for (const { folder } of this.overview.stacks) {
                const parts = folder ? folder.split("/") : [];
                parts.forEach((part, index) => result.add(parts.slice(0, index + 1).join("/")));
            }
            return [ ...result ].sort();
        },

        selectableStacks() {
            return this.overview.stacks.filter((stack) => stack.name && (stack.managed || this.showUnmanaged) && this.inFolder(stack));
        },

        filtered() {
            return this.folder !== "" || this.stackName !== "";
        },

        /** Stacks chosen by the filters */
        shownStacks() {
            return this.overview.stacks.filter((stack) => (stack.managed || this.showUnmanaged) && this.inFolder(stack) && (!this.stackName || stack.name === this.stackName));
        },

        /** id of the network or volume => services that use it, in every stack */
        usersById() {
            const result = new Map();
            const add = (id, stack, service, mount) => {
                if (!result.has(id)) {
                    result.set(id, new Map());
                }
                const key = `${stack.name}/${service.name}`;
                const users = result.get(id);
                if (!users.has(key)) {
                    users.set(key, {
                        key,
                        stack: stack.name,
                        managed: stack.managed,
                        service: service.name,
                        state: service.state,
                        mounts: [],
                    });
                }
                if (mount) {
                    users.get(key).mounts.push(mount);
                }
            };
            for (const stack of this.overview.stacks) {
                for (const service of stack.services) {
                    service.networks.forEach((name) => add("network:" + name, stack, service));
                    service.mounts.forEach((mount) => add(mount.source, stack, service, mount));
                }
            }
            return result;
        },

        networks() {
            return this.withUsers(this.overview.networks.map((network) => ({
                ...network,
                id: "network:" + network.name,
            })));
        },

        volumes() {
            return this.withUsers(this.overview.volumes);
        },

        /** Networks and volumes used by the stacks chosen, for the map */
        visibleIds() {
            const result = new Set();
            for (const stack of this.shownStacks) {
                for (const service of stack.services) {
                    service.networks.forEach((name) => result.add("network:" + name));
                    service.mounts.forEach((mount) => result.add(mount.source));
                }
            }
            return result;
        },

        mapNetworks() {
            return this.networks.filter((network) => this.visibleIds.has(network.id) && (!this.sharedOnly || this.isShared(network)));
        },

        mapVolumes() {
            return this.volumes.filter((volume) => this.visibleIds.has(volume.id) && !volume.system && (!this.sharedOnly || this.isShared(volume)));
        },

        mapStacks() {
            if (!this.sharedOnly) {
                return this.shownStacks;
            }
            const shared = new Set([ ...this.mapNetworks, ...this.mapVolumes ].map((item) => item.id));
            return this.shownStacks.map((stack) => ({
                ...stack,
                services: stack.services.filter((service) => service.networks.some((name) => shared.has("network:" + name)) || service.mounts.some((mount) => shared.has(mount.source))),
            })).filter((stack) => stack.services.length > 0);
        },

        /** Rows of the networks or volumes list. The unused ones appear without filters. */
        resourceRows() {
            const all = this.view === "networks" ? this.networks : this.volumes;
            const rows = all.filter((item) => {
                if (this.sharedOnly && !this.isShared(item)) {
                    return false;
                }
                if (this.visibleIds.has(item.id)) {
                    return true;
                }
                // Used only by stacks that are not shown, or created by one of them
                if (item.users.length > 0 || item.hiddenUsers > 0 || item.predefined) {
                    return false;
                }
                const owner = this.overview.stacks.find((stack) => stack.name === item.stack);
                return owner ? this.shownStacks.includes(owner) : !this.filtered;
            });
            return rows.sort((a, b) => b.stackCount - a.stackCount || Number(b.users.length > 0) - Number(a.users.length > 0));
        },

        conflicts() {
            const names = new Set(this.shownStacks.map((stack) => stack.name));
            return this.overview.portConflicts.filter((conflict) => conflict.users.some((user) => names.has(user.stack)));
        },

        portRows() {
            return this.shownStacks.flatMap((stack) => stack.services.flatMap((service) => service.ports.map((port) => ({
                key: `${stack.name}/${service.name}/${port.ip}:${port.published}/${port.protocol}/${port.target}`,
                stack,
                service,
                port,
                conflict: this.isConflict(stack, service, port),
            })))).sort((a, b) => parseInt(a.port.published) - parseInt(b.port.published) || a.port.ip.localeCompare(b.port.ip));
        },
    },
    watch: {
        endpoint() {
            this.overview = null;
            this.folder = "";
            this.stackName = "";
            this.load();
        },
    },
    mounted() {
        this.load();
    },
    beforeUnmount() {
        clearTimeout(this.timer);
    },
    methods: {
        load() {
            const endpoint = this.endpoint;
            clearTimeout(this.timer);
            this.loading = true;
            this.failed = false;
            this.message = this.overview ? "" : this.$t("overviewLoading");
            this.timer = setTimeout(() => this.fail(this.$t("overviewUnavailable")), ANSWER_TIMEOUT);
            this.$root.emitAgent(endpoint, "getOverview", (res) => {
                if (endpoint !== this.endpoint) {
                    return;
                }
                if (!res.ok) {
                    this.fail(this.$t("overviewUnavailable") + (res.msg ? ` (${res.msg})` : ""));
                    return;
                }
                clearTimeout(this.timer);
                this.loading = false;
                this.message = "";
                this.failed = false;
                this.overview = res.overview;
            });
        },

        fail(message) {
            clearTimeout(this.timer);
            this.loading = false;
            this.failed = true;
            this.message = message;
        },

        inFolder(stack) {
            return !this.folder || stack.folder === this.folder || stack.folder.startsWith(this.folder + "/");
        },

        withUsers(items) {
            return items.map((item) => {
                const all = [ ...(this.usersById.get(item.id)?.values() ?? []) ];
                const users = all.filter((user) => user.managed || this.showUnmanaged);
                return {
                    ...item,
                    users,
                    hiddenUsers: all.length - users.length,
                    stackCount: item.predefined || item.system ? 0 : new Set(users.map((user) => user.stack || user.key)).size,
                };
            });
        },

        isShared(item) {
            return item.stackCount > 1;
        },

        stackUrl(name) {
            return this.endpoint ? `/compose/${name}/${this.endpoint}` : `/compose/${name}`;
        },

        /**
         * @param {object} volume Volume
         * @returns {string} Short name: "stack: ./path" for the folders of a stack, short id for the anonymous ones
         */
        volumeName(volume) {
            if (volume.type === "anonymous" && /^[0-9a-f]{64}$/.test(volume.name)) {
                return volume.name.slice(0, 12) + "…";
            }
            const stacksDir = this.overview.stacksDir;
            if (volume.type === "bind" && stacksDir && volume.name.startsWith(stacksDir + "/")) {
                const [ stack, ...rest ] = volume.name.slice(stacksDir.length + 1).split("/");
                return `${stack}: ./${rest.join("/")}`;
            }
            return volume.name;
        },

        portText({ ip, published, target, protocol }) {
            const address = ip.includes(":") ? `[${ip}]` : ip;
            return `${address ? address + ":" : ""}${published}→${target}${protocol === "tcp" ? "" : "/" + protocol}`;
        },

        isConflict(stack, service, port) {
            return this.overview.portConflicts.some((conflict) => conflict.published === port.published && conflict.protocol === port.protocol &&
                conflict.users.some((user) => user.stack === stack.name && user.service === service.name && user.ip === port.ip));
        },
    },
};
</script>

<style lang="scss" scoped>
@import "../styles/vars";

.filter {
    width: auto;
    max-width: 100%;
}

.muted {
    color: var(--muted-text);
}

.break {
    word-break: break-all;
}

.row-item {
    padding: 10px 0;

    & + & {
        border-top: 1px solid rgba(128, 128, 128, 0.25);
    }
}

.user {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
}

.port-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 16px;
    padding: 5px 0;
}

.port-text {
    min-width: 230px;
    font-family: 'JetBrains Mono', monospace;
    font-size: 14px;

    &.conflict {
        color: $danger;
    }
}
</style>
