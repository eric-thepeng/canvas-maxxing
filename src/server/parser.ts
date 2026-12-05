import { stringifyContent, type NormalizedEvent, type RawContent } from "../shared/events.js";

interface BlockMeta {
  kind: "text" | "thinking" | "tool";
  id?: string;
  name?: string;
  json: string;
}

/**
 * Turns Claude Code `--output-format stream-json` lines into UI events.
 * One instance per live process. Feed it stdout a line at a time.
 */
export class StreamParser {
  private messageId = "";
  private blocks = new Map<number, BlockMeta>();
  sessionId?: string;

  pushLine(line: string): NormalizedEvent[] {
    const trimmed = line.trim();
    if (!trimmed) return [];
    try {
      return this.push(JSON.parse(trimmed) as Record<string, unknown>);
    } catch {
      return [{ type: "log", message: "Ignored a non-JSON stream line" }];
    }
  }

  push(msg: Record<string, unknown>): NormalizedEvent[] {
    const type = typeof msg.type === "string" ? msg.type : "";
    if (typeof msg.session_id === "string") this.sessionId = msg.session_id;

    switch (type) {
      case "system":
        return this.system(msg);
      case "stream_event":
        return this.streamEvent((msg.event ?? {}) as Record<string, unknown>);
      case "assistant":
        return this.assistant(msg);
      case "user":
        return this.user(msg);
      case "control_request":
        return this.control(msg);
      case "result":
        return [
          {
            type: "result",
            subtype: String(msg.subtype ?? (msg.is_error ? "error" : "success")),
            text: typeof msg.result === "string" ? msg.result : "",
            isError: Boolean(msg.is_error) || msg.subtype === "error",
            sessionId: typeof msg.session_id === "string" ? msg.session_id : this.sessionId,
            durationMs: typeof msg.duration_ms === "number" ? msg.duration_ms : undefined,
          },
        ];
      default:
        return [];
    }
  }

  private ensureMessage(): string {
    if (!this.messageId) this.messageId = "stream";
    return this.messageId;
  }

  private system(msg: Record<string, unknown>): NormalizedEvent[] {
    if (msg.subtype === "init" && typeof msg.session_id === "string") {
      this.sessionId = msg.session_id;
      return [
        {
          type: "session_init",
          sessionId: msg.session_id,
          model: typeof msg.model === "string" ? msg.model : undefined,
        },
      ];
    }
    if (msg.subtype === "api_retry") {
      return [
        {
          type: "retry",
          attempt: typeof msg.attempt === "number" ? msg.attempt : 1,
          message: typeof msg.error === "string" ? msg.error : "Retrying the request",
        },
      ];
    }
    return [];
  }

  private streamEvent(ev: Record<string, unknown>): NormalizedEvent[] {
    if (ev.type === "message_start") {
      const message = (ev.message ?? {}) as Record<string, unknown>;
      this.messageId = typeof message.id === "string" ? message.id : this.ensureMessage();
      this.blocks.clear();
      return [];
    }

    if (ev.type === "content_block_start") {
      const index = typeof ev.index === "number" ? ev.index : 0;
      const block = (ev.content_block ?? {}) as Record<string, unknown>;
      if (block.type === "tool_use") {
        const id = typeof block.id === "string" ? block.id : `tool_${index}`;
        const name = typeof block.name === "string" ? block.name : "tool";
        this.blocks.set(index, { kind: "tool", id, name, json: "" });
        return [{ type: "tool_use_start", messageId: this.ensureMessage(), toolUseId: id, name }];
      }
      if (block.type === "thinking") {
        this.blocks.set(index, { kind: "thinking", json: "" });
        return [];
      }
      this.blocks.set(index, { kind: "text", json: "" });
      return [];
    }

    if (ev.type === "content_block_delta") {
      const index = typeof ev.index === "number" ? ev.index : 0;
      const meta = this.blocks.get(index);
      const delta = (ev.delta ?? {}) as Record<string, unknown>;
      if (delta.type === "text_delta") {
        return [
          {
            type: "text_delta",
            messageId: this.ensureMessage(),
            text: typeof delta.text === "string" ? delta.text : "",
          },
        ];
      }
      if (delta.type === "thinking_delta") {
        const text =
          typeof delta.thinking === "string"
            ? delta.thinking
            : typeof delta.text === "string"
              ? delta.text
              : "";
        return [{ type: "thinking_delta", messageId: this.ensureMessage(), text }];
      }
      if (delta.type === "input_json_delta") {
        const partial = typeof delta.partial_json === "string" ? delta.partial_json : "";
        if (meta) meta.json += partial;
        return [
          {
            type: "tool_input_delta",
            messageId: this.ensureMessage(),
            toolUseId: meta?.id ?? "",
            partialJson: partial,
          },
        ];
      }
    }

    if (ev.type === "content_block_stop") {
      const index = typeof ev.index === "number" ? ev.index : 0;
      const meta = this.blocks.get(index);
      if (meta?.kind === "tool" && meta.id) {
        return [
          {
            type: "tool_use_end",
            messageId: this.ensureMessage(),
            toolUseId: meta.id,
            name: meta.name ?? "tool",
            input: parseInput(meta.json),
          },
        ];
      }
    }

    return [];
  }

  private assistant(msg: Record<string, unknown>): NormalizedEvent[] {
    const message = (msg.message ?? {}) as Record<string, unknown>;
    const messageId = typeof message.id === "string" ? message.id : this.ensureMessage();
    this.messageId = messageId;
    const content = Array.isArray(message.content) ? (message.content as RawContent[]) : [];
    return [{ type: "assistant_message", messageId, content }];
  }

  private user(msg: Record<string, unknown>): NormalizedEvent[] {
    const message = (msg.message ?? {}) as Record<string, unknown>;
    const content = Array.isArray(message.content) ? message.content : [];
    const events: NormalizedEvent[] = [];
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      const block = part as RawContent;
      if (block.type === "tool_result" && block.tool_use_id) {
        let text = stringifyContent(block.content);
        if (text.length > 100_000) text = `${text.slice(0, 100_000)}\n… truncated`;
        events.push({
          type: "tool_result",
          toolUseId: block.tool_use_id,
          content: text,
          isError: Boolean(block.is_error),
        });
      }
    }
    return events;
  }

  private control(msg: Record<string, unknown>): NormalizedEvent[] {
    const request = (msg.request ?? {}) as Record<string, unknown>;
    if (request.subtype !== "can_use_tool") return [];
    const requestId = typeof msg.request_id === "string" ? msg.request_id : "";
    if (!requestId) return [];
    return [
      {
        type: "permission_request",
        requestId,
        toolName: typeof request.tool_name === "string" ? request.tool_name : "tool",
        input: request.input ?? {},
        description: typeof request.description === "string" ? request.description : undefined,
        toolUseId: typeof request.tool_use_id === "string" ? request.tool_use_id : undefined,
      },
    ];
  }
}

function parseInput(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { _raw: raw };
  }
}
