import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quotaForecast } from "../core/quota-forecast.js";
import { Store } from "../core/store.js";

const now = Date.parse("2026-11-28T12:00:00.000Z");
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
const resetsAt = new Date(now + 3 * 3600_000).toISOString();
const obs = (minutesAgo: number, remainingPercent: number | null, reset = resetsAt) => ({
  remainingPercent,
  resetsAt: reset,
  observedAt: at(minutesAgo),
});

test("projects the recent burn rate to an exhaustion time before reset", () => {
  // 5 hour window: 30 minute basis, 10% used in 30 minutes = 20%/h, 40% left = 2h.
  const f = quotaForecast([obs(30, 50), obs(15, 45), obs(0, 40)], "300", now);
  assert.equal(f.status, "exhausts");
  assert.ok(f.status !== "unknown");
  assert.equal(Math.round(f.perHour), 20);
  assert.equal(f.basisMinutes, 30);
  assert.equal(f.exhaustsAt, new Date(now + 2 * 3600_000).toISOString());
});

test("reports enough when the projection passes the reset time or nothing was used", () => {
  const slow = quotaForecast([obs(30, 42), obs(0, 40)], "300", now);
  assert.equal(slow.status, "enough");
  const idle = quotaForecast([obs(25, 40), obs(0, 40)], "300", now);
  assert.deepEqual(idle, { status: "enough", perHour: 0, basisMinutes: 25, exhaustsAt: null });
});

test("returns unknown instead of a rate without enough evidence", () => {
  assert.equal(quotaForecast([], "300", now).status, "unknown");
  assert.equal(quotaForecast([obs(0, 40)], "300", now).status, "unknown");
  assert.equal(quotaForecast([obs(5, 50), obs(0, 40)], "300", now).status, "unknown");
  assert.equal(quotaForecast([obs(30, 50), obs(0, 40, null as any)], "300", now).status, "unknown");
  assert.equal(quotaForecast([obs(60, 50), obs(20, 40)], "300", now).status, "unknown");
  assert.equal(quotaForecast([obs(30, 50), obs(0, null)], "300", now).status, "unknown");
});

test("ignores observations from before a reset or before the remaining value rose", () => {
  const other = new Date(now - 3600_000).toISOString();
  // The previous period would give a huge rate; only the 2 current points count.
  const f = quotaForecast([obs(50, 90, other), obs(45, 10, other), obs(30, 41), obs(0, 40)], "300", now);
  assert.equal(f.status, "enough");
  assert.equal(f.status !== "unknown" && f.basisMinutes, 30);
  const rose = quotaForecast([obs(40, 5), obs(20, 60), obs(0, 59)], "300", now);
  assert.equal(rose.status !== "unknown" && rose.basisMinutes, 20);
});

test("store attaches a forecast to each latest quota from its own group history", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-forecast-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const real = Date.now();
  const add = (id: string, source: string, minutesAgo: number, left: number) =>
    store.addQuota({
      id,
      accountId: "unknown:source:" + source,
      pool: "codex",
      window: "300",
      remainingPercent: left,
      resetsAt: new Date(real + 3 * 3600_000).toISOString(),
      observedAt: new Date(real - minutesAgo * 60_000).toISOString(),
      freshness: "fresh",
      sourceId: source,
    });
  add("a1", "a", 30, 50);
  add("a2", "a", 0, 40);
  // Another source's history must not be mixed in.
  add("b1", "b", 30, 100);
  add("b2", "b", 0, 99);
  const byId = new Map(store.quotas().map((q: any) => [q.sourceId, q.forecast]));
  assert.equal(byId.get("a").status, "exhausts");
  assert.equal(byId.get("b").status, "enough");
});

test("after a gap in observations, one older anchor in the same period is used", () => {
  // Weekly window: 30% used over the 8.5 hours the program was closed.
  const reset = new Date(now + 45 * 3600_000).toISOString();
  const f = quotaForecast([obs(30 * 60, 80, reset), obs(510, 73, reset), obs(2, 43, reset), obs(0, 43, reset)], "10080", now);
  assert.equal(f.status, "exhausts");
  assert.equal(f.status !== "unknown" && f.basisMinutes, 510);
  // Older than the lookback bound: not used.
  assert.equal(quotaForecast([obs(25 * 60, 73, reset), obs(0, 43, reset)], "10080", now).status, "unknown");
});

test("a one-point step back from interleaved logs does not cut the basis", () => {
  const f = quotaForecast([obs(150, 56), obs(140, 54), obs(139, 55), obs(138, 54), obs(0, 44)], "10080", now);
  assert.equal(f.status !== "unknown" && f.basisMinutes, 150);
});
