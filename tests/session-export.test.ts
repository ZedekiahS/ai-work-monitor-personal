import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeTranscriptEvents, redact, renderSessionHtml } from "../core/session-export.js";
import type { Event, Session } from "../core/model.js";

test("redacts paths, e-mail addresses and likely secrets", () => {
  const out = redact(
    String.raw`open S:\Project\App\a.ts` + " and /Users/zed/.ssh/id and ~/x/y; mail me@example.com; key sk-ant-abcdefghijklmnopqrstuv; " +
      "ghp_abcdefghijklmnopqrstuvwxyz12; password=hunter2secret; Authorization: Bearer abcdefghijklmnop; https://github.com/o/r stays",
  );
  for (const leaked of ["Project", "/Users/zed", "~/x", "me@example.com", "sk-ant-", "ghp_", "hunter2secret", "abcdefghijklmnop"])
    assert.ok(!out.includes(leaked), leaked + " leaked: " + out);
  assert.ok(out.includes("https://github.com/o/r stays"));
  assert.ok(out.includes("password=[已隐藏]"));
  // A Markdown link to a path keeps its brackets.
  assert.equal(redact(String.raw`cloned to [S:\a\b](S:\a\b).`), "cloned to [[路径]]([路径]).");
});

const session = {
  id: "s1",
  title: "Fix <b>",
  project: "app",
  model: "gpt-x",
  startedAt: "2026-11-28T00:00:00Z",
  updatedAt: "2026-11-28T01:00:00Z",
} as Session;
let seq = 0;
const ev = (kind: string, data: Record<string, unknown>, at = "2026-11-28T00:00:0" + (seq % 10) + "Z") =>
  ({ id: "e" + seq, kind, occurredAt: at, sequence: seq++, data }) as unknown as Event;

test("renders escaped messages, collapses tool calls and injected instructions", () => {
  seq = 0;
  const html = renderSessionHtml(session, [
    ev("user_message", { text: String.raw`# AGENTS.md instructions for C:\repo` + "\n..." }),
    ev("turn_started", {}),
    ev("user_message", { text: "fix <script>alert(1)</script>" }),
    ev("tool_started", { name: "exec" }),
    ev("tool_finished", {}),
    ev("tool_started", { name: "exec" }),
    ev("agent_message", { text: "done" }),
    ev("turn_completed", { stopReason: "end_turn" }),
  ]);
  assert.ok(!html.includes("<script>alert"));
  assert.ok(html.includes("&#60;script&#62;"));
  assert.ok(html.includes("Fix &#60;b&#62;"));
  assert.match(html, /<details class="tools"><summary>工具调用 2 次/);
  assert.ok(html.includes("<code>exec</code> × 2"));
  assert.match(html, /<details class="msg user"><summary>用户 · 指令与环境上下文（已折叠）/);
  assert.ok(!html.includes(String.raw`C:\repo`));
  assert.ok(html.includes("本轮完成（end_turn）"));
  assert.ok(!/<script/i.test(html));
});

test("Claude Code exports without a transcript say the text is missing", () => {
  const html = renderSessionHtml({ ...session, id: "claude-code:x" }, [ev("user_message", {})]);
  assert.ok(html.includes("没有读取这条会话的 Claude Code 记录文件"));
});

test("a record that starts mid-session says so", () => {
  const html = renderSessionHtml(session, [ev("agent_message", { text: "continuing" })]);
  assert.ok(html.includes("从会话中途开始"));
});

test("Claude transcript rows become messages and tool calls for the matching session or agent", () => {
  const row = (o: Record<string, unknown>) => JSON.stringify({ sessionId: "abc", timestamp: "2026-11-28T00:00:00Z", uuid: "u", ...o });
  const jsonl = [
    row({ type: "user", message: { content: "hello" } }),
    row({ type: "user", isMeta: true, message: { content: "<local-command-caveat>" } }),
    row({ type: "assistant", message: { content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "hi" }, { type: "tool_use", name: "Bash" }] } }),
    row({ type: "user", message: { content: [{ type: "tool_result", content: "out" }] } }),
    row({ type: "assistant", message: { content: [{ type: "text", text: "done" }], stop_reason: "end_turn" } }),
    row({ type: "assistant", agentId: "sub", message: { content: [{ type: "text", text: "agent text" }] } }),
    row({ type: "user", sessionId: "other", message: { content: "not mine" } }),
    "not json",
  ].join("\n");
  const kinds = (id: string) => claudeTranscriptEvents(jsonl, id).map((e) => e.kind + (e.data.text ? ":" + e.data.text : e.data.name ? ":" + e.data.name : ""));
  assert.deepEqual(kinds("claude-code:abc"), [
    "user_message:hello",
    "agent_message:hi",
    "tool_started:Bash",
    "tool_finished",
    "agent_message:done",
  ]);
  assert.deepEqual(kinds("claude-code:abc:agent:sub"), ["agent_message:agent text"]);
  const html = renderSessionHtml({ ...session, id: "claude-code:abc" }, claudeTranscriptEvents(jsonl, "claude-code:abc"), undefined, true);
  assert.ok(html.includes("从本机 Claude Code 记录文件读取"));
  assert.ok(html.includes(">hello<"));
});

test("credentials in JSON and env-style config are hidden, ordinary counters are kept", () => {
  const out = redact(
    '{"password": "hunter2 with space", "apiKey":"abcd1234", "client_secret": \'s3cr3tvalue\', "refresh_token": "rt-xyz-123"}\n' +
      "OPENAI_API_KEY=abc123def456\nmax_tokens: 4000",
  );
  for (const leaked of ["hunter2", "abcd1234", "s3cr3tvalue", "rt-xyz-123", "abc123def456"])
    assert.ok(!out.includes(leaked), leaked + " leaked: " + out);
  assert.ok(out.includes('"password": "[已隐藏]"'));
  assert.ok(out.includes("max_tokens: 4000"));
});

test("export redacts the complete JSON credential and preserves neighboring fields", () => {
  for (const sample of ['fixture "quoted" text', 'fixture \\ "quoted" ending', 'fixture \\']) {
    const message = JSON.stringify({ password: sample, ordinary: "visible" });
    assert.deepEqual(JSON.parse(redact(message)), { password: "[已隐藏]", ordinary: "visible" });
    const html = renderSessionHtml(session, [ev("user_message", { text: message })]);
    assert.ok(html.includes("[已隐藏]"));
    assert.ok(html.includes("visible"));
    assert.ok(!html.includes("fixture") && !html.includes("quoted") && !html.includes("ending"));
  }
});
