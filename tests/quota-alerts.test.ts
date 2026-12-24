import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  budgetAlerts,
  emptyResetState,
  quotaAlerts,
  resetAlerts,
  validAlertSettings,
  wasteAlerts,
  type FiredAlert,
  type QuotaAlertInput,
} from "../core/quota-alerts.js";
import { Store } from "../core/store.js";

const now = Date.parse("2026-12-05T06:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const quota = (remainingPercent: number, extra: Partial<QuotaAlertInput> = {}): QuotaAlertInput => ({
  accountId: "codex:a",
  pool: "codex",
  window: "300",
  remainingPercent,
  resetsAt: iso(now + 3 * 3600_000),
  observedAt: iso(now - 30_000),
  ...extra,
});
const rules = { quota: true, forecast: true, threshold: 15 };

test("low quota alerts once per reset period, then exhausted once", () => {
  let fired: FiredAlert[] = [];
  let r = quotaAlerts([quota(40)], rules, fired, now);
  assert.equal(r.alerts.length, 0);
  r = quotaAlerts([quota(12)], rules, r.fired, now);
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0].title, /Codex 额度剩余 12%/);
  assert.match(r.alerts[0].body, /5 小时窗口/);
  fired = r.fired;
  r = quotaAlerts([quota(10)], rules, fired, now);
  assert.equal(r.alerts.length, 0, "same level, same period");
  r = quotaAlerts([quota(0)], rules, r.fired, now);
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0].title, /已用完/);
  r = quotaAlerts([quota(0)], rules, r.fired, now);
  assert.equal(r.alerts.length, 0);
  // After reset a new period alerts again.
  const later = now + 4 * 3600_000;
  r = quotaAlerts(
    [quota(10, { resetsAt: iso(later + 5 * 3600_000), observedAt: iso(later) })],
    rules,
    r.fired,
    later,
  );
  assert.equal(r.alerts.length, 1);
});

test("probe and session-log observations of the same window alert once", () => {
  const r = quotaAlerts(
    [
      quota(10),
      quota(11, { accountId: "unknown:source:x", resetsAt: iso(now + 3 * 3600_000 + 20_000) }),
    ],
    rules,
    [],
    now,
  );
  assert.equal(r.alerts.length, 1);
});

test("different confirmed accounts alert separately", () => {
  const r = quotaAlerts([quota(10), quota(10, { accountId: "codex:b" })], rules, [], now);
  assert.equal(r.alerts.length, 2);
  assert.notEqual(r.alerts[0].id, r.alerts[1].id);
  const claude = (accountId: string) => quota(10, { pool: "claude-code", accountId, resetsAt: null });
  assert.equal(quotaAlerts([claude("claude:x"), claude("claude:y")], rules, [], now).alerts.length, 2);
});

test("an unconfirmed alert does not silence several confirmed accounts", () => {
  // The session log alerted first; then the probe confirmed two accounts.
  let r = quotaAlerts([quota(12, { accountId: "unknown:source:x" })], rules, [], now);
  assert.equal(r.alerts.length, 1);
  r = quotaAlerts([quota(10), quota(10, { accountId: "codex:b" })], rules, r.fired, now + 60_000);
  assert.equal(r.alerts.length, 2);
  // With only one confirmed account it is the same alert and stays silent.
  r = quotaAlerts([quota(12, { accountId: "unknown:source:x" })], rules, [], now);
  r = quotaAlerts([quota(10)], rules, r.fired, now + 60_000);
  assert.equal(r.alerts.length, 0);
});

test("a fraction of a percent is low, not exhausted; exhausted fires at 0%", () => {
  let r = quotaAlerts([quota(0.4)], rules, [], now);
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0].title, /剩余 不到 1%/);
  assert.doesNotMatch(r.alerts[0].title, /已用完/);
  r = quotaAlerts([quota(0)], rules, r.fired, now + 60_000);
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0].title, /已用完/);
});

test("forecast alerts only above the line and only once", () => {
  const forecast = { status: "exhausts" as const, perHour: 30, basisMinutes: 60, exhaustsAt: iso(now + 3600_000) };
  let r = quotaAlerts([quota(40, { forecast })], rules, [], now);
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0].title, /可能提前用完/);
  assert.match(r.alerts[0].body, /估算/);
  r = quotaAlerts([quota(35, { forecast })], rules, r.fired, now);
  assert.equal(r.alerts.length, 0);
  // Low still follows a forecast alert.
  r = quotaAlerts([quota(14, { forecast })], rules, r.fired, now);
  assert.equal(r.alerts.length, 1);
  assert.equal(quotaAlerts([quota(40, { forecast })], { ...rules, forecast: false }, [], now).alerts.length, 0);
});

test("stale, reset, unknown and disabled quotas do not alert", () => {
  assert.equal(quotaAlerts([quota(5, { observedAt: iso(now - 31 * 60_000) })], rules, [], now).alerts.length, 0);
  assert.equal(quotaAlerts([quota(5, { resetsAt: iso(now - 1000) })], rules, [], now).alerts.length, 0);
  assert.equal(quotaAlerts([quota(5, { remainingPercent: null })], rules, [], now).alerts.length, 0);
  assert.equal(quotaAlerts([quota(5)], { ...rules, quota: false }, [], now).alerts.length, 0);
});

test("Claude quotas without reset times re-arm after a clear rise", () => {
  const claude = (left: number) =>
    quota(left, { pool: "claude-code", accountId: "claude:x", resetsAt: null, window: "10080" });
  let r = quotaAlerts([claude(10)], rules, [], now);
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0].title, /^Claude 额度剩余 10%/);
  assert.match(r.alerts[0].body, /7 天窗口/);
  r = quotaAlerts([claude(9)], rules, r.fired, now);
  assert.equal(r.alerts.length, 0);
  r = quotaAlerts([claude(95)], rules, r.fired, now);
  assert.equal(r.alerts.length, 0);
  r = quotaAlerts([claude(12)], rules, r.fired, now + 60_000);
  assert.equal(r.alerts.length, 1);
});

test("budget alerts at 80% and 100% once per day and month", () => {
  const settings = { dailyBudgetUsd: 10, monthlyBudgetUsd: 100 };
  const spent = (dayUsd: number, monthUsd: number, day = "2026-12-05") => ({ day, dayUsd, month: day.slice(0, 7), monthUsd });
  let r = budgetAlerts(spent(5, 50), settings, []);
  assert.equal(r.alerts.length, 0);
  r = budgetAlerts(spent(8.5, 50), settings, r.fired);
  assert.deepEqual(r.alerts.map((a) => a.title), ["今日估算费用已到预算 80%"]);
  r = budgetAlerts(spent(9, 50), settings, r.fired);
  assert.equal(r.alerts.length, 0);
  r = budgetAlerts(spent(12, 101), settings, r.fired);
  assert.deepEqual(r.alerts.map((a) => a.title), ["今日估算费用已超预算", "本月估算费用已超预算"]);
  r = budgetAlerts(spent(9, 101, "2026-12-06"), settings, r.fired);
  assert.deepEqual(r.alerts.map((a) => a.title), ["今日估算费用已到预算 80%"]);
  assert.equal(budgetAlerts(spent(99, 999), { dailyBudgetUsd: null, monthlyBudgetUsd: null }, []).alerts.length, 0);
});

test("alert settings validate and keep unspecified fields", () => {
  const old = validAlertSettings({});
  assert.deepEqual(old, { quota: true, forecast: true, reset: "used", wastePercent: 30, dailyBudgetUsd: null, monthlyBudgetUsd: null });
  assert.equal(validAlertSettings({ wastePercent: null }).wastePercent, null);
  assert.equal(validAlertSettings({}, { ...old, wastePercent: null }).wastePercent, null);
  assert.throws(() => validAlertSettings({ wastePercent: 100 }));
  assert.equal(validAlertSettings({ reset: "low" }).reset, "low");
  assert.equal(validAlertSettings({}, { quota: true, forecast: true, dailyBudgetUsd: null, monthlyBudgetUsd: null } as any).reset, "used");
  assert.throws(() => validAlertSettings({ reset: "sometimes" }));
  assert.deepEqual(validAlertSettings({ dailyBudgetUsd: "12.345" }, { ...old, quota: false }), {
    ...old,
    quota: false,
    dailyBudgetUsd: 12.35,
  });
  assert.equal(validAlertSettings({ monthlyBudgetUsd: 0 }).monthlyBudgetUsd, null);
  assert.throws(() => validAlertSettings({ quota: "yes" }));
  assert.throws(() => validAlertSettings({ dailyBudgetUsd: -1 }));
});

test("store turns any stored quota into one system notification", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-alerts-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  // Outside quiet hours whatever the test machine's clock says.
  store.setSetting("preferences", { notifications: { enabled: false, quietStart: 0, quietEnd: 0, quotaThreshold: 15 } });
  const at = Date.now();
  store.addQuota({
    id: "q1",
    accountId: "codex:a",
    pool: "codex",
    window: "300",
    remainingPercent: 8,
    resetsAt: iso(at + 3600_000),
    observedAt: iso(at - 1000),
    freshness: "fresh",
    sourceId: "probe",
  });
  assert.equal(store.checkAlerts(at).length, 1);
  assert.equal(store.checkAlerts(at + 60_000).length, 0);
  const rows = store.db.prepare("SELECT json FROM notifications WHERE acked=0").all() as any[];
  assert.equal(rows.length, 1);
  assert.match(JSON.parse(rows[0].json).title, /Codex 额度剩余 8%/);
  // Quiet hours hold the alert back without marking it announced.
  const hour = new Date(at).getHours();
  store.setSetting("alerts", { quota: true, forecast: true, dailyBudgetUsd: null, monthlyBudgetUsd: null });
  store.setSetting("quotaAlertsFired", []);
  store.setSetting("preferences", { notifications: { quietStart: hour, quietEnd: (hour + 1) % 24, quotaThreshold: 15 } });
  assert.equal(store.checkAlerts(at).length, 0);
  assert.deepEqual(store.getSetting("quotaAlertsFired", []), []);
  // Budgets run against the usage report; no usage means no alert.
  store.setSetting("preferences", { notifications: { quietStart: 0, quietEnd: 0, quotaThreshold: 15 } });
  store.setSetting("alerts", { quota: false, forecast: false, reset: "off", dailyBudgetUsd: 1, monthlyBudgetUsd: 5 });
  assert.equal(store.checkAlerts(at).length, 0);
});

test("scheduled Codex reset alerts once when its time passes, without new data", () => {
  const resetAt = now + 3600_000;
  const q = quota(30, { resetsAt: iso(resetAt), sourceId: "probe" } as any);
  const used = { reset: "used" as const, threshold: 15 };
  let r = resetAlerts([q], used, emptyResetState, now);
  assert.equal(r.alerts.length, 0);
  r = resetAlerts([q], used, r.state, resetAt - 1000);
  assert.equal(r.alerts.length, 0);
  r = resetAlerts([q], used, r.state, resetAt + 30_000);
  assert.equal(r.alerts.length, 1);
  assert.equal(r.alerts[0].title, "Codex 额度已重置");
  assert.match(r.alerts[0].body, /5 小时窗口已重置，可以继续使用。重置前剩余 30%/);
  r = resetAlerts([q], used, r.state, resetAt + 90_000);
  assert.equal(r.alerts.length, 0);
});

test("reset is announced even when a new period was read first", () => {
  const resetAt = now + 60_000;
  const used = { reset: "used" as const, threshold: 15 };
  let r = resetAlerts([quota(5, { resetsAt: iso(resetAt) })], used, emptyResetState, now);
  r = resetAlerts(
    [quota(99, { resetsAt: iso(resetAt + 5 * 3600_000), observedAt: iso(resetAt + 10_000) })],
    used,
    r.state,
    resetAt + 20_000,
  );
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0].body, /剩余 5%/);
  // The new period ends later and is announced again on its own.
  r = resetAlerts([], used, r.state, resetAt + 5 * 3600_000 + 1000);
  assert.equal(r.alerts.length, 1);
});

test("reset modes, weekly windows, duplicates across sources and stale resets", () => {
  const resetAt = now + 60_000;
  const after = resetAt + 1000;
  const run = (qs: QuotaAlertInput[], mode: "off" | "low" | "used", ...times: number[]) => {
    let r = resetAlerts(qs, { reset: mode, threshold: 15 }, emptyResetState, now);
    const alerts = [];
    for (const t of times.length ? times : [after]) {
      r = resetAlerts([], { reset: mode, threshold: 15 }, r.state, t);
      alerts.push(...r.alerts);
    }
    return alerts;
  };
  assert.equal(run([quota(100, { resetsAt: iso(resetAt) })], "used").length, 0);
  assert.equal(run([quota(40, { resetsAt: iso(resetAt) })], "low").length, 0);
  assert.equal(run([quota(10, { resetsAt: iso(resetAt) })], "low").length, 1);
  assert.equal(run([quota(10, { resetsAt: iso(resetAt) })], "off").length, 0);
  const weekly = run([quota(60, { window: "10080", resetsAt: iso(resetAt) })], "used");
  assert.match(weekly[0].body, /7 天窗口已重置，可以继续使用。重置前剩余 60%/);
  // The probe (confirmed account) and a session log report the same reset.
  const both = run(
    [
      quota(20, { resetsAt: iso(resetAt), accountId: "unknown:log", sourceId: "log" } as any),
      quota(20, { resetsAt: iso(resetAt + 30_000), sourceId: "probe" } as any),
    ],
    "used",
    after,
    resetAt + 31_000,
    resetAt + 90_000,
  );
  assert.equal(both.length, 1);
  assert.match(both[0].id, /codex:a/);
  // Two accounts each get their own.
  assert.equal(run([quota(20, { resetsAt: iso(resetAt) }), quota(20, { resetsAt: iso(resetAt), accountId: "codex:b" })], "used").length, 2);
  // A reset long past (platform was closed) is not news.
  const old = resetAlerts([quota(20, { resetsAt: iso(now - 13 * 3600_000), observedAt: iso(now - 14 * 3600_000) })], { reset: "used", threshold: 15 }, emptyResetState, now);
  assert.equal(old.alerts.length, 0);
  // Late but within 12 hours (after quiet hours) says when it happened.
  const late = resetAlerts([], { reset: "used", threshold: 15 }, resetAlerts([quota(20, { resetsAt: iso(resetAt) })], { reset: "used", threshold: 15 }, emptyResetState, now).state, resetAt + 3 * 3600_000);
  assert.match(late.alerts[0].body, /已在 .*\d\d:\d\d 重置/);
});

test("Claude quotas without reset times alert when a reading shows the window refilled", () => {
  const claude = (left: number, at: number) =>
    quota(left, { pool: "claude-code", accountId: "claude:x", resetsAt: null, window: "300", observedAt: iso(at) });
  const used = { reset: "used" as const, threshold: 15 };
  let r = resetAlerts([claude(30, now)], used, emptyResetState, now);
  r = resetAlerts([claude(25, now + 60_000)], used, r.state, now + 60_000);
  assert.equal(r.alerts.length, 0);
  r = resetAlerts([claude(100, now + 6 * 3600_000)], used, r.state, now + 6 * 3600_000);
  assert.equal(r.alerts.length, 1);
  assert.equal(r.alerts[0].title, "Claude 额度已恢复");
  assert.match(r.alerts[0].body, /已恢复到 100%.*可能晚于实际重置/);
  r = resetAlerts([claude(100, now + 7 * 3600_000)], used, r.state, now + 7 * 3600_000);
  assert.equal(r.alerts.length, 0);
});

test("store announces a scheduled reset from the alert timer", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-reset-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.setSetting("preferences", { notifications: { quietStart: 0, quietEnd: 0, quotaThreshold: 15 } });
  store.setSetting("alerts", { quota: false, forecast: false, dailyBudgetUsd: null, monthlyBudgetUsd: null });
  const at = Date.now();
  store.addQuota({
    id: "q-reset",
    accountId: "codex:a",
    pool: "codex",
    window: "10080",
    remainingPercent: 35,
    resetsAt: iso(at + 600_000),
    observedAt: iso(at - 1000),
    freshness: "fresh",
    sourceId: "probe",
  });
  assert.equal(store.checkAlerts(at).length, 0);
  const alerts = store.checkAlerts(at + 601_000);
  assert.deepEqual(alerts.map((a) => a.title), ["Codex 额度已重置"]);
  assert.equal(store.checkAlerts(at + 661_000).length, 0);
});

test("resets pass silently while off and are not replayed when turned on", () => {
  const resetAt = now + 60_000;
  let r = resetAlerts([quota(10, { resetsAt: iso(resetAt) })], { reset: "off", threshold: 15 }, emptyResetState, now);
  r = resetAlerts([], { reset: "off", threshold: 15 }, r.state, resetAt + 1000);
  assert.equal(r.alerts.length, 0);
  r = resetAlerts([], { reset: "used", threshold: 15 }, r.state, resetAt + 60_000);
  assert.equal(r.alerts.length, 0);
});

test("an unconfirmed reset does not silence several known accounts", () => {
  const resetAt = now + 60_000;
  const used = { reset: "used" as const, threshold: 15 };
  let r = resetAlerts([quota(20, { resetsAt: iso(resetAt), accountId: "unknown:log", sourceId: "log" } as any)], used, emptyResetState, now);
  r = resetAlerts([], used, r.state, resetAt + 1000);
  assert.equal(r.alerts.length, 1);
  // Readings from before the reset for two known accounts arrive afterwards.
  r = resetAlerts(
    [quota(20, { resetsAt: iso(resetAt) }), quota(30, { resetsAt: iso(resetAt), accountId: "codex:b" })],
    used,
    r.state,
    resetAt + 60_000,
  );
  assert.equal(r.alerts.length, 2);
  // With only one known account, the unconfirmed one already stood in for it.
  r = resetAlerts([quota(20, { resetsAt: iso(resetAt), accountId: "unknown:log", sourceId: "log" } as any)], used, emptyResetState, now);
  r = resetAlerts([], used, r.state, resetAt + 1000);
  r = resetAlerts([quota(20, { resetsAt: iso(resetAt) })], used, r.state, resetAt + 60_000);
  assert.equal(r.alerts.length, 0);
});

const weekly = (remaining: number, extra: Partial<QuotaAlertInput> = {}) =>
  quota(remaining, { window: "10080", resetsAt: iso(now + 23 * 3600_000), ...extra });
const wasteRules = { wastePercent: 30, threshold: 15 };
const waste = (qs: QuotaAlertInput[], rules = wasteRules) => wasteAlerts(qs, rules, [], now).alerts;

test("unused weekly quota alerts once in the last day before its reset", () => {
  const q = weekly(62);
  let r = wasteAlerts([q], wasteRules, [], now - 2 * 3600_000);
  assert.equal(r.alerts.length, 0);
  r = wasteAlerts([q], wasteRules, r.fired, now);
  assert.equal(r.alerts.length, 1);
  assert.equal(r.alerts[0].title, "Codex 周额度还剩 62% 没用");
  assert.match(r.alerts[0].body, /7 天窗口将重置：.*（约 23 小时后）/);
  assert.doesNotMatch(r.alerts[0].body, /读数/);
  // The same reset reported a few seconds apart is still the same period.
  r = wasteAlerts([weekly(60, { resetsAt: iso(now + 23 * 3600_000 + 5000) })], wasteRules, r.fired, now + 60_000);
  assert.equal(r.alerts.length, 0);
  const later = now + 7 * 86400_000;
  r = wasteAlerts([weekly(50, { resetsAt: iso(later + 23 * 3600_000), observedAt: iso(later) })], wasteRules, r.fired, later);
  assert.equal(r.alerts.length, 1);
});

test("waste alert skips quotas that are short, low, undated, ending or on course to run out", () => {
  assert.equal(waste([weekly(30)]).length, 1);
  assert.equal(waste([weekly(29.9)]).length, 0);
  assert.equal(waste([weekly(40)], { wastePercent: 30, threshold: 50 }).length, 0);
  assert.equal(waste([quota(90)]).length, 0);
  assert.equal(waste([weekly(90, { resetsAt: null, provider: "claude-code", pool: "claude-code" })]).length, 0);
  assert.equal(waste([weekly(90, { resetsAt: iso(now + 20 * 60_000) })]).length, 0);
  assert.equal(waste([weekly(90, { resetsAt: iso(now - 1000) })]).length, 0);
  assert.equal(waste([weekly(90, { forecast: { status: "exhausts" } as any })]).length, 0);
  assert.equal(wasteAlerts([weekly(90)], { wastePercent: null, threshold: 15 }, [], now).alerts.length, 0);
});

test("waste alert uses an old reading, says so, and prefers the known account", () => {
  const log = (remaining: number, extra = {}) =>
    weekly(remaining, { accountId: "unknown:log", observedAt: iso(now - 20 * 3600_000), ...extra });
  assert.match(waste([log(80)])[0].body, /剩余量为 .* 的读数/);
  // One alert for the account, and a lower log reading of the period counts.
  assert.deepEqual(waste([log(80), weekly(50)]).map((a) => a.title), ["Codex 周额度还剩 50% 没用"]);
  assert.equal(waste([log(20), weekly(50)]).length, 0);
  // The known account has since moved on to another period.
  assert.equal(waste([log(80), weekly(99, { resetsAt: iso(now + 6 * 86400_000) })]).length, 0);
  // Two known accounts are separate, whatever an unconfirmed log says.
  assert.equal(waste([log(20), weekly(50), weekly(70, { accountId: "codex:b" })]).length, 2);
});

test("store sends the waste alert once and holds it during quiet hours", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-waste-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const at = Date.now(),
    hour = new Date(at).getHours();
  store.addQuota({
    id: "q-waste",
    accountId: "codex:a",
    pool: "codex",
    window: "10080",
    remainingPercent: 70,
    resetsAt: iso(at + 20 * 3600_000),
    observedAt: iso(at - 1000),
    freshness: "fresh",
    sourceId: "probe",
  });
  store.setSetting("preferences", { notifications: { quietStart: hour, quietEnd: (hour + 1) % 24 } });
  assert.equal(store.checkAlerts(at).length, 0);
  store.setSetting("preferences", { notifications: { quietStart: 0, quietEnd: 0 } });
  // Settings saved before this option existed get the default.
  store.setSetting("alerts", { quota: false, forecast: false, reset: "off", dailyBudgetUsd: null, monthlyBudgetUsd: null });
  assert.deepEqual(store.checkAlerts(at).map((a) => a.title), ["Codex 周额度还剩 70% 没用"]);
  assert.equal(store.checkAlerts(at + 60_000).length, 0);
});

test("waste alert heeds the forecast of any reading merged into the account", () => {
  const exhausts = { forecast: { status: "exhausts" } as any };
  const log = (remaining: number, extra = {}) => weekly(remaining, { accountId: "unknown:log", ...extra });
  assert.equal(waste([weekly(60), log(45, exhausts)]).length, 0);
  assert.equal(waste([weekly(60, exhausts), log(45)]).length, 0);
  // Another known account's forecast is its own.
  assert.equal(waste([weekly(60), weekly(45, { accountId: "codex:b", ...exhausts })]).length, 1);
});
