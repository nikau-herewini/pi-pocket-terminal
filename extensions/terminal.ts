/**
 * @title Terminal
 * A terminal in the browser: one persistent shell in the server, for the owner alone.
 */
import { hostname, homedir } from "node:os";
import { createRequire } from "node:module";
import type { Web } from "./_pocket.d.ts";

/** One slice of a terminal's PTY API that this module uses. */
type Pty = {
    write(data: string): void;
    resize(cols: number, rows: number): void;
    kill(signal?: string): void;
    onData(run: (data: string) => void): void;
    onExit(run: (event: { exitCode: number }) => void): void;
};

/**
 * The shell: output that has not gone to browsers yet, the recent tail for a page that opens late,
 * and how much output has ever gone out, so pages can resync exactly.
 */
type Term = {
    pty: Pty;
    /** Output not yet sent as an event. */
    pending: string;
    /** The most recent output, for a page that opens late. Kept under MAX_TAIL. */
    tail: string;
    /** The number of output characters ever sent as events, so a page can tell what it missed. */
    sent: number;
    exited: number | null;
    /** The pending flush timer, if any: output coalesces into one event per FLUSH_MS. */
    flush: ReturnType<typeof setTimeout> | null;
};

/** How much output the shell keeps for a page that opens late. */
const MAX_TAIL = 256 * 1024;
/** Output coalesces for this long before it goes to the browser as one event. */
const FLUSH_MS = 80;
/** Output that no browser took, kept at most: a page that never reads drops the rest. */
const MAX_PENDING = 1024 * 1024;

const SHELL = process.env.SHELL && process.env.SHELL.length > 0 ? process.env.SHELL : "/bin/bash";

/**
 * Loads the vendored node-pty (extensions/terminal-pty/, produced by scripts/vendor-deps.mjs).
 * Returns null when the vendor folder is missing or its binary does not fit this machine.
 */
function loadPty(): { spawn(file: string, args: string[], opt: object): Pty } | null {
    try {
        const require = createRequire(import.meta.url);

        return require("./terminal-pty/lib/index.js");
    } catch {
        return null;
    }
}

export const pocketApi = 1;

export default function createTerminal(_host: unknown, web: Web) {
    const pty = loadPty();

    // Every route is for the owner alone, which is the default access.

    if (pty === null) {
        web.route("GET", "health", () => ({ ok: false, error: "node-pty vendor missing", host: hostname() }));
        web.client("terminal-browser");

        return;
    }

    let term: Term | null = null;

    /** Sends what the shell has not sent yet, as one event. Coalescing keeps us inside the event limits. */
    function scheduleFlush() {
        if (term === null || term.flush !== null) {
            return;
        }

        term.flush = setTimeout(() => {
            if (term === null) {
                return;
            }

            term.flush = null;
            const data = term.pending;

            if (data.length > 0) {
                term.pending = "";
                term.sent += data.length;
                web.send("out", { data, sent: term.sent });
            }
        }, FLUSH_MS);
        term.flush.unref?.();
    }

    function append(data: string) {
        if (term === null) {
            return;
        }

        term.tail += data;
        term.pending += data;

        if (term.tail.length > MAX_TAIL) {
            term.tail = term.tail.slice(-MAX_TAIL);
        }

        if (term.pending.length > MAX_PENDING) {
            term.pending = term.pending.slice(-MAX_PENDING);
        }

        scheduleFlush();
    }

    function stop() {
        if (term === null) {
            return;
        }

        if (term.flush !== null) {
            clearTimeout(term.flush);
        }

        try {
            term.pty.kill();
        } catch {
            // Already gone.
        }

        term = null;
    }

    function start(cols: number, rows: number) {
        stop();

        const shell = pty.spawn(SHELL, [], {
            name: "xterm-256color",
            cols: Math.min(Math.max(cols, 2), 500),
            rows: Math.min(Math.max(rows, 2), 200),
            cwd: homedir(),
            env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
        });

        term = { pty: shell, pending: "", tail: "", sent: 0, exited: null, flush: null };

        shell.onData((data) => append(data));
        shell.onExit(({ exitCode }) => {
            if (term === null) {
                return;
            }

            term.exited = exitCode;
            // Let the last output go first, then say so.
            scheduleFlush();
            setTimeout(() => {
                web.send("exit", { exitCode });
            }, FLUSH_MS * 2).unref?.();
        });

        return { shell: SHELL, cwd: homedir() };
    }

    web.route("GET", "health", () => ({
        ok: true,
        host: hostname(),
        shell: SHELL,
        running: term !== null,
        exited: term?.exited ?? null,
    }));

    web.route("POST", "start", ({ body }) => {
        const { cols, rows } = (body ?? {}) as { cols?: number; rows?: number };

        return start(Number(cols) || 80, Number(rows) || 24);
    });

    /** What a page needs when it opens: the recent tail and the sent count, to resync. */
    web.route("GET", "snapshot", () => {
        if (term === null) {
            throw web.error(404, "No shell yet");
        }

        return { data: term.tail, sent: term.sent, exited: term.exited };
    });

    web.route("POST", "input", ({ body }) => {
        const data = (body as { data?: string } | undefined)?.data;

        if (term === null || term.exited !== null) {
            throw web.error(404, "No shell");
        }

        if (typeof data === "string" && data.length > 0 && data.length <= 64 * 1024) {
            term.pty.write(data);
        }

        return {};
    });

    web.route("POST", "resize", ({ body }) => {
        const { cols, rows } = (body ?? {}) as { cols?: number; rows?: number };

        if (term === null) {
            throw web.error(404, "No shell");
        }

        term.pty.resize(Math.min(Math.max(Number(cols) || 80, 2), 500), Math.min(Math.max(Number(rows) || 24, 2), 200));

        return {};
    });

    web.route("POST", "stop", () => {
        stop();

        return {};
    });

    web.client("terminal-browser");

    // A version that is replaced or turned off leaves no shell and no timer behind.
    web.onDispose(() => stop());
}