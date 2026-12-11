# pi-pocket-terminal

A [Pi Pocket](https://github.com/nikau-herewini) extension: a terminal in the web UI. Shells run in tabs
inside the Pi Pocket server, with a real PTY, so `vim`, `top`, and colors work. Built for phones and
desktops: a compact key row (Ctrl, Esc, Tab, arrows) appears for touch screens.

## What it does

- A **Terminal** page on the rail, with one tab per shell.
- Shells are persistent PTYs in the server: closing or reloading the page keeps them; a server restart
  starts fresh.
- Output streams to the browser as events; a page that opens later resyncs from the server's tail.
- **Owner only**: the routes and the page belong to the deployment owner, by the extension API's default.
- V1 scope is the terminal itself: tabs, PTY, streaming, and the mobile key row. No settings sheet,
  file transfer, or snippets yet.

## Layout

```
extensions/
  terminal.ts          the server module (drop-in)
  terminal/            the browser module: index.js, style.css, vendored xterm
  terminal-pty/        vendored @lydell/node-pty-linux-x64 (CJS lib + prebuilt pty.node)
scripts/
  vendor-deps.mjs      re-vendors the dependencies, pinned by version and SHA-256
```

Dependencies are vendored and committed, pinned by version and SHA-256 in
`scripts/vendor-deps.mjs`. Nothing is downloaded at run time.

| Dependency | Version | Purpose |
| --- | --- | --- |
| `@lydell/node-pty-linux-x64` | 1.2.0-beta.18 | PTY with a prebuilt binary (linux-x64 only) |
| `@xterm/xterm` | 6.0.0 | Terminal emulator, bundled to ESM |
| `@xterm/addon-fit` | 0.11.0 | Fits the emulator to its holder |

The PTY binary is linux-x64 only. On other platforms `terminal.ts` still loads, and the page says the
vendor is missing.

## Install (drop-in)

1. Copy `extensions/terminal.ts`, `extensions/terminal/`, and `extensions/terminal-pty/` into your
   Pi Pocket drop-in folder (`~/.pi-pocket/extensions/`, or `extensions/` in `PI_POCKET_DIR`).
2. In Pi Pocket, open Menu -> Extensions, find **Terminal**, and turn it on.
3. Open the **Terminal** button on the rail.

Only the owner can turn a drop-in on, and only the owner sees the page.

## Development

- `node scripts/vendor-deps.mjs` re-downloads and re-bundles the pinned dependencies. It needs npm and
  network access once; the result is committed.
- Editing a module file reloads it about 300 ms after you save. A reload kills the running shells,
  because they live in the server process.

## Gallery publishing

The module is shaped for the gallery: plain files, no `node_modules`, nothing fetched at run time, and
dependencies pinned by hash in the vendor script. A gallery entry would pin the files at a commit; the
prebuilt `pty.node` binary is part of the committed tree, so its SHA-256 is fixed by the entry.

## License

MIT. See [LICENSE](LICENSE). Vendored code keeps its own licenses: xterm.js (MIT, Microsoft Corporation)
and node-pty (MIT, Microsoft Corporation / Simon Lydell / contributors).