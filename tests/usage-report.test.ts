import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { estimateCost, periodOf, validPrices } from "../core/usage-report.js";
import { Store, localDayBounds, localOffset } from "../core/store.js";

test("periods use UTC dates, weeks start on Monday", () => {
  assert.equal(periodOf("2026-11-28", "day"), "2026-11-28");
  assert.equal(periodOf("2026-11-28", "month"), "2026-11");
  assert.equal(periodOf("2026-11-28", "week"), "2026-11-23"); // Saturday
  assert.equal(periodOf("2026-11-23", "week"), "2026-11-23"); // Monday
  assert.equal(periodOf("2026-11-22", "week"), "2026-11-16"); // Sunday
});

test("cost prices uncached input, cached reads and output separately", () => {
  const u = { input: 1_000_000, cached: 600_000, output: 100_000, reasoning: 0, total: 1_100_000 };
  // 0.4M * $4 + 0.6M * $0.2 + 0.1M * $20
  assert.equal(estimateCost(u, { model: "m", input: 4, cachedInput: 0.2, output: 20 })!.toFixed(2), "3.72");
  // Without a cached price, cached reads cost the input price.
  assert.equal(estimateCost(u, { model: "m", input: 4, cachedInput: null, output: 20 })!.toFixed(2), "6.00");
  assert.equal(estimateCost(u, undefined), null);
});

test("price table validation rejects bad rows", () => {
  assert.throws(() => validPrices("x"));
  assert.throws(() => validPrices([{ model: "", input: 1, output: 1 }]));
  assert.throws(() => validPrices([{ model: "a", input: -1, output: 1 }]));
  assert.throws(() => validPrices([{ model: "a", input: 1, output: 1 }, { model: "a", input: 1, output: 1 }]));
  assert.deepEqual(validPrices([{ model: " a ", input: 1, output: 2 }]), [
    { model: "a", input: 1, cachedInput: null, output: 2 },
  ]);
});

test("store report groups reconciled points by period, platform, project and model", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-report-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const session = store.db.prepare(
    "INSERT INTO sessions(id,title,project,project_id,model,source_id,started_at,updated_at,state,evidence,usage) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  );
  session.run("claude-code:s1", "t", "alpha", "p1", "claude-opus-5-5", "src", "2026-11-23T00:00:00Z", "2026-11-28T00:00:00Z", "completed", "confirmed", "{}");
  session.run("s2", "t", "beta", "p2", "gpt-x", "src", "2026-11-23T00:00:00Z", "2026-11-28T00:00:00Z", "completed", "confirmed", "{}");
  const point = store.db.prepare("INSERT INTO usage_points VALUES(?,?,?,?,?,?,?,?)");
  const add = (id: string, s: string, at: string, model: string, provider: string, input: number, output: number) =>
    point.run(id, s, at, model, "p", null, JSON.stringify({ input, cached: 0, output, reasoning: 0, total: input + output }), JSON.stringify({ provider }));
  add("a", "claude-code:s1", "2026-11-24T10:00:00Z", "claude-opus-5-5", "claude-code", 1_000_000, 0);
  add("b", "claude-code:s1", "2026-11-26T10:00:00Z", "claude-opus-5-5", "claude-code", 1_000_000, 0);
  add("c", "s2", "2026-11-26T11:00:00Z", "gpt-x", "codex", 500, 500);
  const week = store.usageReport(new URLSearchParams({ period: "week" }));
  assert.equal(week.rows.length, 2);
  const claude = week.rows.find((r) => r.platform === "claude-code")!;
  assert.equal(claude.period, "2026-11-23");
  assert.equal(claude.project, "alpha");
  assert.equal(claude.total, 2_000_000);
  assert.equal(claude.cost, 8); // default price table, $4 / M input
  assert.equal(week.rows.find((r) => r.platform === "codex")!.cost, null);
  assert.equal(store.usageReport(new URLSearchParams({ period: "day" })).rows.length, 3);
  assert.equal(store.usageReport(new URLSearchParams({ period: "day", platform: "codex" })).rows.length, 1);
  store.setSetting("priceTable", validPrices([{ model: "gpt-x", input: 1000, output: 1000 }]));
  const priced = store.usageReport(new URLSearchParams({ period: "month" }));
  assert.equal(priced.rows.find((r) => r.platform === "codex")!.cost, 1);
  assert.equal(priced.rows.find((r) => r.platform === "claude-code")!.cost, null);
});

test("daily and period cache ratios use the same measured inputs across filters and older points", t => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-cache-report-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const session = store.db.prepare(
    "INSERT INTO sessions(id,title,project,project_id,model,source_id,started_at,updated_at,state,evidence,usage) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  );
  for (const provider of ["codex", "claude-code"]) {
    session.run(provider, "t", provider, provider, "m", "src", "2026-11-26", "2026-11-27", "completed", "confirmed", "{}");
  }
  const point = store.db.prepare("INSERT INTO usage_points VALUES(?,?,?,?,?,?,?,?)");
  let id = 0;
  const day1 = "2026-11-26", day2 = "2026-11-27";
  const add = (day: string, provider: string, input: number, cached: number, data: Record<string, unknown>, kind?: string) =>
    point.run(String(++id), provider, day + "T12:00:00Z", "m", provider, null,
      JSON.stringify({ input, cached, output: 0, reasoning: 0, total: input }), JSON.stringify({ provider, kind, data }));
  const direct = { usageBasis: "response_record" };
  add(day1, "codex", 100, 90, { cacheReadKnown: true });
  add(day1, "codex", 100, 0, { cacheReadKnown: true });
  add(day1, "codex", 300, 0, direct);
  add(day1, "codex", 100, 30, direct);
  add(day1, "codex", 50, 50, direct); // Old Codex could clamp invalid cache counters to input.
  add(day1, "codex", 50, 10, { ...direct, cacheReadKnown: false });
  add(day1, "codex", 40, 20, { usageBasis: "cumulative_checkpoint_delta" });
  add(day1, "codex", 20, 10, { usageBasis: "mixed_coverage_lower_bound" });
  add(day1, "codex", 30, 6, { usageBasis: "mixed_coverage_lower_bound" }, "usage_response");
  add(day1, "codex", 40, 7, { usageBasis: "mixed_coverage_lower_bound" }, "usage_snapshot");
  add(day1, "codex", 20, 10, { ...direct, usageUncertain: true });
  add(day2, "codex", 1000, 1000, { cacheReadKnown: true });
  add(day1, "claude-code", 50, 50, direct);
  const coverage = (row: { input: number; cached: number; cacheKnownInput: number; cacheKnownRead: number }) =>
    [row.input, row.cached, row.cacheKnownInput, row.cacheKnownRead];
  const params = new URLSearchParams({ platform: "codex", from: day1, to: day1 + "T23:59:59.999Z" });
  assert.deepEqual(store.usage(params).days.map(coverage), [[850, 233, 330, 126]]);
  assert.deepEqual(store.usageReport(params).rows.map(coverage), [[850, 233, 330, 126]]);
  params.delete("to");
  params.set("period", "week");
  assert.deepEqual(store.usageReport(params).rows.map(coverage), [[1850, 1233, 1330, 1126]]);
  params.set("platform", "claude-code");
  assert.deepEqual(store.usageReport(params).rows.map(coverage), [[50, 50, 50, 50]]);
  assert.deepEqual(store.usage().days.map(coverage), [[900, 283, 380, 176], [1000, 1000, 1000, 1000]]);
});

test("projects join by folder across tools and stay apart when only the name matches", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-report-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const session = store.db.prepare(
    "INSERT INTO sessions(id,title,project,project_id,model,source_id,started_at,updated_at,state,evidence,usage) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  );
  const point = store.db.prepare("INSERT INTO usage_points VALUES(?,?,?,?,?,?,?,?)");
  const add = (s: string, projectId: string, provider: string) => {
    session.run(s, "t", "app", projectId, "m", "src", "2026-11-28T00:00:00Z", "2026-11-28T00:00:00Z", "completed", "confirmed", "{}");
    point.run("p" + s, s, "2026-11-28T10:00:00Z", "m", projectId, null, JSON.stringify({ input: 10, cached: 0, output: 0, reasoning: 0, total: 10 }), JSON.stringify({ provider }));
  };
  add("codex1", "id-codex", "codex");
  add("claude-code:c1", "id-claude", "claude-code");
  add("codex2", "id-other", "codex");
  const folders = new Map([
    ["id-codex", join("/work", "a", "app")],
    ["id-claude", join("/work", "a", "app")],
    ["id-other", join("/work", "b", "app")],
  ]);
  const rows = store.usageReport(new URLSearchParams({ period: "day" }), folders).rows;
  const byKey = new Map<string, number>();
  for (const r of rows) byKey.set(r.projectKey, (byKey.get(r.projectKey) ?? 0) + r.total);
  assert.equal(byKey.size, 2);
  assert.deepEqual([...byKey.values()].sort(), [10, 20]);
  assert.deepEqual([...new Set(rows.map((r) => r.project))].sort(), ["app（a）", "app（b）"]);
  for (const [id, folder] of folders) folders.set(id, join(folder, "..", "services", "app"));
  const nested = store.usageReport(new URLSearchParams(), folders).rows;
  assert.deepEqual([...new Set(nested.map((r) => r.project))].sort(), [
    `app（${join("a", "services")}）`, `app（${join("b", "services")}）`,
  ]);
});

test("Haiku 5.5 is not priced by default", () => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-report-"));
  const store = new Store(dir);
  try {
    assert.ok(!store.usageReport().prices.some((p) => p.model === "claude-haiku-5-5"));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the saved Haiku default stays unpriced until explicitly confirmed; custom rates survive", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-haiku-review-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const model = "claude-haiku-5-5", at = "2026-11-29T10:00:00.000Z";
  const legacy = { model, input: 0.1, cachedInput: null, output: 0.5 };
  store.db.prepare("INSERT INTO sessions(id,title,project,project_id,model,source_id,started_at,updated_at,state,evidence,usage) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run("s", "test", "p", "p", model, "source", at, at, "completed", "confirmed", "{}");
  store.db.prepare("INSERT INTO usage_points VALUES(?,?,?,?,?,?,?,?)").run("p", "s", at, model, "p", null,
    JSON.stringify({ input: 200000, cached: 0, output: 0, reasoning: 0, total: 200000 }), JSON.stringify({ provider: "claude-code" }));
  const other = { model: "custom", input: 1, cachedInput: null, output: 2 };
  store.setSetting("priceTable", [legacy, other]);
  const pending = store.usageReport();
  assert.equal(pending.haikuPriceNeedsReview, true);
  assert.equal(pending.rows[0].cost, null);
  assert.deepEqual(pending.prices, [legacy, other]);
  assert.deepEqual(store.getSetting("priceTable", []), [legacy, other]);
  store.setSetting("priceTable", validPrices([{ ...legacy, confirmedLegacyRate: true }, other]));
  assert.equal(store.usageReport().rows[0].cost, 0.02);
  assert.equal(store.usageReport().haikuPriceNeedsReview, false);
  store.setSetting("priceTable", validPrices([{ ...legacy, input: 0.5 }, other]));
  assert.equal(store.usageReport().rows[0].cost, 0.1);
  assert.equal(store.usageReport().haikuPriceNeedsReview, false);
});

test("usage hours bucket by weekday and hour in the caller's time zone", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-hours-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.db.prepare(
    "INSERT INTO sessions(id,title,project,project_id,model,source_id,started_at,updated_at,state,evidence,usage) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  ).run("s1", "t", "alpha", "p1", "gpt-x", "src", "2026-11-23T00:00:00Z", "2026-11-28T00:00:00Z", "completed", "confirmed", "{}");
  const point = store.db.prepare("INSERT INTO usage_points VALUES(?,?,?,?,?,?,?,?)");
  const add = (id: string, at: string, total: number) =>
    point.run(id, "s1", at, "gpt-x", "p", null, JSON.stringify({ input: total, cached: 0, output: 0, reasoning: 0, total }), JSON.stringify({ provider: "codex" }));
  add("a", "2026-11-24T10:00:00Z", 5); // Tuesday
  add("b", "2026-11-26T20:30:00Z", 7); // Thursday UTC, Friday 04:30 at UTC+8
  const utc = store.usage().hours;
  assert.equal(utc.length, 7);
  assert.equal(utc[1][10], 5);
  assert.equal(utc[3][20], 7);
  const east8 = store.usage(new URLSearchParams({ tz: "480" })).hours;
  assert.equal(east8[1][18], 5);
  assert.equal(east8[4][4], 7);
  assert.equal(east8.flat().reduce((n, v) => n + v, 0), 12);
  const shanghai = store.usage(new URLSearchParams({ tz: "Asia/Shanghai" })).hours;
  assert.deepEqual(shanghai, east8);
});

test("named time zones use the offset in force at each event, across DST", () => {
  const ny = localOffset("America/New_York");
  assert.equal(ny(Date.parse("2026-10-05T04:30:00Z")), -240); // EDT: Monday 00:30
  assert.equal(ny(Date.parse("2026-12-05T04:30:00Z")), -300); // EST
  assert.equal(localOffset("Asia/Kolkata")(Date.parse("2026-12-05T00:00:00Z")), 330);
  assert.equal(localOffset("480")(0), 480);
  assert.equal(localOffset("Not/AZone")(0), 0);
  assert.equal(localOffset(null)(0), 0);
});

test("days, report periods and today follow the caller's time zone", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-local-days-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  store.db.prepare(
    "INSERT INTO sessions(id,title,project,project_id,model,source_id,started_at,updated_at,state,evidence,usage) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  ).run("s1", "t", "alpha", "p1", "gpt-x", "src", "2026-11-30T00:00:00Z", "2026-12-01T00:00:00Z", "completed", "confirmed", "{}");
  const point = store.db.prepare("INSERT INTO usage_points VALUES(?,?,?,?,?,?,?,?)");
  const add = (id: string, at: string, total: number) =>
    point.run(id, "s1", at, "gpt-x", "p", null, JSON.stringify({ input: total, cached: 0, output: 0, reasoning: 0, total }), JSON.stringify({ provider: "codex" }));
  add("late", "2026-11-30T17:00:00Z", 3); // 01:00 on Dec 1 in Shanghai
  add("noon", "2026-12-01T04:00:00Z", 4); // 12:00 on Dec 1 in Shanghai
  const dates = (tz?: string) => store.usage(new URLSearchParams(tz ? { tz } : {})).days.map((d) => [d.date, d.total]);
  assert.deepEqual(dates(), [["2026-11-30", 3], ["2026-12-01", 4]]);
  assert.deepEqual(dates("Asia/Shanghai"), [["2026-12-01", 7]]);
  const month = store.usageReport(new URLSearchParams({ period: "month", tz: "Asia/Shanghai" })).rows;
  assert.deepEqual(month.map((r) => [r.period, r.total]), [["2026-12", 7]]);
  assert.deepEqual(store.usageReport(new URLSearchParams({ period: "month" })).rows.map((r) => r.period).sort(), ["2026-11", "2026-12"]);
  const bounds = localDayBounds("Asia/Shanghai", Date.parse("2026-12-01T10:00:00Z"));
  assert.deepEqual(bounds, { day: "2026-12-01", from: "2026-11-30T16:00:00.000Z", to: "2026-12-01T15:59:59.999Z" });
  // Santiago skips 00:00–01:00 on 2026-09-06; the day before ends when the clock jumps.
  assert.deepEqual(localDayBounds("America/Santiago", Date.parse("2026-09-05T16:00:00Z")),
    { day: "2026-09-05", from: "2026-09-05T04:00:00.000Z", to: "2026-09-06T03:59:59.999Z" });
  assert.deepEqual(localDayBounds("America/Santiago", Date.parse("2026-09-06T12:00:00Z")),
    { day: "2026-09-06", from: "2026-09-06T04:00:00.000Z", to: "2026-09-07T02:59:59.999Z" });
  const today = store.overview("Asia/Shanghai", Date.parse("2026-12-01T10:00:00Z"));
  assert.equal(today.todayUsage.total, 7);
  assert.equal(store.overview("0", Date.parse("2026-12-01T10:00:00Z")).todayUsage.total, 4);
  // Santiago's local 23:30 occurs twice on April 4. The next midnight belongs to April 5.
  const tz = "America/Santiago";
  add("first-2330", "2026-04-05T02:30:00.000Z", 3);
  add("second-2330", "2026-04-05T03:30:00.000Z", 7);
  add("next-midnight", "2026-04-05T04:00:00.000Z", 20);
  const range = new URLSearchParams({ tz, from: "2026-04-04T03:00:00.000Z", to: "2026-04-05T03:59:59.999Z" });
  assert.equal(store.overview(tz, Date.parse("2026-04-05T03:45:00Z")).todayUsage.total, 10);
  assert.equal(store.usage(range).days[0].total, 10);
  assert.equal(store.usageReport(range).rows[0].total, 10);
});
