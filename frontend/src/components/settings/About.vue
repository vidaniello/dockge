<template>
    <div class="d-flex justify-content-center align-items-center">
        <div class="logo d-flex flex-column justify-content-center align-items-center">
            <object class="my-4" width="200" height="200" data="/icon.svg" />
            <div class="fs-4 fw-bold">Dockge</div>
            <div>{{ $t("Version") }}: {{ $root.info.version }}</div>
            <div v-if="build" class="build">
                Build {{ build.number }} (<a :href="`https://github.com/${build.repository}/commit/${build.commit}`" target="_blank" rel="noopener"><code>{{ build.commit.slice(0, 7) }}</code></a>)<template v-if="buildDate">, {{ buildDate }}</template>
            </div>
            <div v-else class="build">{{ $t("buildUnknown") }}</div>
            <div class="frontend-version">{{ $t("Frontend Version") }}: {{ $root.frontendVersion }}</div>

            <div v-if="!$root.isFrontendBackendVersionMatched" class="alert alert-warning mt-4" role="alert">
                ⚠️ {{ $t("Frontend Version do not match backend version!") }}
            </div>

            <div v-if="$root.info.newBuild" class="alert alert-warning mt-3 mb-0">{{ $t("newBuildHelp", [ $root.info.newBuild.number ]) }}</div>

            <div class="my-3 update-link"><a :href="`https://github.com/${build ? build.repository : 'vidaniello/dockge'}/commits/master`" target="_blank" rel="noopener">{{ $t("Check Update On GitHub") }}</a></div>

            <div class="mt-1">
                <div class="form-check">
                    <label><input v-model="settings.checkUpdate" type="checkbox" @change="saveSettings()" /> {{ $t("Show update if available") }}</label>
                </div>
            </div>
        </div>
    </div>
</template>

<script>
export default {
    computed: {
        build() {
            return this.$root.info.build;
        },
        buildDate() {
            const date = new Date(this.build?.date);
            return isNaN(date) ? "" : date.toLocaleString(this.$i18n.locale, {
                dateStyle: "medium",
                timeStyle: "short",
            });
        },
        settings() {
            return this.$parent.$parent.$parent.settings;
        },
        saveSettings() {
            return this.$parent.$parent.$parent.saveSettings;
        },
        settingsLoaded() {
            return this.$parent.$parent.$parent.settingsLoaded;
        },
    },

    watch: {

    }
};
</script>

<style lang="scss" scoped>
@import "../../styles/vars.scss";

.logo {
    margin: 4em 1em;
}

.update-link {
    font-size: 0.8em;
}

.frontend-version, .build {
    font-size: 0.9em;
    color: var(--muted-text);
}

</style>
