<template>
    <transition name="slide-fade" appear>
        <div v-if="!processing">
            <h1 class="mb-3">
                {{ $t("console") }}
                <template v-if="stackName">- <router-link :to="stackURL">{{ stackName }}</router-link></template>
            </h1>

            <ExpandableBox v-if="enableConsole" title="" resizable storage-key="console" :height="defaultHeight" :min-height="200">
                <template #title>
                    <span class="copy-hint">{{ $t("terminalCopyPasteHint") }}</span>
                </template>
                <template #actions>
                    <button v-if="ended" class="btn btn-sm btn-primary" @click="reopen">{{ $t("terminalReopen") }}</button>
                </template>
                <Terminal :key="attempt" class="terminal" :rows="20" mode="mainTerminal" :name="terminalName" :stack-name="stackName" :endpoint="endpoint" @ended="ended = true"></Terminal>
            </ExpandableBox>

            <div v-else class="alert alert-warning shadow-box" role="alert">
                <h4 class="alert-heading">{{ $t("Console is not enabled") }}</h4>
                <i18n-t keypath="ConsoleNotEnabledMSG1" tag="p">
                    <template #docker><code>{{ $t('dockerCode') }}</code></template>
                    <template #rm><code>{{ $t('rmCode') }}</code></template>
                </i18n-t>

                <i18n-t keypath="ConsoleNotEnabledMSG2" tag="p">
                    <template #rmRf>
                        <code>{{ $t('rmRfCode') }}</code>
                    </template>
                </i18n-t>

                <i18n-t keypath="ConsoleNotEnabledMSG3" tag="p">
                    <template #envVar>
                        <code>{{ $t('envVarCode') }}</code>
                    </template>
                </i18n-t>
            </div>
        </div>
    </transition>
</template>

<script>
import { getStackConsoleTerminalName } from "../../../common/util-common";
import ExpandableBox from "../components/ExpandableBox.vue";

export default {
    components: {
        ExpandableBox,
    },
    data() {
        return {
            processing: true,
            enableConsole: false,
            ended: false,
            attempt: 0,
        };
    },
    computed: {
        defaultHeight() {
            return Math.max(400, window.innerHeight - 300);
        },
        endpoint() {
            return this.$route.params.endpoint || "";
        },
        /** Set when the console starts in the folder of a stack */
        stackName() {
            return this.$route.params.stackName || "";
        },
        stackURL() {
            return `/compose/${this.stackName}` + (this.endpoint ? `/${this.endpoint}` : "");
        },
        terminalName() {
            return this.stackName ? getStackConsoleTerminalName(this.endpoint, this.stackName) : "console";
        },
    },
    mounted() {
        this.$root.emitAgent(this.endpoint, "checkMainTerminal", (res) => {
            this.enableConsole = res.ok;
            this.processing = false;
        });
    },
    methods: {
        reopen() {
            this.ended = false;
            this.attempt++;
        },
    }
};
</script>

<style scoped lang="scss">
@import "../styles/vars.scss";

.copy-hint {
    font-size: 12px;
    color: var(--muted-text);
}
</style>
