import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { Collector } from "../collector/collector.js";
import { Store } from "../core/store.js";
import { projectDirectoryMatcher, ProjectSessionReferences } from "../core/session-references.js";

const at = "2026-11-26T21:03:00Z";
const line = (row: object) => JSON.stringify({ timestamp: at, ...row }) + "\n";
const user = (text: string) => ({ type: "event_msg", payload: { type: "user_message", message: text } });
const answer = (text: string) => ({ type: "event_msg", payload: { type: "agent_message", message: text } });

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-ref-"));
  const project = path.join(root, "a", "demo"), sameName = path.join(root, "b", "demo");
  const store = new Store(path.join(root, "data")), collector = new Collector(store);
  const codex = { id: "cx", kind: "manual", path: path.join(root, "codex"), environmentId: "env", label: "Codex" };
  const claude = { ...codex, id: "cc", kind: "claude-code", path: path.join(root, "claude") };
  const ccDir = path.join(claude.path, "projects", "fixture");
  for (const dir of [project, sameName, ccDir, path.join(codex.path, "sessions")]) fs.mkdirSync(dir, { recursive: true });
  store.setSetting("sourceConfigs", [codex, claude]);
  const ref = new ProjectSessionReferences(store.file, project);
  t.after(() => { ref.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  async function addCodex(id: string, cwd: string, events: object[], header = {}) {
    const file = path.join(codex.path, "sessions", id + ".jsonl");
    fs.writeFileSync(file, line({ type: "session_meta", payload: { id, cwd, ...header } }) + events.map(line).join(""));
    await collector.ingestFile(file, codex);
  }
  return { ref, store, collector, project, sameName, addCodex, ccDir, codex, claude };
}

test("Codex references require matching per-session source and project, paginate and redact visible utterances", async t => {
  const { ref, addCodex, store, project, sameName, claude } = fixture(t);
  await addCodex("own", project, [
    user("# AGENTS.md instructions\ninjected-private"),
    user("Discuss the result"),
    { type: "response_item", payload: { type: "function_call_output", output: "tool-output-private" } },
    answer("我的原话是蓝风铃。 user@example.org"),
    answer("公开片段<system-reminder>隐藏提示</system-reminder>结束"),
    answer("a".repeat(3050) + "末尾原话"),
  ]);
  await addCodex("other", sameName, [user("foreign-title"), answer("foreign-secret")]);
  if (process.platform === "win32") await addCodex("posix", project.slice(2).replaceAll("\\", "/"), [answer("posix-private")]);
  await addCodex("child", project, [user("inherited-secret")], { forked_from_id: "other" });
  store.projectDirty();
  assert.deepEqual(new Set(ref.list().sessions.map(s => s.id)), new Set(["own", "child"]));
  assert.throws(() => ref.read({ id: "other" }), /当前项目/);
  if (process.platform === "win32") {
    const previous = process.cwd();
    try {
      process.chdir(project);
      assert.equal(path.relative(project, project.slice(2)), "");
      assert.throws(() => ref.read({ id: "posix" }), /当前项目/);
    } finally { process.chdir(previous); }
  }
  for (const query of ["foreign-secret", "injected-private", "tool-output-private", "user@example.org", "隐藏提示", "inherited-secret"])
    assert.deepEqual(ref.list({ query }).sessions, []);
  assert.equal(ref.list({ query: "蓝风铃" }).sessions[0].match?.role, "assistant");
  assert.equal(ref.list({ query: "蓝风铃" }).sessions[0].match?.text, "我的原话是蓝风铃。 [已隐藏的邮箱]");
  assert.equal(ref.read({ id: "child" }).availability, "metadata-only");
  const first = ref.read({ id: "own", limit: 2 });
  assert.deepEqual(first.messages.map(m => [m.role, m.text]), [
    ["user", "Discuss the result"], ["assistant", "我的原话是蓝风铃。 [已隐藏的邮箱]"],
  ]);
  assert.equal(first.nextOffset, 2);
  const second = ref.read({ id: "own", offset: first.nextOffset! });
  assert.equal(second.messages[0].text, "公开片段结束");
  assert.equal(second.messages[1].truncated, true);
  const hit = ref.list({ query: "末尾原话" }).sessions[0].match!;
  assert.ok(hit.text.endsWith("末尾原话"));
  assert.equal(hit.index, second.messages[1].index);
  assert.equal(ref.read({ id: "own", offset: hit.index, limit: 1 }).messages[0].index, hit.index);
  assert.equal(second.nextOffset, null);
  store.setSetting("sourceConfigs", [claude]);
  assert.throws(() => ref.read({ id: "own" }), /当前项目/);
  assert.deepEqual(ref.list({ provider: "codex" }).sessions, []);
});

test("Claude reads only selected visible utterances in the matching verified project prefix, including after revocation", async t => {
  const { ref, store, collector, project, sameName, ccDir, codex, claude } = fixture(t);
  const id = "claude-code:first", file = path.join(ccDir, "first.jsonl");
  const row = (type: string, uuid: string, content: unknown, extra = {}) =>
    line({ type, uuid, sessionId: "first", cwd: project, message: { role: type, content }, ...extra });
  const original = row("user", "u", "hello") +
    row("assistant", "a", [{ type: "thinking", thinking: "reason-private" }, { type: "text", text: "旧雨落在纸上" }]) +
    row("user", "t", [{ type: "tool_result", content: "result-private" }]) +
    row("user", "s", "summary-private", { isCompactSummary: true }) +
    row("user", "v", "hidden-private", { isVisibleInTranscriptOnly: true }) +
    row("assistant", "wrong", "other-project-private", { cwd: sameName }) +
    row("assistant", "still-away", "other-project-without-repeated-cwd", { cwd: undefined });
  fs.writeFileSync(file, original);
  await collector.ingestFile(file, claude);
  store.projectDirty();
  fs.appendFileSync(file, row("assistant", "late", "unindexed"));
  assert.deepEqual(ref.read({ id }).messages.map(m => m.text), ["hello", "旧雨落在纸上"]);
  assert.equal(ref.list({ provider: "claude-code", query: "旧雨" }).sessions[0].id, id);
  for (const query of ["private", "unindexed"]) assert.deepEqual(ref.list({ query }).sessions, []);
  fs.writeFileSync(file, original.replace("旧雨", "新雪"));
  assert.equal(ref.read({ id }).availability, "metadata-only");
  assert.deepEqual(ref.list({ query: "新雪" }).sessions, []);
  store.setSetting("sourceConfigs", [codex]);
  assert.throws(() => ref.read({ id }), /当前项目/);
});

test("a content search can advance through a page without matches to an older project session", async t => {
  const { ref, addCodex, store, project } = fixture(t);
  for (let i = 0; i < 27; i++) {
    await addCodex("session-" + String(i).padStart(2, "0"), project, [user("general title"), answer(i === 26 ? "rare phrase" : "common phrase")]);
  }
  store.projectDirty();
  const page = ref.list({ query: "RARE Phrase", limit: 1 });
  assert.deepEqual(page, { sessions: [], nextOffset: 25 });
  const next = ref.list({ query: "RARE Phrase", limit: 1, offset: page.nextOffset! });
  assert.equal(next.sessions[0].id, "session-26");
  assert.equal(next.nextOffset, null);
  assert.throws(() => ref.read({ id: "session-26", limit: 1000 }), /分页/);
  assert.throws(() => ref.list({ offset: -1 }), /分页/);
});

test("project scope distinguishes case-sensitive siblings and does not probe unrelated roots", t => {
  const { project, sameName } = fixture(t);
  const match = projectDirectoryMatcher(project);
  assert.equal(match(project), true);
  assert.equal(match(path.toNamespacedPath(project)), true);
  const differentCase = path.join(path.dirname(project), "DEMO");
  if (process.platform !== "win32" && !fs.existsSync(differentCase)) {
    fs.mkdirSync(differentCase);
    assert.equal(match(differentCase), false);
    return;
  }
  // The other spelling resolves to the same directory on default APFS / NTFS;
  // also check what happens when a case-sensitive volume supplies a distinct ID.
  if (fs.existsSync(differentCase)) assert.equal(match(differentCase), true);
  const otherIdentity = fs.statSync(sameName, { bigint: true });
  const stat = t.mock.method(fs, "statSync", () => otherIdentity);
  try {
    assert.equal(match(differentCase), false);
    assert.equal(match(sameName), false);
    assert.equal(match(project.slice(2)), false);
    assert.equal(stat.mock.callCount(), 1);
  } finally { stat.mock.restore(); }
});

test("an explicitly selected project alias is verified against the original directory", t => {
  const { project, sameName } = fixture(t);
  const alias = path.join(path.dirname(project), "alias");
  fs.symlinkSync(project, alias, "junction");
  const match = projectDirectoryMatcher(alias);
  assert.equal(match(alias), true);
  assert.equal(match(fs.realpathSync.native(project)), true);
  fs.unlinkSync(alias);
  fs.symlinkSync(sameName, alias, "junction");
  assert.equal(match(alias), false);
});

test("a macOS physical project root can quote a transcript recorded with the system /tmp spelling", { skip: process.platform !== "darwin" }, async t => {
  const { store, addCodex } = fixture(t);
  const recordedFolder = fs.mkdtempSync("/tmp/aiwm-session-root-");
  t.after(() => fs.rmSync(recordedFolder, { recursive: true, force: true }));
  const physical = fs.realpathSync.native(recordedFolder);
  const reader = new ProjectSessionReferences(store.file, physical);
  t.after(() => reader.close());
  await addCodex("tmp-session", recordedFolder, [answer("temporary project session")]);
  store.projectDirty();
  assert.equal(reader.read({ id: "tmp-session" }).messages[0].text, "temporary project session");
  assert.equal(projectDirectoryMatcher(recordedFolder)(physical), true);
});
