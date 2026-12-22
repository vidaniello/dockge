<template>
    <transition name="slide-fade" appear>
        <div>
            <h1 class="mb-3">{{ $t("terminal") }} - {{ serviceName }} (<router-link :to="stackURL">{{ stackName }}</router-link>)</h1>

            <ExpandableBox title="" resizable storage-key="containerTerminal" :height="defaultHeight" :min-height="200">
                <template #title>
                    <span v-if="!supportsSessions">{{ serviceName }} ({{ shell }})</span>
                    <div v-else class="sessions">
                        <div v-for="session in sessions" :key="session.index" class="session" :class="{ active: session.index === current, ended: session.ended }">
                            <button type="button" class="session-name" @click="select(session.index)">{{ session.index + 1 }}<template v-if="session.user"> · {{ session.user }}</template></button>
                            <button type="button" class="session-close" :title="$t('terminalClose')" @click="close(session)">
                                <font-awesome-icon icon="times" />
                            </button>
                        </div>
                        <button type="button" class="btn btn-sm btn-normal" :title="$t('terminalNew')" @click="showNewDialog = true">
                            <font-awesome-icon icon="plus" />
                        </button>
                    </div>
                </template>
                <template #actions>
                    <span class="copy-hint d-none d-md-inline">{{ $t("terminalCopyPasteHint") }}</span>
                    <button v-if="currentSession && currentSession.ended" class="btn btn-sm btn-primary" @click="reopen(currentSession)">{{ $t("terminalReopen") }}</button>
                    <!-- Agent of an older version: it does not look for sh by itself -->
                    <router-link v-if="loaded && !supportsSessions && shell !== 'sh'" :to="sh" class="btn btn-sm btn-normal">{{ $t("Switch to sh") }}</router-link>
                </template>
                <Terminal
                    v-for="session in sessions"
                    v-show="session.index === current"
                    :key="session.index + '-' + session.attempt"
                    :ref="'terminal' + session.index"
                    class="terminal"
                    :rows="20"
                    mode="interactive"
                    :name="terminalName(session.index)"
                    :stack-name="stackName"
                    :service-name="serviceName"
                    :shell="shell"
                    :index="session.index"
                    :user="session.user"
                    :endpoint="endpoint"
                    @ended="session.ended = true"
                />
            </ExpandableBox>

            <BModal v-model="showNewDialog" :title="$t('terminalNew')" :cancelTitle="$t('cancel')" :okTitle="$t('terminalOpen')" @ok="open(newUser)" @shown="$refs.newUser.focus()">
                <label for="terminal-user" class="form-label">{{ $t("terminalUser") }}</label>
                <input id="terminal-user" ref="newUser" v-model.trim="newUser" type="text" class="form-control" list="terminal-users" @keyup.enter="open(newUser); showNewDialog = false">
                <datalist id="terminal-users">
                    <option value="root" />
                </datalist>
                <div class="form-text">{{ $t("terminalUserHelp") }}</div>
            </BModal>
        </div>
    </transition>
</template>

<script>
import { BModal } from "bootstrap-vue-next";
import { getContainerExecTerminalName } from "../../../common/util-common";
import ExpandableBox from "../components/ExpandableBox.vue";

export default {
    components: {
        BModal,
        ExpandableBox,
    },
    data() {
        return {
            /** { index, user, ended, attempt }: attempt changes when the session is opened again */
            sessions: [],
            current: 0,
            // Agents of older versions have only one session
            supportsSessions: false,
            loaded: false,
            showNewDialog: false,
            newUser: "",
        };
    },
    computed: {
        defaultHeight() {
            return Math.max(400, window.innerHeight - 330);
        },
        stackName() {
            return this.$route.params.stackName;
        },
        endpoint() {
            return this.$route.params.endpoint || "";
        },
        shell() {
            return this.$route.params.type;
        },
        serviceName() {
            return this.$route.params.serviceName;
        },
        stackURL() {
            return `/compose/${this.stackName}` + (this.endpoint ? `/${this.endpoint}` : "");
        },
        currentSession() {
            return this.sessions.find((session) => session.index === this.current);
        },
        sh() {
            let endpoint = this.$route.params.endpoint;

            let data = {
                name: "containerTerminal",
                params: {
                    stackName: this.stackName,
                    serviceName: this.serviceName,
                    type: "sh",
                },
            };

            if (endpoint) {
                data.name = "containerTerminalEndpoint";
                data.params.endpoint = endpoint;
            }

            return data;
        },
    },
    mounted() {
        // An agent of an older version does not answer
        const timeout = setTimeout(() => this.start([]), 2000);
        this.$root.emitAgent(this.endpoint, "listContainerTerminals", this.stackName, this.serviceName, (res) => {
            clearTimeout(timeout);
            this.supportsSessions = res.ok;
            this.start(res.sessions ?? []);
        });
    },
    methods: {
        /**
         * Show the sessions still open, or a new one
         * @param {{index: number, user: string}[]} open Open sessions
         * @returns {void}
         */
        start(open) {
            if (this.loaded) {
                return;
            }
            this.loaded = true;
            for (const { index, user } of open) {
                this.add(index, user);
            }
            if (open.length === 0) {
                this.add(0, "");
            }
            this.current = this.sessions[0].index;
        },

        add(index, user) {
            this.sessions.push({
                index,
                user,
                ended: false,
                attempt: 0,
            });
        },

        terminalName(index) {
            return getContainerExecTerminalName(this.endpoint, this.stackName, this.serviceName, index);
        },

        open(user) {
            const index = Math.max(-1, ...this.sessions.map((session) => session.index)) + 1;
            this.add(index, user);
            this.newUser = "";
            this.select(index);
        },

        select(index) {
            this.current = index;
            this.$nextTick(() => this.$refs["terminal" + index]?.[0]?.focus());
        },

        reopen(session) {
            session.ended = false;
            session.attempt++;
        },

        close(session) {
            if (session.ended) {
                this.remove(session);
                return;
            }
            // Removed only at the end: until then its number cannot be used by a new session
            this.$root.emitAgent(this.endpoint, "endTerminal", this.terminalName(session.index), (res) => {
                if (res.ok) {
                    this.remove(session);
                } else {
                    this.$root.toastRes(res);
                }
            });
        },

        remove(session) {
            this.sessions = this.sessions.filter((item) => item.index !== session.index);
            if (this.sessions.length === 0) {
                this.$router.push(this.stackURL);
            } else if (this.current === session.index) {
                this.select(this.sessions[this.sessions.length - 1].index);
            }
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

.sessions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 14px;
}

.session {
    display: flex;
    align-items: center;
    border-radius: 50px;
    border: 1px solid var(--muted-text);

    &.active {
        border-color: $primary;
        color: $primary;
    }

    &.ended {
        opacity: 0.6;
    }

    button {
        background: none;
        border: none;
        color: inherit;
        padding: 3px 12px;
    }

    .session-close {
        padding-left: 0;
    }
}
</style>
