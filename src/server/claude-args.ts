import type { PermissionMode } from "../shared/types.js";

export const PERMISSION_TOOL = "mcp__aicanvas__permission_prompt";

export function buildClaudeArgs(opts: {
  mcpConfigPath: string;
  appendPromptPath: string;
  permissionMode: PermissionMode;
  resumeId?: string;
}): string[] {
  const args = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-mode",
    opts.permissionMode,
    "--permission-prompt-tool",
    PERMISSION_TOOL,
    "--mcp-config",
    opts.mcpConfigPath,
    "--append-system-prompt-file",
    opts.appendPromptPath,
  ];
  if (opts.permissionMode === "bypassPermissions") {
    args.push("--dangerously-skip-permissions");
  }
  if (opts.resumeId) args.push("--resume", opts.resumeId);
  return args;
}

export function buildMcpConfig(port: number, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        aicanvas: {
          type: "http",
          url: `http://127.0.0.1:${port}/mcp`,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
}

export function userMessageLine(text: string, images: { mime: string; base64: string }[] = []): string {
  const content: Record<string, unknown>[] = [];
  for (const image of images) {
    content.push({
      type: "image",
      source: { type: "base64", media_type: image.mime, data: image.base64 },
    });
  }
  content.push({ type: "text", text });
  return `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
}

export function controlResponseLine(
  requestId: string,
  behavior: "allow" | "deny",
  input: unknown,
  message?: string,
): string {
  const response =
    behavior === "allow"
      ? { behavior, updatedInput: input ?? {}, updatedPermissions: [], interrupt: false }
      : { behavior, message: message || "Denied in AI Canvas.", interrupt: false };
  return `${JSON.stringify({
    type: "control_response",
    response: { subtype: "success", request_id: requestId, response },
  })}\n`;
}
