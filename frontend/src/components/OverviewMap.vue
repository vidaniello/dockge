<template>
    <div class="map-scroll">
        <div ref="map" class="map" :class="{ focused: !!activeId }" @click.self="pinned = null">
            <svg class="lines" :width="size.width" :height="size.height" aria-hidden="true">
                <path v-for="line in lines" :key="line.key" :d="line.d" :class="{ on: related?.edges.has(line.key) }" />
            </svg>

            <!-- Networks -->
            <div class="column">
                <h5>{{ $t("overviewNetworks") }}</h5>
                <button
                    v-for="network in networkNodes" :key="network.id" :ref="(el) => setNode(network.id, el)" type="button" class="node" :style="moveStyle(network.id)"
                    :class="nodeClass(network.id)" :aria-pressed="pinned === network.id" @mouseenter="hovered = network.id" @mouseleave="hovered = null" @click="pin(network.id)"
                >
                    <span class="node-name">{{ network.name }}</span>
                    <span v-if="network.stackCount > 1" class="badge bg-secondary" :title="$t('overviewSharedBy', [ network.stackCount ])">{{ network.stackCount }}</span>
                </button>
            </div>

            <!-- Stacks -->
            <div class="column stacks">
                <h5>{{ $t("overviewStacks") }}</h5>
                <div v-for="stack in stacks" :key="stack.name" class="stack" :class="{ unmanaged: !stack.managed }">
                    <div class="stack-head">
                        <button type="button" class="stack-name" :class="nodeClass('stack:' + stack.name)" :aria-pressed="pinned === 'stack:' + stack.name" @mouseenter="hovered = 'stack:' + stack.name" @mouseleave="hovered = null" @click="pin('stack:' + stack.name)">
                            {{ stack.name || $t("overviewNoStack") }}
                        </button>
                        <span v-if="!stack.managed && stack.name" class="small muted">{{ $t("overviewUnmanaged") }}</span>
                        <router-link v-if="stack.name" :to="stackUrl(stack.name)" class="open" :title="$t('overviewOpenStack', [ stack.name ])" :aria-label="$t('overviewOpenStack', [ stack.name ])">
                            <font-awesome-icon icon="external-link-square-alt" />
                        </router-link>
                    </div>
                    <div v-if="stack.error" class="small error">{{ $t("overviewStackError") }}</div>
                    <button
                        v-for="service in stack.services" :key="service.name" :ref="(el) => setNode(serviceId(stack, service), el)" type="button" class="node service"
                        :class="nodeClass(serviceId(stack, service))" :title="service.detail" :aria-pressed="pinned === serviceId(stack, service)"
                        @mouseenter="hovered = serviceId(stack, service)" @mouseleave="hovered = null" @click="pin(serviceId(stack, service))"
                    >
                        <span class="dot" :class="service.state"></span>
                        <span class="node-name">{{ service.name }}</span>
                        <span class="visually-hidden">{{ $t("overviewState_" + service.state) }}</span>
                        <span v-if="service.networkOf" class="small muted">{{ $t("overviewNetworkOf", [ service.networkOf ]) }}</span>
                        <span v-for="port in service.ports" :key="port.ip + port.published + port.protocol" class="port" :class="{ conflict: isConflict(stack, service, port) }">{{ portText(port) }}</span>
                    </button>
                </div>
            </div>

            <!-- Volumes -->
            <div class="column">
                <h5>{{ $t("overviewVolumes") }}</h5>
                <button
                    v-for="volume in volumeNodes" :key="volume.id" :ref="(el) => setNode(volume.id, el)" type="button" class="node" :style="moveStyle(volume.id)"
                    :class="nodeClass(volume.id)" :title="volume.location || volume.name" :aria-pressed="pinned === volume.id" @mouseenter="hovered = volume.id" @mouseleave="hovered = null" @click="pin(volume.id)"
                >
                    <span class="node-name">{{ volumeName(volume) }}</span>
                    <span class="small muted">{{ $t("volumeType_" + volume.type) }}</span>
                    <span v-if="volume.stackCount > 1" class="badge bg-secondary" :title="$t('overviewSharedBy', [ volume.stackCount ])">{{ volume.stackCount }}</span>
                </button>
            </div>
        </div>
    </div>
</template>

<script>
/** Pixels, as in the style of .column */
const NODE_GAP = 6;

/**
 * Networks | stacks and services | volumes, joined by lines. Hovering an element, or clicking to keep it, highlights
 * everything connected to it.
 */
export default {
    props: {
        /** Stacks to show, with only the services to show */
        stacks: {
            type: Array,
            required: true,
        },
        /** Networks and volumes to show, each with id and stackCount */
        networks: {
            type: Array,
            required: true,
        },
        volumes: {
            type: Array,
            required: true,
        },
        stackUrl: {
            type: Function,
            required: true,
        },
        volumeName: {
            type: Function,
            required: true,
        },
        portText: {
            type: Function,
            required: true,
        },
        /** (stack, service, port) => boolean */
        isConflict: {
            type: Function,
            required: true,
        },
    },
    data() {
        return {
            hovered: null,
            pinned: null,
            lines: [],
            /** id => vertical move in pixels */
            moves: {},
            size: {
                width: 0,
                height: 0,
            },
        };
    },
    computed: {
        activeId() {
            return this.pinned ?? this.hovered;
        },

        /** Connections between the elements shown */
        edges() {
            const shown = new Set([ ...this.networks, ...this.volumes ].map((item) => item.id));
            const result = [];
            for (const stack of this.stacks) {
                for (const service of stack.services) {
                    const from = this.serviceId(stack, service);
                    const targets = new Set([ ...service.networks.map((name) => "network:" + name), ...service.mounts.map((mount) => mount.source) ]);
                    for (const to of targets) {
                        if (shown.has(to)) {
                            result.push({
                                key: from + " " + to,
                                stack: "stack:" + stack.name,
                                from,
                                to,
                            });
                        }
                    }
                }
            }
            return result;
        },

        networkNodes() {
            return this.sortByPosition(this.networks);
        },

        volumeNodes() {
            return this.sortByPosition(this.volumes);
        },

        /** Elements and lines connected to the active one, null when there is none */
        related() {
            const id = this.activeId;
            if (!id) {
                return null;
            }
            const nodes = new Set([ id ]);
            const edges = new Set();
            for (const edge of this.edges) {
                if ([ edge.from, edge.to, edge.stack ].includes(id)) {
                    edges.add(edge.key);
                    nodes.add(edge.from).add(edge.to).add(edge.stack);
                }
            }
            for (const stack of this.stacks) {
                for (const service of stack.services) {
                    // The services of the stack, also without connections
                    if ("stack:" + stack.name === id) {
                        nodes.add(this.serviceId(stack, service));
                    } else if (this.serviceId(stack, service) === id) {
                        nodes.add("stack:" + stack.name);
                    }
                }
            }
            return {
                nodes,
                edges,
            };
        },
    },
    watch: {
        edges() {
            this.pinned = null;
            this.hovered = null;
            this.$nextTick(this.draw);
        },
    },
    created() {
        // Not reactive: filled while rendering
        this.nodes = new Map();
    },
    mounted() {
        this.observer = new ResizeObserver(() => this.draw());
        this.observer.observe(this.$refs.map);
        this.draw();
    },
    beforeUnmount() {
        this.observer.disconnect();
    },
    methods: {
        serviceId(stack, service) {
            return `service:${stack.name}/${service.name}`;
        },

        setNode(id, element) {
            if (element) {
                this.nodes.set(id, element);
            } else {
                this.nodes.delete(id);
            }
        },

        pin(id) {
            this.pinned = this.pinned === id ? null : id;
        },

        moveStyle(id) {
            return this.moves[id] ? { transform: `translateY(${this.moves[id]}px)` } : {};
        },

        nodeClass(id) {
            return {
                on: this.related?.nodes.has(id),
                active: this.activeId === id,
            };
        },

        /**
         * Near the services that use them: fewer lines cross each other
         * @param {object[]} items Networks or volumes
         * @returns {object[]} Sorted
         */
        sortByPosition(items) {
            const positions = new Map();
            let index = 0;
            const order = new Map(this.stacks.flatMap((stack) => stack.services.map((service) => [ this.serviceId(stack, service), index++ ])));
            for (const { from, to } of this.edges) {
                positions.set(to, [ ...(positions.get(to) ?? []), order.get(from) ]);
            }
            const mean = (item) => {
                const list = positions.get(item.id) ?? [ Infinity ];
                return list.reduce((sum, value) => sum + value, 0) / list.length;
            };
            return items.map((item) => ({
                item,
                position: mean(item),
            })).sort((a, b) => a.position === b.position ? 0 : a.position - b.position).map(({ item }) => item);
        },

        /**
         * Move networks and volumes near the services that use them, without overlapping, then draw the lines.
         * offsetTop does not include the moves already made.
         * @returns {void}
         */
        draw() {
            const map = this.$refs.map;
            if (!map) {
                return;
            }
            const height = map.offsetHeight;
            this.size = {
                width: map.offsetWidth,
                height,
            };
            const center = (element) => element.offsetTop + element.offsetHeight / 2;
            const centers = new Map();
            for (const { from, to } of this.edges) {
                const element = this.nodes.get(from);
                if (element) {
                    centers.set(to, [ ...(centers.get(to) ?? []), center(element) ]);
                }
            }

            const moves = {};
            for (const column of [ this.networkNodes, this.volumeNodes ]) {
                const items = column.map(({ id }) => ({
                    id,
                    element: this.nodes.get(id),
                })).filter(({ element }) => element);
                let top = items[0]?.element.offsetTop ?? 0;
                for (const item of items) {
                    const wanted = centers.get(item.id) ?? [ 0 ];
                    const mean = wanted.reduce((sum, value) => sum + value, 0) / wanted.length;
                    item.top = Math.max(top, mean - item.element.offsetHeight / 2);
                    top = item.top + item.element.offsetHeight + NODE_GAP;
                }
                // Back up from the bottom, when the last ones are out of the map
                let bottom = height;
                for (const item of items.reverse()) {
                    item.top = Math.min(item.top, bottom - item.element.offsetHeight);
                    bottom = item.top - NODE_GAP;
                    moves[item.id] = item.top - item.element.offsetTop;
                }
            }
            this.moves = moves;

            const lines = [];
            for (const { key, from, to } of this.edges) {
                const service = this.nodes.get(from);
                const other = this.nodes.get(to);
                if (!service || !other) {
                    continue;
                }
                const left = other.offsetLeft < service.offsetLeft;
                const x1 = left ? service.offsetLeft : service.offsetLeft + service.offsetWidth;
                const x2 = left ? other.offsetLeft + other.offsetWidth : other.offsetLeft;
                const y1 = center(service);
                const y2 = center(other) + (moves[to] ?? 0);
                const middle = (x1 + x2) / 2;
                lines.push({
                    key,
                    d: `M${x1},${y1} C${middle},${y1} ${middle},${y2} ${x2},${y2}`,
                });
            }
            this.lines = lines;
        },
    },
};
</script>

<style lang="scss" scoped>
@import "../styles/vars";

.map-scroll {
    overflow-x: auto;
}

.map {
    position: relative;
    display: grid;
    grid-template-columns: minmax(180px, 1fr) minmax(280px, 1.5fr) minmax(220px, 1.2fr);
    column-gap: clamp(60px, 9vw, 160px);
    min-width: 840px;
}

.lines {
    position: absolute;
    inset: 0;
    pointer-events: none;

    path {
        fill: none;
        stroke: var(--muted-text);
        stroke-width: 1.2;
        opacity: 0.4;
        transition: opacity 0.15s;
    }

    path.on {
        stroke: $primary;
        stroke-width: 2.2;
        opacity: 1;
    }
}

.focused .lines path:not(.on) {
    opacity: 0.07;
}

.column {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
}

.stacks {
    gap: 12px;
}

.node,
.stack-name {
    border: 1px solid transparent;
    color: inherit;
    text-align: left;
    transition: opacity 0.15s;

    &.active {
        border-color: $primary;
    }
}

.focused .node:not(.on),
.focused .stack-name:not(.on) {
    opacity: 0.3;
}

.node {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
    padding: 6px 10px;
    border-radius: 8px;
    background-color: rgba(128, 128, 128, 0.12);
}

.node-name {
    word-break: break-all;
}

.stack {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px;
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 10px;

    &.unmanaged {
        border-style: dashed;
    }
}

.stack-head {
    display: flex;
    align-items: center;
    gap: 8px;

    .open {
        margin-left: auto;
        color: var(--muted-text);
    }
}

.stack-name {
    padding: 0 6px;
    border-radius: 6px;
    background: none;
    font-weight: bold;
    word-break: break-all;
}

.port {
    padding: 0 6px;
    border: 1px solid rgba(128, 128, 128, 0.5);
    border-radius: 6px;
    font-family: 'JetBrains Mono', monospace;
    font-size: 12px;

    &.conflict {
        border-color: $danger;
        color: $danger;
    }
}

.muted {
    color: var(--muted-text);
}

.error {
    color: $danger;
}
</style>
