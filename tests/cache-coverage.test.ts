import assert from "node:assert/strict";
import test from "node:test";
import type { ParserContext } from "../core/model.js";
import { reconcileUsage } from "../core/usage.js";
import { parseLine } from "../collector/codex.js";
import { parseClaudeLine } from "../collector/claude.js";

const at = "2026-11-28T00:00:00Z";
function context(): ParserContext {
  return { deviceId: "d", environmentId: "env", sourceId: "source", sessionId: "session", model: "model",
    accountId: null, projectId: "project", turnId: null, cutoff: null, forked: false, hasResponseUsage: false };
}
function codex(sequence: number, input: number, cached?: unknown, snapshot = false) {
  const usage = { input_tokens: input, cached_input_tokens: cached, output_tokens: 2 };
  const raw = snapshot
    ? { type: "event_msg", payload: { type: "token_count", info: { total_token_usage: usage } } }
    : { type: "token_usage_record", payload: { response_id: String(sequence), usage } };
  return parseLine(JSON.stringify(raw), context(), sequence, at)!;
}
function claude(sequence: number, counts: Record<string, unknown>, final = true) {
  const raw = { sessionId: "session", timestamp: at, type: "assistant", uuid: String(sequence), message: {
    id: "one-response", model: "claude", stop_reason: final ? "end_turn" : null,
    usage: { input_tokens: 50, output_tokens: 3, cache_creation_input_tokens: 15, ...counts },
  } };
  return parseClaudeLine(JSON.stringify(raw), context(), { session: "session", agent: null }, sequence, at)
    .find(event => event.kind === "usage_response")!;
}

test("cache coverage distinguishes reported zero, missing, invalid and legacy direct responses", () => {
  const inputs = [0, undefined, null, -1, 101, 100].map((value, i) => codex(i, 100, value));
  assert.deepEqual(inputs.map(e => e.data.cacheReadReported), [true, false, false, false, false, true]);
  const previous = [0, 10, 100].map((n, i) => {
    const e = codex(i + 10, 100, n);
    delete e.data.cacheReadReported;
    return e;
  });
  const points = reconcileUsage([...inputs, ...previous]).points;
  assert.deepEqual(points.map(p => p.event.data.cacheReadKnown), [true, false, false, false, false, true, false, true, false]);
  assert.equal(points.reduce((n, p) => n + p.usage.input, 0), 900);
});

test("Claude caches retain the reported revision, includes writes in the denominator and counts explicit zero", () => {
  const known = claude(1, { cache_read_input_tokens: 35 }, false);
  const missing = claude(2, {});
  const zero = claude(3, { cache_read_input_tokens: 0 });
  assert.deepEqual([known, missing, zero].map(e => e.data.cacheReadReported), [true, false, true]);
  const point = (events: typeof known[]) => reconcileUsage(events).points[0];
  assert.deepEqual([point([known]).usage.input, point([known]).usage.cached], [100, 35]);
  assert.equal(point([known, missing]).event.data.cacheReadKnown, false);
  assert.equal(point([known, missing, zero]).event.data.cacheReadKnown, true);
  assert.equal(point([known, missing, zero]).usage.cached, 0);
});

test("checkpoint cache coverage requires two reported endpoints and a delta within input", () => {
  const counts = [
    [100, 10], [200, undefined], [300, 80], [400, 80], [410, 120], [420, 100], [430, 104],
  ] as const;
  const events = counts.map(([input, cached], i) => codex(i + 1, input, cached, true));
  const { points } = reconcileUsage(events);
  assert.deepEqual(points.map(p => p.event.data.cacheReadKnown), [true, false, false, true, false, false, true]);
  assert.deepEqual(points.map(p => p.usage.input), [100, 100, 100, 100, 10, 10, 10]);
  const old = codex(10, 500, 120, true);
  delete old.data.cacheReadReported;
  assert.deepEqual(reconcileUsage([...events, old, codex(11, 600, 140, true)]).points.slice(-2)
    .map(p => p.event.data.cacheReadKnown), [false, false]);
});

test("fork and reset use the correct cache baseline", () => {
  const inherited = codex(1, 100, undefined, true);
  inherited.data.inherited = true;
  const next = codex(2, 120, 30, true);
  const after = codex(3, 200, 40, true);
  const reset = codex(4, 10, 10, true);
  reset.data.counterReset = true;
  const { points } = reconcileUsage([inherited, next, after, reset]);
  assert.deepEqual(points.map(p => p.event.data.cacheReadKnown), [false, true, true]);
});

test("mixed coverage retains a measured direct reply but never infers a percentage from its allocated residual", () => {
  const response = codex(1, 50, 10);
  const snapshot = codex(2, 120, 40, true);
  const mixed = () => reconcileUsage([response, snapshot]).points;
  assert.deepEqual(mixed().map(p => [p.usage.input, p.event.data.cacheReadKnown]), [[50, true], [70, false]]);
  delete response.data.cacheReadReported;
  delete snapshot.data.cacheReadReported;
  assert.deepEqual(mixed().map(p => [p.event.kind, p.usage.cached, p.event.data.cacheReadKnown]),
    [["usage_response", 10, true], ["usage_snapshot", 30, false]]);
  response.data.cacheReadReported = false;
  assert.equal(reconcileUsage([response]).points[0].event.data.cacheReadKnown, false);
});
