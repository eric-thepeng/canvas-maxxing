import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Runtime } from "../src/server/runtime.js";
import { resolveProjectFile, Store } from "../src/server/store.js";
import { extractRefs } from "../src/server/autocapture.js";
import { buildClaudeArgs, PERMISSION_TOOL } from "../src/server/claude-args.js";
import { splitMarkdown } from "../src/shared/markdown.js";
import { compileReactArtifact, IFRAME_SANDBOX } from "../src/shared/artifact.js";

describe("canvas store", () => {
  it("persists cards, dedupes links and files, and restores sessions", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aicanvas-store-"));
    const runtime = new Runtime(new Store(root), { broadcast() {} }, {
      claude: { available: false },
      forceMock: true,
      fast: true,
      token: "t",
      baseUrl: () => "http://127.0.0.1:9",
    });
    const link = runtime.pin({ kind: "link", title: "Example", url: "https://example.com/login-patterns" });
    const again = runtime.pin({ kind: "link", title: "Again", url: "https://example.com/login-patterns" });
    expect(again.created).toBe(false);
    expect(again.card.id).toBe(link.card.id);
    const file = runtime.pin({ kind: "file", title: "auth", path: "src/auth.ts" });
    const fileAgain = runtime.addCard({ kind: "file", title: "auth", path: "src/auth.ts" });
    expect(fileAgain.id).toBe(file.card.id);

    runtime.updateCard(link.card.id, { title: "Patterns" });
    const reloaded = new Store(root).loadCanvas();
    expect(reloaded.cards.map((card) => card.title).sort()).toEqual(["Patterns", "auth"]);
    expect(reloaded.cards).toHaveLength(2);

    const session = runtime.createSession();
    session.messages.push({
      id: "user_1",
      role: "user",
      createdAt: new Date().toISOString(),
      blocks: [{ id: "t", type: "text", text: "hello" }],
    });
    new Store(root).saveSession(session);
    expect(new Store(root).loadSession(session.id)?.messages[0]?.blocks[0]).toMatchObject({ text: "hello" });
  });

  it("recovers from a corrupt canvas file and refuses paths outside the project", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aicanvas-store-"));
    const store = new Store(root);
    fs.writeFileSync(path.join(root, ".aicanvas", "canvas.json"), "{not json");
    fs.writeFileSync(path.join(root, "notes.txt"), "hi");
    const fresh = new Store(root);
    expect(fresh.loadCanvas().cards).toEqual([]);
    expect(fs.existsSync(path.join(root, ".aicanvas", "canvas.json.bak"))).toBe(true);
    expect(resolveProjectFile(root, "notes.txt")).toBe(path.join(root, "notes.txt"));
    expect(resolveProjectFile(root, "../etc/passwd")).toBeNull();
    expect(resolveProjectFile(root, ".aicanvas/canvas.json.bak")).toBeNull();
    expect(store.root).toBe(root);
  });
});

describe("autocapture", () => {
  it("pulls urls and file paths out of a user message without treating the url as a path", () => {
    const refs = extractRefs(
      "Look at src/auth.ts and this pattern https://example.com/login-patterns — also `notes/login-review.md`.",
    );
    expect(refs.urls).toEqual(["https://example.com/login-patterns"]);
    expect(refs.paths).toContain("src/auth.ts");
    expect(refs.paths).toContain("notes/login-review.md");
    expect(refs.paths.some((item) => item.includes("example.com"))).toBe(false);
  });
});

describe("claude args", () => {
  it("builds the stream-json invocation without touching user settings", () => {
    const args = buildClaudeArgs({
      mcpConfigPath: "/tmp/mcp.json",
      appendPromptPath: "/tmp/prompt.txt",
      permissionMode: "acceptEdits",
      resumeId: "sess_123",
    });
    expect(args).toContain("--input-format");
    expect(args).toContain("stream-json");
    expect(args).toContain("--include-partial-messages");
    expect(args).toContain("--append-system-prompt-file");
    expect(args).toContain("--mcp-config");
    expect(args).toContain(PERMISSION_TOOL);
    expect(args).toContain("--resume");
    expect(args).not.toContain("--strict-mcp-config");
    const bypass = buildClaudeArgs({
      mcpConfigPath: "a",
      appendPromptPath: "b",
      permissionMode: "bypassPermissions",
    });
    expect(bypass).toContain("--dangerously-skip-permissions");
  });
});

describe("markdown and artifacts", () => {
  it("splits fences and compiles react without widening the iframe sandbox", () => {
    const blocks = splitMarkdown("Hello\n\n```ts\nexport function verifySession() {}\n```\n\n```html\n<h1>Welcome back</h1>\n```");
    expect(blocks.map((block) => block.type)).toEqual(["prose", "code", "artifact"]);
    const html = compileReactArtifact("export default function Hi(){ return <b>Hi</b> }");
    expect(html).toContain("React.createElement");
    expect(html).not.toContain("allow-same-origin");
    expect(IFRAME_SANDBOX).toBe("allow-scripts");
  });
});
