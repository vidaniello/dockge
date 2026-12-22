import path from "path";
import { DockgeServer } from "./dockge-server";
import * as os from "node:os";
import * as pty from "@homebridge/node-pty-prebuilt-multiarch";
import { LimitQueue } from "./utils/limit-queue";
import { DockgeSocket } from "./util-server";
import {
    PROGRESS_TERMINAL_ROWS,
    TERMINAL_COLS,
    TERMINAL_ROWS
} from "../common/util-common";
import { sync as commandExistsSync } from "command-exists";
import { log } from "./log";

/**
 * Terminal for running commands, no user interaction
 */
export class Terminal {
    protected static terminalMap : Map<string, Terminal> = new Map();

    protected _ptyProcess? : pty.IPty;
    protected server : DockgeServer;
    protected buffer : LimitQueue<string> = new LimitQueue(100);
    protected _name : string;

    protected file : string;
    protected args : string | string[];
    protected cwd : string;
    /** Value of TERM for the program */
    protected termType : string;
    protected env? : NodeJS.ProcessEnv;
    protected callback? : (exitCode : number) => void;

    protected _rows : number = TERMINAL_ROWS;
    protected _cols : number = TERMINAL_COLS;

    public enableKeepAlive : boolean = false;
    protected keepAliveInterval? : NodeJS.Timeout;
    protected kickDisconnectedClientsInterval? : NodeJS.Timeout;

    protected socketList : Record<string, DockgeSocket> = {};

    /** Receives the raw output too (used by the API to return the output of an operation) */
    public outputListener? : (data : string) => void;

    constructor(server : DockgeServer, name : string, file : string, args : string | string[], cwd : string) {
        this.server = server;
        this._name = name;
        //this._name = "terminal-" + Date.now() + "-" + getCryptoRandomInt(0, 1000000);
        this.file = file;
        this.args = args;
        this.cwd = cwd;
        this.termType = name;

        Terminal.terminalMap.set(this.name, this);
    }

    get rows() {
        return this._rows;
    }

    set rows(rows : number) {
        this._rows = rows;
        try {
            this.ptyProcess?.resize(this.cols, this.rows);
        } catch (e) {
            if (e instanceof Error) {
                log.debug("Terminal", "Failed to resize terminal: " + e.message);
            }
        }
    }

    get cols() {
        return this._cols;
    }

    set cols(cols : number) {
        this._cols = cols;
        log.debug("Terminal", `Terminal cols: ${this._cols}`); // Added to check if cols is being set when changing terminal size.
        try {
            this.ptyProcess?.resize(this.cols, this.rows);
        } catch (e) {
            if (e instanceof Error) {
                log.debug("Terminal", "Failed to resize terminal: " + e.message);
            }
        }
    }

    public start() {
        if (this._ptyProcess) {
            return;
        }

        this.kickDisconnectedClientsInterval = setInterval(() => {
            for (const socketID in this.socketList) {
                const socket = this.socketList[socketID];
                if (!socket.connected) {
                    log.debug("Terminal", "Kicking disconnected client " + socket.id + " from terminal " + this.name);
                    this.leave(socket);
                }
            }
        }, 60 * 1000);

        if (this.enableKeepAlive) {
            log.debug("Terminal", "Keep alive enabled for terminal " + this.name);

            // Close if there is no clients
            this.keepAliveInterval = setInterval(() => {
                const numClients = Object.keys(this.socketList).length;

                if (numClients === 0) {
                    log.debug("Terminal", "Terminal " + this.name + " has no client, closing...");
                    this.close();
                } else {
                    log.debug("Terminal", "Terminal " + this.name + " has " + numClients + " client(s)");
                }
            }, 60 * 1000);
        } else {
            log.debug("Terminal", "Keep alive disabled for terminal " + this.name);
        }

        try {
            this._ptyProcess = pty.spawn(this.file, this.args, {
                name: this.termType,
                env: this.env,
                cwd: this.cwd,
                cols: this.cols,
                rows: this.rows,
            });

            // On Data
            this._ptyProcess.onData((data) => {
                this.buffer.pushItem(data);
                this.outputListener?.(data);

                for (const socketID in this.socketList) {
                    const socket = this.socketList[socketID];
                    socket.emitAgent("terminalWrite", this.name, data);
                }
            });

            // On Exit
            this._ptyProcess.onExit(this.exit);
        } catch (error) {
            if (error instanceof Error) {
                clearInterval(this.keepAliveInterval);

                log.error("Terminal", "Failed to start terminal: " + error.message);
                const exitCode = Number(error.message.split(" ").pop());
                this.exit({
                    exitCode,
                });
            }
        }
    }

    /**
     * Exit event handler
     * @param res
     */
    protected exit = (res : {exitCode: number, signal?: number | undefined}) => {
        for (const socketID in this.socketList) {
            const socket = this.socketList[socketID];
            socket.emitAgent("terminalExit", this.name, res.exitCode);
        }

        // Remove all clients
        this.socketList = {};

        Terminal.terminalMap.delete(this.name);
        log.debug("Terminal", "Terminal " + this.name + " exited with code " + res.exitCode);

        clearInterval(this.keepAliveInterval);
        clearInterval(this.kickDisconnectedClientsInterval);

        if (this.callback) {
            this.callback(res.exitCode);
        }
    };

    public onExit(callback : (exitCode : number) => void) {
        this.callback = callback;
    }

    public join(socket : DockgeSocket) {
        this.socketList[socket.id] = socket;
    }

    public leave(socket : DockgeSocket) {
        delete this.socketList[socket.id];
    }

    public get ptyProcess() {
        return this._ptyProcess;
    }

    public get name() {
        return this._name;
    }

    /**
     * Get the terminal output string
     */
    set bufferLimit(limit : number) {
        this.buffer.__limit = limit;
    }

    getBuffer() : string {
        if (this.buffer.length === 0) {
            return "";
        }
        return this.buffer.join("");
    }

    close() {
        clearInterval(this.keepAliveInterval);
        // Send Ctrl+C to the terminal
        this.ptyProcess?.write("\x03");
    }

    /**
     * Get a running and non-exited terminal
     * @param name
     */
    public static getTerminal(name : string) : Terminal | undefined {
        return Terminal.terminalMap.get(name);
    }

    public static getOrCreateTerminal(server : DockgeServer, name : string, file : string, args : string | string[], cwd : string) : Terminal {
        // Since exited terminal will be removed from the map, it is safe to get the terminal from the map
        let terminal = Terminal.getTerminal(name);
        if (!terminal) {
            terminal = new Terminal(server, name, file, args, cwd);
        }
        return terminal;
    }

    public static exec(server : DockgeServer, socket : DockgeSocket | undefined, terminalName : string, file : string, args : string | string[], cwd : string, outputListener? : (data : string) => void) : Promise<number> {
        return new Promise((resolve, reject) => {
            // check if terminal exists
            if (Terminal.terminalMap.has(terminalName)) {
                reject("Another operation is already running, please try again later.");
                return;
            }

            let terminal = new Terminal(server, terminalName, file, args, cwd);
            terminal.rows = PROGRESS_TERMINAL_ROWS;

            if (socket) {
                terminal.join(socket);
            }
            terminal.outputListener = outputListener;

            terminal.onExit((exitCode : number) => {
                resolve(exitCode);
            });
            terminal.start();
        });
    }

    public static getTerminalCount() {
        return Terminal.terminalMap.size;
    }

    /**
     * Stop the process of the terminal at once (close() only sends Ctrl+C to the shell)
     */
    kill() {
        clearInterval(this.keepAliveInterval);
        try {
            this._ptyProcess?.kill();
        } catch (e) {
            // already exited
        }
    }

    /**
     * Close the terminals working in a folder or below it (logs, exec in a service...): a process with its current
     * directory inside a ZFS dataset keeps it busy, and TrueNAS cannot unmount it to rename or destroy it.
     * @param dir Absolute folder
     * @returns How many terminals were closed
     */
    public static async closeInside(dir : string) : Promise<number> {
        const relative = (cwd : string) => path.relative(dir, path.resolve(cwd));
        const list = [ ...Terminal.terminalMap.values() ].filter((terminal) => {
            const rel = relative(terminal.cwd);
            return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
        });
        for (const terminal of list) {
            log.info("Terminal", `Closing ${terminal.name}: it works in ${dir}`);
            terminal.kill();
        }
        const start = Date.now();
        while (list.some((terminal) => Terminal.terminalMap.get(terminal.name) === terminal) && Date.now() - start < 5000) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return list.length;
    }
}

/**
 * Interactive terminal
 * Mainly used for container exec
 */
export class InteractiveTerminal extends Terminal {
    constructor(server : DockgeServer, name : string, file : string, args : string | string[], cwd : string) {
        super(server, name, file, args, cwd);
        // vim, nano, htop... need the capabilities of the terminal of the browser (xterm.js)
        this.termType = "xterm-256color";
        // The echo of each key is an item of the buffer
        this.bufferLimit = 2000;
    }

    /**
     * End the session: interrupt the running program and leave the shell. Only then stop the process: killing
     * "docker compose exec" at once would leave the shell running in the container.
     */
    async end() {
        for (const input of [ "\x03", "\x04" ]) {
            this.write(input);
            await new Promise((resolve) => setTimeout(resolve, 300));
        }
        if (Terminal.getTerminal(this.name) === this) {
            this.write("exit\r");
            await new Promise((resolve) => setTimeout(resolve, 700));
        }
        if (Terminal.getTerminal(this.name) === this) {
            this.kill();
        }
    }

    public write(input : string) {
        this.ptyProcess?.write(input);
    }

    resetCWD() {
        const cwd = process.cwd();
        this.ptyProcess?.write(`cd "${cwd}"\r`);
    }
}

/**
 * Shell inside the container of a service (docker compose exec)
 */
export class ContainerTerminal extends InteractiveTerminal {
    constructor(
        server : DockgeServer, name : string, args : string[], cwd : string,
        readonly session : { endpoint : string, stackName : string, serviceName : string, index : number, user : string }
    ) {
        super(server, name, "docker", args, cwd);
    }

    /**
     * Open sessions of a service
     */
    static list(endpoint : string, stackName : string, serviceName : string) : { index : number, user : string }[] {
        return [ ...Terminal.terminalMap.values() ]
            .filter((terminal) : terminal is ContainerTerminal => terminal instanceof ContainerTerminal)
            .map((terminal) => terminal.session)
            .filter((session) => session.endpoint === endpoint && session.stackName === stackName && session.serviceName === serviceName)
            .map(({ index, user }) => ({ index,
                user }))
            .sort((a, b) => a.index - b.index);
    }
}

/**
 * Console: shell in the container of Dockge, in the stacks folder or in the folder of a stack
 */
export class MainTerminal extends InteractiveTerminal {
    constructor(server : DockgeServer, name : string, cwd : string = server.stacksDir) {
        let shell;

        // Throw an error if console is not enabled
        if (!server.config.enableConsole) {
            throw new Error("Console is not enabled.");
        }

        if (os.platform() === "win32") {
            if (commandExistsSync("pwsh.exe")) {
                shell = "pwsh.exe";
            } else {
                shell = "powershell.exe";
            }
        } else {
            shell = "bash";
        }
        super(server, name, shell, [], cwd);
        // Without a UTF-8 locale the editors do not show accented letters
        this.env = {
            ...process.env,
            LANG: process.env.LANG || "C.UTF-8",
        };
    }
}
