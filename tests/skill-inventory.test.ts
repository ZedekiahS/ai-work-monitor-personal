import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SkillInventory } from "../server/skill-inventory.js";
import { skillManifestName } from "../core/skill-metadata.js";

function fixture(t: TestContext) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-skills-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, "project"), home = path.join(dir, "home");
  fs.mkdirSync(folder);
  fs.mkdirSync(home);
  return { folder, home, dir, service: new SkillInventory(home, {}) };
}

function install(base: string, rel: string, text = "local instructions") {
  const dir = path.join(base, rel);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), text);
  return dir;
}

test("local bundle inventory distinguishes copies and merges physical aliases across clients and scopes", t => {
  const { home, folder, service } = fixture(t);
  const original = install(home, ".agents/skills/review");
  const copy = install(folder, ".kimi-code/skills/review");
  const claude = path.join(folder, ".claude/skills");
  fs.mkdirSync(claude, { recursive: true });
  fs.symlinkSync(original, path.join(claude, "review"), "junction");
  install(home, ".codex/skills/.system/creator");
  install(folder, ".kimi-code/skills/.hidden-transaction");
  const user = service.scan();
  assert.equal(user.folder, null);
  assert.deepEqual(user.skills.map(item => item.name), ["creator", "review"]);
  const all = service.scan(folder);
  assert.deepEqual(all.issues, []);
  assert.equal(all.skills.length, 3);
  const source = all.skills.find(item => item.path === original)!;
  assert.deepEqual(source.locations.map(item => [item.scope, item.agents]), [
    ["global", ["codex", "kimi-code", "deepseek-harness"]], ["project", ["claude-code"]],
  ]);
  assert.equal(all.skills.find(item => item.path === copy)!.locations.length, 1);
  assert.equal(service.preview(folder, source.id).text, "local instructions");
});

test("nested projects see inherited repo roots with client-specific scopes and only writable selected folders", t => {
  const { home, folder } = fixture(t);
  fs.mkdirSync(path.join(folder, ".git"));
  const sub = path.join(folder, "src", "frontend");
  fs.mkdirSync(sub, { recursive: true });
  const override = path.join(home, "dedicated");
  const service = new SkillInventory(home, { KIMI_CODE_HOME: override, DSH_AGENTS_HOME: override });
  const roots = service.roots(sub).roots;
  assert.deepEqual(roots.find(item => item.path === path.join(override, "skills"))!.agents, ["kimi-code", "deepseek-harness"]);
  assert.deepEqual(roots.filter(item => item.importable).map(item => [item.path, item.agents]), [
    [path.join(sub, ".agents/skills"), ["codex"]], [path.join(sub, ".claude/skills"), ["claude-code"]],
  ]);
  assert.deepEqual(roots.find(item => item.path === path.join(folder, ".agents/skills"))!.agents, ["codex", "kimi-code", "deepseek-harness"]);
  assert.ok(service.roots(home).roots.every(item => !item.importable));
  fs.mkdirSync(override);
  assert.ok(service.roots(override).roots.every(item => !item.importable));
  assert.throws(() => service.scan("relative"), /完整路径/);
});

test("display and import share bounded simple frontmatter names and distinguish unsupported names from absent ones", t => {
  const { folder, home, service } = fixture(t);
  install(home, ".codex/skills/cached-release", "\ufeff---\r\nname: 'review-request' # common scalar\r\n---\r\nHello");
  const base = install(folder, ".agents/skills/fallback", "---\nname: |\n  complex\n---\n");
  assert.deepEqual(service.scan(folder).skills.map(item => item.name), ["fallback", "review-request"]);
  assert.equal(skillManifestName("name: just-a-body"), undefined);
  assert.equal(skillManifestName("---\nmetadata:\n  name: nested\n---\n"), undefined);
  assert.equal(skillManifestName(fs.readFileSync(path.join(base, "SKILL.md"), "utf8")), null);
  assert.equal(skillManifestName("---\nname: valid\nname: duplicate\n---\n"), null);
  assert.equal(skillManifestName("---\nname: truncated"), null);
  assert.equal(skillManifestName('---\n"name": ../escape\n---\n'), null);
});

test("preview enumerates resources within the selected bundle and protects linked, hidden, and oversized content", t => {
  const { folder, dir, service } = fixture(t);
  const bundle = install(folder, ".agents/skills/review");
  const docs = path.join(bundle, "references");
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, "guide.md"), "read only");
  fs.writeFileSync(path.join(bundle, ".env"), "private");
  fs.writeFileSync(path.join(bundle, "asset.bin"), Buffer.from([0, 255]));
  fs.writeFileSync(path.join(bundle, "huge.md"), Buffer.alloc(1024 * 1024 + 1));
  const outside = path.join(dir, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.txt"), "outside");
  fs.linkSync(path.join(outside, "secret.txt"), path.join(bundle, "hard.txt"));
  fs.symlinkSync(outside, path.join(bundle, "linked"), "junction");
  const { id } = service.scan(folder).skills[0];
  const detail = service.preview(folder, id, "references/guide.md");
  assert.equal(detail.text, "read only");
  assert.deepEqual(detail.files, ["SKILL.md", "asset.bin", "hard.txt", "huge.md", "references/guide.md"]);
  for (const escape of ["../outside/secret.txt", ".env", "linked/secret.txt", path.join(outside, "secret.txt")])
    assert.throws(() => service.preview(folder, id, escape), /文件列表/);
  for (const denied of ["asset.bin", "hard.txt", "huge.md"]) {
    const result = service.preview(folder, id, denied);
    assert.equal(result.text, null);
    assert.ok(result.issue);
  }
  fs.renameSync(path.join(bundle, "SKILL.md"), path.join(bundle, "other.md"));
  assert.throws(() => service.preview(folder, id), /已移除/);
});

test("project links cannot import into a different root, and external package aliases expose only the manifest", t => {
  const { folder, home, dir, service } = fixture(t);
  const original = install(dir, "outside/docs");
  fs.writeFileSync(path.join(original, "unrelated.txt"), "private");
  const root = path.join(folder, ".claude/skills");
  fs.mkdirSync(root, { recursive: true });
  fs.symlinkSync(original, path.join(root, "book"), "junction");
  fs.mkdirSync(path.join(home, ".agents"));
  fs.symlinkSync(path.join(home, ".agents"), path.join(folder, ".agents"), "junction");
  const scan = service.scan(folder);
  assert.equal(scan.roots.find(item => item.path === path.join(folder, ".agents/skills"))!.importable, false);
  assert.deepEqual(service.preview(folder, scan.skills[0].id).files, ["SKILL.md"]);
  assert.throws(() => service.preview(folder, scan.skills[0].id, "unrelated.txt"), /文件列表/);
});
