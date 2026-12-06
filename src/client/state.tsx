import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Bootstrap, CanvasFile, Card, CardKind, CardProvenance, Session, SessionSummary, Settings } from "../shared/types";
import { emptyCanvas } from "../shared/types";
import type { ServerEvent } from "../shared/protocol";
import { api, setToken } from "./lib/api";

export interface CanvasController {
  dropExcerpt: (
    clientX: number,
    clientY: number,
    excerpt: { markdown: string; messageId?: string },
  ) => boolean;
  clearSelection: () => void;
  deselect: (id: string) => void;
}

interface Store {
  ready: boolean;
  error: string | null;
  bootstrap: Bootstrap | null;
  sessions: SessionSummary[];
  session: Session | null;
  canvas: CanvasFile;
  settings: Settings;
  busy: boolean;
  connected: boolean;
  status: { level: "info" | "error"; message: string } | null;
  selectedIds: string[];
  tab: "chat" | "canvas";
  setTab: (tab: "chat" | "canvas") => void;
  dismissStatus: () => void;
  send: (text: string, assetIds?: string[]) => Promise<void>;
  stop: () => void;
  newSession: () => Promise<void>;
  openSession: (id: string) => Promise<void>;
  deleteSession: (id: string) => Promise<void>;
  addCard: (
    input: Partial<Card> & { kind: CardKind; title: string; provenance?: CardProvenance },
  ) => Promise<Card | null>;
  updateCard: (id: string, patch: Record<string, unknown>) => Promise<void>;
  moveCards: (items: { id: string; x: number; y: number; width?: number; height?: number; resized?: boolean }[]) => void;
  deleteCards: (ids: string[]) => Promise<void>;
  selectCards: (ids: string[]) => void;
  replyPermission: (requestId: string, behavior: "allow" | "deny") => Promise<void>;
  setTheme: (theme: Settings["theme"]) => void;
  setPermissionMode: (mode: Settings["permissionMode"]) => Promise<void>;
  setAgent: (agent: Settings["agent"]) => Promise<void>;
  canvasRef: React.MutableRefObject<CanvasController | null>;
  selectedCards: Card[];
}

const Ctx = createContext<Store | null>(null);

export function useStore() {
  const value = useContext(Ctx);
  if (!value) throw new Error("Store missing");
  return value;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [canvas, setCanvas] = useState<CanvasFile>(emptyCanvas());
  const [settings, setSettings] = useState<Settings>({ permissionMode: "default", agent: "auto", theme: "system" });
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState<Store["status"]>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [tab, setTab] = useState<"chat" | "canvas">("chat");
  const canvasRef = useRef<CanvasController | null>(null);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  useEffect(() => {
    let stop = false;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const apply = (event: ServerEvent) => {
      if (event.type === "session") {
        setSessions((current) => upsertSummary(current, event.session));
        if (!sessionRef.current || sessionRef.current.id === event.session.id) setSession(event.session);
      } else if (event.type === "sessions") setSessions(event.sessions);
      else if (event.type === "canvas") {
        setCanvas((prev) => mergeCanvas(prev, event.canvas));
      } else if (event.type === "busy") {
        if (!sessionRef.current || sessionRef.current.id === event.sessionId) setBusy(event.busy);
      } else if (event.type === "status") setStatus({ level: event.level, message: event.message });
      else if (event.type === "settings") setSettings(event.settings);
    };

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(bootstrapToken())}`);
      socket.onopen = () => {
        if (!stop) setConnected(true);
      };
      socket.onclose = () => {
        if (stop) return;
        setConnected(false);
        timer = setTimeout(connect, 1000);
      };
      socket.onmessage = (ev) => {
        try {
          apply(JSON.parse(String(ev.data)) as ServerEvent);
        } catch {
          /* ignore */
        }
      };
    };

    (async () => {
      try {
        const boot = await fetch("/api/bootstrap").then((res) => {
          if (!res.ok) throw new Error("The local server did not answer.");
          return res.json() as Promise<Bootstrap>;
        });
        if (stop) return;
        setToken(boot.token);
        rememberToken(boot.token);
        setBootstrap(boot);
        setSettings(boot.settings);
        applyTheme(boot.settings.theme);
        const state = await api<{
          sessions: SessionSummary[];
          session: Session | null;
          canvas: CanvasFile;
          settings: Settings;
          busy: boolean;
        }>("/api/state");
        if (stop) return;
        setSessions(state.sessions);
        setSession(state.session);
        setCanvas(state.canvas);
        setSettings(state.settings);
        setBusy(state.busy);
        setReady(true);
        connect();
      } catch (err) {
        if (!stop) setError(err instanceof Error ? err.message : "Could not open AI Canvas.");
      }
    })();

    return () => {
      stop = true;
      socket?.close();
      if (timer) clearTimeout(timer);
    };
  }, []);

  const selectedCards = useMemo(
    () => canvas.cards.filter((card) => selectedIds.includes(card.id)),
    [canvas.cards, selectedIds],
  );

  const value: Store = {
    ready,
    error,
    bootstrap,
    sessions,
    session,
    canvas,
    settings,
    busy,
    connected,
    status,
    selectedIds,
    tab,
    setTab,
    dismissStatus: () => setStatus(null),
    canvasRef,
    selectedCards,
    async send(text, assetIds = []) {
      if (!session) return;
      await api(`/api/sessions/${session.id}/messages`, {
        method: "POST",
        body: JSON.stringify({ text, cardIds: selectedIds, assetIds }),
      });
      setSelectedIds([]);
      canvasRef.current?.clearSelection();
    },
    stop() {
      if (!session) return;
      void api(`/api/sessions/${session.id}/stop`, { method: "POST" });
    },
    async newSession() {
      const result = await api<{ session: Session }>("/api/sessions", { method: "POST" });
      setSession(result.session);
      setTab("chat");
    },
    async openSession(id) {
      const result = await api<{ session: Session }>(`/api/sessions/${id}/open`, { method: "POST" });
      setSession(result.session);
      setTab("chat");
    },
    async deleteSession(id) {
      const result = await api<{ session: Session | null; sessions: SessionSummary[] }>(`/api/sessions/${id}`, {
        method: "DELETE",
      });
      setSessions(result.sessions);
      if (result.session) setSession(result.session);
    },
    async addCard(input) {
      const result = await api<{ card: Card }>("/api/cards", { method: "POST", body: JSON.stringify(input) });
      setCanvas((prev) => ({ ...prev, cards: upsertCard(prev.cards, result.card) }));
      return result.card;
    },
    async updateCard(id, patch) {
      const result = await api<{ card: Card }>(`/api/cards/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
      // A patch that sets a size (expand/collapse) wins over the local size; otherwise keep local geometry.
      const resized = typeof patch.width === "number" || typeof patch.height === "number";
      setCanvas((prev) => ({ ...prev, cards: upsertCard(prev.cards, result.card, resized) }));
    },
    moveCards(items) {
      setCanvas((prev) => ({
        ...prev,
        cards: prev.cards.map((card) => {
          const next = items.find((item) => item.id === card.id);
          return next
            ? { ...card, x: next.x, y: next.y, width: next.width ?? card.width, height: next.height ?? card.height }
            : card;
        }),
      }));
      void api<{ cards: Card[] }>("/api/cards/layout", { method: "POST", body: JSON.stringify({ items }) })
        .then((result) => {
          const byId = new Map(result.cards.map((card) => [card.id, card]));
          setCanvas((prev) => ({
            ...prev,
            cards: prev.cards.map((card) => {
              const next = byId.get(card.id);
              return next ? { ...card, history: next.history, updatedAt: next.updatedAt, color: next.color } : card;
            }),
          }));
        })
        .catch(() => {});
    },
    async deleteCards(ids) {
      setCanvas((prev) => ({ ...prev, cards: prev.cards.filter((card) => !ids.includes(card.id)) }));
      setSelectedIds((current) => current.filter((id) => !ids.includes(id)));
      await api("/api/cards", { method: "DELETE", body: JSON.stringify({ ids }) });
    },
    selectCards(ids) {
      setSelectedIds(ids);
      void api("/api/selection", { method: "POST", body: JSON.stringify({ cardIds: ids }) });
    },
    async replyPermission(requestId, behavior) {
      if (!session) return;
      await api(`/api/sessions/${session.id}/permission`, {
        method: "POST",
        body: JSON.stringify({ requestId, behavior }),
      });
    },
    setTheme(theme) {
      applyTheme(theme);
      setSettings((current) => ({ ...current, theme }));
      void api("/api/settings", { method: "POST", body: JSON.stringify({ theme }) });
    },
    async setPermissionMode(permissionMode) {
      const result = await api<{ settings: Settings }>("/api/settings", {
        method: "POST",
        body: JSON.stringify({ permissionMode }),
      });
      setSettings(result.settings);
    },
    async setAgent(agent) {
      const result = await api<{ settings: Settings; agent: Bootstrap["agent"] }>("/api/settings", {
        method: "POST",
        body: JSON.stringify({ agent }),
      });
      setSettings(result.settings);
      setBootstrap((current) => (current ? { ...current, agent: result.agent } : current));
    },
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function upsertSummary(current: SessionSummary[], session: Session): SessionSummary[] {
  const summary = {
    id: session.id,
    title: session.title,
    updatedAt: session.updatedAt,
    claudeSessionId: session.claudeSessionId,
  };
  const rest = current.filter((item) => item.id !== session.id);
  return [summary, ...rest].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function upsertCard(cards: Card[], card: Card, takeSize = false) {
  const index = cards.findIndex((item) => item.id === card.id);
  if (index === -1) return [...cards, card];
  const next = cards.slice();
  const size = takeSize ? {} : { width: cards[index].width, height: cards[index].height };
  next[index] = { ...card, x: cards[index].x, y: cards[index].y, ...size };
  return next;
}

function mergeCanvas(prev: CanvasFile, next: CanvasFile): CanvasFile {
  const prevById = new Map(prev.cards.map((card) => [card.id, card]));
  return {
    ...next,
    viewport: prev.viewport,
    cards: next.cards.map((card) => {
      const old = prevById.get(card.id);
      return old ? { ...card, x: old.x, y: old.y, width: old.width, height: old.height } : card;
    }),
  };
}

export function applyTheme(theme: Settings["theme"]) {
  const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  localStorage.setItem("aicanvas-theme", theme);
}

let memoryToken = "";
function rememberToken(value: string) {
  memoryToken = value;
}
function bootstrapToken() {
  return memoryToken;
}
