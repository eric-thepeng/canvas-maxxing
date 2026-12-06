import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  NodeResizeControl,
  NodeResizer,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useNodesState,
  useReactFlow,
  type Node,
  type NodeChange,
  type NodeProps,
} from "@xyflow/react";
import { ExternalLink, History, Maximize2, Minimize2, Trash2, Type } from "lucide-react";
import type { Card, CardOrigin } from "../../shared/types";
import { FILE_COMPACT_SIZE, FILE_EXPANDED_SIZE, isFileExpanded } from "../../shared/types";
import { FileIcon, FilePreview, fileCategory, fileLabel, fileName, fileSource } from "./FileCard";
import { excerptCard } from "../../shared/markdown";
import { compileReactArtifact, htmlArtifact, IFRAME_SANDBOX } from "../../shared/artifact";
import { api, assetUrl, uploadFile } from "../lib/api";
import { highlight } from "../lib/highlight";
import { useStore, type CanvasController } from "../state";
import { Button } from "./ui";
import { HistoryPanel } from "./HistoryPanel";

const OpenHistory = createContext<(id: string) => void>(() => {});

type CardData = { card: Card };
type FlowNode = Node<CardData, "card">;

const nodeTypes = { card: CardNode };

export const CanvasPane = forwardRef<CanvasController>(function CanvasPane(_props, ref) {
  return (
    <ReactFlowProvider>
      <CanvasInner ref={ref} />
    </ReactFlowProvider>
  );
});

const CanvasInner = forwardRef<CanvasController>(function CanvasInner(_props, ref) {
  const store = useStore();
  const { screenToFlowPosition, fitView, getViewport, setViewport } = useReactFlow();
  const dark = document.documentElement.classList.contains("dark");
  const [nodes, setNodes] = useNodesState<FlowNode>(store.canvas.cards.map(toNode));
  const [historyId, setHistoryId] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef({ getViewport, setViewport });
  flowRef.current = { getViewport, setViewport };

  useEffect(() => {
    const root = wrapRef.current;
    if (!root) return;
    let locked: { x: number; y: number; zoom: number } | null = null;
    const observer = new ResizeObserver(() => {
      const api = flowRef.current;
      if (document.body.classList.contains("is-resizing")) {
        if (!locked) locked = api.getViewport();
        const current = api.getViewport();
        if (
          locked &&
          (Math.abs(current.x - locked.x) > 0.5 ||
            Math.abs(current.y - locked.y) > 0.5 ||
            Math.abs(current.zoom - locked.zoom) > 0.001)
        ) {
          void api.setViewport(locked, { duration: 0 });
        }
      } else {
        locked = null;
      }
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setNodes((current) => {
      const byId = new Map(current.map((node) => [node.id, node]));
      return store.canvas.cards.map((card) => {
        const prev = byId.get(card.id);
        if (!prev) return toNode(card);
        return {
          ...prev,
          data: { card },
          selected: store.selectedIds.includes(card.id),
          style: nodeStyle(card),
          position: prev.position,
          width: card.width,
          // Text boxes grow with their text, so never pin a height on them.
          height: card.kind === "textbox" ? undefined : card.height,
        };
      });
    });
  }, [store.canvas.cards, store.selectedIds, setNodes]);

  useImperativeHandle(ref, () => ({
    dropExcerpt(clientX, clientY, excerpt) {
      const el = document.elementFromPoint(clientX, clientY);
      if (!el?.closest("[data-testid='canvas-drop']")) return false;
      const pos = screenToFlowPosition({ x: clientX, y: clientY });
      const card = excerptCard(excerpt.markdown);
      void store.addCard({
        ...card,
        sourceMessageId: excerpt.messageId,
        x: pos.x,
        y: pos.y,
        provenance: userProvenance("drag", store.session?.id),
      });
      return true;
    },
    clearSelection() {
      setNodes((current) => current.map((node) => ({ ...node, selected: false })));
    },
    deselect(id) {
      setNodes((current) => current.map((node) => (node.id === id ? { ...node, selected: false } : node)));
    },
  }));

  const onChange = (changes: NodeChange<FlowNode>[]) => {
    setNodes((current) => {
      const next = applyNodeChanges(changes, current);
      const settled = changes.some(
        (change) =>
          (change.type === "position" && change.dragging === false) ||
          (change.type === "dimensions" && change.resizing === false),
      );
      if (settled) {
        const resized = new Set(
          changes.flatMap((change) => (change.type === "dimensions" && change.resizing === false ? [change.id] : [])),
        );
        const items = next.map((node) => ({
          id: node.id,
          x: node.position.x,
          y: node.position.y,
          width: nodeWidth(node),
          height: nodeHeight(node),
          resized: resized.has(node.id) || undefined,
        }));
        queueMicrotask(() => store.moveCards(items));
      }
      return next;
    });
  };

  const onDrop = async (event: DragEvent) => {
    event.preventDefault();
    const pos = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const custom = event.dataTransfer.getData("application/x-aicanvas");
    if (custom) {
      const payload = JSON.parse(custom) as { markdown: string; messageId?: string };
      const card = excerptCard(payload.markdown);
      await store.addCard({
        ...card,
        sourceMessageId: payload.messageId,
        x: pos.x,
        y: pos.y,
        provenance: userProvenance("drag", store.session?.id),
      });
      return;
    }
    const files = [...event.dataTransfer.files];
    if (files.length) {
      for (const file of files) {
        const uploaded = await uploadFile(file);
        await store.addCard({
          kind: "file",
          title: file.name,
          assetId: uploaded.asset.id,
          mime: uploaded.asset.mime,
          x: pos.x,
          y: pos.y,
          provenance: userProvenance("drop", store.session?.id),
        });
      }
      return;
    }
    const text = (event.dataTransfer.getData("text/uri-list") || event.dataTransfer.getData("text/plain")).trim();
    if (!text) return;
    const first = text.split(/\s+/)[0] || text;
    if (/^https?:\/\//i.test(first)) {
      await store.addCard({
        kind: "link",
        title: prettyUrl(first),
        url: first,
        content: first,
        x: pos.x,
        y: pos.y,
        provenance: userProvenance("drop", store.session?.id),
      });
    } else {
      await store.addCard({
        kind: "note",
        title: "Note",
        content: text,
        x: pos.x,
        y: pos.y,
        provenance: userProvenance("drop", store.session?.id),
      });
    }
  };

  const historyCard = historyId ? store.canvas.cards.find((card) => card.id === historyId) ?? null : null;
  const jumpTo = (messageId: string) => {
    store.setTab("chat");
    window.setTimeout(() => jump(messageId), 40);
  };

  return (
    <div
      className="canvas-wrap"
      ref={wrapRef}
      data-testid="canvas-drop"
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => void onDrop(event)}
    >
      <div className="canvas-toolbar">
        <Button
          variant="outline"
          data-testid="add-text"
          onClick={async () => {
            const pane = document.querySelector(".react-flow")?.getBoundingClientRect();
            const pos = pane
              ? screenToFlowPosition({ x: pane.left + pane.width / 2 - 120, y: pane.top + 120 })
              : { x: 80, y: 80 };
            const card = await store.addCard({
              kind: "textbox",
              title: "Text",
              content: "",
              x: pos.x,
              y: pos.y,
              provenance: userProvenance("manual-note", store.session?.id),
            });
            if (card) focusTextBox(card.id);
          }}
        >
          <Type size={14} /> Add text
        </Button>
        <Button variant="outline" data-testid="fit-view" onClick={() => void fitView({ padding: 0.18, duration: 250 })}>
          <Maximize2 size={14} /> Fit
        </Button>
      </div>
      {store.canvas.cards.length === 0 && (
        <div className="canvas-empty">
          <p>Drop a file, a link, or a note. Drag a sentence out of the chat, or pin it.</p>
        </div>
      )}
      <OpenHistory.Provider value={(id) => setHistoryId((current) => (current === id ? null : id))}>
      <ReactFlow
        nodes={nodes}
        edges={[]}
        onNodesChange={onChange}
        nodeTypes={nodeTypes}
        onSelectionChange={({ nodes: selected }) => {
          if (selected.length === 0) return;
          const ids = selected.map((node) => node.id);
          const same =
            ids.length === store.selectedIds.length && ids.every((id, index) => id === store.selectedIds[index]);
          if (!same) store.selectCards(ids);
        }}
        onMoveEnd={(_, viewport) => {
          void api("/api/viewport", { method: "POST", body: JSON.stringify(viewport) }).catch(() => {});
        }}
        defaultViewport={store.canvas.viewport}
        colorMode={dark ? "dark" : "light"}
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        multiSelectionKeyCode="Shift"
        selectionKeyCode={null}
        selectionOnDrag={false}
        nodesConnectable={false}
        deleteKeyCode={null}
        proOptions={{ hideAttribution: false }}
        minZoom={0.2}
        maxZoom={2}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color={dark ? "#3a342f" : "#d5cdc3"} />
        <Controls showInteractive={false} />
      </ReactFlow>
      </OpenHistory.Provider>
      {historyCard && <HistoryPanel card={historyCard} onClose={() => setHistoryId(null)} onJump={jumpTo} />}
    </div>
  );
});

function CardNode(props: NodeProps<FlowNode>) {
  const kind = props.data.card.kind;
  if (kind === "file") return <FileCardNode {...props} />;
  if (kind === "textbox") return <TextBoxNode {...props} />;
  return <FramedCardNode {...props} />;
}

function FramedCardNode({ data, selected }: NodeProps<FlowNode>) {
  const store = useStore();
  const openHistory = useContext(OpenHistory);
  const card = data.card;
  const tint = card.color && /^#[0-9a-fA-F]{6}$/.test(card.color) ? card.color : "";
  const bodyClass = card.kind === "image" || card.kind === "video" ? "media" : card.kind === "note" ? "fill" : "";
  return (
    <article
      className={`card ${selected ? "is-selected" : ""}`}
      data-testid="card"
      data-kind={card.kind}
      data-origin={card.history?.created.origin ?? "unknown"}
      style={tint ? { boxShadow: `inset 4px 0 0 ${tint}${selected ? ", 0 0 0 2px var(--accent)" : ""}` } : undefined}
    >
      <CardResizer visible={Boolean(selected)} />
      <header>
        <span className="kind">{card.kind}</span>
        <strong>{card.title}</strong>
        <span className="card-header-actions">
          <HistoryButton id={card.id} onOpen={openHistory} />
          {card.sourceMessageId && (
            <button className="tiny nodrag nopan" data-testid="jump-source" onPointerDown={stop} onClick={() => jump(card.sourceMessageId || "")}>
              Chat
            </button>
          )}
          <button className="tiny nodrag nopan" aria-label="Remove card" onPointerDown={stop} onClick={() => void store.deleteCards([card.id])}>
            Remove
          </button>
        </span>
      </header>
      <div className={`card-body nowheel ${bodyClass}`}>
        <CardBody card={card} onChange={(content) => void store.updateCard(card.id, { content })} />
      </div>
    </article>
  );
}

/** A dropped or pinned file: a compact chip with its name and type, expandable to an inline preview. */
function FileCardNode({ data, selected }: NodeProps<FlowNode>) {
  const store = useStore();
  const openHistory = useContext(OpenHistory);
  const card = data.card;
  const name = fileName(card);
  const category = fileCategory(card.mime, card.path || name);
  const expanded = isFileExpanded(card);
  const src = fileSource(card);
  const setExpanded = (open: boolean) => void store.updateCard(card.id, open ? FILE_EXPANDED_SIZE : FILE_COMPACT_SIZE);
  const remove = () => void store.deleteCards([card.id]);

  if (!expanded) {
    return (
      <article
        className={`file-chip ${selected ? "is-selected" : ""}`}
        data-testid="card"
        data-kind="file"
        data-expanded="false"
        data-origin={card.history?.created.origin ?? "unknown"}
        title={card.path || name}
        onDoubleClick={() => setExpanded(true)}
      >
        <FileIcon category={category} />
        <div className="file-meta">
          <strong>{name}</strong>
          <span>{fileLabel(category, name)}</span>
        </div>
        <HoverActions>
          <button className="icon-btn nodrag nopan" data-testid="file-expand" aria-label="Expand preview" title="Expand preview" onPointerDown={stop} onClick={() => setExpanded(true)}>
            <Maximize2 size={13} />
          </button>
          <HistoryButton id={card.id} onOpen={openHistory} className="icon-btn" />
          <button className="icon-btn nodrag nopan" aria-label="Remove card" title="Remove" onPointerDown={stop} onClick={remove}>
            <Trash2 size={13} />
          </button>
        </HoverActions>
      </article>
    );
  }

  return (
    <article
      className={`card file-card ${selected ? "is-selected" : ""}`}
      data-testid="card"
      data-kind="file"
      data-expanded="true"
      data-origin={card.history?.created.origin ?? "unknown"}
    >
      <CardResizer visible={Boolean(selected)} minWidth={280} minHeight={180} />
      <header>
        <FileIcon category={category} size={16} />
        <strong title={card.path || name}>{name}</strong>
        <span className="card-header-actions">
          {src && (
            <a className="icon-btn nodrag nopan" href={src} target="_blank" rel="noreferrer" aria-label="Open in new tab" title="Open in new tab" onPointerDown={stop}>
              <ExternalLink size={13} />
            </a>
          )}
          <button className="icon-btn nodrag nopan" data-testid="file-collapse" aria-label="Collapse preview" title="Collapse" onPointerDown={stop} onClick={() => setExpanded(false)}>
            <Minimize2 size={13} />
          </button>
          <HistoryButton id={card.id} onOpen={openHistory} className="icon-btn" />
          <button className="icon-btn nodrag nopan" aria-label="Remove card" title="Remove" onPointerDown={stop} onClick={remove}>
            <Trash2 size={13} />
          </button>
        </span>
      </header>
      <div className={`card-body nowheel file-preview ${category === "code" || category === "text" ? "" : "media"}`}>
        <FilePreview card={card} category={category} />
      </div>
    </article>
  );
}

/** Free text placed straight on the canvas. Click to select and drag, double-click (or type right after adding) to edit. */
function TextBoxNode({ data, selected }: NodeProps<FlowNode>) {
  const store = useStore();
  const openHistory = useContext(OpenHistory);
  const card = data.card;
  const [editing, setEditing] = useState(false);
  return (
    <div
      className={`textbox ${selected ? "is-selected" : ""} ${editing ? "is-editing" : ""}`}
      data-testid="card"
      data-kind="textbox"
      data-origin={card.history?.created.origin ?? "unknown"}
      onDoubleClick={(event) => {
        event.currentTarget.querySelector("textarea")?.focus();
      }}
    >
      {selected && (
        <NodeResizeControl
          position="right"
          resizeDirection="horizontal"
          minWidth={80}
          className="textbox-resize nodrag"
        />
      )}
      <HoverActions>
        <HistoryButton id={card.id} onOpen={openHistory} className="icon-btn" />
        <button className="icon-btn nodrag nopan" aria-label="Remove text" title="Remove" onPointerDown={stop} onClick={() => void store.deleteCards([card.id])}>
          <Trash2 size={13} />
        </button>
      </HoverActions>
      <TextEditor
        value={card.content || ""}
        className={`textbox-edit nowheel ${editing ? "nodrag nopan" : ""}`}
        placeholder="Type something"
        autoGrow
        onFocus={() => setEditing(true)}
        onBlur={() => setEditing(false)}
        onCommit={(content) => void store.updateCard(card.id, { content })}
      />
    </div>
  );
}

function CardResizer({ visible, minWidth = 200, minHeight = 120 }: { visible: boolean; minWidth?: number; minHeight?: number }) {
  return (
    <NodeResizer
      isVisible={visible}
      minWidth={minWidth}
      minHeight={minHeight}
      color="var(--accent)"
      lineClassName="card-resize-line"
      handleClassName="card-resize-handle"
    />
  );
}

function HoverActions({ children }: { children: ReactNode }) {
  return <div className="hover-actions nodrag nopan">{children}</div>;
}

function HistoryButton({ id, onOpen, className = "tiny icon-tiny" }: { id: string; onOpen: (id: string) => void; className?: string }) {
  return (
    <button
      className={`${className} nodrag nopan`}
      data-testid="card-history"
      aria-label="Card history"
      title="History"
      onPointerDown={stop}
      onClick={() => onOpen(id)}
    >
      <History size={13} />
    </button>
  );
}

function stop(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}

function focusTextBox(id: string) {
  // The node mounts after the next render; poll briefly for it.
  let tries = 0;
  const attempt = () => {
    const area = document.querySelector<HTMLTextAreaElement>(`.react-flow__node[data-id="${CSS.escape(id)}"] textarea`);
    if (area) area.focus();
    else if (tries++ < 20) window.setTimeout(attempt, 25);
  };
  window.setTimeout(attempt, 0);
}

function CardBody({ card, onChange }: { card: Card; onChange: (content: string) => void }) {
  if (card.kind === "note") {
    return (
      <TextEditor
        value={card.content || ""}
        className="note-edit nodrag nopan nowheel"
        placeholder="Write something worth keeping."
        onCommit={onChange}
      />
    );
  }
  if (card.kind === "link" && card.url) {
    return (
      <a href={card.url} target="_blank" rel="noreferrer">
        {card.url}
      </a>
    );
  }
  if ((card.kind === "image" || card.kind === "video") && card.assetId) {
    return card.kind === "video" ? <video src={assetUrl(card.assetId)} controls /> : <img src={assetUrl(card.assetId)} alt={card.title} />;
  }
  if (card.kind === "code") {
    return (
      <pre>
        <code dangerouslySetInnerHTML={{ __html: highlight(card.content || "", card.language) }} />
      </pre>
    );
  }
  if (card.kind === "mermaid") return <MermaidBlock source={card.content || ""} />;
  if (card.kind === "artifact") return <Artifact card={card} />;
  return <div className="prose">{card.content}</div>;
}

function Artifact({ card }: { card: Card }) {
  let src = "";
  let error = "";
  try {
    const language = card.language || "";
    src =
      language === "tsx" || language === "jsx" || language === "react"
        ? compileReactArtifact(card.content || "")
        : htmlArtifact(card.content || "");
  } catch (err) {
    error = err instanceof Error ? err.message : "Could not render";
  }
  if (error) return <pre>{error}</pre>;
  return <iframe title={card.title} sandbox={IFRAME_SANDBOX} srcDoc={src} className="artifact-frame tall" />;
}

function MermaidBlock({ source }: { source: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let cancel = false;
    const dark = document.documentElement.classList.contains("dark");
    void import("mermaid").then(async ({ default: mermaid }) => {
      try {
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "neutral" });
        const rendered = await mermaid.render(`c${Math.random().toString(36).slice(2)}`, source);
        if (!cancel) setSvg(rendered.svg);
      } catch {
        if (!cancel) setSvg("");
      }
    });
    return () => {
      cancel = true;
    };
  }, [source]);
  if (!svg) return <pre>{source}</pre>;
  return <div className="mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function TextEditor({
  value,
  onCommit,
  className,
  placeholder,
  autoGrow = false,
  onFocus,
  onBlur,
}: {
  value: string;
  onCommit: (content: string) => void;
  className: string;
  placeholder: string;
  autoGrow?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const committed = useRef(value);
  const onCommitRef = useRef(onCommit);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  onCommitRef.current = onCommit;

  useEffect(() => {
    if (document.activeElement === areaRef.current) return;
    if (value !== committed.current) {
      committed.current = value;
      setDraft(value);
    }
  }, [value]);

  useEffect(() => {
    if (draft === committed.current) return;
    const timer = window.setTimeout(() => {
      if (draft === committed.current) return;
      committed.current = draft;
      onCommitRef.current(draft);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [draft]);

  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!autoGrow || !area) return;
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight}px`;
  }, [draft, autoGrow]);

  return (
    <textarea
      ref={areaRef}
      className={className}
      value={draft}
      rows={autoGrow ? 1 : undefined}
      placeholder={placeholder}
      onChange={(event) => setDraft(event.target.value)}
      onFocus={onFocus}
      onBlur={() => {
        onBlur?.();
        if (draft === committed.current) return;
        committed.current = draft;
        onCommitRef.current(draft);
      }}
    />
  );
}

function userProvenance(origin: CardOrigin, sessionId?: string) {
  return { actor: "user" as const, origin, sessionId };
}

function nodeWidth(node: FlowNode) {
  if (typeof node.width === "number") return node.width;
  if (typeof node.style?.width === "number") return node.style.width;
  return node.measured?.width;
}

function nodeHeight(node: FlowNode) {
  if (typeof node.height === "number") return node.height;
  if (typeof node.style?.height === "number") return node.style.height;
  return node.measured?.height;
}

function toNode(card: Card): FlowNode {
  return {
    id: card.id,
    type: "card",
    position: { x: card.x, y: card.y },
    data: { card },
    style: nodeStyle(card),
  };
}

function nodeStyle(card: Card) {
  return card.kind === "textbox" ? { width: card.width } : { width: card.width, height: card.height };
}

function prettyUrl(url: string) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname === "/" ? "" : parsed.pathname}`.slice(0, 80);
  } catch {
    return url.slice(0, 80);
  }
}

function jump(id: string) {
  const node = document.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
  node?.scrollIntoView({ behavior: "smooth", block: "center" });
  node?.classList.add("flash");
}
