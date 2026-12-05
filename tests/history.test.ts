import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createCard } from "../src/server/cards.js";
import { Runtime } from "../src/server/runtime.js";
import { Store } from "../src/server/store.js";
import {
  CONTENT_COALESCE_MS,
  applyCardPatch,
  applyLayoutChange,
  compactHistory,
  ensureCardHistory,
} from "../src/shared/history.js";
import type { Card } from "../src/shared/types.js";

const t = (ms: number) => new Date(Date.UTC(2024, 0, 1, 0, 0, 0, ms)).toISOString();

function note(content = ""): Card {
  return createCard(
    {
      kind: "note",
      title: "Note",
      content,
      sourceMessageId: "msg_1",
      provenance: { actor: "user", origin: "manual-note", sessionId: "sess_1" },
    },
    [],
  );
}

describe("card history", () => {
  it("records who created a card, when, and the source", () => {
    const card = note();
    expect(card.history?.changes).toEqual([]);
    expect(card.history?.created.at).toBe(card.createdAt);
    expect(card.history?.created.actor).toBe("user");
    expect(card.history?.created.origin).toBe("manual-note");
    expect(card.history?.created.source).toEqual({ messageId: "msg_1", sessionId: "sess_1" });
    expect(Number.isNaN(Date.parse(card.createdAt))).toBe(false);
  });

  it("appends content, title, color, resize, and claude update entries with previous values", () => {
    let card = note("draft");
    card = applyCardPatch(card, { content: "revised" }, { at: t(0), actor: "user" });
    card = applyCardPatch(card, { title: "Renamed" }, { at: t(10), actor: "user" });
    card = applyCardPatch(card, { color: "#112233" }, { at: t(20), actor: "user" });
    card = applyCardPatch(card, { color: "#aabbcc" }, { at: t(30), actor: "user" });
    card = applyLayoutChange(card, { x: card.x, y: card.y, width: 400, height: 260, resized: true }, { at: t(40), actor: "user" });
    const before = card.content;
    const beforeTitle = card.title;
    card = applyCardPatch(
      card,
      { title: "From Claude", content: "final" },
      { at: t(50), actor: "claude", asUpdate: true, source: { toolUseId: "toolu_9", toolName: "mcp__aicanvas__update_card", sessionId: "sess_1" } },
    );

    expect(card.content).toBe("final");
    expect(card.title).toBe("From Claude");
    expect(card.color).toBe("#aabbcc");
    expect(card.width).toBe(400);
    expect(card.history?.changes.map((change) => change.kind)).toEqual(["content", "title", "color", "color", "resize", "update"]);
    expect(card.history?.changes[0]).toMatchObject({ actor: "user", previousContent: "draft", summary: "Edited content" });
    expect(card.history?.changes[1]).toMatchObject({ previousTitle: "Note", summary: "Renamed" });
    expect(card.history?.changes[2]?.previousColor).toBeUndefined();
    expect(card.history?.changes[2]?.summary).toBe("Set color");
    expect(card.history?.changes[3]).toMatchObject({ previousColor: "#112233", summary: "Changed color" });
    expect(card.history?.changes[4]?.previousSize).toEqual({ width: 280, height: 220 });
    expect(card.history?.changes[5]).toMatchObject({
      actor: "claude",
      kind: "update",
      previousContent: before,
      previousTitle: beforeTitle,
      summary: "Updated title and content",
      source: { toolUseId: "toolu_9", toolName: "mcp__aicanvas__update_card", sessionId: "sess_1" },
    });
  });

  it("coalesces a typing burst and consecutive moves, and keeps a resize from also logging a move", () => {
    let card = note("");
    card = applyCardPatch(card, { content: "a" }, { at: t(0), actor: "user" });
    card = applyCardPatch(card, { content: "ab" }, { at: t(400), actor: "user" });
    card = applyCardPatch(card, { content: "abc" }, { at: t(800), actor: "user" });
    expect(card.history?.changes).toHaveLength(1);
    expect(card.history?.changes[0]?.previousContent).toBe("");
    expect(card.content).toBe("abc");

    card = applyCardPatch(card, { content: "" }, { at: t(800 + 200), actor: "user" });
    expect(card.history?.changes).toHaveLength(0);

    card = applyCardPatch(card, { content: "abc" }, { at: t(800 + CONTENT_COALESCE_MS + 50), actor: "user" });
    expect(card.history?.changes).toHaveLength(1);
    expect(card.history?.changes[0]?.previousContent).toBe("");

    card = applyLayoutChange(card, { x: 30, y: 40 }, { at: t(5000), actor: "user" });
    card = applyLayoutChange(card, { x: 80, y: 90 }, { at: t(8000), actor: "user" });
    card = applyLayoutChange(card, { x: 120, y: 10 }, { at: t(20000), actor: "user" });
    expect(card.history?.changes.filter((change) => change.kind === "move")).toHaveLength(1);
    expect(card.history?.changes.at(-1)?.position).toEqual({ x: 120, y: 10 });
    expect(card.x).toBe(120);

    card = applyCardPatch(card, { content: "kept" }, { at: t(30000), actor: "user" });
    card = applyLayoutChange(card, { x: 200, y: 200 }, { at: t(31000), actor: "user" });
    expect(card.history?.changes.filter((change) => change.kind === "move")).toHaveLength(2);

    const sized = applyLayoutChange(
      card,
      { x: 10, y: 12, width: card.width + 40, height: card.height + 20, resized: true },
      { at: t(40000), actor: "user" },
    );
    expect(sized.history?.changes.at(-1)?.kind).toBe("resize");
    expect(sized.history?.changes.filter((change) => change.kind === "move")).toHaveLength(2);
    expect(sized.x).toBe(10);

    const measured = applyLayoutChange(card, { x: card.x, y: card.y, width: card.width + 8, height: card.height }, { at: t(41000), actor: "user" });
    expect(measured.history?.changes.filter((change) => change.kind === "resize")).toHaveLength(0);
    expect(measured.width).toBe(card.width + 8);
  });

  it("migrates a canvas file that has no history and preserves one that does", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aicanvas-history-"));
    const bare: Card = {
      id: "card_old",
      kind: "note",
      title: "Old",
      content: "kept",
      x: 12,
      y: 18,
      width: 280,
      height: 220,
      sourceMessageId: "msg_old",
      createdAt: "2020-01-01T00:00:00.000Z",
      updatedAt: "2020-01-02T00:00:00.000Z",
    };
    const known = note("already");
    fs.mkdirSync(path.join(root, ".aicanvas"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".aicanvas", "canvas.json"),
      JSON.stringify({ version: 1, viewport: { x: 3, y: 4, zoom: 1 }, cards: [bare, known] }),
    );
    const loaded = new Store(root).loadCanvas();
    expect(loaded.version).toBe(1);
    expect(loaded.cards[0]?.history?.created).toEqual({
      at: "2020-01-01T00:00:00.000Z",
      actor: "unknown",
      origin: "unknown",
      source: { messageId: "msg_old" },
    });
    expect(loaded.cards[0]?.history?.changes).toEqual([]);
    expect(loaded.cards[0]?.content).toBe("kept");
    expect(loaded.cards[1]?.history?.created.origin).toBe("manual-note");
    expect(loaded.cards[1]?.id).toBe(known.id);

    const broken = ensureCardHistory({
      ...bare,
      id: "card_partial",
      history: {
        created: { at: "nope", actor: "nope", origin: "nope" },
        changes: [
          { id: "hist_ok", at: "2020-06-01T00:00:00.000Z", kind: "title", actor: "user", summary: "Renamed", previousTitle: "Old" },
          { id: "", at: "2020-06-01T00:00:00.000Z", kind: "title", actor: "user", summary: "skip" },
        ],
      },
    } as unknown as Card);
    expect(broken.history?.created.actor).toBe("unknown");
    expect(broken.history?.changes.map((change) => change.id)).toEqual(["hist_ok"]);

    new Store(root).saveCanvas(loaded);
    const again = new Store(root).loadCanvas();
    expect(again.cards[0]?.history?.created.actor).toBe("unknown");
    expect(again.cards[0]?.title).toBe("Old");
  });

  it("attributes pins, re-pins, duplicates, autocapture, and writes through the runtime", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aicanvas-history-rt-"));
    const runtime = new Runtime(new Store(root), { broadcast() {} }, {
      claude: { available: false },
      forceMock: true,
      fast: true,
      token: "t",
      baseUrl: () => "http://127.0.0.1:9",
    });
    const session = runtime.snapshot().session;
    expect(session).toBeTruthy();
    session?.messages.push({
      id: "msg_assistant",
      role: "assistant",
      createdAt: t(0),
      blocks: [
        {
          id: "toolu_pin",
          type: "tool",
          toolUseId: "toolu_pin",
          name: "mcp__aicanvas__pin_card",
          input: { title: "Notes" },
          status: "running",
        },
      ],
    });

    const pinned = runtime.pin({ kind: "summary", title: "Notes", content: "hello" });
    expect(pinned.created).toBe(true);
    expect(pinned.card.history?.created).toMatchObject({
      actor: "claude",
      origin: "mcp",
      source: { messageId: "msg_assistant", sessionId: session?.id, toolUseId: "toolu_pin", toolName: "mcp__aicanvas__pin_card" },
    });

    const again = runtime.pin({ kind: "link", title: "Example", url: "https://example.com/a" });
    runtime.pin({ kind: "link", title: "Example", url: "https://example.com/a" });
    expect(again.created).toBe(true);
    const link = runtime.readCanvas().find((card) => card.url === "https://example.com/a");
    expect(link?.history?.changes.map((change) => change.kind)).toEqual(["repin"]);

    const copy = runtime.addCard({
      kind: "note",
      title: "Notes copy",
      content: "hello",
      provenance: { actor: "user", origin: "duplicate", duplicateOf: pinned.card.id, sessionId: session?.id },
    });
    expect(copy.history?.created.origin).toBe("duplicate");
    expect(runtime.readCanvas().find((card) => card.id === pinned.card.id)?.history?.changes.some((change) => change.kind === "duplicate")).toBe(true);

    runtime.updateCard(pinned.card.id, { content: "edited by claude" }, { actor: "claude", asUpdate: true });
    const updated = runtime.readCanvas().find((card) => card.id === pinned.card.id);
    expect(updated?.history?.changes.some((change) => change.kind === "update" && change.previousContent === "hello")).toBe(true);

    const compact = compactHistory(updated?.history);
    expect(JSON.stringify(compact)).not.toContain("previousContent");
    expect(compact.changes.some((change) => change.kind === "update" && change.hasPreviousContent)).toBe(true);
    expect(compact.created.actor).toBe("claude");
  });
});
