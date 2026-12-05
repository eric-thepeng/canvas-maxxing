import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { upgradeWebSocket } from "@hono/node-server";
import { z } from "zod";
import { CARD_ACTORS, CARD_KINDS, CARD_ORIGINS, PERMISSION_MODES } from "../shared/types.js";
import type { CardKind, CardOrigin, CardActor, PermissionMode } from "../shared/types.js";
import { handleMcpMessage } from "./mcp.js";
import { resolveProjectFile, type Store } from "./store.js";
import type { Runtime } from "./runtime.js";
import { attachTerminal, buildInteractiveArgs } from "./terminal.js";

const kindSchema = z.enum(CARD_KINDS as unknown as [CardKind, ...CardKind[]]);
const modeSchema = z.enum(PERMISSION_MODES as unknown as [PermissionMode, ...PermissionMode[]]);

const sendSchema = z.object({
  text: z.string().max(100_000).optional().default(""),
  cardIds: z.array(z.string()).max(40).optional().default([]),
  assetIds: z.array(z.string()).max(8).optional().default([]),
});

const cardSchema = z.object({
  kind: kindSchema,
  title: z.string().min(1).max(200),
  content: z.string().max(200_000).optional(),
  language: z.string().max(40).optional(),
  url: z.string().max(2_000).optional(),
  path: z.string().max(2_000).optional(),
  mime: z.string().max(120).optional(),
  assetId: z.string().max(80).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  sourceMessageId: z.string().max(80).optional(),
  provenance: z
    .object({
      actor: z.enum(CARD_ACTORS as unknown as [CardActor, ...CardActor[]]),
      origin: z.enum(CARD_ORIGINS as unknown as [CardOrigin, ...CardOrigin[]]),
      sessionId: z.string().max(80).optional(),
      toolUseId: z.string().max(80).optional(),
      toolName: z.string().max(120).optional(),
      duplicateOf: z.string().max(80).optional(),
    })
    .optional(),
});

export interface AppOptions {
  runtime: Runtime;
  store: Store;
  token: string;
  distDir: string | null;
  dev: boolean;
  projectName: string;
  claude: { available: boolean; version?: string; path?: string };
}

export function createApp(opts: AppOptions) {
  const app = new Hono();

  app.use("*", async (c, next) => {
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
    await next();
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/bootstrap", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({
      projectDir: opts.store.root,
      projectName: opts.projectName,
      claude: opts.claude,
      agent: opts.runtime.resolveKind(),
      settings: opts.runtime.getSettings(),
      token: opts.token,
      dev: opts.dev,
    });
  });

  app.use("/api/*", async (c, next) => {
    if (c.req.path === "/api/health" || c.req.path === "/api/bootstrap") return next();
    if (!authorized(c, opts.token)) return c.json({ error: "unauthorized" }, 401);
    await next();
  });

  app.get("/api/state", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(opts.runtime.snapshot());
  });

  app.post("/api/sessions", (c) => c.json({ session: opts.runtime.createSession() }));

  app.post("/api/sessions/:id/open", (c) => {
    const session = opts.runtime.focus(c.req.param("id"));
    if (!session) return c.json({ error: "not found" }, 404);
    return c.json({ session });
  });

  app.delete("/api/sessions/:id", (c) => {
    opts.runtime.deleteSession(c.req.param("id"));
    return c.json({ ok: true, ...opts.runtime.snapshot() });
  });

  app.post("/api/sessions/:id/messages", async (c) => {
    const parsed = sendSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "Invalid message" }, 400);
    if (!parsed.data.text.trim() && parsed.data.assetIds.length === 0) {
      return c.json({ error: "Write a message first" }, 400);
    }
    const sessionId = c.req.param("id");
    void opts.runtime
      .send(sessionId, parsed.data.text, parsed.data.cardIds, parsed.data.assetIds)
      .catch((error: unknown) => {
        opts.runtime.stop(sessionId);
        console.error(error instanceof Error ? error.message : error);
      });
    return c.json({ ok: true });
  });

  app.post("/api/sessions/:id/stop", (c) => {
    opts.runtime.stop(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.post("/api/sessions/:id/permission", async (c) => {
    const body = z
      .object({
        requestId: z.string().min(1),
        behavior: z.enum(["allow", "deny"]),
        message: z.string().max(500).optional(),
      })
      .safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "Invalid decision" }, 400);
    opts.runtime.replyPermission(c.req.param("id"), body.data.requestId, body.data.behavior, body.data.message);
    return c.json({ ok: true });
  });

  app.post("/api/cards", async (c) => {
    const parsed = cardSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "Invalid card" }, 400);
    return c.json({ card: opts.runtime.addCard(parsed.data) });
  });

  app.patch("/api/cards/:id", async (c) => {
    const patch = z.record(z.unknown()).safeParse(await readJson(c));
    if (!patch.success) return c.json({ error: "Invalid patch" }, 400);
    const card = opts.runtime.updateCard(c.req.param("id"), patch.data);
    if (!card) return c.json({ error: "not found" }, 404);
    return c.json({ card });
  });

  app.post("/api/cards/layout", async (c) => {
    const parsed = z
      .object({
        items: z
          .array(
            z.object({
              id: z.string(),
              x: z.number(),
              y: z.number(),
              width: z.number().optional(),
              height: z.number().optional(),
              resized: z.boolean().optional(),
            }),
          )
          .max(500),
      })
      .safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "Invalid layout" }, 400);
    opts.runtime.layout(parsed.data.items);
    return c.json({ ok: true, cards: opts.runtime.readCanvas() });
  });

  app.delete("/api/cards", async (c) => {
    const parsed = z.object({ ids: z.array(z.string()).max(200) }).safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "Invalid ids" }, 400);
    opts.runtime.removeCards(parsed.data.ids);
    return c.json({ ok: true });
  });

  app.post("/api/viewport", async (c) => {
    const parsed = z.object({ x: z.number(), y: z.number(), zoom: z.number() }).safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "Invalid viewport" }, 400);
    opts.runtime.setViewport(parsed.data);
    return c.json({ ok: true });
  });

  app.post("/api/selection", async (c) => {
    const parsed = z.object({ cardIds: z.array(z.string()).max(100) }).safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "Invalid selection" }, 400);
    opts.runtime.setSelection(parsed.data.cardIds);
    return c.json({ ok: true });
  });

  app.post("/api/settings", async (c) => {
    const parsed = z
      .object({
        permissionMode: modeSchema.optional(),
        agent: z.enum(["auto", "claude", "mock"]).optional(),
        theme: z.enum(["light", "dark", "system"]).optional(),
      })
      .safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "Invalid settings" }, 400);
    opts.runtime.updateSettings(parsed.data);
    return c.json({ settings: opts.runtime.getSettings(), agent: opts.runtime.resolveKind() });
  });

  app.post("/api/assets", async (c) => {
    const parsed = z
      .object({
        filename: z.string().min(1).max(180),
        mime: z.string().max(120).default("application/octet-stream"),
        dataBase64: z.string().max(20_000_000),
      })
      .safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "Invalid upload" }, 400);
    const bytes = Buffer.from(parsed.data.dataBase64, "base64");
    if (bytes.length > 15_000_000) return c.json({ error: "File is too large" }, 413);
    const saved = opts.store.saveAsset(bytes, parsed.data.filename, parsed.data.mime || "application/octet-stream");
    return c.json({ asset: { id: saved.id, mime: saved.mime, name: saved.name } });
  });

  app.get("/api/assets/:id", (c) => {
    if (!authorized(c, opts.token)) return c.json({ error: "unauthorized" }, 401);
    const info = opts.store.assetInfo(c.req.param("id"));
    if (!info) return c.json({ error: "not found" }, 404);
    return c.body(fs.readFileSync(info.absolute), 200, {
      "content-type": info.mime || "application/octet-stream",
      "cache-control": "private, max-age=3600",
    });
  });

  app.get("/api/raw", (c) => {
    if (!authorized(c, opts.token)) return c.json({ error: "unauthorized" }, 401);
    const requested = c.req.query("path") ?? "";
    const file = resolveProjectFile(opts.store.root, requested);
    if (!file) return c.json({ error: "not found" }, 404);
    return c.body(fs.readFileSync(file), 200, { "content-type": contentType(file) });
  });

  app.post("/mcp", async (c) => {
    if (!authorized(c, opts.token)) return c.json({ error: "unauthorized" }, 401);
    const body = await readJson(c);
    const messages = Array.isArray(body) ? body : [body];
    const responses = [];
    for (const message of messages) {
      if (message && typeof message === "object" && (message as { method?: string }).method === "initialize") {
        mcpSession = crypto.randomUUID();
      }
      const headerSession = c.req.header("mcp-session-id");
      if (headerSession && mcpSession && headerSession !== mcpSession) {
        return c.json({ error: "session mismatch" }, 404);
      }
      const response = await handleMcpMessage(message as Parameters<typeof handleMcpMessage>[0], {
        pin: (input) => opts.runtime.pin(input),
        readCanvas: () => opts.runtime.readCanvas(),
        readSelection: () => opts.runtime.readSelection(),
        updateCard: (id, patch) => opts.runtime.updateCard(id, patch, { actor: "claude", asUpdate: true }),
        requestPermission: (args) => opts.runtime.requestPermission(args),
      });
      if (response) responses.push(response);
    }
    if (responses.length === 0) return c.body(null, 202);
    const payload = Array.isArray(body) ? responses : responses[0];
    const headers: Record<string, string> = { "cache-control": "no-store" };
    if (mcpSession) headers["mcp-session-id"] = mcpSession;
    const accept = c.req.header("accept") ?? "";
    if (accept.includes("text/event-stream")) {
      headers["content-type"] = "text/event-stream";
      return c.body(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, 200, headers);
    }
    headers["content-type"] = "application/json";
    return c.body(JSON.stringify(payload), 200, headers);
  });

  app.get("/mcp", (c) => {
    if (!authorized(c, opts.token)) return c.json({ error: "unauthorized" }, 401);
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        const write = (chunk: string) => controller.enqueue(encoder.encode(chunk));
        write(": aicanvas\n\n");
        const timer = setInterval(() => {
          try {
            write(": ping\n\n");
          } catch {
            clearInterval(timer);
          }
        }, 15_000);
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        ...(mcpSession ? { "mcp-session-id": mcpSession } : {}),
      },
    });
  });

  app.get(
    "/ws",
    upgradeWebSocket((c) => {
      const ok = authorized(c, opts.token);
      let client: { send: (data: string) => void } | null = null;
      return {
        onOpen(_event, ws) {
          if (!ok) {
            ws.close(4001, "unauthorized");
            return;
          }
          client = {
            send: (data) => {
              try {
                ws.send(data);
              } catch {
                /* closed */
              }
            },
          };
          sockets.add(client);
        },
        onClose() {
          if (client) sockets.delete(client);
        },
      };
    }),
  );

  app.get(
    "/ws/terminal",
    upgradeWebSocket((c) => {
      const ok = authorized(c, opts.token);
      let terminal: { write: (d: string) => void; resize: (c: number, r: number) => void; dispose: () => void } | null =
        null;
      return {
        async onOpen(_event, ws) {
          if (!ok) {
            ws.close(4001, "unauthorized");
            return;
          }
          const launch = opts.runtime.launch;
          if (!launch) {
            ws.send(JSON.stringify({ type: "error", message: "The server is still starting." }));
            return;
          }
          const send = (message: unknown) => {
            try {
              ws.send(JSON.stringify(message));
            } catch {
              /* closed */
            }
          };
          terminal = await attachTerminal(send, {
            cwd: opts.store.root,
            bin: opts.claude.path || "claude",
            args: buildInteractiveArgs({
              mcpConfigPath: launch.mcpConfigPath,
              promptPath: launch.promptPath,
              permissionMode: opts.runtime.getSettings().permissionMode,
            }),
          });
        },
        onMessage(event) {
          if (!terminal) return;
          try {
            const message = JSON.parse(String(event.data)) as { type?: string; data?: string; cols?: number; rows?: number };
            if (message.type === "data" && typeof message.data === "string") terminal.write(message.data);
            if (message.type === "resize" && message.cols && message.rows) terminal.resize(message.cols, message.rows);
          } catch {
            /* ignore malformed terminal input */
          }
        },
        onClose() {
          terminal?.dispose();
        },
      };
    }),
  );

  if (opts.distDir) {
    app.get("*", (c) => {
      const url = new URL(c.req.url);
      if (url.pathname.startsWith("/api") || url.pathname === "/mcp" || url.pathname.startsWith("/ws")) {
        return c.json({ error: "not found" }, 404);
      }
      const hit = resolveDist(opts.distDir!, url.pathname);
      if (!hit) return c.text("The UI has not been built. Run npm run build.", 503);
      return c.body(fs.readFileSync(hit.file), 200, { "content-type": hit.type });
    });
  }

  return app;
}

const sockets = new Set<{ send: (data: string) => void }>();
let mcpSession: string | null = null;

export function broadcast(message: unknown) {
  const data = JSON.stringify(message);
  for (const socket of sockets) socket.send(data);
}

function authorized(c: { req: { header: (name: string) => string | undefined; query: (name: string) => string | undefined } }, token: string) {
  const header = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
  const query = c.req.query("token");
  return header === token || query === token;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }) {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

function resolveDist(distDir: string, pathname: string): { file: string; type: string } | null {
  const root = path.resolve(distDir);
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const relative = decoded.replace(/^\/+/, "");
  const candidate = path.resolve(root, relative);
  if (candidate.startsWith(root) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return { file: candidate, type: contentType(candidate) };
  }
  const index = path.join(root, "index.html");
  if (!fs.existsSync(index)) return null;
  return { file: index, type: "text/html; charset=utf-8" };
}

function contentType(file: string): string {
  switch (path.extname(file).toLowerCase()) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
    case ".mjs":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".woff2":
      return "font/woff2";
    case ".json":
    case ".map":
      return "application/json";
    case ".txt":
    case ".md":
      return "text/plain; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}
