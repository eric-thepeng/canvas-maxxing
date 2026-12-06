#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const index = path.join(root, "dist/client/index.html");

if (!existsSync(index)) {
  process.stderr.write("Building the UI (first run)…\n");
  const vite = path.join(root, "node_modules/vite/bin/vite.js");
  const built = spawnSync(process.execPath, [vite, "build"], { cwd: root, stdio: "inherit" });
  if (built.status !== 0) process.exit(built.status ?? 1);
}

const cli = path.join(root, "src/server/cli.ts");
// Resolve tsx from this package, not from the user's project (cwd), so `aicanvas`
// works in directories that don't have tsx installed.
const tsx = import.meta.resolve("tsx");
const child = spawnSync(process.execPath, ["--import", tsx, cli, ...process.argv.slice(2)], {
  cwd: process.cwd(),
  stdio: "inherit",
});
process.exit(child.status ?? 1);
