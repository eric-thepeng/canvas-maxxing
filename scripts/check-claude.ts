import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const bin = process.env.AICANVAS_CLAUDE_BIN || "claude";
const probe = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 20_000 });
if (probe.error || probe.status !== 0) {
  console.log(`Claude Code is not runnable via "${bin}". Skipping flag check.`);
  process.exit(0);
}
console.log((probe.stdout || probe.stderr).trim());

const help = spawnSync(bin, ["--help"], { encoding: "utf8", timeout: 20_000 });
const text = `${help.stdout}\n${help.stderr}`;
const flags = [
  "--input-format",
  "--output-format",
  "--include-partial-messages",
  "--mcp-config",
  "--permission-prompt-tool",
  "--permission-mode",
  "--append-system-prompt",
  "--append-system-prompt-file",
  "--resume",
  "--verbose",
];
const missing = flags.filter((flag) => {
  if (flag === "--append-system-prompt-file") {
    return !text.includes(flag) && !text.includes("--append-system-prompt[-file]");
  }
  return !text.includes(flag);
});
if (missing.length) {
  console.error(`claude --help is missing: ${missing.join(", ")}`);
  process.exit(1);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aicanvas-flag-"));
const mcp = path.join(dir, "mcp.json");
const prompt = path.join(dir, "prompt.txt");
fs.writeFileSync(
  mcp,
  JSON.stringify({
    mcpServers: {
      aicanvas: { type: "http", url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer test" } },
    },
  }),
);
fs.writeFileSync(prompt, "Pin keep-worthy artifacts.");

const run = spawnSync(
  bin,
  [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-mode",
    "default",
    "--permission-prompt-tool",
    "mcp__aicanvas__permission_prompt",
    "--mcp-config",
    mcp,
    "--append-system-prompt-file",
    prompt,
  ],
  { encoding: "utf8", timeout: 20_000, input: "" },
);
const output = `${run.stdout}\n${run.stderr}`;
if (/unknown (option|flag)|unrecognized option/i.test(output)) {
  console.error(output);
  process.exit(1);
}
console.log(
  run.status == null
    ? "Flags accepted (the process waited for a prompt, then the check timed out)."
    : `Flags accepted (exit ${run.status}). No logged-in turn was run.`,
);
if (output.trim()) console.log(output.trim().slice(0, 800));
