import { useEffect, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Pin } from "lucide-react";
import type { Block, ChatMessage } from "../../shared/types";
import { excerptCard, splitMarkdown, type MdBlock } from "../../shared/markdown";
import { compileReactArtifact, htmlArtifact, IFRAME_SANDBOX } from "../../shared/artifact";
import { assetUrl } from "../lib/api";
import { highlight } from "../lib/highlight";
import { useStore } from "../state";

export function MessageView({ message }: { message: ChatMessage }) {
  const store = useStore();
  const markdown = message.blocks
    .filter((block): block is Extract<Block, { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("\n\n");

  return (
    <article
      className={`message ${message.role}`}
      data-testid="message"
      data-message-id={message.id}
      data-role={message.role}
    >
      {message.role === "user" ? (
        <div className="user-bubble">
          {message.attachments && message.attachments.length > 0 && (
            <div className="sent-row">
              {message.attachments.map((item) => (
                <span key={item.id} className="sent-chip" data-testid="sent-attachment">
                  {item.title}
                </span>
              ))}
            </div>
          )}
          <div className="prose">{message.blocks.find((block) => block.type === "text")?.type === "text" && markdown}</div>
          {message.blocks
            .filter((block): block is Extract<Block, { type: "image" }> => block.type === "image")
            .map((block) => (
              <img key={block.id} src={assetUrl(block.assetId)} alt={block.alt || ""} />
            ))}
        </div>
      ) : (
        <div className="assistant-body" data-testid={message.role === "assistant" ? "assistant-markdown" : undefined}>
          {message.role === "assistant" && markdown && (
            <div className="msg-tools">
              <button
                className="tiny"
                data-testid="pin-message"
                onClick={() =>
                  void store.addCard({
                    kind: "text",
                    title: markdown.replace(/\s+/g, " ").trim().slice(0, 48) || "Message",
                    content: markdown,
                    sourceMessageId: message.id,
                    provenance: { actor: "user", origin: "pin", sessionId: store.session?.id },
                  })
                }
              >
                <Pin size={13} /> Pin message
              </button>
            </div>
          )}
          {message.blocks.map((block) => (
            <BlockView key={block.id} block={block} messageId={message.id} />
          ))}
        </div>
      )}
    </article>
  );
}

function BlockView({ block, messageId }: { block: Block; messageId: string }) {
  const store = useStore();
  if (block.type === "text") {
    return (
      <MarkdownBody
        markdown={block.text}
        messageId={messageId}
        onPin={(partial) =>
          void store.addCard({
            ...partial,
            sourceMessageId: messageId,
            provenance: { actor: "user", origin: "pin", sessionId: store.session?.id },
          })
        }
      />
    );
  }
  if (block.type === "thinking") {
    return (
      <details className="thinking">
        <summary>Thinking</summary>
        <pre>{block.text}</pre>
      </details>
    );
  }
  if (block.type === "tool") {
    return (
      <details className="tool" data-testid="tool-block">
        <summary>
          <span>{toolLabel(block.name)}</span>
          <span>{toolSummary(block.name, block.input)}</span>
          <span style={{ marginLeft: "auto" }}>{block.status === "running" ? "running" : block.isError ? "failed" : "done"}</span>
        </summary>
        <pre>{JSON.stringify(block.input, null, 2)}</pre>
        {block.result && <pre>{block.result}</pre>}
      </details>
    );
  }
  if (block.type === "permission") {
    return (
      <div className="permission" data-testid="permission">
        <strong>{block.description || `Allow ${block.toolName}?`}</strong>
        <p>
          {block.toolName}
          {commandOf(block.input) ? ` · ${commandOf(block.input)}` : ""}
        </p>
        {block.status === "pending" ? (
          <div className="row">
            <button className="allow" data-testid="permission-allow" onClick={() => void store.replyPermission(block.requestId, "allow")}>
              Allow
            </button>
            <button className="deny" data-testid="permission-deny" onClick={() => void store.replyPermission(block.requestId, "deny")}>
              Deny
            </button>
          </div>
        ) : (
          <div className="decided">{block.status === "allowed" ? "Allowed" : "Denied"}</div>
        )}
      </div>
    );
  }
  if (block.type === "image") {
    return <img src={assetUrl(block.assetId)} alt={block.alt || ""} />;
  }
  return null;
}

function MarkdownBody({
  markdown,
  messageId,
  onPin,
}: {
  markdown: string;
  messageId: string;
  onPin: (partial: { kind: "text" | "code" | "mermaid" | "artifact"; title: string; content: string; language?: string }) => void;
}) {
  const blocks = splitMarkdown(markdown);
  return (
    <div data-message-body data-message-id={messageId}>
      {blocks.map((block, index) => (
        <MdBlockView key={index} block={block} onPin={onPin} />
      ))}
    </div>
  );
}

function MdBlockView({
  block,
  onPin,
}: {
  block: MdBlock;
  onPin: (partial: { kind: "text" | "code" | "mermaid" | "artifact"; title: string; content: string; language?: string }) => void;
}) {
  if (block.type === "prose") {
    return (
      <div className="prose" data-md={block.markdown}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            a: ({ href, children }) => (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ),
            code: ({ children }) => <code className="inline-code">{children}</code>,
            p: ({ children }) => <p data-md={textOf(children)}>{children}</p>,
          }}
        >
          {block.markdown}
        </ReactMarkdown>
      </div>
    );
  }
  if (block.type === "code") {
    const card = excerptCard("```" + block.language + "\n" + block.code + "\n```");
    return (
      <div className="codeblock" data-md={"```" + block.language + "\n" + block.code + "\n```"} data-md-code data-lang={block.language}>
        <header>
          <span>{block.language || "code"}</span>
          <button className="tiny" style={{ marginLeft: "auto" }} data-testid="pin-code" onClick={() => onPin(card)}>
            <Pin size={13} /> Pin
          </button>
        </header>
        <pre>
          <code dangerouslySetInnerHTML={{ __html: highlight(block.code, block.language) }} />
        </pre>
      </div>
    );
  }
  if (block.type === "mermaid") {
    return (
      <div className="artifact-card" data-md={"```mermaid\n" + block.code + "\n```"}>
        <header>
          <span>diagram</span>
          <button
            className="tiny"
            style={{ marginLeft: "auto" }}
            data-testid="pin-mermaid"
            onClick={() => onPin({ kind: "mermaid", title: "Diagram", content: block.code, language: "mermaid" })}
          >
            <Pin size={13} /> Pin
          </button>
        </header>
        {block.streaming ? <p className="pending">Drawing…</p> : <Mermaid source={block.code} />}
      </div>
    );
  }
  const src = safeSrcDoc(block.language, block.code);
  return (
    <div className="artifact-card" data-md={"```" + block.language + "\n" + block.code + "\n```"}>
      <header>
        <span>{block.language === "html" ? "html" : "react"}</span>
        <button
          className="tiny"
          style={{ marginLeft: "auto" }}
          data-testid="pin-artifact"
          onClick={() =>
            onPin({
              kind: "artifact",
              title: block.language === "html" ? "HTML artifact" : "React artifact",
              content: block.code,
              language: block.language === "html" ? "html" : "tsx",
            })
          }
        >
          <Pin size={13} /> Pin
        </button>
      </header>
      {block.streaming ? (
        <p className="pending">Writing preview…</p>
      ) : src.error ? (
        <pre>{src.error}</pre>
      ) : (
        <iframe title="Preview" sandbox={IFRAME_SANDBOX} srcDoc={src.html} className="artifact-frame" />
      )}
    </div>
  );
}

function Mermaid({ source }: { source: string }) {
  const [svg, setSvg] = useState("");
  const [error, setError] = useState<string | null>(null);
  const dark = document.documentElement.classList.contains("dark");
  useEffect(() => {
    let cancel = false;
    void (async () => {
      try {
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "neutral" });
        const { svg: rendered } = await mermaid.render(`m${Math.random().toString(36).slice(2)}`, source);
        if (!cancel) setSvg(rendered);
      } catch (err) {
        if (!cancel) setError(err instanceof Error ? err.message : "Could not draw the diagram");
      }
    })();
    return () => {
      cancel = true;
    };
  }, [source, dark]);
  if (error) return <pre>{error}</pre>;
  return <div className="mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />;
}

export function SelectionDrag() {
  const store = useStore();
  const [drag, setDrag] = useState<{
    markdown: string;
    messageId: string;
    top: number;
    left: number;
  } | null>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onUp = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null;
      const body = target?.closest("[data-message-body]");
      const selection = window.getSelection();
      if (!body || !selection || selection.isCollapsed || !selection.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (!body.contains(range.commonAncestorContainer)) return;
      const text = selection.toString().trim();
      if (!text) return;
      const rect = range.getBoundingClientRect();
      setDrag({
        markdown: markdownForRange(body as HTMLElement, range, selection.toString()),
        messageId: body.getAttribute("data-message-id") || "",
        top: rect.bottom + 8,
        left: rect.left,
      });
    };
    document.addEventListener("mouseup", onUp);
    return () => document.removeEventListener("mouseup", onUp);
  }, []);

  if (!drag) return null;
  return (
    <>
      <div
        className="drag-handle"
        data-testid="selection-drag"
        style={{ top: drag.top, left: drag.left }}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
          setGhost({ x: event.clientX, y: event.clientY });
        }}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          setGhost({ x: event.clientX, y: event.clientY });
        }}
        onPointerUp={(event) => {
          const dropped = store.canvasRef.current?.dropExcerpt(event.clientX, event.clientY, {
            markdown: drag.markdown,
            messageId: drag.messageId,
          });
          setGhost(null);
          if (dropped) setDrag(null);
        }}
      >
        Drag to canvas
      </div>
      {ghost && (
        <div className="drag-ghost" style={{ top: ghost.y, left: ghost.x }}>
          {drag.markdown.replace(/\s+/g, " ").trim().slice(0, 42)}
        </div>
      )}
    </>
  );
}

function markdownForRange(body: HTMLElement, range: Range, text: string) {
  const blocks = [...body.querySelectorAll<HTMLElement>("[data-md]")].filter((block) => {
    try {
      return range.intersectsNode(block);
    } catch {
      return false;
    }
  });
  const smallest = blocks.sort((a, b) => (a.innerText || "").length - (b.innerText || "").length)[0];
  if (smallest) {
    const full = (smallest.innerText || "").trim();
    if (text.trim() === full || (full && text.trim().length > full.length * 0.85)) return smallest.dataset.md || text;
  }
  const code = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest(
    "[data-md-code]",
  );
  if (code) {
    const lang = code.getAttribute("data-lang") || "";
    return "```" + lang + "\n" + text + "\n```";
  }
  return text;
}

function textOf(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(textOf).join("");
  if (children && typeof children === "object" && "props" in children) {
    return textOf((children as { props?: { children?: ReactNode } }).props?.children);
  }
  return "";
}

function safeSrcDoc(language: string, code: string) {
  try {
    return { html: language === "html" ? htmlArtifact(code) : compileReactArtifact(code) };
  } catch (error) {
    return { html: "", error: error instanceof Error ? error.message : "Could not render the artifact" };
  }
}

function toolLabel(name: string) {
  return name.startsWith("mcp__aicanvas__") ? name.replace("mcp__aicanvas__", "").replaceAll("_", " ") : name;
}

function toolSummary(name: string, input: unknown) {
  if (!input || typeof input !== "object") return name;
  const record = input as Record<string, unknown>;
  if (typeof record.title === "string" && name.includes("pin")) return record.title;
  if (typeof record.command === "string") return record.command;
  if (typeof record.file_path === "string") return record.file_path;
  if (typeof record.path === "string") return record.path;
  return "";
}

function commandOf(input: unknown) {
  if (!input || typeof input !== "object") return "";
  const record = input as Record<string, unknown>;
  return typeof record.command === "string" ? record.command : "";
}
