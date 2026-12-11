// Terminal's browser module: a rail button and a page with the shells `terminal.ts` runs. Each tab is a
// persistent PTY on the server; output streams in as events, keys go out as route calls. The app loads this
// module and calls its default export with `pocket`, the app's API for extensions.

export const pocketApi = 1;

import { Terminal, FitAddon } from "./xterm.mjs";

/** A terminal prompt glyph, as a 24x24 stroked path like the app's own icons. */
const TERMINAL_ICON = "M4 17l6-5-6-5M12 19h8";

export default function setup(pocket) {
    const { html, useEffect, useRef, useState } = pocket;

    pocket.style("xterm.css");
    pocket.style("style.css");

    /** Sends keys to one terminal, ignoring failures: the tab shows the shell state anyway. */
    const send = (id, data) => {
        pocket.api(`terms/${id}/input`, { data }).catch(() => {});
    };

    /** The page: a tab bar, one xterm for the active tab, and a key row for touch screens. */
    function TerminalPage() {
        const [tabs, setTabs] = useState(null); // [{ id, title, exited }]
        const [active, setActive] = useState(null);
        const [error, setError] = useState(null);
        const holders = useRef(new Map()); // tab id -> the div that holds its xterm
        const terms = useRef(new Map()); // tab id -> { term, fit, buffered: [{ data, sent }], synced }
        const fitAddonOf = (id) => terms.current.get(id)?.fit;

        /** Opens one xterm in its holder, attaches it to the server terminal, and resyncs. */
        const attach = async (id) => {
            const holder = holders.current.get(id);

            if (holder === null || holder === undefined) {
                return;
            }

            let entry = terms.current.get(id);

            if (entry === undefined) {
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
                term.open(holder);
                entry = { term, fit, buffered: [], synced: false };
                terms.current.set(id, entry);

                term.onData((data) => send(id, data));
                term.onResize(({ cols, rows }) => {
                    pocket.api(`terms/${id}/resize`, { cols, rows }).catch(() => {});
                });
            }

            // Already live: one persistent listener writes to it. Only the first attach syncs.
            if (entry.synced) {
                return;
            }

            const { term } = entry;

            try {
                const snap = await pocket.api(`terms/${id}`);
                term.reset();
                term.write(snap.data);

                for (const event of entry.buffered) {
                    if (event.sent > snap.sent) {
                        term.write(event.data);
                    }
                }

                entry.buffered = [];
                entry.synced = true;

                if (snap.exited !== null) {
                    setTabs((now) => (now ?? []).map((tab) => (tab.id === id ? { ...tab, exited: snap.exited } : tab)));
                }
            } catch (failure) {
                setError(failure.message);
            } finally {
                requestAnimationFrame(() => {
                    try {
                        fitAddonOf(id)?.fit();
                    } catch {
                        // The holder may have no size yet.
                    }
                });
            }
        };

        const addTab = async () => {
            try {
                const created = await pocket.api("terms", { cols: 80, rows: 24 });
                setTabs((now) => [...(now ?? []), { id: created.id, title: `Shell ${(now?.length ?? 0) + 1}`, exited: null }]);
                setActive(created.id);
            } catch (failure) {
                setError(failure.message);
            }
        };

        const closeTab = async (id) => {
            try {
                await pocket.api(`terms/${id}/kill`, {}, { method: "POST" });
            } catch {
                // Already gone.
            }

            terms.current.get(id)?.term.dispose();
            terms.current.delete(id);
            holders.current.delete(id);

            setTabs((now) => {
                const next = (now ?? []).filter((tab) => tab.id !== id);

                if (active === id) {
                    setActive(next.length > 0 ? next[next.length - 1].id : null);
                }

                return next;
            });
        };

        // First paint: take the shells that already exist, or start one.
        useEffect(() => {
            let live = true;

            (async () => {
                try {
                    const health = await pocket.api("health");

                    if (!health.ok) {
                        throw new Error(health.error ?? "The terminal is not ready");
                    }

                    const list = await pocket.api("terms");

                    if (!live) {
                        return;
                    }

                    const found = list.terms.map((term, index) => ({ id: term.id, title: `Shell ${index + 1}`, exited: term.exited }));

                    if (found.length === 0) {
                        await addTab();
                    } else {
                        setTabs(found);
                        setActive(found[found.length - 1].id);
                    }

                    setError(null);
                } catch (failure) {
                    if (live) {
                        setError(failure.message);
                    }
                }
            })();

            return () => {
                live = false;
            };
        }, []);

        // One persistent listener for all output. Events for a tab that has not synced yet wait in its
        // buffer; the snapshot then drops what it already covers. Events for unknown tabs go nowhere:
        // attaching that tab fetches its tail from the server.
        useEffect(() => {
            return pocket.on("out", ({ id, data, sent }) => {
                const entry = terms.current.get(id);

                if (entry === undefined) {
                    return;
                }

                if (entry.synced) {
                    entry.term.write(data);
                } else {
                    entry.buffered.push({ data, sent });
                }
            });
        }, []);

        // Shells that exit say so.
        useEffect(() => {
            return pocket.on("exit", ({ id, exitCode }) => {
                setTabs((now) => (now ?? []).map((tab) => (tab.id === id ? { ...tab, exited: exitCode } : tab)));
            });
        }, []);

        // Keep the active terminal the size of its holder.
        useEffect(() => {
            if (active === null) {
                return;
            }

            const fit = () => {
                try {
                    fitAddonOf(active)?.fit();
                } catch {
                    // Ignore: the holder may be hidden.
                }
            };

            const observer = new ResizeObserver(fit);
            const holder = holders.current.get(active);

            if (holder !== undefined) {
                observer.observe(holder);
            }

            window.addEventListener("resize", fit);
            fit();

            return () => {
                observer.disconnect();
                window.removeEventListener("resize", fit);
            };
        }, [active, tabs]);

        // Attach the xterm when its holder appears, and when the active tab changes.
        useEffect(() => {
            if (active !== null) {
                void attach(active);
            }
        }, [active, tabs]);

        if (error !== null) {
            return html`<div class="error-box">${error}</div>
                <button class="button" onClick=${() => window.location.reload()}>Reload</button>`;
        }

        if (tabs === null) {
            return html`<${pocket.Loader} label="Starting the terminal" />`;
        }

        const activeTab = tabs.find((tab) => tab.id === active);

        return html`<div class="pmt-page">
            <div class="pmt-tabs">
                ${tabs.map(
                    (tab) => html`<div
                        class=${`pmt-tab${tab.id === active ? " on" : ""}`}
                        onClick=${() => setActive(tab.id)}
                        key=${tab.id}
                    >
                        <span class="pmt-tab-name">${tab.title}${tab.exited !== null ? ` (exited ${tab.exited})` : ""}</span>
                        <button
                            class="pmt-tab-close"
                            title="Close"
                            onClick=${(event) => {
                                event.stopPropagation();
                                closeTab(tab.id);
                            }}
                        >
                            x
                        </button>
                    </div>`,
                )}
                <button class="button pmt-new" onClick=${addTab}>
                    + New
                </button>
            </div>
            <div class="pmt-body">
                ${tabs.map(
                    (tab) => html`<div
                        class=${`pmt-holder${tab.id === active ? "" : " hidden"}`}
                        ref=${(node) => {
                            if (node !== null) {
                                holders.current.set(tab.id, node);
                            } else {
                                holders.current.delete(tab.id);
                            }
                        }}
                        key=${tab.id}
                    />`,
                )}
            </div>
            <${KeyRow}
                send=${(data) => {
                    if (active !== null) {
                        send(active, data);
                    }
                }}
            />
            ${activeTab !== undefined && activeTab.exited !== null
                ? html`<div class="muted small">Shell exited with code ${activeTab.exited}.</div>`
                : ""}
        </div>`;
    }

    /** Ctrl, Esc, Tab, arrows, and friends: keys a phone keyboard does not have. */
    function KeyRow({ send }) {
        const [ctrl, setCtrl] = useState(false);

        const press = (seq, ctrlSeq) => {
            send(ctrl ? (ctrlSeq ?? seq) : seq);
            setCtrl(false);
        };

        const key = (label, seq, ctrlSeq, title) => html`<button class="pmt-key" title=${title ?? label} onClick=${() => press(seq, ctrlSeq)}>
            ${label}
        </button>`;

        return html`<div class="pmt-keys">
            <button class=${`pmt-key${ctrl ? " on" : ""}`} onClick=${() => setCtrl(!ctrl)}>
                Ctrl
            </button>
            ${key("Esc", "\x1b")} ${key("Tab", "\t")} ${key("/", "/")} ${key("-", "-")} ${key("|", "|")} ${key("~", "~")}
            ${key("\u2190", "\x1b[D", "\x1b[1;5D")} ${key("\u2191", "\x1b[A", "\x1b[1;5A")} ${key("\u2193", "\x1b[B", "\x1b[1;5B")}
            ${key("\u2192", "\x1b[C", "\x1b[1;5C")}
            ${key("\u23ce", "\r", undefined, "Enter")} ${key("C-c", "\x03", undefined, "Interrupt")}
            ${key("C-d", "\x04", undefined, "EOF")} ${key("C-z", "\x1a", undefined, "Suspend")}
            ${ctrl
                ? html`<span class="muted small pmt-ctrl-hint">next key gets Ctrl</span>`
                : html`<span class="pmt-ctrl-hint"></span>`}
        </div>`;
    }

    pocket.page({ id: "terminal", title: "Terminal", component: TerminalPage, escape: false });
    pocket.rail({ id: "terminal", title: "Terminal", iconPath: TERMINAL_ICON, page: "terminal" });
    pocket.launcher({ id: "terminal", label: "Terminal", detail: "shells in the server", iconPath: TERMINAL_ICON, page: "terminal" });
}