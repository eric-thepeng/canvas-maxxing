import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Moon, Sun, Plus, Terminal, Trash2, ChevronDown } from "lucide-react";
import { useStore } from "./state";
import { MessageView, SelectionDrag } from "./components/MessageView";
import { CanvasPane } from "./components/CanvasPane";
import { TerminalPane } from "./components/TerminalPane";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, Textarea } from "./components/ui";
import { uploadFile } from "./lib/api";
import type { Settings } from "../shared/types";

const CHAT_WIDTH_KEY = "aicanvas-chat-width";
const DEFAULT_CHAT_RATIO = 1 / 3;
const MIN_CHAT_PX = 280;
const MAX_CHAT_RATIO = 0.7;

const MODES: { id: Settings["permissionMode"]; label: string }[] = [
  { id: "default", label: "Ask" },
  { id: "acceptEdits", label: "Accept edits" },
  { id: "plan", label: "Plan" },
  { id: "dontAsk", label: "Don't ask" },
  { id: "bypassPermissions", label: "Bypass" },
];

export function App() {
  const store = useStore();
  const [showTerminal, setShowTerminal] = useState(false);
  const [banner, setBanner] = useState(true);
  const [chatWidth, setChatWidth] = useState(readChatWidth);
  const [dragging, setDragging] = useState(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const dark = document.documentElement.classList.contains("dark");

  useEffect(() => {
    localStorage.setItem(CHAT_WIDTH_KEY, String(chatWidth));
  }, [chatWidth]);

  useEffect(() => {
    const reclamp = () => {
      const parent = workspaceRef.current?.getBoundingClientRect().width ?? window.innerWidth;
      setChatWidth((current) => clampChatWidth(current, parent));
    };
    reclamp();
    window.addEventListener("resize", reclamp);
    return () => window.removeEventListener("resize", reclamp);
  }, [store.ready]);

  if (store.error) {
    return (
      <div className="boot-error">
        <p>{store.error}</p>
      </div>
    );
  }
  if (!store.ready || !store.session || !store.bootstrap) {
    return <div className="boot">Opening the canvas…</div>;
  }

  const claudeMissing = !store.bootstrap.claude.available;
  const demo = store.bootstrap.agent === "mock";

  return (
    <div className="app" data-testid="app">
      <header className="topbar">
        <div className="brand">
          <svg className="mark" viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="8" fill="currentColor" />
            <rect x="5" y="6" width="9" height="20" rx="2" fill="var(--bg)" />
            <rect x="17" y="6" width="10" height="8" rx="2" fill="var(--soft)" />
            <rect x="17" y="17" width="10" height="9" rx="2" fill="var(--bg)" />
          </svg>
          <strong>AI Canvas</strong>
          <span>{store.bootstrap.projectName}</span>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger className="text-btn session-trigger" data-testid="session-menu">
            <span className="session-title">{store.session.title}</span>
            <ChevronDown size={14} />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {store.sessions.map((item) => (
              <DropdownMenuItem key={item.id} onSelect={() => void store.openSession(item.id)}>
                {item.title}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void store.newSession()}>New chat</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="top-actions">
          <span className="pill" data-testid="agent-mode">
            {demo ? "Demo" : store.bootstrap.claude.version || "Claude"}
            {!store.connected ? " · reconnecting" : ""}
          </span>
          <select
            className="mode-select"
            aria-label="Permission mode"
            value={store.settings.permissionMode}
            onChange={(event) => void store.setPermissionMode(event.target.value as Settings["permissionMode"])}
          >
            {MODES.map((mode) => (
              <option key={mode.id} value={mode.id}>
                {mode.label}
              </option>
            ))}
          </select>
          <Button variant="outline" size="icon" data-testid="new-chat" aria-label="New chat" onClick={() => void store.newSession()}>
            <Plus size={16} />
          </Button>
          <Button
            variant={showTerminal ? "default" : "outline"}
            size="icon"
            aria-label="Terminal"
            onClick={() => setShowTerminal((value) => !value)}
          >
            <Terminal size={16} />
          </Button>
          <Button
            variant="outline"
            size="icon"
            data-testid="theme-toggle"
            aria-label="Toggle theme"
            onClick={() => store.setTheme(dark ? "light" : "dark")}
          >
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </Button>
          <DeleteChat />
        </div>
      </header>
      {claudeMissing && banner && (
        <div className="banner" data-testid="claude-banner">
          <p>
            Claude Code isn’t on your PATH. Install it, run <code>claude</code> once to sign in, then restart. Demo mode is on so you can try the canvas. AI Canvas never sees your credentials.
          </p>
          <button className="icon-btn" data-testid="dismiss-banner" aria-label="Dismiss" onClick={() => setBanner(false)}>
            ×
          </button>
        </div>
      )}
      {store.status && (
        <div className="banner">
          <p>{store.status.message}</p>
          <button className="icon-btn" aria-label="Dismiss status" onClick={store.dismissStatus}>
            ×
          </button>
        </div>
      )}
      <div className="tabs">
        <button role="tab" aria-selected={store.tab === "chat"} onClick={() => store.setTab("chat")}>
          Chat
        </button>
        <button role="tab" aria-selected={store.tab === "canvas"} onClick={() => store.setTab("canvas")}>
          Canvas
        </button>
      </div>
      <div
        className="workspace"
        data-tab={store.tab}
        ref={workspaceRef}
        style={{ "--chat-width": `${chatWidth}px` } as CSSProperties}
      >
        <section className="chat">{showTerminal ? <TerminalPane dark={dark} /> : <Chat />}</section>
        <div
          className={`splitter${dragging ? " is-active" : ""}`}
          data-testid="splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize chat"
          aria-valuemin={MIN_CHAT_PX}
          aria-valuenow={Math.round(chatWidth)}
          aria-valuemax={Math.round((workspaceRef.current?.getBoundingClientRect().width || window.innerWidth) * MAX_CHAT_RATIO)}
          tabIndex={0}
          onPointerDown={(event) => onSplitterDown(event, workspaceRef.current, chatWidth, setChatWidth, setDragging)}
          onDoubleClick={() => resetChatWidth(workspaceRef.current, setChatWidth)}
          onKeyDown={(event) => onSplitterKey(event, workspaceRef.current, setChatWidth)}
        />
        <CanvasPane ref={store.canvasRef} />
      </div>
      <SelectionDrag />
    </div>
  );
}

function Chat() {
  const store = useStore();
  const scroller = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
  const stick = useRef(true);

  useEffect(() => {
    if (stick.current) scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [store.session?.messages]);

  const submit = async () => {
    const value = text.trim();
    if (!value && files.length === 0) return;
    setText("");
    const assetIds = files.map((file) => file.id);
    setFiles([]);
    await store.send(value, assetIds);
  };

  return (
    <>
      <div
        className="transcript"
        ref={scroller}
        onScroll={(event) => {
          const el = event.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {store.session?.messages.length === 0 && (
          <div className="empty-chat">
            <h2>Keep the useful parts.</h2>
            <p>
              {store.bootstrap?.agent === "mock"
                ? "Demo mode will stream a review, ask to run a check, and pin a diagram, a preview, and notes."
                : "Ask Claude Code about this project. Pin what you want to keep, or drag a sentence onto the canvas."}
            </p>
          </div>
        )}
        {store.session?.messages.map((message) => (
          <MessageView key={message.id} message={message} />
        ))}
      </div>
      <form
        className="composer-wrap"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {store.selectedCards.length > 0 && (
          <div className="context-row">
            {store.selectedCards.map((card) => (
              <button
                key={card.id}
                type="button"
                className="context-chip"
                data-testid="context-chip"
                onClick={() => {
                  store.selectCards(store.selectedIds.filter((id) => id !== card.id));
                  store.canvasRef.current?.deselect(card.id);
                }}
              >
                {card.title}
              </button>
            ))}
          </div>
        )}
        <div
          className="composer"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            void addFiles(event.dataTransfer.files, setFiles);
          }}
        >
          {files.length > 0 && <div className="pending-file">{files.map((file) => file.name).join(", ")}</div>}
          <Textarea
            data-testid="composer"
            rows={2}
            placeholder={store.bootstrap?.agent === "mock" ? "Ask about the login flow…" : "Message Claude Code…"}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onPaste={(event) => {
              const list = event.clipboardData.files;
              if (list.length) {
                event.preventDefault();
                void addFiles(list, setFiles);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          <div className="composer-actions">
            <span className="composer-hint">Enter to send · Shift+Enter for a new line</span>
            <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
              {store.busy && (
                <Button type="button" variant="outline" data-testid="stop" onClick={store.stop}>
                  Stop
                </Button>
              )}
              <Button type="submit" data-testid="send" disabled={store.busy || (!text.trim() && files.length === 0)}>
                Send
              </Button>
            </span>
          </div>
        </div>
      </form>
    </>
  );
}

function DeleteChat() {
  const store = useStore();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="outline" size="icon" aria-label="Delete chat" onClick={() => setOpen(true)}>
        <Trash2 size={16} />
      </Button>
      <DialogContent>
        <DialogTitle>Delete this chat?</DialogTitle>
        <DialogDescription>The canvas stays. Only this conversation is removed.</DialogDescription>
        <div className="row" style={{ marginTop: 16 }}>
          <Button
            onClick={() => {
              if (store.session) void store.deleteSession(store.session.id);
              setOpen(false);
            }}
          >
            Delete
          </Button>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function readChatWidth() {
  const width = window.innerWidth;
  try {
    const stored = Number(localStorage.getItem(CHAT_WIDTH_KEY));
    if (Number.isFinite(stored) && stored > 0) return clampChatWidth(stored, width);
  } catch {
    /* private mode */
  }
  return clampChatWidth(width * DEFAULT_CHAT_RATIO, width);
}

function clampChatWidth(width: number, workspaceWidth: number) {
  const max = Math.max(MIN_CHAT_PX, workspaceWidth * MAX_CHAT_RATIO);
  return Math.round(Math.min(max, Math.max(MIN_CHAT_PX, width)));
}

function resetChatWidth(workspace: HTMLElement | null, setChatWidth: (width: number) => void) {
  const parent = workspace?.getBoundingClientRect().width ?? window.innerWidth;
  setChatWidth(clampChatWidth(parent * DEFAULT_CHAT_RATIO, parent));
}

function onSplitterDown(
  event: ReactPointerEvent<HTMLDivElement>,
  workspace: HTMLElement | null,
  chatWidth: number,
  setChatWidth: (width: number) => void,
  setDragging: (value: boolean) => void,
) {
  if (event.button !== 0 || !workspace) return;
  event.preventDefault();
  const handle = event.currentTarget;
  handle.setPointerCapture(event.pointerId);
  const parentWidth = workspace.getBoundingClientRect().width;
  const startX = event.clientX;
  setDragging(true);
  document.body.classList.add("is-resizing");
  const move = (ev: PointerEvent) => setChatWidth(clampChatWidth(chatWidth + ev.clientX - startX, parentWidth));
  const end = (ev: PointerEvent) => {
    if (handle.hasPointerCapture(ev.pointerId)) handle.releasePointerCapture(ev.pointerId);
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", end);
    handle.removeEventListener("pointercancel", end);
    setDragging(false);
    document.body.classList.remove("is-resizing");
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}

function onSplitterKey(
  event: ReactKeyboardEvent<HTMLDivElement>,
  workspace: HTMLElement | null,
  setChatWidth: (value: number | ((current: number) => number)) => void,
) {
  const parent = workspace?.getBoundingClientRect().width ?? window.innerWidth;
  const step = event.shiftKey ? 48 : 16;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    setChatWidth((current) => clampChatWidth(current - step, parent));
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    setChatWidth((current) => clampChatWidth(current + step, parent));
  } else if (event.key === "Enter" || event.key === "Home") {
    event.preventDefault();
    setChatWidth(clampChatWidth(parent * DEFAULT_CHAT_RATIO, parent));
  }
}

async function addFiles(list: FileList, setFiles: (value: { id: string; name: string }[] | ((current: { id: string; name: string }[]) => { id: string; name: string }[])) => void) {
  const next: { id: string; name: string }[] = [];
  for (const file of [...list]) {
    const uploaded = await uploadFile(file);
    next.push({ id: uploaded.asset.id, name: uploaded.asset.name });
  }
  setFiles((current) => [...current, ...next]);
}
