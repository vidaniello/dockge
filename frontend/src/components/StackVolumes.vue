<template>
    <div>
        <h4 class="mb-3">{{ $t("dockerVolumes") }}</h4>
        <div class="shadow-box big-padding mb-3">
            <ul class="list-group mb-2">
                <li v-for="(volume, index) in volumes" :key="volume.name || index" class="list-group-item">
                    <div class="d-flex align-items-center flex-wrap gap-2">
                        <span class="fw-bold">{{ title(volume) }}</span>
                        <span class="badge bg-secondary">{{ $t("volumeType_" + volume.type) }}</span>
                        <span v-if="volume.external" class="badge bg-secondary">{{ $t("volumeExternal") }}</span>
                        <span v-if="!volume.declared" class="badge bg-warning text-dark">{{ $t("volumeNotDeclared") }}</span>
                        <span v-if="volume.name && !volume.exists" class="badge" :class="volume.external ? 'bg-danger' : 'bg-secondary'">{{ $t("volumeNotCreated") }}</span>
                        <span v-if="volume.size !== null" class="muted small ms-auto">{{ formatBytes(volume.size) }}</span>
                    </div>
                    <div v-if="volume.name && volume.name !== title(volume)" class="small"><code class="path" :title="volume.name">{{ volume.type === "anonymous" ? volume.name.slice(0, 12) + "…" : volume.name }}</code></div>
                    <div v-if="volume.location && volume.type !== 'anonymous'" class="small muted path">{{ volume.location }}</div>
                    <div v-if="volume.uses.length > 0" class="small muted">
                        <span v-for="use in volume.uses" :key="use.service + use.target" class="me-3">{{ use.service }}: {{ use.target }}<template v-if="use.readOnly"> ({{ $t("volumeReadOnly") }})</template></span>
                    </div>
                    <div v-if="volume.usedBy.length > 0" class="small muted">{{ $t("volumeUsedBy", [ volume.usedBy.join(", ") ]) }}</div>
                    <div v-if="volume.type === 'anonymous'" class="small hint">{{ $t("volumeAnonymousHint") }}</div>
                    <div v-else-if="volume.type === 'tmpfs'" class="small hint">{{ $t("volumeTmpfsHint") }}</div>
                </li>
            </ul>
            <div v-if="outside" class="form-text">{{ $t(isDataset ? "dockerVolumesHintDataset" : "dockerVolumesHint") }}</div>
        </div>
    </div>
</template>

<script>
import { formatBytes } from "../util-frontend";

/**
 * Volumes of a stack that are not bind mounts (see backend/stack-volumes.ts). Information only.
 */
export default {
    props: {
        /** getStackVolumes */
        volumes: {
            type: Array,
            required: true,
        },
        /** The stack is a ZFS dataset, with its own snapshots */
        isDataset: {
            type: Boolean,
            default: false,
        },
    },
    computed: {
        /** Some data is stored by Docker, outside the stack folder */
        outside() {
            return this.volumes.some((volume) => volume.type === "volume" || volume.type === "anonymous");
        },
    },
    methods: {
        formatBytes,

        title(volume) {
            if (volume.key) {
                return volume.key;
            }
            if (volume.type === "volume" || !volume.uses[0]) {
                return volume.name;
            }
            return volume.uses[0].target;
        },
    },
};
</script>

<style lang="scss" scoped>
.path {
    word-break: break-all;
}

.muted {
    color: var(--muted-text);
}

.hint {
    font-style: italic;
    color: var(--muted-text);
}
</style>
