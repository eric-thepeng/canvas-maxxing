import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { PermissionMode } from "../../shared/types.js";
import { StreamParser } from "../parser.js";
import { buildClaudeArgs, controlResponseLine, userMessageLine } from "../claude-args.js";
import type { AdapterHooks, AgentAdapter } from "./types.js";

export class ClaudeAdapter implements AgentAdapter {
  readonly kind = "claude" as const;
  private child: ChildProcessWithoutNullStreams | null = null;
  private parser = new StreamParser();
  private buffer = "";
  private disposed = false;
  private sessionId?: string;
  private resolveInit: () => void = () => {};
  private initPromise = this.resetInit();
  private resolveResult: () => void = () => {};
  private resultPromise: Promise<void> | null = null;

  constructor(
    private readonly hooks: AdapterHooks,
    private readonly opts: {
      bin: string;
      cwd: string;
      permissionMode: PermissionMode;
      mcpConfigPath: string;
      promptPath: string;
    },
  ) {}

  async start(resumeId?: string): Promise<void> {
    if (this.child && this.child.exitCode == null && !this.child.killed) return;
    this.initPromise = this.resetInit();
    const resume = resumeId && !resumeId.startsWith("mock_") ? resumeId : this.sessionId;
    const args = buildClaudeArgs({
      mcpConfigPath: this.opts.mcpConfigPath,
      appendPromptPath: this.opts.promptPath,
      permissionMode: this.opts.permissionMode,
      resumeId: resume && !resume.startsWith("mock_") ? resume : undefined,
    });
    this.child = spawn(this.opts.bin, args, {
      cwd: this.opts.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => this.hooks.onStderr(chunk));
    this.child.on("error", (error) => {
      this.hooks.onStderr(error.message);
      this.resolveInit();
      this.resolveResult();
    });
    this.child.on("exit", (code) => {
      this.hooks.onExit(code);
      this.resolveInit();
      this.resolveResult();
    });
    await Promise.race([this.initPromise, wait(20_000)]);
  }

  async send(text: string, images: { mime: string; base64: string }[] = []): Promise<void> {
    if (!this.child || this.child.exitCode != null || this.child.killed) {
      await this.start(this.sessionId);
    }
    if (!this.child || this.child.exitCode != null) {
      throw new Error("Claude Code exited before the message was sent. Check that `claude` is installed and you have signed in.");
    }
    this.resultPromise = new Promise((resolve) => {
      this.resolveResult = resolve;
    });
    this.child.stdin.write(userMessageLine(text, images));
    await this.resultPromise;
  }

  interrupt(): void {
    this.child?.kill("SIGINT");
  }

  dispose(): void {
    this.disposed = true;
    this.resolveInit();
    this.resolveResult();
    if (this.child && this.child.exitCode == null) this.child.kill("SIGTERM");
  }

  private resetInit() {
    return new Promise<void>((resolve) => {
      this.resolveInit = resolve;
    });
  }

  private onStdout(chunk: string) {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const events = this.parser.pushLine(line);
      this.hooks.onEvents(events);
      for (const event of events) {
        if (event.type === "session_init") {
          this.sessionId = event.sessionId;
          this.resolveInit();
        } else if (event.type === "permission_request") {
          void this.answerPermission(event);
        } else if (event.type === "result") {
          this.resolveResult();
        }
      }
    }
  }

  private async answerPermission(event: Extract<import("../../shared/events.js").NormalizedEvent, { type: "permission_request" }>) {
    const decision = await this.hooks.awaitPermission(event);
    if (this.disposed || !this.child || this.child.exitCode != null) return;
    this.child.stdin.write(controlResponseLine(event.requestId, decision.behavior, event.input, decision.message));
  }
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
