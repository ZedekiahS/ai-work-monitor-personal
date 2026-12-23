import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { claudeScratchTitles, projectDirectory } from "../server/project-names.js";
import { ProjectInstructions, InstructionConflict } from "../server/project-instructions.js";

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-instructions-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "project"), home = path.join(root, "home"), data = path.join(root, "monitor");
  fs.mkdirSync(folder);
  fs.mkdirSync(home);
  const service = new ProjectInstructions(data, home, {});
  const files = async () => (await service.open(folder)).files;
  const project = async (name: string) => (await files()).find(f => f.scope === "project" && f.path === name)!;
  return { root, folder, home, service, files, project, data };
}

test("desktop project names apply to exact known roots only and never change the folder list", t => {
  const { home, folder, root } = fixture(t);
  const sibling = path.join(root, "another", "project"), child = path.join(folder, "subfolder");
  const ambiguous = path.join(root, "shared");
  const folders = [sibling, child, folder, ambiguous];
  const file = path.join(home, ".codex-global-state.sqlite");
  assert.deepEqual(projectDirectory(folders, home), { folders, names: {} });
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE settings(scope TEXT, key TEXT, value TEXT)");
    const insert = db.prepare("INSERT INTO settings VALUES(?, 'local-projects', ?)");
    insert.run("other", JSON.stringify({ other: { name: "其他用户", rootPaths: [sibling] } }));
    insert.run("global", JSON.stringify({
      first: { name: "我的项目", rootPaths: [folder + path.sep, path.join(root, "unseen"), ambiguous] },
      second: { name: "另一项目", rootPaths: [ambiguous] },
      invalid: { name: 42, rootPaths: [child] },
    }));
    assert.deepEqual(projectDirectory(folders, home), { folders, names: { [folder]: "我的项目" } });
    db.exec("UPDATE settings SET value='invalid'");
    const unavailable = projectDirectory(folders, home);
    assert.deepEqual(unavailable.folders, folders);
    assert.deepEqual(unavailable.names, {});
    assert.match(unavailable.nameWarning!, /文件夹名/);
  } finally { db.close(); }
});

test("Claude scratch workspaces take their session title; default titles and other folders do not", t => {
  const { root, home } = fixture(t);
  const data = path.join(root, "claude"), sessions = path.join(data, "claude-code-sessions", "acct", "org");
  const scratch = (id: string) => path.join(data, "scratch-workspaces", "acct", "org", `scratch-2026-12-0${id}-abc12${id}`);
  const named = scratch("1"), untitled = scratch("2"), renamed = scratch("3"), real = path.join(root, "project");
  fs.mkdirSync(sessions, { recursive: true });
  const write = (file: string, body: unknown, age = 0) => {
    fs.writeFileSync(path.join(sessions, file), typeof body === "string" ? body : JSON.stringify(body));
    const time = new Date(Date.now() - age * 1000);
    fs.utimesSync(path.join(sessions, file), time, time);
  };
  write("local_a.json", { cwd: named, title: "选校策略" });
  write("local_b.json", { cwd: untitled, title: "New session" });
  write("local_c.json", { cwd: renamed, title: "旧标题" }, 60);
  write("local_d.json", { cwd: renamed, title: "新标题" });
  write("local_e.json", { cwd: real, title: "不该用在真实文件夹" });
  write("local_f.json", "{ broken");
  write("other.json", { cwd: untitled, title: "不是会话文件" });
  const folders = [named, untitled, renamed, real];
  assert.deepEqual(claudeScratchTitles(folders, [data, path.join(root, "missing")]), { [named]: "选校策略", [renamed]: "新标题" });
  assert.deepEqual(projectDirectory(folders, home, [data]).names, { [named]: "选校策略", [renamed]: "新标题" });
  assert.deepEqual(claudeScratchTitles([real], [data]), {});
});

test("registered project files are opened once across agents; direct shared-rule imports exclude code examples", async t => {
  const { folder, service, files, project } = fixture(t);
  fs.writeFileSync(path.join(folder, "AGENTS.md"), "shared rules");
  fs.writeFileSync(path.join(folder, "CLAUDE.md"), "@AGENTS.md\n`@AGENTS.override.md`\n@not-managed.md");
  const all = await files();
  assert.equal(all.filter(f => f.path === "AGENTS.md").length, 1);
  if (fs.existsSync(path.join(folder, "agents.md"))) assert.equal(all.filter(f => f.path.toLowerCase() === "agents.md").length, 1);
  assert.deepEqual((await project("AGENTS.md")).agents.sort(), ["claude-code", "codex", "deepseek-harness", "kimi-code"]);
  assert.deepEqual((await project("CLAUDE.md")).references, ["AGENTS.md"]);
  const kimi = await service.save(folder, ".kimi-code/AGENTS.md", null, "kimi-only");
  assert.equal(kimi.text, "kimi-only");
  assert.deepEqual(kimi.agents, ["kimi-code"]);
  assert.equal(fs.readFileSync(path.join(folder, "AGENTS.md"), "utf8"), "shared rules");
});

test("DeepSeek Harness reads and saves its project-local rules while Kimi and other shared files keep their own contents", async t => {
  const { folder, service, project, home, data } = fixture(t);
  fs.writeFileSync(path.join(folder, "AGENTS.md"), "shared rules");
  fs.writeFileSync(path.join(folder, "AGENTS.local.md"), "local harness rules");
  const first = await project("AGENTS.local.md");
  assert.equal(first.text, "local harness rules");
  assert.deepEqual(first.agents, ["deepseek-harness"]);
  const saved = await service.save(folder, first.path, first.revision, "new harness rules");
  assert.equal(fs.readFileSync(path.join(folder, first.path), "utf8"), saved.text);
  assert.equal(saved.text, "new harness rules");
  assert.equal((await project("AGENTS.md")).text, "shared rules");
  const kimiRoot = path.join(home, ".agents"), harnessRoot = path.join(home, "harness-global");
  fs.mkdirSync(kimiRoot);
  fs.mkdirSync(harnessRoot);
  fs.writeFileSync(path.join(kimiRoot, "AGENTS.md"), "kimi");
  fs.writeFileSync(path.join(harnessRoot, "AGENTS.md"), "harness");
  const separated = await new ProjectInstructions(data, home, { DSH_AGENTS_HOME: harnessRoot }).open(folder);
  for (const [root, agent, text] of [[kimiRoot, "kimi-code", "kimi"], [harnessRoot, "deepseek-harness", "harness"]]) {
    const global = separated.files.find(file => file.path === path.join(root, "AGENTS.md"))!;
    assert.deepEqual(global.agents, [agent]);
    assert.equal(global.text, text);
    assert.equal(global.writable, false);
  }
});

test("Kimi lowercase fallback distinguishes real files in a case-sensitive directory and coalesces a single filesystem alias", async t => {
  const { folder, files, project, service } = fixture(t);
  const lower = path.join(folder, "agents.md"), upper = path.join(folder, "AGENTS.md");
  fs.writeFileSync(lower, "lowercase rules");
  const list = (await files()).filter(f => f.scope === "project" && f.path.toLowerCase() === "agents.md");
  if (fs.existsSync(upper)) {
    assert.equal(list.length, 1);
    assert.equal(list[0].text, "lowercase rules");
    assert.ok(list[0].agents.includes("kimi-code"));
  } else {
    assert.equal(list.length, 2);
    assert.equal((await project("AGENTS.md")).revision, null);
    const kimi = await project("agents.md");
    assert.equal(kimi.text, "lowercase rules");
    assert.deepEqual(kimi.agents, ["kimi-code"]);
    fs.writeFileSync(upper, "separate uppercase rules");
    fs.writeFileSync(path.join(folder, "CLAUDE.md"), "@AGENTS.md");
    assert.deepEqual((await project("CLAUDE.md")).references, ["AGENTS.md"]);
    const saved = await service.save(folder, kimi.path, kimi.revision, "updated lowercase");
    assert.equal(saved.text, "updated lowercase");
    assert.equal(fs.readFileSync(upper, "utf8"), "separate uppercase rules");
    assert.equal((await project("AGENTS.md")).backups.length, 0);
  }
});

test("save and restore preserve exact backup bytes, BOM and CRLF; unchanged edits create no backups", async t => {
  const { folder, service, project, home, data } = fixture(t);
  const target = path.join(folder, "AGENTS.md"), before = Buffer.from("\ufefffirst\r\nsecond\r\n");
  fs.writeFileSync(target, before);
  const initial = await project("AGENTS.md");
  assert.equal(initial.text, "first\r\nsecond\r\n");
  assert.equal((await service.save(folder, initial.path, initial.revision, "first\nsecond\n")).backups.length, 0);
  const edited = await service.save(folder, initial.path, initial.revision, "edited\nsecond\n");
  assert.deepEqual(fs.readFileSync(target), Buffer.from("\ufeffedited\r\nsecond\r\n"));
  assert.equal(edited.backups.length, 1);
  const restarted = new ProjectInstructions(data, home, {});
  await restarted.open(folder);
  const restored = await restarted.restore(folder, initial.path, edited.revision, edited.backups[0].id);
  assert.equal(restored.revision, initial.revision);
  assert.equal(restored.backups.length, 2);
  assert.deepEqual(fs.readFileSync(target), before);
  assert.deepEqual(fs.readdirSync(folder), ["AGENTS.md"]);
});

test("concurrent editors, external changes and stale restores never overwrite an unexpected revision", async t => {
  const { folder, service, project } = fixture(t);
  const initial = await project("AGENTS.md");
  const writes = await Promise.allSettled(["one", "two"].map(text => service.save(folder, "AGENTS.md", initial.revision, text)));
  assert.equal(writes.filter(r => r.status === "fulfilled").length, 1);
  assert.ok(writes.some(r => r.status === "rejected" && r.reason instanceof InstructionConflict));
  const first = await project("AGENTS.md");
  const second = await service.save(folder, first.path, first.revision, "second");
  fs.writeFileSync(path.join(folder, "AGENTS.md"), "external change");
  await assert.rejects(service.save(folder, first.path, second.revision, "overwrite"), InstructionConflict);
  await assert.rejects(service.restore(folder, first.path, second.revision, second.backups[0].id), InstructionConflict);
  const external = await project("AGENTS.md");
  assert.equal(external.text, "external change");
  assert.equal(external.backups.length, 1);
  await assert.rejects(service.restore(folder, "CLAUDE.md", null, second.backups[0].id), /未找到/);
});

test("opening the global config folder as a project cannot edit global files or create missing ones", async t => {
  const { folder, service, home, data } = fixture(t);
  const config = path.join(home, ".codex");
  fs.mkdirSync(config);
  fs.writeFileSync(path.join(config, "AGENTS.md"), "global rules");
  const global = (await service.open(folder)).files.find(f => f.scope === "global" && f.path === path.join(config, "AGENTS.md"))!;
  assert.equal(global.text, "global rules");
  assert.equal(global.writable, false);
  await assert.rejects(service.save(config, "AGENTS.md", global.revision, "new"), /先打开/);
  await service.open(config);
  await assert.rejects(service.save(config, "AGENTS.md", global.revision, "new"), /全局/);
  await assert.rejects(service.save(config, "AGENTS.override.md", null, "new"), /全局/);
  const overridden = new ProjectInstructions(data, home, { CODEX_HOME: folder });
  await overridden.open(folder);
  await assert.rejects(overridden.save(folder, "AGENTS.md", null, "new"), /全局/);
  await assert.rejects(service.save(folder, "../home/.codex/AGENTS.md", global.revision, "new"), /已登记/);
  await assert.rejects(service.save(folder, global.path, global.revision, "new"), /已登记/);
});

test("external directory links and non-text files report individual read errors without hiding usable files", async t => {
  const { folder, service, home, project } = fixture(t);
  const external = path.join(home, "CLAUDE.md");
  fs.writeFileSync(external, "outside the project");
  fs.symlinkSync(home, path.join(folder, ".claude"), "junction");
  const linked = await project(".claude/CLAUDE.md");
  assert.equal(linked.writable, false);
  assert.equal(linked.text, "");
  assert.match(linked.issue!, /链接/);
  await assert.rejects(service.save(folder, linked.path, linked.revision, "overwrite"), /链接/);
  assert.equal(fs.readFileSync(external, "utf8"), "outside the project");
  fs.writeFileSync(path.join(folder, "CLAUDE.md"), Buffer.from([0xff]));
  assert.match((await project("CLAUDE.md")).issue!, /UTF-8/);
  fs.writeFileSync(path.join(folder, "AGENTS.override.md"), Buffer.alloc(1024 * 1024 + 1));
  assert.match((await project("AGENTS.override.md")).issue!, /1 MB/);
  assert.equal((await service.save(folder, "AGENTS.md", null, "usable")).text, "usable");
});

test("when a backup cannot be made the existing project file stays intact and the outside folder is untouched", async t => {
  const { folder, service, project, data, home } = fixture(t);
  const target = path.join(folder, "AGENTS.md");
  fs.writeFileSync(target, "existing");
  const first = await project("AGENTS.md");
  fs.mkdirSync(data);
  fs.symlinkSync(home, path.join(data, "instruction-backups"), "junction");
  await assert.rejects(service.save(folder, first.path, first.revision, "replacement"), /备份目录是链接/);
  assert.equal(fs.readFileSync(target, "utf8"), "existing");
  assert.deepEqual(fs.readdirSync(home), []);
  assert.deepEqual(fs.readdirSync(folder), ["AGENTS.md"]);
});

test("global instructions are editable only after an explicit unlock, keep their own backups and are never created without a config folder", async t => {
  const { folder, service, home, files } = fixture(t);
  const codex = path.join(home, ".codex"), claude = path.join(home, ".claude");
  fs.mkdirSync(codex);
  const codexFile = path.join(codex, "AGENTS.md"), claudeFile = path.join(claude, "CLAUDE.md");
  fs.writeFileSync(codexFile, "global rules\r\n");
  const opened = await files();
  const global = opened.find(f => f.path === codexFile)!;
  assert.equal(global.writable, false);
  assert.equal(global.unlockable, true);
  // Claude's config folder does not exist yet, so it cannot be created here.
  assert.equal(opened.find(f => f.path === claudeFile)!.unlockable, false);
  await assert.rejects(service.save(folder, codexFile, global.revision, "changed"), /已登记/);
  await assert.rejects(service.save(folder, "AGENTS.md", null, "x", { unlockGlobal: true }), /全局/);

  const saved = await service.save(folder, codexFile, global.revision, "changed\n", { unlockGlobal: true });
  assert.equal(fs.readFileSync(codexFile, "utf8"), "changed\r\n");
  assert.equal(saved.writable, true);
  assert.equal(saved.backups.length, 1);
  assert.equal(fs.existsSync(path.join(folder, "AGENTS.md")), false);

  // The history follows the global file, not the project it was edited from.
  const other = path.join(path.dirname(folder), "other");
  fs.mkdirSync(other);
  const elsewhere = (await service.open(other)).files.find(f => f.path === codexFile)!;
  assert.equal(elsewhere.backups.length, 1);
  await assert.rejects(service.save(other, codexFile, global.revision, "stale", { unlockGlobal: true }), InstructionConflict);
  const restored = await service.restore(other, codexFile, elsewhere.revision, elsewhere.backups[0].id, { unlockGlobal: true });
  assert.equal(fs.readFileSync(codexFile, "utf8"), "global rules\r\n");
  assert.equal(restored.backups.length, 2);

  await assert.rejects(service.save(folder, claudeFile, null, "new", { unlockGlobal: true }), /配置文件夹不存在/);
  assert.equal(fs.existsSync(claude), false);
  fs.mkdirSync(claude);
  await service.save(folder, claudeFile, null, "created", { unlockGlobal: true });
  assert.equal(fs.readFileSync(claudeFile, "utf8"), "created");
});

test("a global config folder reached through a linked parent can be unlocked, but a linked global file stays read-only", async t => {
  const { folder, service, home, files } = fixture(t);
  const real = path.join(home, "dotfiles-codex");
  fs.mkdirSync(real);
  fs.symlinkSync(real, path.join(home, ".codex"), "junction");
  const codexFile = path.join(home, ".codex", "AGENTS.md");
  fs.writeFileSync(path.join(real, "AGENTS.md"), "linked folder");
  const global = (await files()).find(f => f.path === codexFile)!;
  assert.equal(global.unlockable, true);
  await service.save(folder, codexFile, global.revision, "edited", { unlockGlobal: true });
  assert.equal(fs.readFileSync(path.join(real, "AGENTS.md"), "utf8"), "edited");
  assert.equal(fs.lstatSync(path.join(home, ".codex")).isSymbolicLink(), true);

  const claude = path.join(home, ".claude");
  fs.mkdirSync(claude);
  fs.writeFileSync(path.join(real, "CLAUDE.md"), "source");
  fs.symlinkSync(path.join(real, "CLAUDE.md"), path.join(claude, "CLAUDE.md"));
  const linked = (await files()).find(f => f.path === path.join(claude, "CLAUDE.md"))!;
  assert.equal(linked.unlockable, false);
  await assert.rejects(service.save(folder, linked.path, linked.revision, "x", { unlockGlobal: true }), /链接/);
});
