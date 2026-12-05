import fs from "node:fs";
import path from "node:path";
import type { ServerEvent } from "../shared/protocol.js";
import { applyEvent, type Transcript } from "../shared/reduce.js";
import type { NormalizedEvent } from "../shared/events.js";
import type { Decision } from "../shared/events.js";
import type {
  CanvasFile,
  Card,
  CardKind,
  ChatMessage,
  ClaudeInfo,
  PermissionMode,
  Session,
  Settings,
  Viewport,
} from "../shared/types.js";
import { CARD_KINDS, nowIso, uid } from "../shared/types.js";
import { extractRefs, linkTitle } from "./autocapture.js";
import { createCard, findDuplicate, normalizeProjectPath, pathFromWriteTool } from "./cards.js";
import { renderPrompt } from "./prompt.js";
import type { PinArgs } from "./mcp.js";
import { Store } from "./store.js";
import type { AgentAdapter } from "./adapters/types.js";
import { ClaudeAdapter } from "./adapters/claude.js";
import { MockAdapter } from "./adapters/mock.js";

export interface LaunchFiles {
  dir: string;
  mcpConfigPath: string;
  promptPath: string;
}

export interface Hub {
  broadcast(event: ServerEvent): void;
}

export class Runtime {
  private cache = new Map<string, Session>();
  private canvas: CanvasFile;
  private settings: Settings;
  private live = new Map<string, AgentAdapter>();
  private adapterMeta = new Map<string, { kind: "claude" | "mock"; mode: PermissionMode }>();
  private busy = new Set<string>();
  private permissionWaiters = new Map<string, (decision: Decision) => void>();
  private capturedTools = new Set<string>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = new Set<string>();
  focusedId: string;
  launch: LaunchFiles | null = null;

  constructor(
    private readonly store: Store,
    private readonly hub: Hub,
    private readonly opts: {
      claude: ClaudeInfo;
      forceMock: boolean;
      fast: boolean;
      baseUrl: () => string;
      token: string;
    },
  ) {
    this.canvas = store.loadCanvas();
    this.settings = store.loadSettings();
    for (const summary of store.listSessions()) {
      const session = store.loadSession(summary.id);
      if (session) this.cache.set(session.id, session);
    }
    if (this.cache.size === 0) {
      const created = store.createSession();
      this.cache.set(created.id, created);
    }
    this.focusedId = [...this.cache.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!.id;
  }

  snapshot() {
    return {
      sessions: this.sessions(),
      session: this.cache.get(this.focusedId) ?? null,
      canvas: this.canvas,
      settings: this.settings,
      agent: this.resolveKind(),
      busy: this.busy.has(this.focusedId),
    };
  }

  sessions() {
    return [...this.cache.values()]
      .map((session) => ({
        id: session.id,
        title: session.title,
        updatedAt: session.updatedAt,
        claudeSessionId: session.claudeSessionId,
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  focus(id: string) {
    if (!this.cache.has(id)) return null;
    this.focusedId = id;
    return this.cache.get(id) ?? null;
  }

  createSession() {
    const session = this.store.createSession();
    this.cache.set(session.id, session);
    this.focusedId = session.id;
    this.hub.broadcast({ type: "sessions", sessions: this.sessions() });
    this.hub.broadcast({ type: "session", session });
    return session;
  }

  deleteSession(id: string) {
    this.live.get(id)?.dispose();
    this.live.delete(id);
    this.adapterMeta.delete(id);
    this.cache.delete(id);
    this.store.deleteSession(id);
    if (!this.cache.size) {
      const session = this.store.createSession();
      this.cache.set(session.id, session);
    }
    if (!this.cache.has(this.focusedId)) {
      this.focusedId = [...this.cache.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!.id;
    }
    this.hub.broadcast({ type: "sessions", sessions: this.sessions() });
    const session = this.cache.get(this.focusedId);
    if (session) this.hub.broadcast({ type: "session", session });
  }

  async send(sessionId: string, text: string, cardIds: string[], assetIds: string[]) {
    const session = this.cache.get(sessionId);
    if (!session) throw new Error("Unknown session");
    this.focusedId = sessionId;
    const attached = this.canvas.cards.filter((card) => cardIds.includes(card.id));
    const images: { mime: string; base64: string }[] = [];
    const blocks: ChatMessage["blocks"] = [{ id: uid("text"), type: "text", text }];
    const notes: string[] = [];
    for (const assetId of assetIds) {
      const info = this.store.assetInfo(assetId);
      if (!info) continue;
      blocks.push({ id: uid("img"), type: "image", assetId, alt: info.name });
      if (!this.canvas.cards.some((card) => card.assetId === assetId)) {
        const kind: CardKind = info.mime.startsWith("video/") ? "video" : "image";
        this.canvas.cards.push(
          createCard(
            {
              kind,
              title: info.name,
              assetId,
              mime: info.mime,
              path: `.aicanvas/assets/${info.file}`,
            },
            this.canvas.cards,
          ),
        );
      }
      notes.push(`User attached a file saved at .aicanvas/assets/${info.file}`);
      if (info.mime.startsWith("image/") && images.length < 4) {
        const bytes = fs.readFileSync(info.absolute);
        if (bytes.length <= 5_000_000) images.push({ mime: info.mime, base64: bytes.toString("base64") });
      }
    }
    const user: ChatMessage = {
      id: uid("user"),
      role: "user",
      blocks,
      attachments: attached.map((card) => ({ id: card.id, title: card.title, kind: card.kind })),
      createdAt: nowIso(),
    };
    session.messages.push(user);
    if (session.title === "New chat") session.title = text.replace(/\s+/g, " ").trim().slice(0, 64) || "New chat";
    session.updatedAt = nowIso();
    this.captureText(text, user.id);
    this.commitCanvas(true);
    this.store.saveSession(session);
    this.hub.broadcast({ type: "sessions", sessions: this.sessions() });
    this.hub.broadcast({ type: "session", session });
    this.busy.add(sessionId);
    this.hub.broadcast({ type: "busy", sessionId, busy: true });
    try {
      const adapter = await this.ensureAdapter(session);
      const prompt = [renderPrompt(text, attached), ...notes].filter(Boolean).join("\n\n");
      await adapter.send(prompt, images);
    } catch (error) {
      this.pushNotice(session, error instanceof Error ? error.message : "The agent failed.");
    } finally {
      this.busy.delete(sessionId);
      this.flushSaves();
      this.hub.broadcast({ type: "busy", sessionId, busy: false });
    }
  }

  stop(sessionId: string) {
    for (const [requestId, resolve] of this.permissionWaiters) {
      this.permissionWaiters.delete(requestId);
      resolve({ behavior: "deny", message: "Stopped" });
    }
    this.live.get(sessionId)?.interrupt();
    this.busy.delete(sessionId);
    this.hub.broadcast({ type: "busy", sessionId, busy: false });
  }

  replyPermission(sessionId: string, requestId: string, behavior: "allow" | "deny", message?: string) {
    const session = this.cache.get(sessionId) ?? this.sessionForPermission();
    if (session) {
      const next = applyEvent(this.transcript(session), {
        type: "permission_resolved",
        requestId,
        behavior,
      });
      session.messages = next.messages;
      session.updatedAt = nowIso();
      this.store.saveSession(session);
      this.hub.broadcast({ type: "session", session });
    }
    const waiter = this.permissionWaiters.get(requestId);
    this.permissionWaiters.delete(requestId);
    waiter?.({ behavior, message });
  }

  awaitPermission(event: Extract<NormalizedEvent, { type: "permission_request" }>): Promise<Decision> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!this.permissionWaiters.has(event.requestId)) return;
        this.replyPermission(this.focusedId, event.requestId, "deny", "Timed out waiting for approval in AI Canvas.");
      }, 10 * 60 * 1000);
      this.permissionWaiters.set(event.requestId, (decision) => {
        clearTimeout(timer);
        resolve(decision);
      });
    });
  }

  async requestPermission(args: { tool_name?: string; input?: unknown; tool_use_id?: string }): Promise<Decision> {
    const session = this.sessionForPermission();
    const requestId = args.tool_use_id || uid("perm");
    const event: NormalizedEvent = {
      type: "permission_request",
      requestId,
      toolName: args.tool_name || "tool",
      input: args.input ?? {},
      description: `Allow ${args.tool_name || "this tool"}?`,
      toolUseId: args.tool_use_id,
    };
    if (session) {
      const next = applyEvent(this.transcript(session), event);
      session.messages = next.messages;
      session.updatedAt = nowIso();
      this.store.saveSession(session);
      this.hub.broadcast({ type: "session", session });
    }
    return this.awaitPermission(event as Extract<NormalizedEvent, { type: "permission_request" }>);
  }

  pin(input: PinArgs): { card: Card; created: boolean } {
    const filePath = input.path ? normalizeProjectPath(this.store.root, input.path) : undefined;
    const duplicate = findDuplicate(this.canvas.cards, input.kind, input.url, filePath);
    if (duplicate) return { card: duplicate, created: false };
    const card = createCard(
      {
        kind: input.kind,
        title: input.title,
        content: input.content,
        language: input.language,
        url: input.url,
        path: filePath,
        sourceMessageId: input.source_message_id,
      },
      this.canvas.cards,
    );
    this.canvas.cards.push(card);
    this.commitCanvas(true);
    return { card, created: true };
  }

  readCanvas() {
    return this.canvas.cards;
  }

  readSelection() {
    const selected = new Set(this.selection);
    return this.canvas.cards.filter((card) => selected.has(card.id));
  }

  private selection: string[] = [];

  setSelection(ids: string[]) {
    this.selection = ids;
  }

  updateCard(id: string, patch: Record<string, unknown>): Card | null {
    const card = this.canvas.cards.find((item) => item.id === id);
    if (!card) return null;
    if (typeof patch.title === "string" && patch.title.trim()) card.title = patch.title.slice(0, 200);
    if (typeof patch.content === "string") card.content = patch.content;
    if (typeof patch.url === "string") card.url = patch.url;
    if (typeof patch.path === "string") card.path = normalizeProjectPath(this.store.root, patch.path);
    if (typeof patch.kind === "string" && (CARD_KINDS as readonly string[]).includes(patch.kind)) {
      card.kind = patch.kind as CardKind;
    }
    card.updatedAt = nowIso();
    this.commitCanvas(true);
    return card;
  }

  addCard(input: Parameters<typeof createCard>[0]): Card {
    const filePath = input.path ? normalizeProjectPath(this.store.root, input.path) : undefined;
    const duplicate =
      input.kind === "link" || input.kind === "file" ? findDuplicate(this.canvas.cards, input.kind, input.url, filePath) : undefined;
    if (duplicate) {
      if (input.x != null && input.y != null) {
        duplicate.x = input.x;
        duplicate.y = input.y;
        duplicate.updatedAt = nowIso();
        this.commitCanvas(true);
      }
      return duplicate;
    }
    const card = createCard({ ...input, path: filePath ?? input.path }, this.canvas.cards);
    this.canvas.cards.push(card);
    this.commitCanvas(true);
    return card;
  }

  layout(items: { id: string; x: number; y: number; width?: number; height?: number }[]) {
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const card of this.canvas.cards) {
      const next = byId.get(card.id);
      if (!next) continue;
      card.x = next.x;
      card.y = next.y;
      if (next.width) card.width = next.width;
      if (next.height) card.height = next.height;
      card.updatedAt = nowIso();
    }
    this.commitCanvas(false);
  }

  removeCards(ids: string[]) {
    const drop = new Set(ids);
    this.canvas.cards = this.canvas.cards.filter((card) => !drop.has(card.id));
    this.selection = this.selection.filter((id) => !drop.has(id));
    this.commitCanvas(true);
  }

  setViewport(viewport: Viewport) {
    this.canvas.viewport = viewport;
    this.store.saveCanvas(this.canvas);
  }

  updateSettings(patch: Partial<Settings>) {
    this.settings = { ...this.settings, ...patch };
    this.store.saveSettings(this.settings);
    this.hub.broadcast({ type: "settings", settings: this.settings });
  }

  resolveKind(): "claude" | "mock" {
    if (this.opts.forceMock) return "mock";
    if (this.settings.agent === "mock") return "mock";
    if (this.settings.agent === "claude") return this.opts.claude.available ? "claude" : "mock";
    return this.opts.claude.available ? "claude" : "mock";
  }

  getSettings() {
    return this.settings;
  }

  private async ensureAdapter(session: Session): Promise<AgentAdapter> {
    const kind = this.resolveKind();
    const mode = this.settings.permissionMode;
    const existing = this.live.get(session.id);
    const meta = this.adapterMeta.get(session.id);
    if (existing && meta && meta.kind === kind && meta.mode === mode) return existing;
    existing?.dispose();
    const adapter = this.createAdapter(session.id, kind, mode);
    this.live.set(session.id, adapter);
    this.adapterMeta.set(session.id, { kind, mode });
    await adapter.start(session.claudeSessionId);
    return adapter;
  }

  private createAdapter(sessionId: string, kind: "claude" | "mock", mode: PermissionMode): AgentAdapter {
    const hooks = {
      onEvents: (events: NormalizedEvent[]) => this.onAgentEvents(sessionId, kind, events),
      awaitPermission: (event: Extract<NormalizedEvent, { type: "permission_request" }>) => this.awaitPermission(event),
      onStderr: (text: string) => this.onStderr(text),
      onExit: (code: number | null) => {
        if (code && code !== 0 && code !== 143 && code !== 130) {
          this.hub.broadcast({
            type: "status",
            level: "info",
            message: `Claude Code exited (${code}). The next message resumes the session.`,
          });
        }
      },
    };
    if (kind === "mock") {
      return new MockAdapter(hooks, {
        fast: this.opts.fast,
        baseUrl: this.opts.baseUrl(),
        token: this.opts.token,
      });
    }
    if (!this.launch) throw new Error("MCP launch files are not ready");
    return new ClaudeAdapter(hooks, {
      bin: this.opts.claude.path || "claude",
      cwd: this.store.root,
      permissionMode: mode,
      mcpConfigPath: this.launch.mcpConfigPath,
      promptPath: this.launch.promptPath,
    });
  }

  private onAgentEvents(sessionId: string, kind: "claude" | "mock", events: NormalizedEvent[]) {
    const session = this.cache.get(sessionId);
    if (!session) return;
    let transcript = this.transcript(session);
    for (const event of events) {
      if (event.type === "session_init" && (kind === "claude" || event.sessionId.startsWith("mock_"))) {
        session.claudeSessionId = event.sessionId;
      }
      transcript = applyEvent(transcript, event);
      this.captureFromEvent(event);
    }
    session.messages = transcript.messages;
    if (transcript.claudeSessionId) session.claudeSessionId = transcript.claudeSessionId;
    session.updatedAt = nowIso();
    this.scheduleSave(session);
    this.hub.broadcast({ type: "session", session });
  }

  private onStderr(text: string) {
    if (/not logged in|please run \/login|unauthorized|authentication required|invalid api key/i.test(text)) {
      this.hub.broadcast({
        type: "status",
        level: "error",
        message: "Claude Code isn't logged in. Run `claude` once in a terminal to sign in. AI Canvas never sees your credentials.",
      });
    }
  }

  private captureFromEvent(event: NormalizedEvent) {
    if (event.type === "tool_use_end") this.addWrittenFile(event.toolUseId, event.name, event.input);
    if (event.type === "assistant_message") {
      for (const block of event.content) {
        if (block.type === "tool_use" && block.id) this.addWrittenFile(block.id, block.name ?? "", block.input);
      }
    }
  }

  private addWrittenFile(toolUseId: string, name: string, input: unknown) {
    if (this.capturedTools.has(toolUseId)) return;
    const filePath = pathFromWriteTool(name, input);
    if (!filePath) return;
    this.capturedTools.add(toolUseId);
    const normalized = normalizeProjectPath(this.store.root, filePath);
    if (findDuplicate(this.canvas.cards, "file", undefined, normalized)) return;
    this.canvas.cards.push(
      createCard({ kind: "file", title: path.basename(normalized), path: normalized, content: normalized }, this.canvas.cards),
    );
    this.commitCanvas(true);
  }

  private captureText(text: string, sourceMessageId: string) {
    const { urls, paths } = extractRefs(text);
    for (const url of urls) {
      if (findDuplicate(this.canvas.cards, "link", url)) continue;
      this.canvas.cards.push(
        createCard({ kind: "link", title: linkTitle(url), url, content: url, sourceMessageId }, this.canvas.cards),
      );
    }
    for (const filePath of paths) {
      const normalized = normalizeProjectPath(this.store.root, filePath);
      if (findDuplicate(this.canvas.cards, "file", undefined, normalized)) continue;
      this.canvas.cards.push(
        createCard(
          {
            kind: "file",
            title: path.basename(normalized),
            path: normalized,
            content: normalized,
            sourceMessageId,
          },
          this.canvas.cards,
        ),
      );
    }
  }

  private pushNotice(session: Session, text: string) {
    session.messages.push({
      id: uid("notice"),
      role: "system",
      createdAt: nowIso(),
      blocks: [{ id: uid("text"), type: "text", text }],
    });
    session.updatedAt = nowIso();
    this.store.saveSession(session);
    this.hub.broadcast({ type: "session", session });
  }

  private sessionForPermission(): Session | null {
    for (const id of this.busy) {
      const session = this.cache.get(id);
      if (session) return session;
    }
    return this.cache.get(this.focusedId) ?? null;
  }

  private transcript(session: Session): Transcript {
    return { messages: session.messages, claudeSessionId: session.claudeSessionId };
  }

  private commitCanvas(broadcast: boolean) {
    this.store.saveCanvas(this.canvas);
    if (broadcast) this.hub.broadcast({ type: "canvas", canvas: this.canvas });
  }

  private scheduleSave(session: Session) {
    this.dirty.add(session.id);
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flushSaves(), 200);
  }

  private flushSaves() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    for (const id of this.dirty) {
      const session = this.cache.get(id);
      if (session) this.store.saveSession(session);
    }
    this.dirty.clear();
  }

  dispose() {
    this.flushSaves();
    for (const adapter of this.live.values()) adapter.dispose();
  }
}
