import { ChildProcessByStdio, spawn } from "child_process";
import { randomUUID } from "crypto";
import path from "path";
import { Readable } from "stream";
import { log } from "./log";
import { ValidationError } from "./util-server";

/** Data of one answer: they travel through socket.io (also from the agents), in base64 */
const CHUNK_BYTES = 512 * 1024;
/** The browser keeps the archive in memory until the end */
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024;
const IDLE_MS = 2 * 60 * 1000;
const MAX_ACTIVE = 5;

interface ArchiveDownload {
    child : ChildProcessByStdio<null, Readable, Readable>;
    chunks : AsyncIterator<Buffer>;
    exit : Promise<number | null>;
    stderr : string;
    sent : number;
    reading : boolean;
    timer? : NodeJS.Timeout;
}

const active = new Map<string, ArchiveDownload>();

function keepAlive(id : string, download : ArchiveDownload) {
    clearTimeout(download.timer);
    download.timer = setTimeout(() => cancelArchive(id), IDLE_MS);
    download.timer.unref();
}

/**
 * Start a .tar.gz of a folder. Nothing is written on the disk: tar goes on only while the data is read.
 * Links are stored as links, never followed; mounted datasets are included, their .zfs folders are not.
 * @param folder Absolute path, already checked by the caller
 * @param name Name of the folder in the archive
 */
export function startArchive(folder : string, name : string) : { id : string, fileName : string } {
    if (active.size >= MAX_ACTIVE) {
        throw new ValidationError("Too many downloads in progress: try again later");
    }
    const child = spawn("tar", [ "-c", "-z", "--exclude=.zfs", "-f", "-", "-C", path.dirname(folder), "--", path.basename(folder) ], {
        stdio: [ "ignore", "pipe", "pipe" ],
        env: {
            ...process.env,
            LC_ALL: "C.UTF-8",
        },
    });
    const id = randomUUID();
    const download : ArchiveDownload = {
        child,
        chunks: child.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>,
        exit: new Promise((resolve) => {
            child.on("error", (e) => {
                download.stderr += e.message;
                resolve(null);
            });
            child.on("close", (code) => resolve(code));
        }),
        stderr: "",
        sent: 0,
        reading: false,
    };
    child.stderr.on("data", (data) => {
        download.stderr = (download.stderr + data).slice(-2000);
    });
    active.set(id, download);
    keepAlive(id, download);
    log.info("files", `Archive of ${folder} started`);
    return {
        id,
        fileName: `${name}.tar.gz`,
    };
}

/**
 * Next part of the archive. The download ends with done: true, or with an error.
 */
export async function readArchive(id : unknown) : Promise<{ data : Buffer, done : boolean }> {
    const download = typeof id === "string" ? active.get(id) : undefined;
    if (!download || typeof id !== "string") {
        throw new ValidationError("This download is no longer active: start it again");
    }
    if (download.reading) {
        throw new ValidationError("The previous part is still being read");
    }
    download.reading = true;
    clearTimeout(download.timer);
    try {
        const parts : Buffer[] = [];
        let size = 0;
        let done = false;
        while (size < CHUNK_BYTES) {
            const next = await download.chunks.next();
            if (next.done) {
                done = true;
                break;
            }
            parts.push(next.value);
            size += next.value.length;
        }
        if (done) {
            const code = await download.exit;
            // 1: some files changed while they were read, normal for a running service
            if (code !== 0 && code !== 1) {
                throw new ValidationError(`The archive is not complete: ${download.stderr.trim() || "tar was stopped"}`);
            }
        }
        download.sent += size;
        if (download.sent > MAX_ARCHIVE_BYTES) {
            throw new ValidationError(`The archive is larger than ${MAX_ARCHIVE_BYTES / 1024 / 1024 / 1024} GiB: download the subfolders one by one`);
        }
        if (done) {
            active.delete(id);
        } else if (active.has(id)) {
            keepAlive(id, download);
        }
        return {
            data: Buffer.concat(parts),
            done,
        };
    } catch (e) {
        cancelArchive(id);
        throw e;
    } finally {
        download.reading = false;
    }
}

export function cancelArchive(id : unknown) {
    const download = typeof id === "string" ? active.get(id) : undefined;
    if (!download) {
        return;
    }
    active.delete(id as string);
    clearTimeout(download.timer);
    download.child.kill("SIGKILL");
}
