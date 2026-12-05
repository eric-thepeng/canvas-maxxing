import type { Block, ChatMessage, ToolBlock } from "./types.js";
import { nowIso, uid } from "./types.js";
import type { NormalizedEvent, RawContent } from "./events.js";

export interface Transcript {
  messages: ChatMessage[];
  claudeSessionId?: string;
}

export function emptyTranscript(): Transcript {
  return { messages: [] };
}

export function appendMessage(state: Transcript, message: ChatMessage): Transcript {
  return { ...state, messages: [...state.messages, message] };
}

export function applyEvent(state: Transcript, event: NormalizedEvent): Transcript {
  switch (event.type) {
    case "session_init":
      return { ...state, claudeSessionId: event.sessionId };
    case "text_delta":
      return mapMessage(state, event.messageId, (message) => {
        const blocks = [...message.blocks];
        const last = blocks[blocks.length - 1];
        if (last?.type === "text") {
          blocks[blocks.length - 1] = { ...last, text: last.text + event.text };
        } else {
          blocks.push({ id: uid("text"), type: "text", text: event.text });
        }
        return { ...message, blocks, streaming: true };
      });
    case "thinking_delta":
      return mapMessage(state, event.messageId, (message) => {
        const blocks = [...message.blocks];
        const last = blocks[blocks.length - 1];
        if (last?.type === "thinking") {
          blocks[blocks.length - 1] = { ...last, text: last.text + event.text };
        } else {
          blocks.push({ id: uid("think"), type: "thinking", text: event.text });
        }
        return { ...message, blocks, streaming: true };
      });
    case "tool_use_start":
      return mapMessage(state, event.messageId, (message) => {
        if (message.blocks.some((block) => block.type === "tool" && block.toolUseId === event.toolUseId)) {
          return message;
        }
        const tool: ToolBlock = {
          id: event.toolUseId,
          type: "tool",
          toolUseId: event.toolUseId,
          name: event.name,
          input: {},
          status: "running",
        };
        return { ...message, blocks: [...message.blocks, tool], streaming: true };
      });
    case "tool_use_end":
      return mapMessages(state, (message) => ({
        ...message,
        blocks: message.blocks.map((block) =>
          block.type === "tool" && block.toolUseId === event.toolUseId
            ? { ...block, name: event.name || block.name, input: event.input, status: block.status }
            : block,
        ),
      }));
    case "assistant_message":
      return mapMessage(state, event.messageId, (message) => {
        const incoming = blocksFromContent(event.messageId, event.content);
        if (message.blocks.length === 0) return { ...message, blocks: incoming, streaming: false };
        const permissions = message.blocks.filter((block) => block.type === "permission");
        const merged = incoming.map((block) => {
          if (block.type !== "tool") return block;
          const prev = message.blocks.find(
            (item): item is ToolBlock => item.type === "tool" && item.toolUseId === block.toolUseId,
          );
          if (!prev) return block;
          return {
            ...block,
            result: prev.result,
            isError: prev.isError,
            status: prev.result !== undefined ? prev.status : block.status,
          };
        });
        return { ...message, blocks: [...merged, ...permissions], streaming: false };
      });
    case "tool_result":
      return mapMessages(state, (message) => ({
        ...message,
        blocks: message.blocks.map((block) =>
          block.type === "tool" && block.toolUseId === event.toolUseId
            ? {
                ...block,
                result: event.content,
                isError: event.isError,
                status: event.isError ? "error" : "done",
              }
            : block,
        ),
      }));
    case "permission_request": {
      if (
        state.messages.some((message) =>
          message.blocks.some((block) => block.type === "permission" && block.requestId === event.requestId),
        )
      ) {
        return state;
      }
      const permission: ChatMessage = {
        id: `perm_${event.requestId}`,
        role: "system",
        createdAt: nowIso(),
        blocks: [
          {
            id: event.requestId,
            type: "permission",
            requestId: event.requestId,
            toolName: event.toolName,
            input: event.input,
            description: event.description,
            status: "pending",
          },
        ],
      };
      return { ...state, messages: [...state.messages, permission] };
    }
    case "permission_resolved":
      return mapMessages(state, (message) => ({
        ...message,
        blocks: message.blocks.map((block) =>
          block.type === "permission" && block.requestId === event.requestId
            ? { ...block, status: event.behavior === "allow" ? "allowed" : "denied" }
            : block,
        ),
      }));
    case "result": {
      let messages = state.messages.map((message) => ({ ...message, streaming: false }));
      const hasText = messages.some(
        (message) =>
          message.role === "assistant" &&
          message.blocks.some((block) => block.type === "text" && block.text.trim()),
      );
      if (event.isError) {
        messages = [
          ...messages,
          {
            id: uid("err"),
            role: "system",
            createdAt: nowIso(),
            streaming: false,
            blocks: [
              {
                id: uid("errtext"),
                type: "text",
                text: event.text?.trim() || "Claude Code reported an error.",
              },
            ],
          },
        ];
      } else if (!hasText && event.text?.trim()) {
        messages = [
          ...messages,
          {
            id: uid("result"),
            role: "assistant",
            createdAt: nowIso(),
            streaming: false,
            blocks: [{ id: uid("text"), type: "text", text: event.text }],
          },
        ];
      }
      return { ...state, messages };
    }
    case "retry":
    case "log":
    case "tool_input_delta":
      return state;
    default:
      return state;
  }
}

function blocksFromContent(messageId: string, content: RawContent[]): Block[] {
  const blocks: Block[] = [];
  content.forEach((part, index) => {
    if (part.type === "text") {
      blocks.push({ id: `text_${messageId}_${index}`, type: "text", text: part.text ?? "" });
    } else if (part.type === "thinking") {
      blocks.push({
        id: `think_${messageId}_${index}`,
        type: "thinking",
        text: part.thinking ?? part.text ?? "",
      });
    } else if (part.type === "tool_use" && part.id) {
      blocks.push({
        id: part.id,
        type: "tool",
        toolUseId: part.id,
        name: part.name ?? "tool",
        input: part.input ?? {},
        status: "running",
      });
    }
  });
  return blocks;
}

function mapMessage(state: Transcript, id: string, update: (message: ChatMessage) => ChatMessage): Transcript {
  let found = false;
  const messages = state.messages.map((message) => {
    if (message.id !== id) return message;
    found = true;
    return update(message);
  });
  if (!found) {
    messages.push(
      update({
        id,
        role: "assistant",
        blocks: [],
        createdAt: nowIso(),
        streaming: true,
      }),
    );
  }
  return { ...state, messages };
}

function mapMessages(state: Transcript, update: (message: ChatMessage) => ChatMessage): Transcript {
  return { ...state, messages: state.messages.map(update) };
}
