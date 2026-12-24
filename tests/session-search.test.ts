import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { Collector } from "../collector/collector.js";
import { SessionSearch } from "../collector/session-search.js";
import { excerpt, highlight, searchTerms } from "../core/search-text.js";
import { Store } from "../core/store.js";

let clock = Date.parse("2026-12-01T00:00:00Z");
const stamp = () => new Date((clock += 60_000)).toISOString();
const line = (row: object) => JSON.stringify({ timestamp: stamp(), ...row }) + "\n";
const said = (role: "user" | "agent", text: string) => ({ type: "event_msg", payload: { type: role + "_message", message: text } });
let uuid = 0;
const claudeRow = (session: string, type: "user" | "assistant", content: unknown, extra = {}) =>
  line({ sessionId: session, uuid: "u" + ++uuid, cwd: path.resolve("/work/demo"), type, message: { content }, ...extra });

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-search-"));
  const store = new Store(path.join(root, "data")), collector = new Collector(store);
  const codex = { id: "cx", kind: "manual", path: path.join(root, "codex"), environmentId: "env", label: "Codex" };
  const claude = { ...codex, id: "cc", kind: "claude-code", path: path.join(root, "claude") };
  const sessions = path.join(codex.path, "sessions"), projects = path.join(claude.path, "projects", "demo");
  for (const dir of [sessions, projects]) fs.mkdirSync(dir, { recursive: true });
  store.setSetting("sourceConfigs", [codex, claude]);
  const open = () => new SessionSearch(store, () => collector.configs());
  const state = { search: open() };
  t.after(async () => { await state.search.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const index = async () => { await collector.run(); assert.equal(collector.scan.errors, 0); await state.search.update(); };
  const find = (q: string, extra = {}) => state.search.search(new URLSearchParams({ q, ...extra }));
  return {
    root, store, collector, codex, claude, sessions, projects, state, open, index, find,
    ids: (q: string, extra = {}) => find(q, extra).items.map((i) => i.session.id),
    addCodex: (id: string, ...rows: object[]) =>
      fs.writeFileSync(path.join(sessions, id + ".jsonl"), line({ type: "session_meta", payload: { id, cwd: "/work/demo" } }) + rows.map(line).join("")),
    addClaude: (id: string, ...rows: string[]) => fs.appendFileSync(path.join(projects, id + ".jsonl"), rows.join("")),
  };
}
const words = (parts: { text: string; hit?: true }[]) => parts.filter((p) => p.hit).map((p) => p.text);
const plain = (parts: { text: string }[]) => parts.map((p) => p.text).join("");

test("finds Chinese words of any length, file names and errors in Codex and Claude Code sessions", async (t) => {
  const f = fixture(t);
  f.addCodex("cx-1", said("user", "登录页的缓存为什么没有刷新？"), said("agent", "问题在 core/session-export.ts，报错 ENOENT: no such file"),
    said("user", "# AGENTS.md instructions\n内部规则"));
  f.addClaude("cc-1",
    claudeRow("cc-1", "user", "帮我改monitor.sqlite的缓存大小<system-reminder>隐藏提示</system-reminder>"),
    claudeRow("cc-1", "assistant", [{ type: "text", text: "已经把 max_tokens 调低。" }, { type: "tool_use", id: "t", name: "Bash", input: { command: "工具参数" } }]),
    claudeRow("cc-1", "user", [{ type: "tool_result", tool_use_id: "t", content: "工具输出" }]),
    claudeRow("cc-1", "user", "压缩摘要内容", { isCompactSummary: true }));
  await f.index();
  assert.deepEqual(f.ids("缓存"), ["claude-code:cc-1", "cx-1"]);
  assert.deepEqual(f.ids("缓"), ["claude-code:cc-1", "cx-1"]);
  for (const q of ["session-export.ts", "enoent", "SESSION-EXP", "登录页的缓存", "no such file", "ＥＮＯＥＮＴ"]) assert.deepEqual(f.ids(q), ["cx-1"], q);
  for (const q of ["monitor.sqlite", "max_tokens", "改monitor"]) assert.deepEqual(f.ids(q), ["claude-code:cc-1"], q);
  for (const q of ["存缓", "隐藏提示", "内部规则", "工具参数", "工具输出", "压缩摘要"]) assert.deepEqual(f.ids(q), [], q);
  assert.equal(f.find("！？").searchable, false);
  assert.deepEqual(f.ids("缓存", { platform: "codex" }), ["cx-1"]);
  assert.deepEqual(f.ids("缓存", { from: "2030-01-01T00:00:00.000Z" }), []);
  const [hit] = f.find("缓存 sqlite").items;
  assert.equal(hit.excerpts[0].role, "user");
  assert.deepEqual(words(hit.excerpts[0].parts), ["sqlite", "缓存"]);
  assert.equal(plain(hit.excerpts[0].parts), "帮我改monitor.sqlite的缓存大小");
  assert.throws(() => f.find("长".repeat(201)), /200/);
});

test("every keyword must occur in the session, and one message holding all of them ranks first", async (t) => {
  const f = fixture(t);
  f.addCodex("together", said("user", "端口冲突怎么处理"), said("agent", "换一个端口就不会冲突"));
  f.addCodex("apart", said("user", "端口是多少"), said("agent", "4318"), said("user", "还有冲突吗"));
  f.addCodex("half", said("user", "端口"));
  await f.index();
  assert.deepEqual(f.ids("端口 冲突"), ["together", "apart"]);
  assert.deepEqual(f.ids('"端口冲突"'), ["together"]);
  const result = f.find("端口", { pageSize: 2, page: 2 });
  assert.equal(result.total, 3);
  assert.equal(result.items.length, 1);
});

test("Codex messages recorded twice count once and context shows the neighbouring messages", async (t) => {
  const f = fixture(t);
  const at = (minute: number) => `2026-12-02T00:0${minute}:00.000Z`;
  f.addCodex("cx",
    { ...said("user", "第一句"), timestamp: at(1) }, { ...said("agent", "第二句"), timestamp: at(2) },
    { ...said("user", "海蓝色方案"), timestamp: at(3) },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "海蓝色方案" }] }, timestamp: at(3) },
    { ...said("agent", "第四句"), timestamp: at(4) }, { ...said("user", "第五句"), timestamp: at(5) }, { ...said("agent", "第六句"), timestamp: at(6) });
  await f.index();
  const [item] = f.find("海蓝色").items;
  assert.equal(item.hits, 1);
  const { messages } = f.state.search.context("cx", item.excerpts[0].ref, "海蓝色")!;
  assert.deepEqual(messages.map((m) => plain(m.parts)), ["第一句", "第二句", "海蓝色方案", "第四句", "第五句"]);
  assert.deepEqual(words(messages[2].parts), ["海蓝色"]);
  assert.equal(f.state.search.context("cx", "missing", ""), null);
});

test("the index holds no message text and follows appended, rewritten and removed transcripts", async (t) => {
  const f = fixture(t);
  const file = path.join(f.projects, "cc.jsonl");
  const nextDescriptor = () => { const fd = fs.openSync(path.join(f.root, "data", "monitor.sqlite"), "r"); fs.closeSync(fd); return fd; };
  f.addClaude("cc", claudeRow("cc", "user", "独一无二的蓝风铃句子"));
  await f.index();
  await f.state.search.pause();
  f.state.search.resume();
  const stored = [f.state.search.file, f.state.search.file + "-wal"].filter((p) => fs.existsSync(p)).map((p) => fs.readFileSync(p).toString("utf8")).join("");
  assert.ok(!stored.includes("蓝风铃"));
  f.addClaude("cc", claudeRow("cc", "assistant", [{ type: "text", text: "追加的回答" }]));
  await f.collector.run();
  const before = nextDescriptor();
  await f.state.search.update();
  assert.deepEqual(f.ids("追加"), ["claude-code:cc"]);
  assert.equal(nextDescriptor(), before, "the transcript is closed after indexing");
  assert.equal(f.find("蓝风铃").items[0].hits, 1);
  // A different file under the same name replaces what was indexed.
  fs.writeFileSync(file, claudeRow("cc", "user", "换成别的内容"));
  await f.index();
  assert.deepEqual(f.ids("别的内容"), ["claude-code:cc"]);
  assert.deepEqual(f.ids("蓝风铃"), []);
  fs.rmSync(file);
  assert.deepEqual(f.find("别的内容").items[0].excerpts, []);
  f.state.search.sourcesChanged();
  await f.state.search.update();
  assert.deepEqual(f.ids("别的内容"), []);
});

test("deleted sessions leave the index and later messages are still picked up", async (t) => {
  const f = fixture(t);
  f.addCodex("keep", said("user", "保留的记录"));
  f.addClaude("cc", claudeRow("cc", "user", "要删除的对话"));
  await f.index();
  f.addCodex("drop", said("user", "要删除的记录"));
  await f.index();
  assert.equal(f.find("要删除").total, 2);
  for (const id of ["drop", "claude-code:cc"]) { f.store.deleteSession(id); f.state.search.deleteSession(id); }
  await f.state.search.update();
  assert.equal(f.find("要删除").total, 0);
  // Reuses the row numbers of the deleted events.
  f.addCodex("next", said("user", "新的记录"));
  f.addClaude("cc", claudeRow("cc", "user", "又一次要删除的对话"));
  await f.index();
  assert.deepEqual(f.ids("新的记录"), ["next"]);
  assert.equal(f.find("要删除").total, 0);
  assert.deepEqual(f.ids("保留"), ["keep"]);
});

test("stopping a Claude Code source hides its sessions, and a damaged index is rebuilt", async (t) => {
  const f = fixture(t);
  f.addCodex("cx", said("user", "共同话题"));
  f.addClaude("cc", claudeRow("cc", "user", "共同话题"));
  await f.index();
  await f.state.search.close();
  fs.writeFileSync(f.state.search.file, "not a database, just some bytes".repeat(100));
  f.state.search = f.open();
  await f.state.search.update();
  assert.equal(f.find("共同话题").total, 2);
  assert.deepEqual(f.find("共同话题").index, { state: "ready", percent: 100 });
  f.store.setSetting("sourceConfigs", [f.codex]);
  assert.deepEqual(f.ids("共同话题"), ["cx"]);
});

test("replacing the event history rebuilds the Codex part of the index", async (t) => {
  const f = fixture(t);
  f.addCodex("a", said("user", "甲方案"));
  f.addCodex("b", said("user", "乙方案"));
  await f.index();
  f.store.db.exec("CREATE TEMP TABLE copy AS SELECT * FROM events ORDER BY id DESC; DELETE FROM events; INSERT INTO events SELECT * FROM copy WHERE session_id='b'");
  await f.state.search.update();
  assert.deepEqual(f.ids("方案"), ["b"]);
});

test("highlighting follows the index's word boundaries and centres long messages on the match", () => {
  assert.deepEqual(words(highlight("cat concat 用cat做", searchTerms("cat"))), ["cat", "cat"]);
  assert.deepEqual(words(highlight("a.b*c", searchTerms("a.b"))), ["a.b"]);
  const parts = excerpt("前".repeat(500) + "关键词" + "后".repeat(500), searchTerms("关键词"));
  assert.deepEqual(words(parts), ["关键词"]);
  assert.ok(plain(parts).startsWith("…前") && plain(parts).endsWith("后…") && plain(parts).length < 210);
});

test("removing a source with many messages cleans the index and indexing goes on", async (t) => {
  const f = fixture(t);
  f.addCodex("cx", said("user", "共同话题"));
  await f.index();
  // Deleting enough entries makes FTS5 write row ids beyond 2^53, which Node 26 refuses to return as numbers.
  for (let i = 0; i < 5; i++) {
    f.addClaude("cc", ...Array.from({ length: 200 }, (_, n) => claudeRow("cc", "user", `共同话题 ${i}-${n}`)));
    await f.index();
  }
  f.store.setSetting("sourceConfigs", [f.codex]);
  f.state.search.sourcesChanged();
  await f.state.search.update();
  assert.deepEqual(f.find("共同话题").index, { state: "ready", percent: 100 });
  assert.equal((f.state.search as any).db.prepare("SELECT count(*) n FROM messages WHERE file IS NOT NULL").get().n, 0);
  f.addCodex("later", said("user", "之后的共同话题"));
  await f.index();
  assert.deepEqual(f.ids("共同话题").sort(), ["cx", "later"]);
});
