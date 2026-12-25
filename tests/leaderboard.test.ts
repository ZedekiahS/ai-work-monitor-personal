import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { axes, buildLeaderboard, chance, clearlyApart, leaderboardFiles, namesOnBoard, type Score } from "../core/leaderboard.js";
import { downloadLeaderboard, LeaderboardFile } from "../server/leaderboard.js";

const fixture = (name: string) => fs.readFileSync(new URL(`fixtures/leaderboard-${name}.parquet`, import.meta.url));
/** Serves two small files in the published format, with made-up models. */
const served = async (url: string) => new Response(fixture(url === leaderboardFiles.web ? "web" : "text"));

test("读懂榜单文件：同一模型取总分最高的一档，过期的榜不混进来", async () => {
  const board = await downloadLeaderboard(served);
  assert.deepEqual(board.dates, { text: "2027-01-02", web: "2027-01-01" });
  assert.equal(board.models.length, 22);
  assert.deepEqual(board.models[0], { name: "Demo 0", by: "demo", text: "", web: "", scores: Object.fromEntries(axes.map((a, i) => [a.id, [1500 - i, 1495 - i, 1505 - i, 1000, 1]])) });
  assert.equal(board.models.find((m) => m.name === "Demo 1")!.text, "Max");
  assert.ok(!board.models.some((m) => m.name === "Gone 1"));
  assert.deepEqual(board.best.web, { name: "Demo 0", rating: 1500 });
  assert.throws(() => buildLeaderboard([], []), /没有日期/);
  await assert.rejects(downloadLeaderboard(async () => new Response("<html>")));
});

test("换算：第一名是 50%，差 400 分约 9%；区间不重叠才算明显", () => {
  assert.equal(chance(1500, 1500), 50);
  assert.equal(chance(1100, 1500).toFixed(1), "9.1");
  const score = (rating: number): Score => [rating, rating - 10, rating + 10, 1, 1];
  assert.deepEqual([clearlyApart(score(1500), score(1520)), clearlyApart(score(1500), score(1521)), clearlyApart(score(1521), score(1500))], [false, true, true]);
});

test("更新后用新榜，失败时保留原来的成绩；会话记录里的模型名对得上榜单", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-leaderboard-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const shipped = new LeaderboardFile(dir).read();
  assert.ok(shipped.models.length >= 100 && shipped.dates.text >= "2026-12-24");
  for (const axis of axes) assert.ok(shipped.models.some((m) => m.scores[axis.id]?.[0] === shipped.best[axis.id].rating), axis.title);
  const names = ["Claude Haiku 4.5", "Claude Opus 5.6", "GPT-6.3 Astra"], small = { ...shipped, models: names.map((name) => ({ ...shipped.models[0], name })) };
  assert.deepEqual(namesOnBoard(small, ["claude-opus-5-6", "gpt-6.3-astra", "claude-haiku-4-5-20251001[1m]", "gpt-6.3-astra", "unknown"]), ["Claude Opus 5.6", "GPT-6.3 Astra", "Claude Haiku 4.5"]);
  await assert.rejects(new LeaderboardFile(dir, async () => new Response("", { status: 503 })).refresh(), /还是原来的成绩.*503/);
  assert.equal(new LeaderboardFile(dir).read(), shipped);
  assert.equal((await new LeaderboardFile(dir, served).refresh()).dates.text, "2027-01-02");
  assert.equal(new LeaderboardFile(dir).read().dates.text, "2027-01-02");
  // A copy older than the one in the app is passed over.
  fs.writeFileSync(path.join(dir, "leaderboard.json"), JSON.stringify({ ...shipped, dates: { text: "2026-01-01", web: "2026-01-01" } }));
  assert.equal(new LeaderboardFile(dir).read(), shipped);
});
