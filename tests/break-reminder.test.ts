import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { breakReminder, validBreakSettings, type UseStretch } from "../core/break-reminder.js";
import { Store } from "../core/store.js";

const minute = 60_000;
const t0 = new Date(2026, 11, 24, 10).getTime();
const on = { enabled: true, workMinutes: 50, restMinutes: 5 };

/** Feeds a reading every 15 s; `idle` gives the idle seconds at a minute. */
function run(from: number, to: number, idle: (m: number) => number, start: UseStretch | null = null, hold = (_m: number) => false) {
  let stretch = start;
  const at: number[] = [];
  for (let m = from; m <= to; m += 0.25) {
    const r = breakReminder(stretch, idle(m), on, t0 + m * minute, hold(m));
    stretch = r.stretch;
    if (r.alert) at.push(m);
  }
  return { stretch, at };
}

test("continuous use reminds at the limit and again after each further one", () => {
  assert.deepEqual(run(0, 120, () => 2).at, [50, 100]);
});

test("short pauses keep counting; a rest starts the count again", () => {
  // 4 minutes without input from minute 30.
  assert.deepEqual(run(0, 60, (m) => (m >= 30 && m < 34 ? (m - 30) * 60 : 0)).at, [50]);
  // 6 minutes away from minute 30, back at 36: the next limit is minute 86.
  assert.deepEqual(run(0, 90, (m) => (m >= 30 && m < 36 ? (m - 30) * 60 : 0)).at, [86]);
});

test("time away never counts, however long the tools keep running", () => {
  const r = run(0, 180, (m) => m * 60);
  assert.deepEqual(r.at, []);
  assert.equal(r.stretch, null);
});

test("sleep without readings counts as a rest", () => {
  const before = run(0, 45, () => 0);
  const after = run(75, 100, () => 0, before.stretch);
  assert.deepEqual(after.at, []);
  assert.equal(after.stretch?.startedAt, t0 + 75 * minute);
});

test("quiet hours hold the reminder until they end", () => {
  assert.deepEqual(run(0, 130, () => 0, null, (m) => m < 70).at, [70, 120]);
});

test("a clock set back restarts the count", () => {
  const r = breakReminder({ startedAt: t0, lastInputAt: t0 + 40 * minute, remindedMs: 0 }, 0, on, t0 - 60 * minute);
  assert.equal(r.stretch?.startedAt, t0 - 60 * minute);
});

test("settings are validated and partial changes keep the rest", () => {
  assert.deepEqual(validBreakSettings({ enabled: true }), on);
  assert.equal(validBreakSettings({ workMinutes: 30 }, on).workMinutes, 30);
  for (const bad of [{ enabled: 1 }, { workMinutes: 9 }, { workMinutes: 241 }, { restMinutes: 0 }, { restMinutes: 1.5 }, { workMinutes: "50" }])
    assert.throws(() => validBreakSettings(bad));
});

test("the store is off by default, then stores one notification and reports status", () => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-break-"));
  const store = new Store(dir);
  try {
    const feed = () => {
      let n = 0;
      for (let m = 0; m <= 51; m++) if (store.checkBreak(0, t0 + m * minute)) n++;
      return n;
    };
    assert.equal(store.breakStatus(t0).available, false);
    assert.equal(feed(), 0);
    assert.deepEqual(store.breakStatus(t0 + 51 * minute), { available: true, activeMinutes: null });
    store.setSetting("breakReminder", { enabled: true });
    assert.equal(feed(), 1);
    assert.equal(store.breakStatus(t0 + 51 * minute).activeMinutes, 51);
    assert.equal(store.breakStatus(t0 + 60 * minute).available, false);
    const rows = store.db.prepare("SELECT json FROM notifications").all() as { json: string }[];
    assert.equal(rows.length, 1);
    assert.match(JSON.parse(rows[0].json).body, /50 分钟/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
