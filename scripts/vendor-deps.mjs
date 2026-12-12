/**
 * Vendors the module's dependencies into `extensions/`, pinned by version and SHA-256.
 *
 * Run from the repository root: `node scripts/vendor-deps.mjs`
 *
 * It downloads each tarball over https from registry.npmjs.org, checks its SHA-256 against
 * the pin below, and unpacks it into the drop-in folder layout:
 *
 *   extensions/terminal-pty/    @lydell/node-pty-linux-x64 (CJS lib + prebuilt pty.node)
 *   extensions/terminal-browser/xterm.mjs     an esbuild ESM bundle of @xterm/xterm + @xterm/addon-fit
 *   extensions/terminal-browser/xterm.css     the xterm stylesheet
 *
 * Commit the result: the gallery pins files by commit, so nothing is fetched at run time.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(ROOT, "extensions");

const PINS = {
    pty: {
        package: "@lydell/node-pty-linux-x64",
        version: "1.2.0-beta.18",
        sha256: "194cf4d5982f98ef5569911577f145768aeb2b3d166b2e7e6e4d222ce2359a7b",
        // The linux-x64 slice of node-pty (https://github.com/microsoft/node-pty, MIT),
        // reduced to prebuilt binaries by Simon Lydell (https://github.com/lydell/node-pty).
    },
    xterm: {
        package: "@xterm/xterm",
        version: "6.0.0",
        sha256: "908e66e04af6c8dc6b00dd3b54de088e2e81e5ed866284fd6c2fb3c2d1c7a3f6",
    },
    addonFit: {
        package: "@xterm/addon-fit",
        version: "0.11.0",
        sha256: "26003b4517a132b64e4ff228fd88a5fda3fff5e606c76093f6dcff772e9ecec0",
    },
};

const tarball = (pin) => `https://registry.npmjs.org/${pin.package}/-/${pin.package.split("/")[1]}-${pin.version}.tgz`;

async function fetchVerified(url, sha256) {
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`${url}: HTTP ${res.status}`);
    }

    const bytes = new Uint8Array(await res.arrayBuffer());
    const hash = createHash("sha256").update(bytes).digest("hex");

    if (hash !== sha256) {
        throw new Error(`${url}: sha256 ${hash}, pinned ${sha256}`);
    }

    return Buffer.from(bytes);
}

function unpack(tgz, dest) {
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    execFileSync("tar", ["xzf", "-", "-C", dest, "--strip-components=1"], { input: tgz });
}

async function main() {
    // 1. node-pty, vendored whole: its lib requires its own prebuilds by relative path.
    const pty = PINS.pty;
    const ptyTgz = await fetchVerified(tarball(pty), pty.sha256);
    const ptyDest = join(EXT, "terminal-pty");
    unpack(ptyTgz, ptyDest);
    console.log(`vendored ${pty.package}@${pty.version} -> extensions/terminal-pty/`);

    // 2. xterm + addon-fit: bundle to one ESM file with esbuild (from a scratch install).
    const scratch = mkdtempSync(join(tmpdir(), "pmt-xterm-"));

    try {
        writeFileSync(
            join(scratch, "package.json"),
            JSON.stringify({ name: "pmt-xterm-build", private: true, type: "module" }),
        );
        writeFileSync(
            join(scratch, "entry.mjs"),
            'export { Terminal } from "@xterm/xterm";\nexport { FitAddon } from "@xterm/addon-fit";\n',
        );
        execFileSync("npm", ["install", "--no-audit", "--no-fund", `@xterm/xterm@${PINS.xterm.version}`, `@xterm/addon-fit@${PINS.addonFit.version}`], {
            cwd: scratch,
            stdio: "inherit",
        });
        execFileSync(
            "npx",
            [
                "esbuild",
                "entry.mjs",
                "--bundle",
                "--format=esm",
                "--minify",
                "--legal-comments=none",
                `--outfile=${join(EXT, "terminal-browser", "xterm.mjs")}`,
            ],
            { cwd: scratch, stdio: "inherit" },
        );

        const css = readFileSync(join(scratch, "node_modules/@xterm/xterm/css/xterm.css"), "utf8");
        writeFileSync(join(EXT, "terminal-browser", "xterm.css"), `/* Vendored from @xterm/xterm@${PINS.xterm.version}, css/xterm.css. */\n${css}`);
        console.log("bundled @xterm/xterm + @xterm/addon-fit -> extensions/terminal-browser/xterm.mjs, xterm.css");
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }

    console.log("done");
}

main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});