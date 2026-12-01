import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { MigrationInventory } from "../server/migration-inventory.js";
import { migrationId, type MigrationEntry } from "../core/environment-migration.js";

function setup(t: TestContext) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-migrate-inventory-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "user"), project = path.join(dir, "project");
  fs.mkdirSync(home); fs.mkdirSync(project);
  return { dir, home, project, inventory: new MigrationInventory(home, {}) };
}
function write(base: string, relative: string, bytes: string | Buffer) {
  const file = path.join(base, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return file;
}

test("portable backup selects exact project and user files and remaps overridden agent homes", t => {
  const { dir, home, project } = setup(t);
  const fromConfig = path.join(dir, "source-codex"), toConfig = path.join(dir, "new-codex");
  const inventory = new MigrationInventory(home, { CODEX_HOME: fromConfig });
  write(fromConfig, "AGENTS.md", "project-independent\r\n");
  write(fromConfig, "auth.json", "PRIVATE_AUTH_SECRET");
  write(project, ".env", "PRIVATE_ENV_SECRET");
  write(project, "AGENTS.md", "local");
  write(project, ".agents/skills/cards/SKILL.md", "# cards\n");
  const asset = Buffer.from([0, 1, 213, 255]);
  write(project, ".agents/skills/cards/images/icon.bin", asset);
  write(home, ".codex/skills/.system/stock/SKILL.md", "not portable");
  const scanned = inventory.scan(project);
  assert.deepEqual(scanned.warnings, []);
  assert.equal(scanned.items.length, 3);
  const skill = scanned.items.find(i => i.kind === "skill")!;
  assert.equal(skill.fileCount, 2);
  assert.ok(skill.agents.includes("kimi-code"));
  assert.ok(skill.agents.includes("deepseek-harness"));
  const user = scanned.items.find(i => i.scope === "user")!;
  assert.equal(user.root, ".codex");
  const entries = inventory.pack(project, [skill.id, user.id]);
  assert.deepEqual(entries[0].files.find(f => f.path === "images/icon.bin"), { path: "images/icon.bin", data: asset.toString("base64") });
  assert.ok(!JSON.stringify(entries).includes(dir));
  assert.equal(entries[1].files[0].data, Buffer.from("project-independent\r\n").toString("base64"));
  const other = new MigrationInventory(home, { CODEX_HOME: toConfig });
  assert.equal(other.targets(null, entries[1]).files[0].destination, path.join(toConfig, "AGENTS.md"));
  assert.throws(() => other.targets(null, entries[0]), /项目/);
  assert.deepEqual(inventory.scan(null).items.map(i => i.id), [user.id]);
});

test("unsafe packages are omitted as a whole and are checked again at export", t => {
  const { home, inventory } = setup(t);
  const rel = ".agents/skills/notes";
  write(home, rel + "/SKILL.md", "# notes");
  const { items } = inventory.scan("");
  assert.equal(items.length, 1);
  write(home, rel + "/nested/.env.local", "PRIVATE");
  assert.throws(() => inventory.pack("", [items[0].id]), /凭据/);
  const current = inventory.scan("");
  assert.equal(current.items.length, 0);
  assert.ok(current.warnings.some(w => w.includes("notes")));
  const manifest = write(home, ".claude/skills/bad/SKILL.md", Buffer.from([0, 255]));
  assert.ok(inventory.scan(null).warnings.some(w => w.includes("bad")));
  fs.writeFileSync(manifest, "ok");
  write(home, ".claude/skills/bad/.git/config", "config");
  assert.ok(inventory.scan(null).items.some(i => i.name === "bad"));
});

test("inverse mapping enforces registered instruction paths and portable complete skill layouts", t => {
  const { project, home, inventory } = setup(t);
  const instruction: MigrationEntry = { kind: "instruction", scope: "project", root: ".", name: "AGENTS.md",
    files: [{ path: "AGENTS.md", data: "eA==" }] };
  assert.equal(inventory.targets(project, instruction).files[0].destination, path.join(project, "AGENTS.md"));
  assert.throws(() => inventory.targets(project, { ...instruction, name: "settings.json" }));
  assert.throws(() => inventory.targets(project, { ...instruction, files: [{ path: "../AGENTS.md", data: "" }] }));
  assert.throws(() => inventory.targets(home, instruction));
  const skill: MigrationEntry = { kind: "skill", scope: "project", root: ".claude/skills", name: "tools",
    files: [{ path: "SKILL.md", data: "eA==" }] };
  for (const name of ["../escape", "dir\\file", "aux.html", "foo:stream", ".git/config", "id_rsa",
    "f. ", "/tmp/item", "GIT~1/config", "nested/.env", "SKILL.md/sub"]) {
    assert.throws(() => inventory.targets(project, { ...skill, files: [...skill.files, { path: name, data: "" }] }), name);
  }
  for (const pair of [["Docs/a", "docs/b"], ["x/y", "x"], ["SKILL.MD", "notes"]]) {
    assert.throws(() => inventory.targets(project, { ...skill, files: [...skill.files, ...pair.map(p => ({ path: p, data: "" }))] }));
  }
  assert.throws(() => inventory.targets(project, { ...skill, files: [{ path: "guide.md", data: "" }] }));
  assert.throws(() => inventory.pack(project, [migrationId({ ...skill, root: "./.git" })]));
  const privateHome = path.join(project, ".claude");
  const configured = new MigrationInventory(home, { CLAUDE_CONFIG_DIR: privateHome });
  write(privateHome, "CLAUDE.md", "user scope");
  const rules = configured.scan(project).items.filter(item => item.name === "CLAUDE.md");
  assert.deepEqual(rules.map(r => r.scope), ["user"]);
  assert.throws(() => configured.targets(project, { ...instruction, root: ".claude", name: "CLAUDE.md",
    files: [{ path: "CLAUDE.md", data: "eA==" }] }));
});

test("linked source and destination locations cannot move data across scopes", t => {
  const { dir, project, home, inventory } = setup(t);
  const external = path.join(dir, "outside");
  write(external, "guide/SKILL.md", "external");
  fs.mkdirSync(path.join(project, ".agents"));
  fs.symlinkSync(external, path.join(project, ".agents", "skills"), "junction");
  assert.ok(!inventory.scan(project).items.some(i => i.name === "guide"));
  const part: MigrationEntry = { kind: "skill", scope: "project", root: ".agents/skills", name: "guide",
    files: [{ path: "SKILL.md", data: "eA==" }] };
  assert.throws(() => inventory.targets(project, part), /链接|未登记/);
  const secret = write(home, "private.txt", "private");
  fs.linkSync(secret, path.join(project, "AGENTS.md"));
  assert.ok(!inventory.scan(project).items.some(i => i.kind === "instruction"));
  assert.throws(() => inventory.targets(project, { kind: "instruction", scope: "project", root: ".", name: "AGENTS.md",
    files: [{ path: "AGENTS.md", data: "eA==" }] }), /链接/);
});

test("Git metadata and dependencies are omitted at any depth, including worktree pointers and junctions", t => {
  const { dir, home, inventory } = setup(t);
  const root = path.join(home, ".agents/skills/portable");
  const kept = ["SKILL.md", ".gitignore", "package-lock.json", "plugin/guide.md", "node_modules.md", ".github/note"];
  for (const name of kept) write(root, name, "retain " + name);
  write(root, ".git/config", "local Git metadata");
  write(root, "plugin/.GIT", "gitdir: outside");
  const dependency = write(root, "plugin/node_modules/library/data", "");
  fs.truncateSync(dependency, 17 * 1024 * 1024);
  const external = path.join(dir, "external");
  write(external, ".env", "do not follow");
  fs.symlinkSync(external, path.join(root, "NODE_MODULES"), "junction");
  fs.mkdirSync(path.join(root, "sub"));
  fs.symlinkSync(external, path.join(root, "sub", ".git"), "junction");
  const scan = inventory.scan(null);
  assert.deepEqual(scan.warnings, []);
  assert.equal(scan.items.length, 1);
  assert.equal(scan.items[0].fileCount, kept.length);
  const [entry] = inventory.pack(null, [scan.items[0].id]);
  assert.deepEqual(entry.files.map(f => [f.path, Buffer.from(f.data, "base64").toString()]),
    kept.sort().map(name => [name, "retain " + name]));
  assert.equal(inventory.targets(null, entry).files.length, kept.length);
  for (const p of [".git", "plugin/.GIT/config", "node_modules/pkg/x.js", "nested/NODE_MODULES"]) {
    assert.throws(() => inventory.targets(null, { ...entry, files: [...entry.files, { path: p, data: "" }] }), p);
  }
});
