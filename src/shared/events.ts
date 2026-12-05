export interface RawContent {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

export type NormalizedEvent =
  | { type: "session_init"; sessionId: string; model?: string }
  | { type: "text_delta"; messageId: string; text: string }
  | { type: "thinking_delta"; messageId: string; text: string }
  | { type: "tool_use_start"; messageId: string; toolUseId: string; name: string }
  | { type: "tool_input_delta"; messageId: string; toolUseId: string; partialJson: string }
  | { type: "tool_use_end"; messageId: string; toolUseId: string; name: string; input: unknown }
  | { type: "assistant_message"; messageId: string; content: RawContent[] }
  | { type: "tool_result"; toolUseId: string; content: string; isError: boolean }
  | {
      type: "permission_request";
      requestId: string;
      toolName: string;
      input: unknown;
      description?: string;
      toolUseId?: string;
    }
  | { type: "permission_resolved"; requestId: string; behavior: "allow" | "deny" }
  | {
      type: "result";
      subtype: string;
      text?: string;
      isError: boolean;
      sessionId?: string;
      durationMs?: number;
    }
  | { type: "retry"; attempt: number; message: string }
  | { type: "log"; message: string };

export interface Decision {
  behavior: "allow" | "deny";
  message?: string;
}

export function stringifyContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (content == null) return "";
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part && typeof part.text === "string") {
          return part.text;
        }
        return JSON.stringify(part);
      })
      .join("\n");
  }
  return JSON.stringify(content, null, 2);
}
