import { CARD_KINDS, type Card, type CardKind } from "../shared/types.js";
import { compactHistory } from "../shared/history.js";
import type { Decision } from "../shared/events.js";

export interface PinArgs {
  kind: CardKind;
  title: string;
  content?: string;
  language?: string;
  url?: string;
  path?: string;
  source_message_id?: string;
}

export interface McpContext {
  pin(input: PinArgs): { card: Card; created: boolean };
  readCanvas(): Card[];
  readSelection(): Card[];
  updateCard(id: string, patch: Record<string, unknown>): Card | null;
  requestPermission(args: { tool_name?: string; input?: unknown; tool_use_id?: string }): Promise<Decision>;
}

interface RpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string; capabilities?: unknown; clientInfo?: { name?: string; version?: string } };
}

const KIND_LIST = CARD_KINDS.join(", ");

export function toolList() {
  return [
    {
      name: "pin_card",
      description:
        "Pin a keep-worthy item on the AI Canvas beside the chat. Use this for summaries, artifacts, diagrams, code, links, and files.",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: [...CARD_KINDS], description: KIND_LIST },
          title: { type: "string" },
          content: { type: "string", description: "Markdown, code, mermaid, HTML, or React source" },
          language: { type: "string" },
          url: { type: "string" },
          path: { type: "string", description: "Project-relative file path" },
          source_message_id: { type: "string" },
        },
        required: ["kind", "title"],
      },
    },
    {
      name: "read_canvas",
      description: "List the cards currently on the canvas.",
      inputSchema: {
        type: "object",
        properties: { limit: { type: "number" } },
      },
    },
    {
      name: "read_selection",
      description: "Read the canvas cards the user has selected. They are the context attached to the next message.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "update_card",
      description: "Update a card you already pinned.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          content: { type: "string" },
          url: { type: "string" },
          path: { type: "string" },
          kind: { type: "string", enum: [...CARD_KINDS] },
        },
        required: ["id"],
      },
    },
    {
      name: "permission_prompt",
      description: "Internal tool. Claude Code calls this to ask the user to approve a tool use. Do not call it yourself.",
      inputSchema: {
        type: "object",
        properties: {
          tool_name: { type: "string" },
          input: { type: "object" },
          tool_use_id: { type: "string" },
        },
        required: ["tool_name", "input"],
      },
    },
  ];
}

export async function handleMcpMessage(message: RpcMessage, ctx: McpContext): Promise<Record<string, unknown> | null> {
  if (!message || typeof message !== "object") {
    return rpcError(null, -32600, "Invalid request");
  }
  const id = message.id ?? null;
  const method = message.method ?? "";
  if (id == null && method.startsWith("notifications/")) return null;

  try {
    if (method === "initialize") {
      const requested = message.params?.protocolVersion;
      const protocolVersion =
        requested === "2024-11-05" || requested === "2025-03-26" || requested === "2025-06-18"
          ? requested
          : "2025-06-18";
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "aicanvas", version: "0.1.0" },
      });
    }
    if (method === "ping") return rpcResult(id, {});
    if (method === "tools/list") return rpcResult(id, { tools: toolList() });
    if (method === "resources/list") return rpcResult(id, { resources: [] });
    if (method === "prompts/list") return rpcResult(id, { prompts: [] });
    if (method === "tools/call") {
      const name = message.params?.name ?? "";
      const args = message.params?.arguments ?? {};
      const result = await callTool(name, args, ctx);
      return rpcResult(id, result);
    }
    if (id == null) return null;
    return rpcError(id, -32601, `Unknown method ${method}`);
  } catch (error) {
    const text = error instanceof Error ? error.message : "MCP call failed";
    if (id == null) return null;
    return rpcError(id, -32603, text);
  }
}

async function callTool(name: string, args: Record<string, unknown>, ctx: McpContext) {
  if (name === "pin_card") {
    const kind = args.kind;
    if (typeof kind !== "string" || !(CARD_KINDS as readonly string[]).includes(kind)) {
      return toolError("kind must be one of the canvas card kinds");
    }
    if (typeof args.title !== "string" || !args.title.trim()) return toolError("title is required");
    const { card, created } = ctx.pin({
      kind: kind as CardKind,
      title: args.title,
      content: typeof args.content === "string" ? args.content : undefined,
      language: typeof args.language === "string" ? args.language : undefined,
      url: typeof args.url === "string" ? args.url : undefined,
      path: typeof args.path === "string" ? args.path : undefined,
      source_message_id: typeof args.source_message_id === "string" ? args.source_message_id : undefined,
    });
    return toolText(`${created ? "Pinned" : "Already on the canvas"}: ${card.title} (${card.id})`);
  }
  if (name === "read_canvas") {
    const limit = typeof args.limit === "number" ? args.limit : 100;
    return toolText(JSON.stringify(summarize(ctx.readCanvas(), true).slice(0, limit), null, 2));
  }
  if (name === "read_selection") {
    return toolText(JSON.stringify(summarize(ctx.readSelection(), false), null, 2));
  }
  if (name === "update_card") {
    if (typeof args.id !== "string") return toolError("id is required");
    const card = ctx.updateCard(args.id, args);
    if (!card) return toolError(`No card ${args.id}`);
    return toolText(`Updated ${card.id}`);
  }
  if (name === "permission_prompt") {
    const decision = await ctx.requestPermission({
      tool_name: typeof args.tool_name === "string" ? args.tool_name : "tool",
      input: args.input ?? {},
      tool_use_id: typeof args.tool_use_id === "string" ? args.tool_use_id : undefined,
    });
    const payload =
      decision.behavior === "allow"
        ? {
            behavior: "allow",
            updatedInput: args.input ?? {},
            updatedPermissions: [],
            interrupt: false,
          }
        : {
            behavior: "deny",
            message: decision.message || "Denied in AI Canvas.",
            interrupt: false,
          };
    return toolText(JSON.stringify(payload));
  }
  return toolError(`Unknown tool ${name}`);
}

function summarize(cards: Card[], withHistory: boolean) {
  return cards.map((card) => ({
    id: card.id,
    kind: card.kind,
    title: card.title,
    url: card.url,
    path: card.path,
    language: card.language,
    content: card.content?.slice(0, 4000),
    sourceMessageId: card.sourceMessageId,
    ...(withHistory ? { history: compactHistory(card.history) } : {}),
  }));
}

function toolText(text: string) {
  return { content: [{ type: "text", text }], isError: false };
}

function toolError(text: string) {
  return { content: [{ type: "text", text }], isError: true };
}

function rpcResult(id: number | string | null, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: number | string | null, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}
