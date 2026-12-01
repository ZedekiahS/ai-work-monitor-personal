import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { MigrationEntry } from "../core/environment-migration.js";
import { MigrationInventory } from "../server/migration-inventory.js";
import { MigrationConflict, MigrationRestore } from "../server/migration-restore.js";

const encode = (s: string | Buffer) => Buffer.from(s).toString("base64");
const bundle = (...items: MigrationEntry[]) => ({ format: "ai-work-environment", version: 1, items, mcp: [] });
const instruction = (name = "AGENTS.md", data = "new\n"): MigrationEntry => ({
  kind: "instruction", scope: "project", root: ".", name, files: [{ path: name, data: encode(data) }],
});
function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-migration-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, "workspace"), home = path.join(dir, "user");
  fs.mkdirSync(project); fs.mkdirSync(home);
  return { dir, project, home, restore: new MigrationRestore(new MigrationInventory(home, {})) };
}

test("restore binds the preview to selected items and replays a successful request without writing again", t => {
  const { project, home, restore } = fixture(t);
  const a = instruction(), b = { ...instruction("CLAUDE.md"), root: ".claude", scope: "user" as const };
  fs.writeFileSync(path.join(project, a.name), "old\n");
  const p = restore.preview(project, bundle(a, b));
  assert.deepEqual(p.items.map(i => i.status), ["changed", "new"]);
  assert.equal(p.items[0].files[0].before, "old\n"); assert.equal(p.items[0].files[0].after, "new\n");
  assert.equal(p.items[1].destination, path.join(home, ".claude", "CLAUDE.md"));
  assert.throws(() => restore.apply(p.token, [p.items[0].id], false), /确认覆盖/);
  assert.throws(() => restore.apply(p.token, ["forged"], true), /当前预览/);
  a.files[0].data = encode("changed after preview");
  const ids = [p.items[0].id];
  assert.deepEqual(restore.apply(p.token, ids, true), { restored: 1, unchanged: 0 });
  assert.equal(fs.readFileSync(path.join(project, a.name), "utf8"), "new\n");
  assert.equal(fs.existsSync(path.join(home, ".claude")), false);
  fs.writeFileSync(path.join(project, a.name), "external edit");
  assert.deepEqual(restore.apply(p.token, ids, true), { restored: 1, unchanged: 0 });
  assert.equal(fs.readFileSync(path.join(project, a.name), "utf8"), "external edit");
  assert.throws(() => restore.apply(p.token, [p.items[1].id], true), MigrationConflict);
});

test("a changed target invalidates the entire selected batch, and expired previews reject writes", t => {
  const { project, restore } = fixture(t);
  const p = restore.preview(project, bundle(instruction(), instruction("CLAUDE.md")));
  fs.writeFileSync(path.join(project, "CLAUDE.md"), "external edit");
  assert.throws(() => restore.apply(p.token, p.items.map(i => i.id), true), MigrationConflict);
  assert.equal(fs.existsSync(path.join(project, "AGENTS.md")), false);
  assert.equal(fs.readFileSync(path.join(project, "CLAUDE.md"), "utf8"), "external edit");
  const p2 = restore.preview(project, bundle(instruction()));
  const later = Date.now() + 610_000;
  t.mock.method(Date, "now", () => later);
  assert.throws(() => restore.apply(p2.token, [p2.items[0].id], true), /失效/);
  assert.equal(fs.existsSync(path.join(project, "AGENTS.md")), false);
});

test("Skills merge only selected package files, preserve extra target files and report binary differences", t => {
  const { project, restore } = fixture(t);
  const dir = path.join(project, ".agents", "skills", "review");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), "# Original");
  fs.writeFileSync(path.join(dir, "keep.txt"), "keep");
  const skill: MigrationEntry = { kind: "skill", scope: "project", root: ".agents/skills", name: "review", files: [
    { path: "SKILL.md", data: encode("# Imported") }, { path: "assets/icon.bin", data: encode(Buffer.from([1, 0, 255])) },
  ] };
  const p = restore.preview(project, bundle(skill));
  assert.equal(p.items[0].status, "changed");
  assert.match(p.items[0].files[1].summary!, /二进制/);
  assert.equal(p.items[0].files[1].after, undefined);
  assert.deepEqual(restore.apply(p.token, [p.items[0].id], true), { restored: 1, unchanged: 0 });
  assert.equal(fs.readFileSync(path.join(dir, "keep.txt"), "utf8"), "keep");
  assert.deepEqual(fs.readFileSync(path.join(dir, "assets/icon.bin")), Buffer.from([1, 0, 255]));
  const same = restore.preview(project, bundle(skill));
  assert.deepEqual(restore.apply(same.token, [same.items[0].id], false), { restored: 0, unchanged: 1 });
});

test("restore rejects malformed bytes and leaves blocked links, path traversal and duplicate targets untouched", t => {
  const { project, dir, restore } = fixture(t);
  assert.throws(() => restore.preview(project, { ...bundle(), version: 2 }), /受支持/);
  assert.throws(() => restore.preview(project, bundle(instruction(), instruction())), /重复/);
  const bad = instruction();
  bad.files[0].data = "AA===";
  assert.throws(() => restore.preview(project, bundle(bad)), /编码/);
  bad.files[0].data = "/w==";
  assert.throws(() => restore.preview(project, bundle(bad)), /UTF-8/);
  const external = path.join(dir, "outside");
  fs.writeFileSync(external, "outside");
  fs.linkSync(external, path.join(project, "AGENTS.md"));
  const p = restore.preview(project, bundle(instruction(), { ...instruction("CLAUDE.md"), root: "../" }));
  assert.deepEqual(p.items.map(i => i.status), ["blocked", "blocked"]);
  assert.throws(() => restore.apply(p.token, [p.items[0].id], true));
  assert.equal(fs.readFileSync(external, "utf8"), "outside");
  const empty = restore.preview(project, bundle(instruction("CLAUDE.md")));
  fs.linkSync(external, path.join(project, "CLAUDE.md"));
  assert.throws(() => restore.apply(empty.token, [empty.items[0].id], true), MigrationConflict);
  assert.equal(fs.readFileSync(external, "utf8"), "outside");
});

test("write failure partway through a batch rolls back earlier replacements and additions", t => {
  const { project, restore } = fixture(t);
  fs.writeFileSync(path.join(project, "AGENTS.md"), "original");
  const p = restore.preview(project, bundle(instruction(), instruction("CLAUDE.md"), instruction("CLAUDE.local.md")));
  const link = fs.linkSync;
  t.mock.method(fs, "linkSync", (from: string, to: string) => {
    if (path.basename(to) === "CLAUDE.local.md") throw Error("simulated device error");
    link(from, to);
  });
  assert.throws(() => restore.apply(p.token, p.items.map(i => i.id), true), /device error/);
  assert.deepEqual(fs.readdirSync(project), ["AGENTS.md"]);
  assert.equal(fs.readFileSync(path.join(project, "AGENTS.md"), "utf8"), "original");
});

test("rollback preserves an intervening external edit and keeps the original contents for recovery", t => {
  const { project, restore } = fixture(t);
  const dest = path.join(project, "AGENTS.md");
  fs.writeFileSync(dest, "original");
  const p = restore.preview(project, bundle(instruction(), instruction("CLAUDE.md")));
  const link = fs.linkSync;
  t.mock.method(fs, "linkSync", (from: string, to: string) => {
    if (path.basename(to) === "CLAUDE.md") {
      fs.writeFileSync(dest, "an edit made after publication");
      throw Error("simulated device error");
    }
    link(from, to);
  });
  assert.throws(() => restore.apply(p.token, p.items.map(i => i.id), true), /手动核对/);
  assert.equal(fs.readFileSync(dest, "utf8"), "an edit made after publication");
  assert.equal(fs.existsSync(path.join(project, "CLAUDE.md")), false);
  const saved = fs.readdirSync(project).filter(name => name.startsWith(".aiwm-restore-"));
  assert.equal(saved.length, 1);
  assert.equal(fs.readFileSync(path.join(project, saved[0], "previous"), "utf8"), "original");
});
