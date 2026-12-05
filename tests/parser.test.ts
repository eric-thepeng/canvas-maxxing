import { describe, expect, it } from "vitest";
import { StreamParser } from "../src/server/parser.js";
import { applyEvent, emptyTranscript } from "../src/shared/reduce.js";

const FIXTURE = `
{"type":"system","subtype":"init","session_id":"sess_1","model":"claude-sonnet"}
{"type":"stream_event","event":{"type":"message_start","message":{"id":"msg_1","role":"assistant","content":[]}},"session_id":"sess_1"}
{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}},"session_id":"sess_1"}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}},"session_id":"sess_1"}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" world"}},"session_id":"sess_1"}
{"type":"stream_event","event":{"type":"content_block_stop","index":0},"session_id":"sess_1"}
{"type":"stream_event","event":{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"Read","input":{}}},"session_id":"sess_1"}
{"type":"stream_event","event":{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"file_path\\":\\"src/auth.ts\\"}"}},"session_id":"sess_1"}
{"type":"stream_event","event":{"type":"content_block_stop","index":1},"session_id":"sess_1"}
{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"text","text":"Hello world"},{"type":"tool_use","id":"toolu_1","name":"Read","input":{"file_path":"src/auth.ts"}}]},"session_id":"sess_1"}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"export const auth = true;"}]},"session_id":"sess_1"}
{"type":"control_request","request_id":"req_1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"ls"},"description":"List files"}}
{"type":"result","subtype":"success","result":"Hello world","session_id":"sess_1","is_error":false,"duration_ms":12}
not json
`;

describe("stream parser", () => {
  it("parses deltas, tool calls, results, and permission requests", () => {
    const parser = new StreamParser();
    const events = FIXTURE.split("\n").flatMap((line) => parser.pushLine(line));
    expect(events.some((event) => event.type === "session_init" && event.sessionId === "sess_1")).toBe(true);
    expect(events.filter((event) => event.type === "text_delta").map((event) => event.type === "text_delta" && event.text).join("")).toBe(
      "Hello world",
    );
    const toolEnd = events.find((event) => event.type === "tool_use_end");
    expect(toolEnd).toMatchObject({ name: "Read", input: { file_path: "src/auth.ts" } });
    expect(events.some((event) => event.type === "tool_result" && event.content.includes("auth"))).toBe(true);
    expect(events.some((event) => event.type === "permission_request" && event.toolName === "Bash")).toBe(true);
    expect(events.some((event) => event.type === "result" && event.isError === false)).toBe(true);
    expect(events.some((event) => event.type === "log")).toBe(true);
  });

  it("reduces a transcript without duplicating streamed text", () => {
    const parser = new StreamParser();
    let state = emptyTranscript();
    for (const line of FIXTURE.split("\n")) {
      for (const event of parser.pushLine(line)) state = applyEvent(state, event);
    }
    expect(state.claudeSessionId).toBe("sess_1");
    const assistant = state.messages.find((message) => message.id === "msg_1");
    const text = assistant?.blocks.find((block) => block.type === "text");
    expect(text).toMatchObject({ text: "Hello world" });
    const tool = assistant?.blocks.find((block) => block.type === "tool");
    expect(tool).toMatchObject({ name: "Read", status: "done", result: "export const auth = true;" });
    expect(state.messages.some((message) => message.blocks.some((block) => block.type === "permission" && block.status === "pending"))).toBe(
      true,
    );
    state = applyEvent(state, { type: "permission_resolved", requestId: "req_1", behavior: "deny" });
    expect(state.messages.some((message) => message.blocks.some((block) => block.type === "permission" && block.status === "denied"))).toBe(
      true,
    );
  });
});
