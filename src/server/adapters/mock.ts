import { StreamParser } from "../parser.js";
import type { AdapterHooks, AgentAdapter } from "./types.js";

const DEMO_TEXT = `The session token should be checked before the profile lookup.

Right now the handler reads the cookie and fetches the profile in parallel, so a stale token still hits the user service. Split it into three steps:

1. Verify the session signature locally.
2. Reject missing or expired tokens before any network call.
3. Only then load the profile and rotate the refresh cookie.

\`\`\`ts
export function verifySession(token: string, secret: string) {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = hmac(secret, body);
  if (!timingSafeEqual(sig, expected)) return null;
  const claims = JSON.parse(decode(body));
  if (claims.exp * 1000 < Date.now()) return null;
  return claims;
}
\`\`\`

\`\`\`html
<section class="login">
  <form>
    <h1>Welcome back</h1>
    <p>Sign in to continue the session.</p>
    <input placeholder="Email" />
    <input placeholder="Password" type="password" />
    <button type="submit">Sign in</button>
    <p id="err"></p>
  </form>
</section>
<style>
  html, body { margin: 0; height: 100%; background: #f6f1ea; }
  .login { min-height: 100%; display: flex; align-items: center; justify-content: center; padding: 12px; }
  form { background: white; padding: 28px; border-radius: 16px; width: 260px; box-shadow: 0 12px 30px rgba(60, 30, 10, 0.08); }
  h1 { font-size: 22px; margin: 0 0 6px; }
  p { color: #74695f; font-size: 13px; margin: 0 0 14px; }
  input, button { width: 100%; box-sizing: border-box; }
  input { margin-bottom: 8px; padding: 8px 10px; border: 1px solid #e4ddd3; border-radius: 8px; }
  button { background: #c45c3e; color: white; border: 0; border-radius: 8px; padding: 10px; }
  #err { color: #a33b32; min-height: 1em; }
</style>
<script>
  document.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    document.querySelector("#err").textContent = "Check the session token first.";
  });
</script>
\`\`\`

I pinned a login preview, the sequence, and a short note list on the canvas.`;

const SUMMARY = `- Check the session token before any profile lookup.
- Reject missing or expired tokens locally.
- Load the profile only after verifySession returns claims.`;

const MERMAID = `sequenceDiagram
  participant Browser
  participant App
  participant Auth
  Browser->>App: POST /login
  App->>Auth: verifySession(token)
  Auth-->>App: claims or null
  App-->>Browser: profile or 401`;

const ARTIFACT = `<section class="login">
  <form>
    <h1>Welcome back</h1>
    <p>Sign in to continue the session.</p>
    <input placeholder="Email" />
    <input placeholder="Password" type="password" />
    <button type="submit">Sign in</button>
    <p id="err"></p>
  </form>
</section>
<style>
  html, body { margin: 0; height: 100%; background: #f6f1ea; }
  .login { min-height: 100%; display: flex; align-items: center; justify-content: center; padding: 12px; }
  form { background: white; padding: 28px; border-radius: 16px; width: 260px; box-shadow: 0 12px 30px rgba(60, 30, 10, 0.08); }
  h1 { font-size: 22px; margin: 0 0 6px; color: #1c1714; }
  p { color: #74695f; font-size: 13px; margin: 0 0 14px; }
  input, button { width: 100%; box-sizing: border-box; font: inherit; }
  input { margin-bottom: 8px; padding: 8px 10px; border: 1px solid #e4ddd3; border-radius: 8px; }
  button { background: #c45c3e; color: white; border: 0; border-radius: 8px; padding: 10px; cursor: pointer; }
  #err { color: #a33b32; min-height: 1em; }
</style>
<script>
  document.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    document.querySelector("#err").textContent = "Check the session token first.";
  });
</script>`;

export class MockAdapter implements AgentAdapter {
  readonly kind = "mock" as const;
  private parser = new StreamParser();
  private sid = "";
  private turns = 0;
  private cancelled = false;
  private disposed = false;
  private blockIndex = 0;
  private mcpReady = false;
  private mcpSession = "";

  constructor(
    private readonly hooks: AdapterHooks,
    private readonly opts: { fast: boolean; baseUrl: string; token: string },
  ) {}

  async start(resumeId?: string): Promise<void> {
    this.sid = resumeId && resumeId.startsWith("mock_") ? resumeId : `mock_${crypto.randomUUID()}`;
    this.hooks.onEvents(
      this.parser.pushLine(
        JSON.stringify({
          type: "system",
          subtype: "init",
          session_id: this.sid,
          model: "mock-claude",
          tools: ["Read", "Write", "Edit", "Bash"],
          mcp_servers: [{ name: "aicanvas", status: "connected" }],
        }),
      ),
    );
  }

  async send(text: string, _images: { mime: string; base64: string }[] = []): Promise<void> {
    this.cancelled = false;
    if (this.turns === 0) await this.firstTurn();
    else await this.followUp(text);
    this.turns += 1;
  }

  interrupt(): void {
    this.cancelled = true;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelled = true;
  }

  private async firstTurn() {
    const messageId = `msg_${crypto.randomUUID().slice(0, 8)}`;
    this.blockIndex = 0;
    await this.emit({
      type: "stream_event",
      event: { type: "message_start", message: { id: messageId, role: "assistant", content: [] } },
      session_id: this.sid,
    });
    await this.streamText(DEMO_TEXT);
    this.hooks.onEvents(
      this.parser.pushLine(
        JSON.stringify({
          type: "control_request",
          request_id: "req_bash_check",
          request: {
            subtype: "can_use_tool",
            tool_name: "Bash",
            input: { command: "node --check src/auth.ts" },
            description: "Syntax-check the auth module",
            tool_use_id: "toolu_bash_check",
          },
        }),
      ),
    );
    if (this.cancelled || this.disposed) return;
    const decision = await this.hooks.awaitPermission({
      type: "permission_request",
      requestId: "req_bash_check",
      toolName: "Bash",
      input: { command: "node --check src/auth.ts" },
      description: "Syntax-check the auth module",
      toolUseId: "toolu_bash_check",
    });
    if (decision.behavior === "deny") {
      await this.streamText("\n\nI didn't run the syntax check.");
      await this.finish("Permission denied.");
      return;
    }
    this.blockIndex = 0;
    await this.emit({
      type: "stream_event",
      event: {
        type: "message_start",
        message: { id: `msg_tools_${crypto.randomUUID().slice(0, 8)}`, role: "assistant", content: [] },
      },
      session_id: this.sid,
    });
    await this.tool(
      "toolu_read_auth",
      "Read",
      { file_path: "src/auth.ts" },
      "export function verifySession(token: string, secret: string) { /* current implementation */ }",
    );
    await this.tool(
      "toolu_write_notes",
      "Write",
      { file_path: "notes/login-review.md", content: SUMMARY },
      "Wrote notes/login-review.md",
    );
    await this.pin("toolu_pin_summary", {
      kind: "summary",
      title: "Auth flow notes",
      content: SUMMARY,
    });
    await this.pin("toolu_pin_mermaid", {
      kind: "mermaid",
      title: "Login sequence",
      content: MERMAID,
      language: "mermaid",
    });
    await this.pin("toolu_pin_artifact", {
      kind: "artifact",
      title: "Login preview",
      content: ARTIFACT,
      language: "html",
    });
    await this.finish(DEMO_TEXT);
  }

  private async followUp(text: string) {
    const titles = [...text.matchAll(/^### (.+?) \(/gm)].map((match) => match[1]).filter(Boolean);
    const reply = titles.length
      ? `I read the attached card${titles.length > 1 ? "s" : ""}: ${titles.join(", ")}.`
      : "Noted. Nothing on the canvas was attached to that message.";
    const messageId = `msg_${crypto.randomUUID().slice(0, 8)}`;
    this.blockIndex = 0;
    await this.emit({
      type: "stream_event",
      event: { type: "message_start", message: { id: messageId, role: "assistant", content: [] } },
      session_id: this.sid,
    });
    await this.streamText(reply);
    await this.finish(reply);
  }

  private async streamText(text: string) {
    const index = this.blockIndex++;
    await this.emit({
      type: "stream_event",
      event: { type: "content_block_start", index, content_block: { type: "text", text: "" } },
      session_id: this.sid,
    });
    const size = this.opts.fast ? 180 : 48;
    for (let cursor = 0; cursor < text.length; cursor += size) {
      if (this.cancelled || this.disposed) return;
      await this.emit({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index,
          delta: { type: "text_delta", text: text.slice(cursor, cursor + size) },
        },
        session_id: this.sid,
      });
    }
    await this.emit({
      type: "stream_event",
      event: { type: "content_block_stop", index },
      session_id: this.sid,
    });
  }

  private async tool(id: string, name: string, input: Record<string, unknown>, result: string) {
    await this.toolUse(id, name, input);
    await this.emit({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result }] },
      session_id: this.sid,
    });
  }

  private async pin(id: string, args: Record<string, unknown>) {
    await this.toolUse(id, "mcp__aicanvas__pin_card", args);
    let result = "Pinned.";
    try {
      const response = await this.mcpCall("pin_card", args);
      const text = responseText(response);
      if (text) result = text;
    } catch (error) {
      result = error instanceof Error ? error.message : "Pin failed";
      this.hooks.onStderr(result);
    }
    await this.emit({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result }] },
      session_id: this.sid,
    });
  }

  private async toolUse(id: string, name: string, input: Record<string, unknown>) {
    const index = this.blockIndex++;
    const json = JSON.stringify(input);
    await this.emit({
      type: "stream_event",
      event: {
        type: "content_block_start",
        index,
        content_block: { type: "tool_use", id, name, input: {} },
      },
      session_id: this.sid,
    });
    await this.emit({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        index,
        delta: { type: "input_json_delta", partial_json: json },
      },
      session_id: this.sid,
    });
    await this.emit({
      type: "stream_event",
      event: { type: "content_block_stop", index },
      session_id: this.sid,
    });
  }

  private async finish(result: string) {
    await this.emit({
      type: "result",
      subtype: "success",
      is_error: false,
      result,
      session_id: this.sid,
      duration_ms: 1200,
    });
  }

  private async emit(message: unknown) {
    if (this.cancelled || this.disposed) return;
    this.hooks.onEvents(this.parser.pushLine(JSON.stringify(message)));
    await wait(this.opts.fast ? 0 : 12);
  }

  private async mcpCall(name: string, args: Record<string, unknown>) {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${this.opts.token}`,
    };
    if (!this.mcpReady) {
      const init = await rpc(this.opts.baseUrl, headers, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "aicanvas-mock", version: "0.1.0" },
        },
      });
      this.mcpSession = init.sessionId;
      if (this.mcpSession) headers["mcp-session-id"] = this.mcpSession;
      await rpc(this.opts.baseUrl, headers, { jsonrpc: "2.0", method: "notifications/initialized" });
      this.mcpReady = true;
    } else if (this.mcpSession) {
      headers["mcp-session-id"] = this.mcpSession;
    }
    const response = await rpc(this.opts.baseUrl, headers, {
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name, arguments: args },
    });
    return response.body;
  }
}

async function rpc(baseUrl: string, headers: Record<string, string>, body: unknown) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const sessionId = response.headers.get("mcp-session-id") ?? "";
  if (response.status === 202) return { sessionId, body: null };
  const type = response.headers.get("content-type") ?? "";
  const raw = await response.text();
  if (!response.ok) throw new Error(raw || `MCP HTTP ${response.status}`);
  if (type.includes("text/event-stream")) {
    const dataLine = raw.split("\n").find((line) => line.startsWith("data:"));
    if (!dataLine) throw new Error("Empty MCP stream");
    return { sessionId, body: JSON.parse(dataLine.slice(5).trim()) as unknown };
  }
  return { sessionId, body: raw ? (JSON.parse(raw) as unknown) : null };
}

function responseText(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const result = (body as { result?: { content?: { text?: string }[] } }).result;
  return result?.content?.[0]?.text ?? "";
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
