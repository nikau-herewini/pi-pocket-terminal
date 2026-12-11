// Terminal's browser module: a rail button and a page with the shell `terminal.ts` runs. The app loads
// this module and calls its default export with `pocket`, the app's API for extensions.

export const pocketApi = 1;

import { Terminal, FitAddon } from "./xterm.mjs";

/** A terminal prompt glyph, as a 24x24 stroked path like the app's own icons. */
const TERMINAL_ICON = "M4 17l6-5-6-5M12 19h8";

export default function setup(pocket) {
    const { html, useEffect, useRef, useState } = pocket;

    pocket.style("xterm.css");
    pocket.style("style.css");

    /** The page: one xterm for the shell, and a Restart button once the shell exits. */
    function TerminalPage() {
        const [phase, setPhase] = useState("boot"); // boot | live | error
        const [error, setError] = useState(null);
        const [exited, setExited] = useState(null);
        const holder = useRef(null);
        const entry = useRef(null); // { term, fit, buffered, synced }

        /** Sends keys to the shell, ignoring failures: the page shows the shell state anyway. */
        const send = (data) => {
            pocket.api("input", { data }).catch(() => {});
        };

        /** Puts an xterm in its holder and resyncs it with the shell's recent output. */
        const attach = async () => {
            const el = holder.current;

            if (el === null) {
                return;
            }

            let e = entry.current;

            if (e === null) {
                const term = new Terminal({
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                    fontSize: 13,
                    scrollback: 5000,
                    cursorBlink: true,
                    convertEol: false,
                    theme: {
                        background: "#101014",
                        foreground: "#e8e8ea",
                        cursor: "#7aa2f7",
                        selectionBackground: "#33406688",
                    },
                });
                const fit = new FitAddon();
                term.loadAddon(fit);
                term.open(el);
                e = { term, fit, buffered: [], synced: false };
                entry.current = e;

                term.onData(send);
                term.onResize(({ cols, rows }) => {
                    pocket.api("resize", { cols, rows }).catch(() => {});
                });
            }

            try {
                const snap = await pocket.api("snapshot");
                e.term.reset();
                e.term.write(snap.data);

                // Events that arrived while the snapshot was in flight: keep what it does not cover.
                for (const event of e.buffered) {
                    if (event.sent > snap.sent) {
                        e.term.write(event.data);
                    }
                }

                e.buffered = [];
                e.synced = true;
                setExited(snap.exited);
            } catch (failure) {
                setError(failure.message);
                setPhase("error");
            }

            requestAnimationFrame(() => {
                try {
                    e.fit.fit();
                } catch {
                    // The holder may have no size yet.
                }
            });
        };

        const startShell = async () => {
            try {
                await pocket.api("start", { cols: 80, rows: 24 });
                setError(null);
                setExited(null);
                setPhase("live");
                await attach();
            } catch (failure) {
                setError(failure.message);
                setPhase("error");
            }
        };

        // First paint: attach to the shell that already runs, or start one.
        useEffect(() => {
            let live = true;

            (async () => {
                try {
                    const health = await pocket.api("health");

                    if (!health.ok) {
                        throw new Error(health.error ?? "The terminal is not ready");
                    }

                    if (!live) {
                        return;
                    }

                    if (health.running) {
                        setPhase("live");
                        await attach();
                    } else {
                        await startShell();
                    }
                } catch (failure) {
                    if (live) {
                        setError(failure.message);
                        setPhase("error");
                    }
                }
            })();

            return () => {
                live = false;
            };
        }, []);

        // One persistent listener for all output. Events that arrive before the first snapshot wait in
        // the buffer; the snapshot then drops what it already covers.
        useEffect(() => {
            return pocket.on("out", ({ data, sent }) => {
                const e = entry.current;

                if (e === null) {
                    return;
                }

                if (e.synced) {
                    e.term.write(data);
                } else {
                    e.buffered.push({ data, sent });
                }
            });
        }, []);

        // The shell says when it exits.
        useEffect(() => {
            return pocket.on("exit", ({ exitCode }) => setExited(exitCode));
        }, []);

        // Keep the terminal the size of its holder.
        useEffect(() => {
            if (phase !== "live") {
                return;
            }

            const fit = () => {
                try {
                    entry.current?.fit.fit();
                } catch {
                    // Ignore: the holder may be hidden.
                }
            };

            const observer = new ResizeObserver(fit);

            if (holder.current !== null) {
                observer.observe(holder.current);
            }

            window.addEventListener("resize", fit);
            fit();

            return () => {
                observer.disconnect();
                window.removeEventListener("resize", fit);
            };
        }, [phase]);

        // Attach once the holder is on screen: startShell may have run before this phase rendered.
        useEffect(() => {
            if (phase === "live") {
                void attach();
            }
        }, [phase]);

        if (phase === "error") {
            return html`<div class="error-box">${error}</div>
                <button class="button" onClick=${startShell}>Try again</button>`;
        }

        if (phase === "boot") {
            return html`<${pocket.Loader} label="Starting the terminal" />`;
        }

        return html`<div class="pmt-page">
            <div class="pmt-body">
                <div
                    class="pmt-holder"
                    ref=${(node) => {
                        holder.current = node;
                    }}
                />
            </div>
            ${exited !== null
                ? html`<div class="pmt-exit">
                      <span class="muted small">Shell exited with code ${exited}.</span>
                      <button class="button" onClick=${startShell}>Restart</button>
                  </div>`
                : ""}
        </div>`;
    }

    pocket.page({ id: "terminal", title: "Terminal", component: TerminalPage, escape: false });
    pocket.rail({ id: "terminal", title: "Terminal", iconPath: TERMINAL_ICON, page: "terminal" });
    pocket.launcher({ id: "terminal", label: "Terminal", detail: "shell in the server", iconPath: TERMINAL_ICON, page: "terminal" });
}