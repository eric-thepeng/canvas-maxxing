import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { Runtime } from "../src/server/runtime.js";
import { Store } from "../src/server/store.js";

function harness() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aicanvas-mcp-"));
  const store = new Store(root);
  const runtime = new Runtime(store, { broadcast() {} }, {
    claude: { available: false },
    forceMock: true,
    fast: true,
    token: "tok",
    baseUrl: () => "http://127.0.0.1:9",
  });
  const app = createApp({
    runtime,
    store,
    token: "tok",
    distDir: null,
    dev: true,
    projectName: "demo",
    claude: { available: false },
  });
  const headers = {
    authorization: "Bearer tok",
    "content-type": "application/json",
    accept: "application/json",
  };
  return { app, runtime, headers };
}

describe("mcp server", () => {
  it("pins, reads, and updates cards over JSON-RPC", async () => {
    const { app, headers } = harness();
    const init = await app.request("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
      }),
    });
    expect(init.status).toBe(200);
    expect(init.headers.get("mcp-session-id")).toBeTruthy();
    const session = init.headers.get("mcp-session-id") || "";

    const pinned = await rpc(app, headers, session, "tools/call", {
      name: "pin_card",
      arguments: { kind: "summary", title: "Auth flow notes", content: "- Check the token" },
    });
    expect(JSON.stringify(pinned)).toContain("Auth flow notes");

    const duplicate = await rpc(app, headers, session, "tools/call", {
      name: "pin_card",
      arguments: { kind: "link", title: "Again", url: "https://example.com/a" },
    });
    await rpc(app, headers, session, "tools/call", {
      name: "pin_card",
      arguments: { kind: "link", title: "Again", url: "https://example.com/a" },
    });
    expect(JSON.stringify(duplicate)).toContain("Pinned");

    const canvas = await rpc(app, headers, session, "tools/call", { name: "read_canvas", arguments: {} });
    const text = JSON.stringify(canvas);
    expect(text).toContain("Auth flow notes");
    expect(text.match(/example.com/g)?.length).toBe(1);

    const id = JSON.parse((canvas as { result: { content: { text: string }[] } }).result.content[0].text)[0].id as string;
    const updated = await rpc(app, headers, session, "tools/call", {
      name: "update_card",
      arguments: { id, title: "Updated notes" },
    });
    expect(JSON.stringify(updated)).toContain("Updated");
  });

  it("returns the permission-prompt contract after the UI allows it", async () => {
    const { app, runtime, headers } = harness();
    const sessionId = runtime.snapshot().session?.id;
    expect(sessionId).toBeTruthy();
    const pending = app.request("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: "permission_prompt",
          arguments: { tool_name: "Bash", input: { command: "ls" }, tool_use_id: "tu_1" },
        },
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const decision = await app.request(`/api/sessions/${sessionId}/permission`, {
      method: "POST",
      headers,
      body: JSON.stringify({ requestId: "tu_1", behavior: "allow" }),
    });
    expect(decision.status).toBe(200);
    const body = (await (await pending).json()) as { result: { content: { text: string }[] } };
    const payload = JSON.parse(body.result.content[0].text) as { behavior: string; updatedInput: { command: string } };
    expect(payload.behavior).toBe("allow");
    expect(payload.updatedInput.command).toBe("ls");
  });
});

async function rpc(
  app: { request: (input: string, init?: RequestInit) => Promise<Response> },
  headers: Record<string, string>,
  session: string,
  method: string,
  params: unknown,
) {
  const response = await app.request("/mcp", {
    method: "POST",
    headers: { ...headers, "mcp-session-id": session },
    body: JSON.stringify({ jsonrpc: "2.0", id: Math.floor(Math.random() * 10000), method, params }),
  });
  expect(response.status).toBe(200);
  return response.json();
}
