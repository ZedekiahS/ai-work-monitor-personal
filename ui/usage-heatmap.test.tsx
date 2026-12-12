import { test } from "node:test";
import assert from "node:assert/strict";
import { dayColumns, heatLevel, localDate, localRange, recentStart } from "./src/usage-heatmap";
import { localDayBounds } from "../core/store.js";

test("热力图按 0–4 级着色，0 只表示没有用量", () => {
  assert.equal(heatLevel(0, 100), 0);
  assert.equal(heatLevel(1, 100), 1);
  assert.equal(heatLevel(50, 100), 2);
  assert.equal(heatLevel(51, 100), 3);
  assert.equal(heatLevel(100, 100), 4);
  assert.equal(heatLevel(5, 0), 0);
});

test("按日热力图的列从周一开始，范围外的格子留空", () => {
  // 2026-11-26 is a Thursday, 2026-12-01 a Tuesday.
  const cols = dayColumns("2026-11-26", "2026-12-01");
  assert.equal(cols.length, 2);
  assert.deepEqual(cols[0], [null, null, null, "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"]);
  assert.deepEqual(cols[1], ["2026-11-30", "2026-12-01", null, null, null, null, null]);
  assert.deepEqual(dayColumns("2026-12-02", "2026-12-01"), []);
});

test("近 N 天正好包含 N 个本地日期（含今天）", () => {
  const now = new Date(2026, 11, 5, 3, 30).getTime();
  for (const n of [7, 30, 90]) {
    const from = recentStart(n, now);
    assert.equal(dayColumns(from, "2026-12-05").flat().filter(Boolean).length, n);
  }
  assert.equal(recentStart(7, now), "2026-11-29");
  assert.equal(localDate(now), "2026-12-05");
});

test("本地日期范围从本地零点到所选日结束", () => {
  const r = localRange("2026-12-01", "2026-12-02");
  assert.equal(Date.parse(r.from), new Date(2026, 11, 1).getTime());
  assert.equal(Date.parse(r.to!), new Date(2026, 11, 3).getTime() - 1);
  assert.equal(localRange("2026-12-01").to, undefined);
});

test("手选日期与总览在午夜回拨和跳时当天使用相同边界", (t) => {
  const previous = process.env.TZ;
  process.env.TZ = "America/Santiago";
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  for (const day of ["2026-04-04", "2026-09-05", "2026-09-06"]) {
    const { from, to } = localDayBounds("America/Santiago", Date.parse(day + "T12:00:00Z"));
    assert.deepEqual(localRange(day, day), { from, to });
  }
  assert.equal(localRange("2026-04-04", "2026-04-04").to, "2026-04-05T03:59:59.999Z");
});
