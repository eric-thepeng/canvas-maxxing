import type { Decision, NormalizedEvent } from "../../shared/events.js";

export interface AdapterHooks {
  onEvents(events: NormalizedEvent[]): void;
  awaitPermission(event: Extract<NormalizedEvent, { type: "permission_request" }>): Promise<Decision>;
  onStderr(text: string): void;
  onExit(code: number | null): void;
}

/**
 * One conversation with an agent. Claude Code is the first implementation;
 * a mock replays stream-json so the UI can run without a login. A future
 * Codex adapter can sit behind the same interface.
 */
export interface AgentAdapter {
  readonly kind: "claude" | "mock";
  start(resumeId?: string): Promise<void>;
  send(text: string, images?: { mime: string; base64: string }[]): Promise<void>;
  interrupt(): void;
  dispose(): void;
}
