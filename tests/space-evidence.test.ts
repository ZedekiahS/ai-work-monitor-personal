import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { extendTranscriptDigest, transcriptSignature } from "../collector/transcript-integrity.js";
import { spaceEvidence, spaceWrites } from "../server/space-evidence.js";

const at = "2026-11-26T21:03:00Z";
const signal = new AbortController().signal;
function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE sessions(id TEXT PRIMARY KEY,source_id TEXT,project_id TEXT,updated_at TEXT);
    CREATE TABLE events(id INTEGER PRIMARY KEY,session_id TEXT,source_id TEXT,project_id TEXT,kind TEXT,occurred_at TEXT,json TEXT);
    CREATE INDEX events_session_time ON events(session_id,occurred_at,id);
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE cursors(path TEXT PRIMARY KEY,offset INTEGER,signature TEXT,context TEXT);
  `);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-space-evidence-"));
  const folder = path.join(root, "monitored");
  db.prepare("INSERT INTO settings VALUES('deviceId','\"device\"'),('sourceConfigs',?)")
    .run(JSON.stringify([{ id: "cx", kind: "manual", path: root }, { id: "cc", kind: "claude-code", path: root }]));
  function add(id: string, rows: object[] = [], cwd = folder, deviceId = "device", updatedAt = at) {
    const claude = id.startsWith("claude-code:");
    const sourceId = claude ? "cc" : "cx", projectId = "project";
    db.prepare("INSERT INTO sessions VALUES(?,?,?,?)").run(id, sourceId, projectId, updatedAt);
    const provider = claude ? "claude-code" : "codex";
    db.prepare("INSERT INTO events VALUES(NULL,?,?,?,'session_meta',?,?)")
      .run(id, sourceId, projectId, at, JSON.stringify({ deviceId, provider, data: claude ? {} : { projectPath: cwd } }));
    const file = claude ? path.join(root, "projects", "local", id.split(":")[1] + ".jsonl")
      : path.join(root, "sessions", id + ".jsonl");
    const logs = claude ? rows.map(row => ({ sessionId: id.split(":")[1], cwd, ...row })) :
      [{type: "session_meta", payload: { id, cwd }}, ...rows];
    const bytes = Buffer.from(logs.map(row => JSON.stringify(row) + "\n").join(""));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    const context = { deviceId, sessionId: id, sourceId, projectId, ...(claude && {
      platform: provider, projectPath: cwd, transcriptDigest: extendTranscriptDigest("", bytes),
    }) };
    const fd = fs.openSync(file, "r");
    try {
      db.prepare("INSERT INTO cursors VALUES(?,?,?,?)").run(file, bytes.length, transcriptSignature(fd, bytes.length), JSON.stringify(context));
    } finally { fs.closeSync(fd); }
    return file;
  }
  return { db, folder, root, add };
}

function patch(file: string, code = 0) {
  return [
    { type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", call_id: file,
      input: "*** Begin Patch\n*** Add File: " + file + "\n+private text\n*** End Patch" } },
    { type: "response_item", payload: { type: "custom_tool_call_output", call_id: file,
      output: JSON.stringify({ metadata: { exit_code: code }, output: "private result" }) } },
  ];
}
function edit(file: string, tool = "Write", failed = false) {
  return [
    { type: "assistant", message: { content: [{ type: "tool_use", id: file, name: tool, input: { file_path: file, content: "private" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: file, is_error: failed }] } },
  ];
}

test("空间分析按本机项目和有效来源聚合，忽略重复游标、不披露会话信息", t => {
  const { db, add, folder, root } = fixture(t);
  add("private-1");
  add("private-2", [], folder, "device", "2026-01-01T00:00:00Z");
  add("claude-code:c", edit("private.txt"));
  add("other", [], path.join(root, "foreign", "monitored"), "another-device");
  add("relative", [], "monitored");
  db.exec("INSERT INTO cursors SELECT path || '-copy',offset,signature,context FROM cursors");
  db.exec("PRAGMA query_only = ON");
  const evidence = spaceEvidence(db);
  assert.equal(evidence.size, 1);
  assert.deepEqual(evidence.get(folder)?.sort((a, b) => b.sessions - a.sessions), [
    { provider: "codex", sessions: 2, lastActive: at }, { provider: "claude-code", sessions: 1, lastActive: at },
  ]);
  db.exec("PRAGMA query_only = OFF; UPDATE settings SET value='[]' WHERE key='sourceConfigs'");
  assert.equal(spaceEvidence(db).size, 0);
});

test("只记录当前项目已配对成功的写入，不将其他项目、失败、读取或命令误判为创建", async t => {
  const { db, add, folder, root } = fixture(t);
  const b = path.join(folder, "work", "b.png");
  add("cx", [...patch("work/a.log"), ...patch("failed.log", 1), ...patch("../other/x.log"), patch("no-receipt")[0],
    { type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: "echo '*** Add File: private.log'" } }]);
  add("claude-code:c", [...edit(b), ...edit("read", "Read"), ...edit("failed", "Edit", true), ...edit("../../outside")]);
  add("other", patch(b), path.join(root, "other"));
  db.exec("PRAGMA query_only = ON");
  const result = await spaceWrites(db, folder, signal);
  assert.equal(result.incomplete, false);
  assert.deepEqual(result.writes, new Map([[path.join(folder, "work", "a.log"), "codex"], [b, "claude-code"]]));
});

test("多来源写入不指定作者，缺失、篡改、越界或过大日志明确返回受限", async t => {
  const { db, folder, add } = fixture(t);
  add("cx", patch("ambiguous"));
  add("claude-code:c", edit("ambiguous"));
  assert.deepEqual(await spaceWrites(db, folder, signal), { writes: new Map(), incomplete: true });
  const file = add("changed", patch("changed"));
  fs.appendFileSync(file, "\n");
  const oversized = add("large", patch("too-large"));
  db.prepare("UPDATE cursors SET offset=? WHERE path=?").run(13 * 1024 * 1024, oversized);
  const outside = add("outside", patch("outside"));
  db.prepare("UPDATE cursors SET path=? WHERE path=?").run(path.join(folder, "out.jsonl"), outside);
  db.exec("UPDATE cursors SET signature='bad' WHERE path LIKE '%c.jsonl'");
  assert.deepEqual(await spaceWrites(db, folder, signal), { writes: new Map([[path.join(folder, "ambiguous"), "codex"]]), incomplete: true });
  await assert.rejects(spaceWrites(db, folder, AbortSignal.abort()), {name:"AbortError"});
});

test("只核对最近八条会话，Codex 改变工作目录后不把相对路径误归原项目", async t => {
  const { db, folder, add, root } = fixture(t);
  for (let i = 1; i <= 8; i++) add("session" + i, patch("report" + i), folder, "device", "2026-11-0" + i + "T00:00:00Z");
  add("changed-folder", [{ type: "turn_context", payload: { cwd: root } }, ...patch("report9")]);
  const { writes, incomplete } = await spaceWrites(db, folder, signal);
  assert.equal(incomplete, true);
  assert.deepEqual([...writes.keys()].map(file => path.basename(file)).sort(),
    ["report2", "report3", "report4", "report5", "report6", "report7", "report8"]);
});

function receipt(file: string, type = "add", success = true, status = "completed") {
  return { type: "event_msg", payload: { type: "patch_apply_end", status, success, changes: { [file]: { type } } } };
}

test("结构化补丁只认成功新增和修改，排除删除、失败及工作区外的目标", async t => {
  const { db, folder, add } = fixture(t);
  add("cx", [receipt("created"), receipt("edited", "update"), receipt("removed", "delete"),
    receipt("failed", "add", false), receipt("cancelled", "add", true, "failed"), receipt("../outside")]);
  assert.deepEqual((await spaceWrites(db, folder, signal)).writes, new Map([
    [path.join(folder, "created"), "codex"], [path.join(folder, "edited"), "codex"],
  ]));
});

test("大日志只读索引内的完整行，校验头部、拒绝未索引尾行和相对路径", async t => {
  const { db, folder, add } = fixture(t);
  const skipped = receipt(path.join(folder, "skipped"));
  const file = add("cx", [skipped]);
  const target = path.join(folder, "confirmed");
  const indexed = "\n" + [receipt(target), receipt("uncertain")].map(row => JSON.stringify(row) + "\n").join("");
  const fd = fs.openSync(file, "r+");
  try {
    fs.writeSync(fd, indexed, 13 * 1024 * 1024);
    const size = fs.fstatSync(fd).size;
    db.prepare("UPDATE cursors SET offset=?,signature=? WHERE path=?").run(size, transcriptSignature(fd, size), file);
  } finally { fs.closeSync(fd); }
  fs.appendFileSync(file, JSON.stringify(receipt(path.join(folder, "not-indexed"))) + "\n");
  assert.deepEqual(await spaceWrites(db, folder, signal), { writes: new Map([[target, "codex"]]), incomplete: true });
  db.exec("UPDATE cursors SET signature='changed'");
  assert.deepEqual(await spaceWrites(db, folder, signal), { writes: new Map(), incomplete: true });
});

test("最近八条均属 Codex 时，仍会分配四个名额给 Claude 的最近会话", async t => {
  const { db, folder, add } = fixture(t);
  for (let i = 1; i <= 8; i++) {
    add("cx" + i, patch("codex" + i), folder, "device", "2026-11-0" + i + "T00:00:00Z");
    add("claude-code:c" + i, edit("claude" + i), folder, "device", "2026-10-0" + i + "T00:00:00Z");
  }
  const { writes, incomplete } = await spaceWrites(db, folder, signal);
  assert.equal(incomplete, true);
  assert.deepEqual([...writes.keys()].map(file => path.basename(file)).sort(),
    ["claude5", "claude6", "claude7", "claude8", "codex5", "codex6", "codex7", "codex8"]);
});
