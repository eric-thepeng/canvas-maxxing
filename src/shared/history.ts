import type {
  Card,
  CardActor,
  CardChange,
  CardChangeKind,
  CardCreated,
  CardHistory,
  CardKind,
  CardOrigin,
  CardProvenance,
  CardSourceRef,
} from "./types.js";
import { CARD_ACTORS, CARD_CHANGE_KINDS, CARD_KINDS, CARD_ORIGINS, uid } from "./types.js";

/** Typing and other bursty content edits within this window share one history entry. */
export const CONTENT_COALESCE_MS = 1200;

const MAX_CHANGES = 40;
const MAX_PREVIOUS = 80_000;
const MOVE_EPSILON = 0.5;
const SIZE_EPSILON = 1;

export interface CardPatch {
  title?: string;
  content?: string;
  url?: string;
  path?: string;
  kind?: CardKind;
  color?: string;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
}

export interface EditMeta {
  at: string;
  actor: CardActor;
  /** One `update` entry (Claude `update_card`) instead of separate title/content entries. */
  asUpdate?: boolean;
  source?: CardSourceRef;
}

export interface LayoutMeta {
  at: string;
  actor: CardActor;
}

export function cleanSource(source?: CardSourceRef): CardSourceRef | undefined {
  if (!source) return undefined;
  const next: CardSourceRef = {};
  if (source.messageId) next.messageId = source.messageId;
  if (source.sessionId) next.sessionId = source.sessionId;
  if (source.toolUseId) next.toolUseId = source.toolUseId;
  if (source.toolName) next.toolName = source.toolName;
  if (source.cardId) next.cardId = source.cardId;
  return Object.keys(next).length ? next : undefined;
}

export function initialHistory(input: {
  at: string;
  actor: CardActor;
  origin: CardOrigin;
  source?: CardSourceRef;
}): CardHistory {
  return {
    created: {
      at: input.at,
      actor: input.actor,
      origin: input.origin,
      source: cleanSource(input.source),
    },
    changes: [],
  };
}

export function provenanceSource(provenance: CardProvenance | undefined, messageId?: string): CardSourceRef | undefined {
  return cleanSource({
    messageId,
    sessionId: provenance?.sessionId,
    toolUseId: provenance?.toolUseId,
    toolName: provenance?.toolName,
  });
}

/**
 * Older canvas files have no `history`. Synthesize a minimal created record
 * and keep any changes that are already well-formed.
 */
export function ensureCardHistory(card: Card): Card {
  const history = normalizeHistory(card.history, card);
  if (history === card.history) return card;
  return { ...card, history };
}

export function applyCardPatch(card: Card, patch: CardPatch, meta: EditMeta): Card {
  const current = ensureCardHistory(card);
  const title = typeof patch.title === "string" ? patch.title.trim().slice(0, 200) : undefined;
  const titleChanged = Boolean(title) && title !== current.title;
  const contentChanged = typeof patch.content === "string" && patch.content !== (current.content ?? "");
  const urlChanged = typeof patch.url === "string" && patch.url !== (current.url ?? "");
  const pathChanged = typeof patch.path === "string" && patch.path !== (current.path ?? "");
  const kindChanged =
    typeof patch.kind === "string" &&
    (CARD_KINDS as readonly string[]).includes(patch.kind) &&
    patch.kind !== current.kind;
  const color = normalizeColor(patch.color);
  const colorChanged = Boolean(color) && color !== current.color;
  const width = typeof patch.width === "number" && patch.width > 0 ? patch.width : undefined;
  const height = typeof patch.height === "number" && patch.height > 0 ? patch.height : undefined;
  const sizeChanged =
    (width != null && Math.abs(width - current.width) >= SIZE_EPSILON) ||
    (height != null && Math.abs(height - current.height) >= SIZE_EPSILON);
  const moved =
    (typeof patch.x === "number" && Math.abs(patch.x - current.x) >= MOVE_EPSILON) ||
    (typeof patch.y === "number" && Math.abs(patch.y - current.y) >= MOVE_EPSILON);

  const fieldChanged = titleChanged || contentChanged || urlChanged || pathChanged || kindChanged || colorChanged;
  if (!fieldChanged && !sizeChanged && !moved) return current;

  let history = current.history as CardHistory;
  if (meta.asUpdate && fieldChanged) {
    const fields: string[] = [];
    if (titleChanged) fields.push("title");
    if (contentChanged) fields.push("content");
    if (kindChanged) fields.push("kind");
    if (urlChanged) fields.push("url");
    if (pathChanged) fields.push("path");
    if (colorChanged) fields.push("color");
    history = appendChange(history, {
      at: meta.at,
      kind: "update",
      actor: meta.actor,
      summary: updateSummary(fields),
      previousContent: contentChanged ? (current.content ?? "") : undefined,
      previousTitle: titleChanged ? current.title : undefined,
      previousColor: colorChanged ? current.color : undefined,
      source: cleanSource(meta.source),
    });
  } else {
    if (contentChanged) {
      history = coalesceContent(history, {
        at: meta.at,
        actor: meta.actor,
        previousContent: current.content ?? "",
        nextContent: patch.content ?? "",
        source: meta.source,
      });
    }
    if (titleChanged && title) {
      history = appendChange(history, {
        at: meta.at,
        kind: "title",
        actor: meta.actor,
        summary: "Renamed",
        previousTitle: current.title,
        source: cleanSource(meta.source),
      });
    }
    if (colorChanged && color) {
      history = appendChange(history, {
        at: meta.at,
        kind: "color",
        actor: meta.actor,
        summary: current.color ? "Changed color" : "Set color",
        previousColor: current.color,
        source: cleanSource(meta.source),
      });
    }
    const metaFields: string[] = [];
    if (kindChanged) metaFields.push("kind");
    if (urlChanged) metaFields.push("url");
    if (pathChanged) metaFields.push("path");
    if (metaFields.length) {
      history = appendChange(history, {
        at: meta.at,
        kind: "update",
        actor: meta.actor,
        summary: updateSummary(metaFields),
        source: cleanSource(meta.source),
      });
    }
  }

  const nextWidth = width ?? current.width;
  const nextHeight = height ?? current.height;
  if (sizeChanged) {
    history = appendChange(history, {
      at: meta.at,
      kind: "resize",
      actor: meta.actor,
      summary: resizeSummary(current.width, current.height, nextWidth, nextHeight),
      previousSize: { width: current.width, height: current.height },
    });
  } else if (moved) {
    history = coalesceMove(history, {
      at: meta.at,
      actor: meta.actor,
      x: typeof patch.x === "number" ? patch.x : current.x,
      y: typeof patch.y === "number" ? patch.y : current.y,
    });
  }

  return {
    ...current,
    title: titleChanged && title ? title : current.title,
    content: contentChanged ? patch.content : current.content,
    url: urlChanged ? patch.url : current.url,
    path: pathChanged ? patch.path : current.path,
    kind: kindChanged && patch.kind ? patch.kind : current.kind,
    color: colorChanged && color ? color : current.color,
    width: nextWidth,
    height: nextHeight,
    x: typeof patch.x === "number" ? patch.x : current.x,
    y: typeof patch.y === "number" ? patch.y : current.y,
    updatedAt: meta.at,
    history,
  };
}

export function applyLayoutChange(
  card: Card,
  next: { x: number; y: number; width?: number; height?: number; resized?: boolean },
  meta: LayoutMeta,
): Card {
  const current = ensureCardHistory(card);
  const width = typeof next.width === "number" && next.width > 0 ? next.width : current.width;
  const height = typeof next.height === "number" && next.height > 0 ? next.height : current.height;
  const moved = Math.abs(next.x - current.x) >= MOVE_EPSILON || Math.abs(next.y - current.y) >= MOVE_EPSILON;
  const sizeChanged = Math.abs(width - current.width) >= SIZE_EPSILON || Math.abs(height - current.height) >= SIZE_EPSILON;
  if (!moved && !sizeChanged) return current;

  let history = current.history as CardHistory;
  if (next.resized && sizeChanged) {
    history = appendChange(history, {
      at: meta.at,
      kind: "resize",
      actor: meta.actor,
      summary: resizeSummary(current.width, current.height, width, height),
      previousSize: { width: current.width, height: current.height },
    });
  } else if (moved) {
    history = coalesceMove(history, { at: meta.at, actor: meta.actor, x: next.x, y: next.y });
  }

  return {
    ...current,
    x: next.x,
    y: next.y,
    width,
    height,
    updatedAt: meta.at,
    history,
  };
}

export function recordRepin(
  card: Card,
  meta: { at: string; actor: CardActor; source?: CardSourceRef; x?: number; y?: number },
): Card {
  const current = ensureCardHistory(card);
  return {
    ...current,
    x: meta.x ?? current.x,
    y: meta.y ?? current.y,
    updatedAt: meta.at,
    history: appendChange(current.history as CardHistory, {
      at: meta.at,
      kind: "repin",
      actor: meta.actor,
      summary: "Pinned again",
      source: cleanSource(meta.source),
    }),
  };
}

export function recordDuplicate(card: Card, meta: { at: string; actor: CardActor; source?: CardSourceRef }): Card {
  const current = ensureCardHistory(card);
  return {
    ...current,
    updatedAt: meta.at,
    history: appendChange(current.history as CardHistory, {
      at: meta.at,
      kind: "duplicate",
      actor: meta.actor,
      summary: "Duplicated",
      source: cleanSource(meta.source),
    }),
  };
}

/** Compact history for `read_canvas`. Omits previous content bodies. */
export function compactHistory(history: CardHistory | undefined): {
  created: CardCreated;
  changes: {
    at: string;
    kind: CardChangeKind;
    actor: CardActor;
    summary: string;
    source?: CardSourceRef;
    hasPreviousContent?: boolean;
  }[];
} {
  const created = history?.created ?? { at: "", actor: "unknown" as const, origin: "unknown" as const };
  const changes = (history?.changes ?? []).slice(-12).map((change) => ({
    at: change.at,
    kind: change.kind,
    actor: change.actor,
    summary: change.summary,
    source: change.source,
    ...(typeof change.previousContent === "string" ? { hasPreviousContent: true } : {}),
  }));
  return { created, changes };
}

export function actorLabel(actor: CardActor): string {
  switch (actor) {
    case "user":
      return "You";
    case "claude":
      return "Claude";
    case "auto":
      return "Auto-capture";
    case "unknown":
      return "Unknown";
  }
}

export function originLabel(origin: CardOrigin): string {
  switch (origin) {
    case "manual-note":
      return "Manual note";
    case "drag":
      return "Dragged from chat";
    case "pin":
      return "Pinned from chat";
    case "drop":
      return "Dropped on the canvas";
    case "autocapture":
      return "Auto-captured from the chat";
    case "write":
      return "Captured from a file the agent wrote";
    case "mcp":
      return "Pinned by Claude";
    case "duplicate":
      return "Duplicated";
    case "unknown":
      return "Unknown";
  }
}

function coalesceContent(
  history: CardHistory,
  input: { at: string; actor: CardActor; previousContent: string; nextContent: string; source?: CardSourceRef },
): CardHistory {
  const last = history.changes[history.changes.length - 1];
  if (
    last &&
    last.kind === "content" &&
    last.actor === input.actor &&
    within(last.at, input.at, CONTENT_COALESCE_MS)
  ) {
    if ((last.previousContent ?? "") === input.nextContent) {
      return { ...history, changes: history.changes.slice(0, -1) };
    }
    const changes = history.changes.slice();
    changes[changes.length - 1] = { ...last, at: input.at, summary: "Edited content" };
    return { ...history, changes };
  }
  return appendChange(history, {
    at: input.at,
    kind: "content",
    actor: input.actor,
    summary: "Edited content",
    previousContent: input.previousContent.slice(0, MAX_PREVIOUS),
    source: cleanSource(input.source),
  });
}

function coalesceMove(history: CardHistory, input: { at: string; actor: CardActor; x: number; y: number }): CardHistory {
  const last = history.changes[history.changes.length - 1];
  if (last?.kind === "move") {
    const changes = history.changes.slice();
    changes[changes.length - 1] = {
      ...last,
      at: input.at,
      actor: input.actor,
      summary: "Moved",
      position: { x: input.x, y: input.y },
    };
    return { ...history, changes };
  }
  return appendChange(history, {
    at: input.at,
    kind: "move",
    actor: input.actor,
    summary: "Moved",
    position: { x: input.x, y: input.y },
  });
}

function appendChange(history: CardHistory, change: Omit<CardChange, "id"> & { id?: string }): CardHistory {
  const entry: CardChange = {
    ...change,
    id: change.id || uid("hist"),
    previousContent:
      typeof change.previousContent === "string" ? change.previousContent.slice(0, MAX_PREVIOUS) : undefined,
    source: cleanSource(change.source),
  };
  return { ...history, changes: [...history.changes, entry].slice(-MAX_CHANGES) };
}

function normalizeHistory(history: CardHistory | undefined, card: Card): CardHistory {
  const at = validIso(card.createdAt) || validIso(card.updatedAt) || new Date(0).toISOString();
  const fallback: CardCreated = {
    at,
    actor: "unknown",
    origin: "unknown",
    source: card.sourceMessageId ? { messageId: card.sourceMessageId } : undefined,
  };
  if (!history || typeof history !== "object") {
    return { created: fallback, changes: [] };
  }
  const created = normalizeCreated(history.created, fallback);
  const changes = Array.isArray(history.changes) ? history.changes.filter(isChange) : [];
  if (
    history.created === created ||
    (created.at === history.created?.at &&
      created.actor === history.created?.actor &&
      created.origin === history.created?.origin &&
      sameSource(created.source, history.created?.source) &&
      changes.length === history.changes?.length)
  ) {
    if (isCreated(history.created) && Array.isArray(history.changes) && changes.length === history.changes.length) {
      return history;
    }
  }
  return { created, changes };
}

function normalizeCreated(created: CardCreated | undefined, fallback: CardCreated): CardCreated {
  if (!isCreated(created)) return fallback;
  return {
    at: created.at,
    actor: created.actor,
    origin: created.origin,
    source: cleanSource(created.source) ?? fallback.source,
  };
}

function isCreated(value: CardCreated | undefined): value is CardCreated {
  return Boolean(
    value &&
      validIso(value.at) &&
      (CARD_ACTORS as readonly string[]).includes(value.actor) &&
      (CARD_ORIGINS as readonly string[]).includes(value.origin),
  );
}

function isChange(value: unknown): value is CardChange {
  if (!value || typeof value !== "object") return false;
  const change = value as CardChange;
  return (
    typeof change.id === "string" &&
    change.id.length > 0 &&
    typeof change.at === "string" &&
    typeof change.summary === "string" &&
    (CARD_ACTORS as readonly string[]).includes(change.actor) &&
    (CARD_CHANGE_KINDS as readonly string[]).includes(change.kind)
  );
}

function sameSource(a?: CardSourceRef, b?: CardSourceRef) {
  return JSON.stringify(cleanSource(a) ?? null) === JSON.stringify(cleanSource(b) ?? null);
}

function normalizeColor(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : undefined;
}

function within(earlier: string, later: string, windowMs: number) {
  const left = Date.parse(earlier);
  const right = Date.parse(later);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  return right >= left && right - left <= windowMs;
}

function updateSummary(fields: string[]) {
  if (fields.length === 0) return "Updated";
  if (fields.length === 1) return `Updated ${fields[0]}`;
  return `Updated ${fields.slice(0, -1).join(", ")} and ${fields[fields.length - 1]}`;
}

function resizeSummary(fromW: number, fromH: number, toW: number, toH: number) {
  return `Resized from ${Math.round(fromW)}×${Math.round(fromH)} to ${Math.round(toW)}×${Math.round(toH)}`;
}

function validIso(value: string | undefined) {
  if (!value || Number.isNaN(Date.parse(value))) return "";
  return value;
}
