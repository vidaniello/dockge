<template>
    <div class="mb-4">
        <div class="d-flex align-items-center mb-2 gap-2">
            <h4 class="mb-0 flex-grow-1">{{ title }}</h4>
            <button v-if="online" class="btn btn-sm btn-normal" :disabled="loading" :title="$t('summaryRefresh')" :aria-label="$t('summaryRefresh')" @click="load(true)">
                <font-awesome-icon icon="arrows-rotate" :spin="loading" />
            </button>
        </div>

        <!-- Stacks managed by Dockge -->
        <div class="shadow-box big-padding text-center mb-3">
            <div class="row">
                <div v-for="group in stackGroups" :key="group.id" class="col-6 col-sm-3">
                    <button type="button" class="tile" :class="{ open: open === group.id }" :disabled="group.items.length === 0" :aria-expanded="open === group.id" @click="toggle(group.id)">
                        <span class="tile-label">{{ group.label }}</span>
                        <span class="num" :class="group.items.length > 0 ? group.color : ''">{{ group.items.length }}</span>
                    </button>
                </div>
            </div>
            <button v-if="unmanaged.length > 0" type="button" class="link small" :aria-expanded="open === 'unmanaged'" @click="toggle('unmanaged')">
                {{ $t("summaryUnmanaged", [ unmanaged.length ]) }}
            </button>
        </div>

        <!-- Other resources -->
        <div v-if="summary" class="resources mb-3">
            <div v-for="resource in resources" :key="resource.id" class="shadow-box resource" :class="{ wide: resource.id === 'zfs' }">
                <div class="resource-title">{{ resource.label }}</div>
                <div class="num">{{ resource.value }}</div>
                <div v-if="resource.detail" class="small muted">{{ resource.detail }}</div>
                <div v-for="link in resource.links" :key="link.id">
                    <button type="button" class="link small" :class="link.color" :aria-expanded="open === link.id" @click="toggle(link.id)">{{ link.text }}</button>
                </div>
            </div>
        </div>
        <div v-else-if="message" class="form-text">{{ message }}</div>

        <!-- List of the number clicked -->
        <div v-if="openList" ref="list" class="shadow-box big-padding">
            <div class="d-flex align-items-center mb-2">
                <strong class="flex-grow-1">{{ openList.title }}</strong>
                <button type="button" class="btn-close" :aria-label="$t('close')" @click="open = null"></button>
            </div>
            <div v-if="openList.hint" class="form-text mb-2">{{ openList.hint }}</div>
            <div class="items">
                <div v-for="item in openList.items" :key="item.name" class="item">
                    <router-link v-if="item.url" :to="item.url" class="item-name">{{ item.name }}</router-link>
                    <span v-else class="item-name">{{ item.name }}</span>
                    <span v-if="item.stack" class="small muted">
                        {{ $t("summaryStack") }}
                        <router-link v-if="item.stackUrl" :to="item.stackUrl">{{ item.stack }}</router-link>
                        <template v-else>{{ item.stack }}</template>
                    </span>
                    <span v-if="item.detail" class="small muted">{{ item.detail }}</span>
                    <span v-if="item.size !== undefined && item.size !== null" class="small muted ms-auto">{{ formatBytes(item.size) }}</span>
                </div>
            </div>
        </div>
    </div>
</template>

<script>
import { statusNameShort } from "../../../common/util-common";
import { formatBytes } from "../util-frontend";

// An older Dockge on the other side does not know the request and never answers
const ANSWER_TIMEOUT = 20 * 1000;

/**
 * Stacks, containers, volumes, networks, images and datasets of one Dockge instance. A click on a number opens its list.
 */
export default {
    props: {
        endpoint: {
            type: String,
            default: "",
        },
        title: {
            type: String,
            required: true,
        },
    },
    data() {
        return {
            summary: null,
            details: null,
            message: "",
            loading: false,
            open: null,
            answerTimer: null,
            reloadTimer: null,
        };
    },
    computed: {
        online() {
            return this.endpoint === "" || this.$root.agentStatusList[this.endpoint] === "online";
        },

        stacks() {
            return Object.values(this.$root.completeStackList)
                .filter((stack) => (stack.endpoint || "") === this.endpoint)
                .sort((a, b) => a.name.localeCompare(b.name));
        },

        managed() {
            return this.stacks.filter((stack) => stack.isManagedByDockge);
        },

        unmanaged() {
            return this.stacks.filter((stack) => !stack.isManagedByDockge);
        },

        /** Changes when a stack starts, stops, appears or disappears */
        stacksState() {
            return this.stacks.map((stack) => stack.name + ":" + stack.status).join();
        },

        stackGroups() {
            const withStatus = (status) => this.managed.filter((stack) => statusNameShort(stack.status) === status);
            return [
                {
                    id: "active",
                    label: this.$t("active"),
                    color: "active",
                    items: withStatus("active"),
                },
                {
                    id: "exited",
                    label: this.$t("exited"),
                    color: "exited",
                    items: withStatus("exited"),
                },
                {
                    id: "inactive",
                    label: this.$t("inactive"),
                    color: "",
                    items: withStatus("inactive"),
                },
                {
                    id: "updates",
                    label: this.$t("summaryUpdates"),
                    color: "updates",
                    items: this.managed.filter((stack) => stack.imageUpdates?.updates > 0),
                },
            ];
        },

        resources() {
            const { containers, volumes, networks, images } = this.summary;
            const link = (id, key, items, color = "") => items.length > 0 ? [{
                id,
                text: this.$t(key, [ items.length ]),
                color,
            }] : [];
            const size = (value) => value === null || value === undefined ? "" : formatBytes(value);
            const result = [
                {
                    id: "containers",
                    label: this.$t("summaryContainers"),
                    value: containers.total,
                    detail: this.$t("summaryRunning", [ containers.running ]),
                    links: [
                        ...link("unhealthy", "summaryUnhealthy", containers.unhealthy, "exited"),
                        ...link("stopped", "summaryStopped", containers.stopped),
                    ],
                },
                {
                    id: "volumes",
                    label: this.$t("summaryVolumes"),
                    value: volumes.total,
                    detail: size(this.details?.volumesSize),
                    links: link("volumes", "summaryUnused", volumes.unused),
                },
                {
                    id: "networks",
                    label: this.$t("summaryNetworks"),
                    value: networks.total,
                    links: link("networks", "summaryUnused", networks.unused),
                },
                {
                    id: "images",
                    label: this.$t("summaryImages"),
                    value: images.total,
                    detail: size(this.details?.imagesSize),
                    links: link("images", "summaryUnused", images.unused),
                },
            ];
            const zfs = this.details?.zfs;
            if (zfs) {
                result.push({
                    id: "zfs",
                    label: this.$t("summaryFreeSpace"),
                    value: size(zfs.available) || "—",
                    detail: [
                        size(zfs.used) ? this.$t("summaryUsed", [ size(zfs.used) ]) : "",
                        zfs.datasets !== null ? this.$t("summaryDatasets", [ zfs.datasets ]) : "",
                        zfs.snapshots !== null ? this.$t("summarySnapshots", [ zfs.snapshots ]) : "",
                    ].filter(Boolean).join(" · "),
                    links: [],
                });
            }
            return result;
        },

        /** The open list, null when nothing is open or it has become empty */
        openList() {
            const stackItems = (stacks) => stacks.map((stack) => ({
                name: stack.name,
                url: this.stackUrl(stack.name),
            }));
            const list = (title, items, hint = "") => items?.length > 0 ? {
                title,
                hint,
                items,
            } : null;
            const resourceItems = (items) => items?.map((item) => ({
                ...item,
                stackUrl: this.stackUrl(item.stack),
            }));

            const group = this.stackGroups.find(({ id }) => id === this.open);
            if (group) {
                return list(`${this.$t("summaryStacks")}: ${group.label}`, stackItems(group.items));
            }
            const resource = (key) => this.$t(key);
            switch (this.open) {
                case "unmanaged":
                    return list(this.$t("unmanagedStacks"), stackItems(this.unmanaged));
                case "unhealthy":
                    return list(resource("summaryUnhealthyTitle"), resourceItems(this.summary?.containers.unhealthy));
                case "stopped":
                    return list(resource("summaryStoppedTitle"), resourceItems(this.summary?.containers.stopped), this.$t("summaryStoppedHint"));
                case "volumes":
                    return list(resource("summaryVolumesTitle"), resourceItems(this.summary?.volumes.unused.map((volume) => ({
                        ...volume,
                        size: this.details?.volumeSizes[volume.name],
                    }))), this.$t("summaryVolumesHint"));
                case "networks":
                    return list(resource("summaryNetworksTitle"), resourceItems(this.summary?.networks.unused));
                case "images":
                    return list(resource("summaryImagesTitle"), resourceItems(this.summary?.images.unused), this.$t("summaryImagesHint"));
                default:
                    return null;
            }
        },
    },
    watch: {
        online() {
            this.load();
        },

        stacksState() {
            // Several stacks can change together
            clearTimeout(this.reloadTimer);
            this.reloadTimer = setTimeout(() => this.load(), 1000);
        },
    },
    mounted() {
        this.load();
    },
    beforeUnmount() {
        clearTimeout(this.answerTimer);
        clearTimeout(this.reloadTimer);
    },
    methods: {
        formatBytes,

        toggle(id) {
            this.open = this.open === id ? null : id;
            this.$nextTick(() => this.$refs.list?.scrollIntoView({
                behavior: "smooth",
                block: "nearest",
            }));
        },

        /**
         * @param {string|null} name Compose project or stack
         * @returns {string|null} Page of the stack, null if Dockge does not list it
         */
        stackUrl(name) {
            if (!name || !this.stacks.some((stack) => stack.name === name)) {
                return null;
            }
            return this.endpoint ? `/compose/${name}/${this.endpoint}` : `/compose/${name}`;
        },

        /**
         * @param {boolean} refresh Read the sizes again too
         * @returns {void}
         */
        load(refresh = false) {
            clearTimeout(this.answerTimer);
            if (!this.online) {
                this.summary = null;
                this.loading = false;
                this.message = this.$t("agentOffline");
                return;
            }
            this.loading = true;
            this.message = this.summary ? "" : this.$t("summaryLoading");
            this.answerTimer = setTimeout(() => {
                this.loading = false;
                this.message = this.$t("summaryUnavailable");
            }, ANSWER_TIMEOUT);

            this.$root.emitAgent(this.endpoint, "getHostSummary", (res) => {
                clearTimeout(this.answerTimer);
                this.loading = false;
                if (!res.ok) {
                    this.summary = null;
                    this.message = this.$t("summaryUnavailable") + (res.msg ? ` (${res.msg})` : "");
                    return;
                }
                this.message = "";
                this.summary = res.summary;
                this.$root.emitAgent(this.endpoint, "getHostSummaryDetails", refresh, (detailsRes) => {
                    if (detailsRes.ok) {
                        this.details = detailsRes.details;
                    }
                });
            });
        },
    },
};
</script>

<style lang="scss" scoped>
@import "../styles/vars";

.tile {
    width: 100%;
    padding: 8px 4px;
    border: 0;
    border-radius: 10px;
    background: none;
    color: inherit;

    &:not(:disabled):hover,
    &.open {
        background-color: rgba(128, 128, 128, 0.12);
    }

    &:disabled {
        color: inherit;
    }
}

.tile-label {
    display: block;
    font-size: 18px;
}

.num {
    display: block;
    font-size: 30px;
    font-weight: bold;
    line-height: 1.3;
}

.active {
    color: $primary;
}

.exited {
    color: $danger;
}

.updates {
    color: $warning;
}

.resources {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
    gap: 12px;
}

.resource {
    padding: 14px 16px;

    &.wide {
        grid-column: 1 / -1;
    }

    .num {
        font-size: 24px;
    }
}

.link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--muted-text);
    text-decoration: underline;

    &.exited {
        color: $danger;
    }
}

.muted {
    color: var(--muted-text);
}

.items {
    max-height: 320px;
    overflow-y: auto;
}

.item {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: 12px;
    padding: 5px 0;
}

.item-name {
    word-break: break-all;
}
</style>
