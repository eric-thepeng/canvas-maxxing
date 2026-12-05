import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ClaudeInfo } from "../shared/types.js";

const execFileAsync = promisify(execFile);

export async function detectClaude(): Promise<ClaudeInfo> {
  const bin = process.env.AICANVAS_CLAUDE_BIN || "claude";
  try {
    const { stdout, stderr } = await execFileAsync(bin, ["--version"], { timeout: 12_000 });
    const version = (stdout || stderr).trim().split("\n")[0]?.trim();
    return { available: true, version: version || "installed", path: bin };
  } catch {
    return { available: false, path: bin };
  }
}
