import { useEffect, useState } from "react";
import type { Card, CardChange, CardSourceRef } from "../../shared/types";
import { actorLabel, originLabel } from "../../shared/history";

export function HistoryPanel({
  card,
  onClose,
  onJump,
}: {
  card: Card;
  onClose: () => void;
  onJump: (messageId: string) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const created = card.history?.created;
  const changes = card.history?.changes ?? [];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside className="history-panel" role="dialog" aria-label="Card history" data-testid="history-panel">
      <header className="history-head">
        <div>
          <div className="history-kicker">History</div>
          <h3>{card.title}</h3>
        </div>
        <button type="button" className="icon-btn" aria-label="Close history" onClick={onClose}>
          ×
        </button>
      </header>
      <section className="history-created" data-testid="history-created">
        <p>
          <strong>{actorLabel(created?.actor ?? "unknown")}</strong>
          <span> · {originLabel(created?.origin ?? "unknown")}</span>
        </p>
        <p className="history-when" title={created?.at}>
          {created?.at ? formatWhen(created.at) : "Unknown time"}
        </p>
        <SourceLines source={created?.source} onJump={onJump} />
      </section>
      {changes.length === 0 ? (
        <p className="history-empty">No edits yet.</p>
      ) : (
        <ol className="history-timeline">
          {changes.map((change) => (
            <li key={change.id} data-testid="history-change" data-kind={change.kind}>
              <div className="history-when" title={change.at}>
                {formatWhen(change.at)}
              </div>
              <div className="history-summary">
                {change.summary}
                <span> · {actorLabel(change.actor)}</span>
              </div>
              <SourceLines source={change.source} onJump={onJump} />
              {typeof change.previousContent === "string" && (
                <PreviousContent change={change} open={openId === change.id} onToggle={() => setOpenId(openId === change.id ? null : change.id)} />
              )}
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}

function SourceLines({ source, onJump }: { source?: CardSourceRef; onJump: (messageId: string) => void }) {
  if (!source) return null;
  const messageId = source.messageId;
  const present = messageId ? Boolean(document.querySelector(`[data-message-id="${cssEscape(messageId)}"]`)) : false;
  return (
    <div className="history-source-lines">
      {source.toolName && <div className="history-detail">{toolLabel(source.toolName)}</div>}
      {messageId && present && (
        <button type="button" className="tiny" data-testid="history-source" onClick={() => onJump(messageId)}>
          View in chat
        </button>
      )}
      {messageId && !present && <div className="history-detail">That chat message is no longer open.</div>}
    </div>
  );
}

function PreviousContent({ change, open, onToggle }: { change: CardChange; open: boolean; onToggle: () => void }) {
  return (
    <>
      <button type="button" className="tiny" data-testid="history-previous-toggle" onClick={onToggle}>
        {open ? "Hide previous" : "View previous"}
      </button>
      {open && (
        <pre className="history-previous" data-testid="history-previous">
          {change.previousContent ? change.previousContent : "(empty)"}
        </pre>
      )}
    </>
  );
}

function formatWhen(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function toolLabel(name: string) {
  return name.startsWith("mcp__aicanvas__") ? name.replace("mcp__aicanvas__", "").replaceAll("_", " ") : name;
}

function cssEscape(value: string) {
  if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(value);
  return value.replace(/["\\]/g, "\\$&");
}
