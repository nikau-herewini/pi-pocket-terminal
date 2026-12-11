/**
 * @title Terminal
 * A terminal in the browser: persistent shells in tabs, run inside this server, for the owner alone.
 */
import { randomUUID } from "node:crypto";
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
 * One terminal tab: a PTY, output that has not gone to browsers yet, the recent tail for a page that
 * attaches late, and how much output has ever gone out, so pages can resync exactly.
 */
type Term = {
    id: string;
    pty: Pty;
    /** Output not yet sent as an event. */
    pending: string;
    /** The most recent output, for a page that opens later. Kept under MAX_TAIL. */
    tail: string;
    /** The number of output characters ever sent as events, so a page can tell what it missed. */
    sent: number;
    exited: number | null;
    /** The pending flush timer, if any: output coalesces into one event per FLUSH_MS. */
    flush: ReturnType<typeof setTimeout> | null;
};

/** How much output a terminal keeps for a page that attaches late. */
const MAX_TAIL = 256 * 1024;
/** Output coalesces for this long before it goes to the browser as one event. */
const FLUSH_MS = 80;
/** Output that no browser took, kept at most: a tab that never reads drops the rest. */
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
    const terms = new Map<string, Term>();

    /** Sends what a terminal has not sent yet, as one event. Coalescing keeps us inside the event limits. */
    function scheduleFlush(term: Term) {
        if (term.flush !== null) {
            return;
        }

        term.flush = setTimeout(() => {
            term.flush = null;
            const data = term.pending;

            if (data.length > 0) {
                term.pending = "";
                term.sent += data.length;
                web.send("out", { id: term.id, data, sent: term.sent });
            }
        }, FLUSH_MS);
        term.flush.unref?.();
    }

    function append(term: Term, data: string) {
        term.tail += data;
        term.pending += data;

        if (term.tail.length > MAX_TAIL) {
            term.tail = term.tail.slice(-MAX_TAIL);
        }

        if (term.pending.length > MAX_PENDING) {
            term.pending = term.pending.slice(-MAX_PENDING);
        }

        scheduleFlush(term);
    }

    function kill(id: string) {
        const term = terms.get(id);

        if (term === undefined) {
            return false;
        }

        terms.delete(id);

        if (term.flush !== null) {
            clearTimeout(term.flush);
        }

        try {
            term.pty.kill();
        } catch {
            // Already gone.
        }

        return true;
    }

    function create(cols: number, rows: number) {
        const id = randomUUID();
        const shell = pty!.spawn(SHELL, [], {
            name: "xterm-256color",
            cols: Math.min(Math.max(cols, 2), 500),
            rows: Math.min(Math.max(rows, 2), 200),
            cwd: homedir(),
            env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
        });

        const term: Term = { id, pty: shell, pending: "", tail: "", sent: 0, exited: null, flush: null };
        terms.set(id, term);

        shell.onData((data) => append(term, data));
        shell.onExit(({ exitCode }) => {
            term.exited = exitCode;
            // Let the last output go first, then say so.
            scheduleFlush(term);
            setTimeout(() => {
                web.send("exit", { id: term.id, exitCode });
            }, FLUSH_MS * 2).unref?.();
        });

        return { id, shell: SHELL, cwd: homedir() };
    }

    // Every route is for the owner alone, which is the default access.

    if (pty === null) {
        web.route("GET", "health", () => ({ ok: false, error: "node-pty vendor missing", host: hostname() }));
        web.client("terminal");
        web.onDispose(() => {});

        return;
    }

    web.route("GET", "health", () => ({ ok: true, host: hostname(), shell: SHELL, terms: terms.size }));

    web.route("GET", "terms", () => ({
        shell: SHELL,
        cwd: homedir(),
        terms: [...terms.values()].map(({ id, exited }) => ({ id, exited })),
    }));

    web.route("POST", "terms", ({ body }) => {
        const { cols, rows } = (body ?? {}) as { cols?: number; rows?: number };

        return create(Number(cols) || 80, Number(rows) || 24);
    });

    /** What a page needs when it (re)opens a terminal: the recent tail and the sent count, to resync. */
    web.route("GET", "terms/:id", ({ params }) => {
        const term = terms.get(params.id ?? "");

        if (term === undefined) {
            throw web.error(404, "No such terminal");
        }

        return { id: term.id, data: term.tail, sent: term.sent, exited: term.exited };
    });

    web.route("POST", "terms/:id/input", ({ params, body }) => {
        const term = terms.get(params.id ?? "");
        const data = (body as { data?: string } | undefined)?.data;

        if (term === undefined || term.exited !== null) {
            throw web.error(404, "No such terminal");
        }

        if (typeof data === "string" && data.length > 0 && data.length <= 64 * 1024) {
            term.pty.write(data);
        }

        return {};
    });

    web.route("POST", "terms/:id/resize", ({ params, body }) => {
        const term = terms.get(params.id ?? "");
        const { cols, rows } = (body ?? {}) as { cols?: number; rows?: number };

        if (term === undefined) {
            throw web.error(404, "No such terminal");
        }

        term.pty.resize(Math.min(Math.max(Number(cols) || 80, 2), 500), Math.min(Math.max(Number(rows) || 24, 2), 200));

        return {};
    });

    web.route("POST", "terms/:id/kill", ({ params }) => {
        if (!kill(params.id ?? "")) {
            throw web.error(404, "No such terminal");
        }

        return {};
    });

    web.client("terminal");

    // A version that is replaced or turned off leaves no shells and no timers behind.
    web.onDispose(() => {
        for (const id of [...terms.keys()]) {
            kill(id);
        }
    });
}