export const CARD_KINDS = [
  "note",
  "link",
  "file",
  "image",
  "video",
  "code",
  "mermaid",
  "summary",
  "artifact",
  "text",
  "textbox",
] as const;

export type CardKind = (typeof CARD_KINDS)[number];

export const CARD_ACTORS = ["user", "claude", "auto", "unknown"] as const;
export type CardActor = (typeof CARD_ACTORS)[number];

export const CARD_ORIGINS = [
  "manual-note",
  "drag",
  "pin",
  "drop",
  "autocapture",
  "write",
  "mcp",
  "duplicate",
  "unknown",
] as const;
export type CardOrigin = (typeof CARD_ORIGINS)[number];

export const CARD_CHANGE_KINDS = [
  "content",
  "title",
  "update",
  "resize",
  "color",
  "repin",
  "duplicate",
  "move",
] as const;
export type CardChangeKind = (typeof CARD_CHANGE_KINDS)[number];

/** Where a card came from: a chat message, a session, or a tool call. */
export interface CardSourceRef {
  messageId?: string;
  sessionId?: string;
  toolUseId?: string;
  toolName?: string;
  cardId?: string;
}

export interface CardCreated {
  at: string;
  actor: CardActor;
  origin: CardOrigin;
  source?: CardSourceRef;
}

export interface CardChange {
  id: string;
  at: string;
  kind: CardChangeKind;
  actor: CardActor;
  summary: string;
  previousContent?: string;
  previousTitle?: string;
  previousColor?: string;
  previousSize?: { width: number; height: number };
  position?: { x: number; y: number };
  source?: CardSourceRef;
}

export interface CardHistory {
  created: CardCreated;
  changes: CardChange[];
}

/** Sent when the UI creates a card. `duplicateOf` is not stored on the new card. */
export interface CardProvenance {
  actor: CardActor;
  origin: CardOrigin;
  sessionId?: string;
  toolUseId?: string;
  toolName?: string;
  duplicateOf?: string;
}

export const PERMISSION_MODES = [
  "default",
  "acceptEdits",
  "plan",
  "dontAsk",
  "bypassPermissions",
] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

export type AgentChoice = "auto" | "claude" | "mock";

export interface Card {
  id: string;
  kind: CardKind;
  title: string;
  content?: string;
  language?: string;
  url?: string;
  path?: string;
  mime?: string;
  assetId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Optional accent, `#rrggbb`. */
  color?: string;
  sourceMessageId?: string;
  createdAt: string;
  updatedAt: string;
  /**
   * Provenance. Missing on canvas files written before history existed;
   * those load with a synthesized `created` record (`actor`/`origin`: `unknown`).
   */
  history?: CardHistory;
}

export interface AttachmentRef {
  id: string;
  title: string;
  kind: CardKind;
}

export interface TextBlock {
  id: string;
  type: "text";
  text: string;
}

export interface ThinkingBlock {
  id: string;
  type: "thinking";
  text: string;
}

export interface ToolBlock {
  id: string;
  type: "tool";
  toolUseId: string;
  name: string;
  input: unknown;
  result?: string;
  isError?: boolean;
  status: "running" | "done" | "error";
}

export interface PermissionBlock {
  id: string;
  type: "permission";
  requestId: string;
  toolName: string;
  input: unknown;
  description?: string;
  status: "pending" | "allowed" | "denied";
}

export interface ImageBlock {
  id: string;
  type: "image";
  assetId: string;
  alt?: string;
}

export type Block = TextBlock | ThinkingBlock | ToolBlock | PermissionBlock | ImageBlock;

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  blocks: Block[];
  attachments?: AttachmentRef[];
  createdAt: string;
  streaming?: boolean;
}

export interface Session {
  id: string;
  title: string;
  claudeSessionId?: string;
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  updatedAt: string;
  claudeSessionId?: string;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface CanvasFile {
  version: 1;
  cards: Card[];
  viewport: Viewport;
}

export interface Settings {
  permissionMode: PermissionMode;
  agent: AgentChoice;
  theme: "light" | "dark" | "system";
}

export interface ClaudeInfo {
  available: boolean;
  version?: string;
  path?: string;
}

export interface Bootstrap {
  projectDir: string;
  projectName: string;
  claude: ClaudeInfo;
  agent: "claude" | "mock";
  settings: Settings;
  token: string;
  dev: boolean;
}

export const DEFAULT_VIEWPORT: Viewport = { x: 0, y: 0, zoom: 1 };

export const DEFAULT_SETTINGS: Settings = {
  permissionMode: "default",
  agent: "auto",
  theme: "system",
};

export function emptyCanvas(): CanvasFile {
  return { version: 1, cards: [], viewport: { ...DEFAULT_VIEWPORT } };
}

export function cardSize(kind: CardKind): { width: number; height: number } {
  switch (kind) {
    case "note":
      return { width: 280, height: 220 };
    case "link":
      return { width: 300, height: 148 };
    case "file":
      return { ...FILE_COMPACT_SIZE };
    case "image":
      return { width: 320, height: 260 };
    case "video":
      return { width: 420, height: 280 };
    case "code":
      return { width: 440, height: 300 };
    case "mermaid":
      return { width: 480, height: 360 };
    case "summary":
      return { width: 340, height: 260 };
    case "artifact":
      return { width: 460, height: 380 };
    case "text":
      return { width: 340, height: 200 };
    case "textbox":
      return { width: 240, height: 44 };
  }
}

/** A file card shows as a compact chip until expanded to preview the file. */
export const FILE_COMPACT_SIZE = { width: 260, height: 64 } as const;
export const FILE_EXPANDED_SIZE = { width: 520, height: 460 } as const;

export function isFileExpanded(card: Pick<Card, "kind" | "height">): boolean {
  return card.kind === "file" && card.height > 120;
}

export function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}
