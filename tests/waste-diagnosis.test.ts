import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../core/store.js";
import { TranscriptAnalyzer, sessionHints, shellReads, type SessionCost } from "../core/waste-diagnosis.js";
import { wasteRanking } from "../core/waste-ranking.js";
import { diagnoseTranscript } from "../collector/waste-transcript.js";

test("shell read commands name the file and line range", () => {
  assert.deepEqual(shellReads("cat src/a.ts"), ["src/a.ts"]);
  assert.deepEqual(shellReads("sed -n '1,120p' core/store.ts"), ["core/store.ts @1,120p"]);
  assert.deepEqual(shellReads("cd x && head -n 50 README.md | grep foo"), ["README.md @-n50"]);
  assert.deepEqual(shellReads('Get-Content "S:\\p\\a b.txt"'), ["S:\\p\\a b.txt"]);
  assert.deepEqual(shellReads("npm test"), []);
});

const base: SessionCost = {
  sessionId: "s", title: "", project: "", platform: "codex", model: "", parentId: null,
  total: 0, input: 0, cached: 0, output: 0, responses: 0, maxInput: 0, longContextResponses: 0, longContextTokens: 0,
  cacheKnownInput: 0, cacheKnownRead: 0, turns: 0, toolCalls: 0, toolErrors: 0, failedTurns: 0, cancelledTurns: 0,
  upstreamErrors: 0, firstAt: "", lastAt: "",
};

test("counter hints fire only past their thresholds", () => {
  assert.deepEqual(sessionHints({ ...base, total: 1000, responses: 3 }), []);
  const codes = sessionHints({
    ...base, total: 10_000_000, longContextResponses: 40, longContextTokens: 8_000_000, maxInput: 240_000,
    cacheKnownInput: 9_000_000, cacheKnownRead: 2_000_000, turns: 2, toolCalls: 300, toolErrors: 90,
    failedTurns: 1, cancelledTurns: 2, upstreamErrors: 4,
  }).map((h) => [h.code, h.severity]);
  assert.deepEqual(codes, [
    ["long_context", "high"], ["low_cache", "high"], ["many_tools", "high"], ["tool_errors", "high"],
    ["failed_turns", "medium"], ["upstream_errors", "info"],
  ]);
});

const codexCall = (id: string, cmd: string) =>
  JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "shell", call_id: id, arguments: JSON.stringify({ command: ["bash", "-lc", cmd] }) } });
const codexOut = (id: string, output: string) =>
  JSON.stringify({ type: "response_item", payload: { type: "function_call_output", call_id: id, output } });

test("Codex rollout: unchanged re-reads, edits reset, repeated failures", () => {
  const a = new TranscriptAnalyzer("codex");
  let n = 0;
  const call = (cmd: string, out = '{"output":"ok","metadata":{"exit_code":0}}') => {
    const id = "c" + n++;
    a.line(codexCall(id, cmd));
    a.line(codexOut(id, out));
  };
  for (let i = 0; i < 4; i++) call("cat src/a.ts"); // 3 redundant
  a.line(JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", call_id: "p", input: "*** Begin Patch\n*** Update File: src/a.ts\n@@\n*** End Patch" } }));
  call("cat src/a.ts"); // after the edit: not redundant
  for (let i = 0; i < 3; i++) call("sed -n '1,50p' src/b.ts"); // 2 redundant
  for (let i = 0; i < 3; i++) call("npm test", `Exit code: 1\nWall time: 3.2 seconds\nOutput:\nError: Cannot find module 'x${i}'\n`);
  a.line(JSON.stringify({ type: "compacted", payload: {} }));
  const r = a.result({ maxInput: 200_000 });
  assert.equal(r.stats.reads, 8);
  assert.equal(r.stats.redundantReads, 5);
  assert.equal(r.stats.failedCalls, 3);
  assert.equal(r.stats.compactions, 1);
  const codes = r.hints.map((h) => h.code);
  assert.ok(codes.includes("repeated_reads"));
  assert.ok(codes.includes("repeated_failure"));
  assert.ok(!codes.includes("never_compacted"));
  assert.match(r.hints.find((h) => h.code === "repeated_failure")!.detail, /npm test.*3 次/);
});

test("Codex rollout: different patches are not repeated calls", () => {
  const a = new TranscriptAnalyzer("codex");
  for (let i = 0; i < 6; i++) {
    a.line(JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", call_id: "p" + i, input: `*** Begin Patch\n*** Update File: src/f${i}.ts\n@@\n*** End Patch` } }));
    a.line(JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call_output", call_id: "p" + i, output: "Exit code: 1\nOutput:\npatch failed" } }));
  }
  const codes = a.result().hints.map((h) => h.code);
  assert.ok(!codes.includes("identical_calls"));
  assert.ok(!codes.includes("repeated_failure"));
});

test("Codex rollout: inherited parent history before the cutoff is ignored", () => {
  const a = new TranscriptAnalyzer("codex", { skipBefore: 6 });
  for (let i = 0; i < 6; i++) a.line(codexCall("old" + i, "cat x"));
  a.line(codexCall("new", "cat x"));
  assert.equal(a.result().stats.reads, 1);
});

test("Claude transcript: Read repeats, Bash errors, compaction, other sessions skipped", () => {
  const a = new TranscriptAnalyzer("claude-code", { session: "S", agent: null });
  const row = (type: string, content: unknown[], extra = {}) => JSON.stringify({ sessionId: "S", type, message: { content }, ...extra });
  for (let i = 0; i < 6; i++) {
    a.line(row("assistant", [{ type: "tool_use", id: "r" + i, name: "Read", input: { file_path: "/w/app.ts" } }]));
    a.line(row("user", [{ type: "tool_result", tool_use_id: "r" + i, content: "..." }]));
  }
  for (let i = 0; i < 4; i++) {
    a.line(row("assistant", [{ type: "tool_use", id: "b" + i, name: "Bash", input: { command: "pnpm build" } }]));
    a.line(row("user", [{ type: "tool_result", tool_use_id: "b" + i, is_error: true, content: "Exit code 2\nerror TS2304: Cannot find name 'foo'." }]));
  }
  a.line(JSON.stringify({ sessionId: "OTHER", type: "assistant", message: { content: [{ type: "tool_use", id: "z", name: "Read", input: { file_path: "/w/app.ts" } }] } }));
  const r = a.result({ maxInput: 180_000 });
  assert.equal(r.stats.reads, 6);
  assert.equal(r.stats.redundantReads, 5);
  assert.equal(r.stats.failedCalls, 4);
  assert.deepEqual(r.hints.map((h) => h.code), ["repeated_reads", "repeated_failure", "never_compacted"]);
  a.line(JSON.stringify({ sessionId: "S", type: "system", subtype: "compact_boundary" }));
  assert.equal(a.result({ maxInput: 180_000 }).stats.compactions, 1);
});

test("ranking orders sessions by tokens in the period and counts events", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-waste-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const session = store.db.prepare(
    "INSERT INTO sessions(id,title,project,project_id,model,source_id,started_at,updated_at,state,evidence,usage) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  );
  session.run("big", "大任务", "alpha", "p1", "gpt-x", "src", "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", "completed", "confirmed", "{}");
  session.run("small", "小任务", "beta", "p2", "gpt-x", "src", "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", "completed", "confirmed", "{}");
  const point = store.db.prepare("INSERT INTO usage_points VALUES(?,?,?,?,?,?,?,?)");
  const add = (id: string, s: string, at: string, input: number, cached: number) =>
    point.run(id, s, at, "gpt-x", "p", null, JSON.stringify({ input, cached, output: 1000, reasoning: 0, total: input + 1000 }),
      JSON.stringify({ provider: "codex", kind: "usage_response", data: { cacheReadKnown: 1 } }));
  for (let i = 0; i < 10; i++) add("b" + i, "big", `2026-12-01T10:0${i}:00Z`, 200_000, 190_000);
  add("s0", "small", "2026-12-01T11:00:00Z", 5_000, 0);
  add("old", "small", "2026-11-01T11:00:00Z", 9_000_000, 0); // outside the period
  // Checkpoint deltas may span several requests: only the last-request counter shows context size.
  const snap = (id: string, lastInput?: number) =>
    point.run(id, "small", "2026-12-01T12:00:00Z", "gpt-x", "p", null, JSON.stringify({ input: 400_000, cached: 0, output: 0, reasoning: 0, total: 400_000 }),
      JSON.stringify({ provider: "codex", kind: "usage_snapshot", data: lastInput ? { lastUsage: { input: lastInput } } : {} }));
  snap("snap1");
  snap("snap2", 90_000);
  const event = store.db.prepare("INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?)");
  const ev = (id: string, s: string, kind: string, data = {}) =>
    event.run(id, s, null, kind, "2026-12-01T10:00:00Z", "src", null, "p", JSON.stringify({ kind, data }));
  ev("e1", "big", "turn_started");
  for (let i = 0; i < 3; i++) ev("t" + i, "big", "tool_started");
  ev("f1", "big", "tool_finished", { status: "error" });
  ev("f2", "big", "tool_finished", { status: "observed" });
  const r = wasteRanking(store.db, new URLSearchParams({ from: "2026-11-30" }));
  assert.equal(r.sessionCount, 2);
  assert.equal(r.total, 10 * 201_000 + 6_000 + 800_000);
  assert.deepEqual(r.sessions.map((s) => s.sessionId), ["big", "small"]);
  const big = r.sessions[0];
  assert.equal(big.title, "大任务");
  assert.equal(big.maxInput, 200_000);
  assert.equal(big.longContextResponses, 10);
  assert.equal(big.turns, 1);
  assert.equal(big.toolCalls, 3);
  assert.equal(big.toolErrors, 1);
  assert.deepEqual(big.hints.map((h) => h.code), ["long_context"]);
  const small = r.sessions[1];
  assert.equal(small.total, 806_000);
  assert.equal(small.responses, 2);
  assert.equal(small.maxInput, 90_000);
  assert.equal(small.longContextResponses, 0);
});

test("a checkpoint delta counts only its known long request as long context", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-waste-ckpt-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.db
    .prepare("INSERT INTO sessions(id,title,project,project_id,model,source_id,started_at,updated_at,state,evidence,usage) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run("ckpt", "检查点", "alpha", "p1", "gpt-x", "src", "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", "completed", "confirmed", "{}");
  const point = store.db.prepare("INSERT INTO usage_points VALUES(?,?,?,?,?,?,?,?)");
  // 5M tokens in five deltas; each delta's latest request (150k of it) was long.
  for (let i = 0; i < 5; i++)
    point.run("c" + i, "ckpt", `2026-12-01T10:0${i}:00Z`, "gpt-x", "p", null,
      JSON.stringify({ input: 990_000, cached: 0, output: 10_000, reasoning: 0, total: 1_000_000 }),
      JSON.stringify({ provider: "codex", kind: "usage_snapshot", data: { lastUsage: { input: 149_000 + 1_000 * 2, cached: 0, output: 1_000, reasoning: 0, total: 150_000 } } }));
  const s = wasteRanking(store.db, new URLSearchParams({ from: "2026-11-30" })).sessions[0];
  assert.equal(s.total, 5_000_000);
  assert.equal(s.longContextResponses, 5);
  assert.equal(s.longContextTokens, 750_000);
  assert.deepEqual(s.hints, [], "15% long context is below the hint line");
  const shown = sessionHints({ ...s, longContextTokens: 2_000_000 });
  assert.match(shown[0].detail, /至少占这条会话用量的 40%/);
  assert.equal(shown[0].severity, "medium");
});

test("transcript diagnosis reads the indexed Codex rollout inside its source", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-waste-src-"));
  const store = new Store(join(dir, "data"));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const home = join(dir, "codex");
  mkdirSync(join(home, "sessions"), { recursive: true });
  const file = join(home, "sessions", "rollout.jsonl");
  const lines: string[] = [];
  for (let i = 0; i < 4; i++) lines.push(codexCall("x" + i, "go test ./..."), codexOut("x" + i, "Exit code: 1\nOutput:\nFAIL pkg\n"));
  writeFileSync(file, lines.join("\n") + "\n");
  store.db.prepare("INSERT INTO cursors VALUES(?,?,?,?)").run(file, 1, "sig", JSON.stringify({ sessionId: "sess", sourceId: "codex1", cutoff: null }));
  const sources = [{ id: "codex1", path: home, label: "Codex", kind: "codex", environmentId: "e" }];
  const r = await diagnoseTranscript(store.db, sources, { id: "sess", sourceId: "codex1" }, 0, () => null);
  assert.equal(r.available, true);
  assert.equal(r.stats!.failedCalls, 4);
  assert.equal(r.hints[0].code, "repeated_failure");
  const missing = await diagnoseTranscript(store.db, sources, { id: "nope", sourceId: "codex1" }, 0, () => null);
  assert.equal(missing.available, false);
  const outside = await diagnoseTranscript(store.db, [{ ...sources[0], path: join(dir, "elsewhere") }], { id: "sess", sourceId: "codex1" }, 0, () => null);
  assert.equal(outside.available, false);
});
