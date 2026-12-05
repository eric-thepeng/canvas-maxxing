import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { WebSocketServer } from "ws";
import { broadcast, createApp } from "./app.js";
import { buildMcpConfig } from "./claude-args.js";
import { detectClaude } from "./detect.js";
import { CANVAS_SYSTEM_PROMPT } from "./prompt.js";
import { Runtime } from "./runtime.js";
import { Store } from "./store.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

interface Args {
  port: number;
  dir: string;
  open: boolean;
  dev: boolean;
  mock: boolean;
  fast: boolean;
  ui: string;
  help: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    port: 4317,
    dir: process.cwd(),
    open: true,
    dev: false,
    mock: process.env.AICANVAS_MOCK === "1",
    fast: process.env.AICANVAS_FAST === "1",
    ui: "",
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port") args.port = Number(argv[++i]);
    else if (arg === "--dir") args.dir = path.resolve(argv[++i] || ".");
    else if (arg === "--no-open") args.open = false;
    else if (arg === "--dev") args.dev = true;
    else if (arg === "--mock") args.mock = true;
    else if (arg === "--fast") args.fast = true;
    else if (arg === "--ui") args.ui = argv[++i] || "";
    else if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--host") {
      const host = argv[++i];
      if (host && host !== "127.0.0.1" && host !== "localhost") {
        console.error("AI Canvas only listens on 127.0.0.1.");
        process.exit(1);
      }
    }
  }
  if (!Number.isFinite(args.port) || args.port <= 0) args.port = 4317;
  return args;
}

function printHelp() {
  console.log(`AI Canvas

Usage:
  aicanvas [--port 4317] [--dir .] [--no-open] [--mock]

Run this inside a project directory. It starts a local server and opens a
browser UI around the Claude Code CLI already installed on this Mac.

The CLI keeps its own login. AI Canvas never reads or stores credentials.
`);
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  printHelp();
  process.exit(0);
}

const token = crypto.randomUUID();
const store = new Store(args.dir);
const claude = await detectClaude();
let listenPort = args.port;

const runtime = new Runtime(
  store,
  { broadcast },
  {
    claude,
    forceMock: args.mock,
    fast: args.fast,
    token,
    baseUrl: () => `http://127.0.0.1:${listenPort}`,
  },
);

const distDir = args.dev ? null : path.join(packageRoot, "dist/client");
const app = createApp({
  runtime,
  store,
  token,
  distDir: distDir && fs.existsSync(path.join(distDir, "index.html")) ? distDir : null,
  dev: args.dev,
  projectName: path.basename(store.root),
  claude,
});

if (!args.dev && !fs.existsSync(path.join(packageRoot, "dist/client/index.html"))) {
  console.error("The UI is not built. From the AI Canvas repo, run: npm run build");
  process.exit(1);
}

const wss = new WebSocketServer({ noServer: true });
const server = serve(
  {
    fetch: app.fetch,
    hostname: "127.0.0.1",
    port: args.port,
    websocket: { server: wss },
  },
  (info) => {
    listenPort = info.port;
    const launchDir = fs.mkdtempSync(path.join(os.tmpdir(), "aicanvas-"));
    const mcpConfigPath = path.join(launchDir, "mcp.json");
    const promptPath = path.join(launchDir, "prompt.txt");
    fs.writeFileSync(mcpConfigPath, buildMcpConfig(info.port, token), { mode: 0o600 });
    fs.writeFileSync(promptPath, CANVAS_SYSTEM_PROMPT, { mode: 0o600 });
    runtime.launch = { dir: launchDir, mcpConfigPath, promptPath };

    const ui = args.ui || `http://127.0.0.1:${info.port}`;
    const mode = runtime.resolveKind() === "mock" ? "demo mode" : claude.version || "claude";
    console.log("");
    console.log("  AI Canvas");
    console.log(`  project  ${store.root}`);
    console.log(`  ui       ${ui}`);
    console.log(`  agent    ${mode}`);
    if (!claude.available) {
      console.log("  Claude Code was not found on PATH. The UI is in demo mode.");
      console.log("  Install it from https://code.claude.com/docs/en/setup and run `claude` once to sign in.");
    }
    console.log("");
    if (args.open) openBrowser(ui);

    const shutdown = () => {
      runtime.dispose();
      fs.rmSync(launchDir, { recursive: true, force: true });
      server.close();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  },
);

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${args.port} is already in use. Try --port ${args.port + 1}.`);
    process.exit(1);
  }
  console.error(error.message);
  process.exit(1);
});

function openBrowser(url: string) {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const commandArgs = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(command, commandArgs, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}
