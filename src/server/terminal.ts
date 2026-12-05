import type { PermissionMode } from "../shared/types.js";
import type { IPty } from "node-pty";

export function buildInteractiveArgs(opts: {
  mcpConfigPath: string;
  promptPath: string;
  permissionMode: PermissionMode;
}): string[] {
  const args = [
    "--mcp-config",
    opts.mcpConfigPath,
    "--append-system-prompt-file",
    opts.promptPath,
    "--permission-mode",
    opts.permissionMode,
  ];
  if (opts.permissionMode === "bypassPermissions") args.push("--dangerously-skip-permissions");
  return args;
}

export interface TerminalSession {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  dispose(): void;
}

export async function attachTerminal(
  send: (message: unknown) => void,
  opts: { cwd: string; bin: string; args: string[] },
): Promise<TerminalSession> {
  let pty: typeof import("node-pty");
  try {
    pty = await import("node-pty");
  } catch {
    send({
      type: "error",
      message:
        "The embedded terminal needs the optional node-pty package. Install it with npm install node-pty, then restart AI Canvas.",
    });
    return noopTerminal();
  }

  let term: IPty;
  try {
    term = pty.spawn(opts.bin, opts.args, {
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      cwd: opts.cwd,
      env: process.env,
    });
  } catch (error) {
    send({
      type: "error",
      message: error instanceof Error ? error.message : "Could not start the Claude Code terminal.",
    });
    return noopTerminal();
  }

  term.onData((data) => send({ type: "data", data }));
  term.onExit(({ exitCode }) => send({ type: "exit", exitCode }));
  return {
    write(data: string) {
      term.write(data);
    },
    resize(cols: number, rows: number) {
      term.resize(Math.max(2, cols), Math.max(2, rows));
    },
    dispose() {
      try {
        term.kill();
      } catch {
        /* already closed */
      }
    },
  };
}

function noopTerminal(): TerminalSession {
  return { write() {}, resize() {}, dispose() {} };
}
