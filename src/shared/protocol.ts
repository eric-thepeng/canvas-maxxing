import type { CanvasFile, Session, SessionSummary, Settings } from "./types.js";

export type ServerEvent =
  | { type: "session"; session: Session }
  | { type: "sessions"; sessions: SessionSummary[] }
  | { type: "canvas"; canvas: CanvasFile }
  | { type: "busy"; sessionId: string; busy: boolean }
  | { type: "status"; level: "info" | "error"; message: string }
  | { type: "settings"; settings: Settings };
