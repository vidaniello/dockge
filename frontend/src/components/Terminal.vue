<template>
    <div class="shadow-box">
        <div v-pre ref="terminal" class="main-terminal"></div>
    </div>
</template>

<script>
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { TERMINAL_COLS, TERMINAL_ROWS } from "../../../common/util-common";
import { copyToClipboard } from "../util-frontend";

export default {
    /**
     * @type {Terminal}
     */
    terminal: null,
    components: {

    },
    props: {
        name: {
            type: String,
            required: true,
        },

        endpoint: {
            type: String,
            required: true,
        },

        // Require if mode is interactive
        stackName: {
            type: String,
            default: "",
        },

        // Require if mode is interactive
        serviceName: {
            type: String,
            default: "",
        },

        // Require if mode is interactive
        shell: {
            type: String,
            default: "bash",
        },

        // Mode interactive: number of the session
        index: {
            type: Number,
            default: 0,
        },

        // Mode interactive: user of the container, empty for the default one
        user: {
            type: String,
            default: "",
        },

        rows: {
            type: Number,
            default: TERMINAL_ROWS,
        },

        cols: {
            type: Number,
            default: TERMINAL_COLS,
        },

        // Mode
        // displayOnly: Only display terminal output
        // mainTerminal: Console, a shell in the container of Dockge (in the folder of the stack, if stackName is set)
        // interactive: Shell in the container of a service
        mode: {
            type: String,
            default: "displayOnly",
        }
    },
    emits: [ "has-data", "ended" ],
    data() {
        return {
            first: true,
            ended: false,
        };
    },
    computed: {
        hasInput() {
            return this.mode === "mainTerminal" || this.mode === "interactive";
        },
    },
    watch: {
        // The shell has ended (exit, container stopped...)
        "$root.exitedTerminal"(exited) {
            if (this.hasInput && exited.name === this.name) {
                this.ended = true;
                this.terminal.write(`\r\n\x1b[2m[${this.$t("terminalEnded")}]\x1b[0m\r\n`);
                this.$emit("ended");
            }
        },
    },
    mounted() {
        this.terminal = new Terminal({
            fontSize: 14,
            fontFamily: "'JetBrains Mono', monospace",
            cursorBlink: this.hasInput,
            cols: this.cols,
            rows: this.rows,
            scrollback: this.hasInput ? 5000 : 10000,
            // Allow selecting text with the mouse even if the program in the container enabled mouse events (e.g. htop)
            macOptionClickForcesSelection: true,
        });

        // Copy / paste keyboard shortcuts.
        // Returning false lets the browser run its native copy/paste action. xterm.js then fills the
        // clipboard from the "copy" event and reads it from the "paste" event. Unlike navigator.clipboard,
        // this also works when Dockge is served over plain HTTP (e.g. http://truenas.local:5001).
        this.terminal.attachCustomKeyEventHandler(this.handleCustomKeyEvent);

        if (this.hasInput) {
            this.interactiveTerminalConfig();
        }

        // Bind to a div
        this.terminal.open(this.$refs.terminal);

        if (this.hasInput) {
            this.terminal.focus();
        }

        // Copy on select (like PuTTY / most Linux terminals)
        this.$refs.terminal.addEventListener("mouseup", this.handleMouseUp);

        // Notify parent component when data is received
        this.terminal.onCursorMove(() => {
            if (this.first) {
                this.$emit("has-data");
                this.first = false;
            }
        });

        this.bind();

        // Create a new Terminal
        const created = (res) => {
            if (!res.ok) {
                this.$root.toastRes(res);
            } else {
                this.syncSizeToServer(true);
            }
        };
        if (this.mode === "mainTerminal" && this.stackName) {
            this.$root.emitAgent(this.endpoint, "stackConsole", this.stackName, created);
        } else if (this.mode === "mainTerminal") {
            this.$root.emitAgent(this.endpoint, "mainTerminal", this.name, created);
        } else if (this.mode === "interactive") {
            console.debug("Create Interactive terminal:", this.name);
            // Without options the event works with the agents of older versions too
            const options = this.index > 0 || this.user ? [{
                index: this.index,
                user: this.user,
            }] : [];
            this.$root.emitAgent(this.endpoint, "interactiveTerminal", this.stackName, this.serviceName, this.shell, ...options, created);
        }

        // Fit the terminal to its container, and refit whenever the container changes size
        // (window resize, drag-resize, fullscreen toggle...)
        this.terminalFitAddOn = new FitAddon();
        this.terminal.loadAddon(this.terminalFitAddOn);
        this.fit();

        this.resizeObserver = new ResizeObserver(() => {
            clearTimeout(this.resizeTimeout);
            this.resizeTimeout = setTimeout(() => {
                this.fit();
                this.syncSizeToServer();
            }, 50);
        });
        this.resizeObserver.observe(this.$refs.terminal);
    },

    unmounted() {
        clearTimeout(this.resizeTimeout);
        this.resizeObserver?.disconnect();
        this.$root.unbindTerminal(this.name);
        this.terminal.dispose();
        this.$refs.terminal?.removeEventListener("mouseup", this.handleMouseUp);
    },

    methods: {
        bind(endpoint, name) {
            // Workaround: normally this.name should be set, but it is not sometimes, so we use the parameter, but eventually this.name and name must be the same name
            if (name) {
                this.$root.unbindTerminal(name);
                this.$root.bindTerminal(endpoint, name, this.terminal);
                console.debug("Terminal bound via parameter: " + name);
            } else if (this.name) {
                this.$root.unbindTerminal(this.name);
                this.$root.bindTerminal(this.endpoint, this.name, this.terminal);
                console.debug("Terminal bound: " + this.name);
            } else {
                console.debug("Terminal name not set");
            }
        },

        interactiveTerminalConfig() {
            // onData (not onKey) receives keystrokes AND pasted text (including bracketed paste)
            this.terminal.onData((data) => {
                if (this.ended) {
                    return;
                }
                this.$root.emitAgent(this.endpoint, "terminalInput", this.name, data, (res) => {
                    if (!res.ok) {
                        this.$root.toastRes(res);
                    }
                });
            });
        },

        /**
         * Keyboard shortcuts for copy/paste.
         * - Ctrl+Shift+C, or Ctrl+C while some text is selected: copy (Ctrl+C without selection is still SIGINT)
         * - Ctrl+V, Ctrl+Shift+V, Shift+Insert: paste
         * @param {KeyboardEvent} e Keyboard event
         * @returns {boolean} false to let the browser handle the event natively
         */
        handleCustomKeyEvent(e) {
            if (e.type !== "keydown") {
                return true;
            }

            const key = e.key.toLowerCase();
            const ctrl = e.ctrlKey || e.metaKey;

            // Copy (done by hand: Ctrl+Shift+C is not a native copy shortcut, in Chrome it opens the DevTools)
            if (ctrl && key === "c" && (e.shiftKey || this.terminal.hasSelection())) {
                e.preventDefault();
                copyToClipboard(this.terminal.getSelection());
                if (!e.shiftKey) {
                    // Like Windows Terminal: after Ctrl+C copied the selection, the next Ctrl+C is SIGINT again
                    this.terminal.clearSelection();
                }
                if (this.hasInput) {
                    this.terminal.focus();
                }
                return false;
            }

            // Paste
            if (this.hasInput && ((ctrl && key === "v") || (e.shiftKey && key === "insert"))) {
                return false;
            }

            return true;
        },

        /**
         * Copy the selected text when the mouse button is released
         * @returns {void}
         */
        handleMouseUp() {
            if (this.terminal.hasSelection()) {
                copyToClipboard(this.terminal.getSelection());
                // Keep the keyboard focus in the terminal after the fallback copy
                if (this.hasInput) {
                    this.terminal.focus();
                }
            }
        },

        focus() {
            this.terminal.focus();
        },

        fit() {
            try {
                this.terminalFitAddOn?.fit();
            } catch (e) {
                // The element can be hidden (e.g. v-show), ignore
            }
        },

        /**
         * Tell the server the new size so that the remote program (shell, htop, vim...) wraps lines correctly
         * @param {boolean} force Send even if the size did not change
         * @returns {void}
         */
        syncSizeToServer(force = false) {
            const rows = this.terminal.rows;
            const cols = this.terminal.cols;

            if (!force && this.lastRows === rows && this.lastCols === cols) {
                return;
            }

            this.lastRows = rows;
            this.lastCols = cols;
            this.$root.emitAgent(this.endpoint, "terminalResize", this.name, rows, cols);
        },
    }
};
</script>

<style scoped lang="scss">
.main-terminal {
    height: 100%;
}
</style>

<style lang="scss">
.terminal {
    background-color: black !important;
    height: 100%;
}
</style>
