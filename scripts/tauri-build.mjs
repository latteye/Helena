import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const homeDir = os.homedir();
const cwd = process.cwd();
const cargoHome = process.env.CARGO_HOME || path.join(homeDir, ".cargo");
const rustupHome = process.env.RUSTUP_HOME || path.join(homeDir, ".rustup");

// Most-specific prefixes first so Cargo registry and workspace paths map cleanly
// before falling back to the user's home directory.
const remaps = [
  [cargoHome, "/cargo"],
  [rustupHome, "/rustup"],
  [cwd, "/workspace"],
  [homeDir, "/home"],
];

const seen = new Set();
const remapFlags = [];
for (const [from, to] of remaps) {
  if (!from) continue;
  const normalized = path.resolve(from);
  if (seen.has(normalized)) continue;
  seen.add(normalized);
  remapFlags.push(`--remap-path-prefix=${normalized}=${to}`);
}

const existingRustFlags = (process.env.RUSTFLAGS || "").trim();
const combinedRustFlags = [existingRustFlags, ...remapFlags]
  .filter(Boolean)
  .join(" ");

const tauriBin = process.platform === "win32" ? "npx.cmd" : "npx";
const extraArgs = process.argv.slice(2);

const result = spawnSync(tauriBin, ["tauri", "build", ...extraArgs], {
  stdio: "inherit",
  env: {
    ...process.env,
    RUSTFLAGS: combinedRustFlags,
  },
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 0);
