import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { SkillImporter, SkillImportConflict } from "../server/skill-import.js";

function setup(t: TestContext) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-skill-import-"));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const source = path.join(temporary, "example-skill"), root = path.join(temporary, "project", ".agents", "skills");
  const destination = path.join(root, "example-skill");
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, "SKILL.md"), "# New skill\n");
  return { source, root, destination, temporary, importer: new SkillImporter() };
}

test("new imports stage the documented package and binary companions once, after preview", t => {
  const { source, root, destination, importer } = setup(t);
  fs.mkdirSync(path.join(source, "images"));
  fs.writeFileSync(path.join(source, "images", "example.png"), Buffer.from([0, 255, 10]));
  fs.mkdirSync(path.join(source, ".git"));
  fs.writeFileSync(path.join(source, ".git", "config"), "private remote");
  fs.writeFileSync(path.join(source, ".env"), "EXAMPLE=value");
  const preview = importer.preview(source, root);
  assert.equal(preview.exists, false);
  assert.equal(fs.existsSync(root), false);
  assert.equal(preview.destination, destination);
  assert.equal(preview.changes.find(d => d.path === "SKILL.md")?.after, "# New skill\n");
  assert.match(preview.changes.find(d => d.path === "images/example.png")!.summary!, /3 B/);
  assert.equal(preview.changes.find(d => d.path === "images/example.png")?.after, undefined);
  assert.equal(preview.changes.find(d => d.path === ".env")?.after, "EXAMPLE=value");
  assert.deepEqual(importer.apply(preview.token, false), { destination });
  assert.deepEqual(fs.readFileSync(path.join(destination, "images", "example.png")), Buffer.from([0, 255, 10]));
  assert.equal(fs.existsSync(path.join(destination, ".git")), false);
  assert.equal(fs.readFileSync(path.join(destination, ".env"), "utf8"), "EXAMPLE=value");
  assert.throws(() => importer.apply(preview.token, true), SkillImportConflict);
});

test("declared Skill name identifies existing installations despite a renamed download folder", t => {
  const { source, root, importer } = setup(t);
  const destination = path.join(root, "report");
  fs.mkdirSync(destination, { recursive: true });
  fs.writeFileSync(path.join(destination, "SKILL.md"), "old report");
  const manifest = path.join(source, "SKILL.md");
  fs.writeFileSync(manifest, "---\nname: report\ndescription: A report\n---\nnew report");
  const preview = importer.preview(source, root);
  assert.equal(preview.exists, true);
  assert.equal(preview.name, "report");
  assert.equal(preview.destination, destination);
  assert.throws(() => importer.apply(preview.token, false), /确认覆盖/);
  for (const invalid of ["../elsewhere", "a/b", "con", "[]"]) {
    fs.writeFileSync(manifest, `---\nname: ${invalid}\n---\nBody`);
    assert.throws(() => importer.preview(source, root), /名称/);
  }
  assert.equal(fs.readFileSync(path.join(destination, "SKILL.md"), "utf8"), "old report");
});

test("replacement previews the old text, new text and removed files; requires explicit overwrite", t => {
  const { source, root, destination, importer } = setup(t);
  fs.mkdirSync(destination, { recursive: true });
  fs.writeFileSync(path.join(destination, "SKILL.md"), "old skill");
  fs.writeFileSync(path.join(destination, "old.txt"), "only in old");
  const preview = importer.preview(source, root);
  assert.equal(preview.exists, true);
  const manifest = preview.changes.find(d => d.path === "SKILL.md")!;
  assert.equal(manifest.status, "modified");
  assert.equal(manifest.before, "old skill");
  assert.equal(manifest.after, "# New skill\n");
  assert.equal(preview.changes.find(d => d.path === "old.txt")?.status, "removed");
  assert.throws(() => importer.apply(preview.token, false), /确认覆盖/);
  assert.equal(fs.readFileSync(path.join(destination, "old.txt"), "utf8"), "only in old");
  importer.apply(preview.token, true);
  assert.equal(fs.readFileSync(path.join(destination, "SKILL.md"), "utf8"), "# New skill\n");
  assert.equal(fs.existsSync(path.join(destination, "old.txt")), false);
  assert.deepEqual(fs.readdirSync(root), ["example-skill"]);
});

test("edits to either package or another completed import invalidate outstanding previews", t => {
  const { source, root, destination, importer } = setup(t);
  const first = importer.preview(source, root);
  fs.writeFileSync(path.join(source, "notes"), "added since preview");
  assert.throws(() => importer.apply(first.token, false), SkillImportConflict);
  assert.equal(fs.existsSync(root), false);
  const stale = importer.preview(source, root), effective = importer.preview(source, root);
  importer.apply(effective.token, false);
  assert.throws(() => importer.apply(stale.token, true), SkillImportConflict);
  const pending = importer.preview(source, root);
  fs.writeFileSync(path.join(destination, "notes"), "edited by hand");
  assert.throws(() => importer.apply(pending.token, true), SkillImportConflict);
  assert.equal(fs.readFileSync(path.join(destination, "notes"), "utf8"), "edited by hand");
});

test("cannot write through a linked ancestor, import a linked subtree or expose a hard-linked file", t => {
  const { source, root, temporary, importer } = setup(t);
  const outside = path.join(temporary, "outside");
  fs.mkdirSync(outside);
  const link = path.join(source, "scripts");
  fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => importer.preview(source, root), /链接/);
  fs.unlinkSync(link);
  fs.writeFileSync(path.join(outside, "confidential"), "secret");
  fs.linkSync(path.join(outside, "confidential"), path.join(source, "notes.txt"));
  assert.throws(() => importer.preview(source, root), /链接/);
  fs.unlinkSync(path.join(source, "notes.txt"));
  const pending = importer.preview(source, root);
  fs.symlinkSync(outside, path.join(temporary, "project"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => importer.apply(pending.token, false), (error: Error) => {
    assert.ok(error instanceof SkillImportConflict);
    assert.match(error.message, /目标路径包含链接/);
    return true;
  });
  assert.deepEqual(fs.readdirSync(outside), ["confidential"]);
});

test("linked or non-directory source ancestors are identified before writing", t => {
  const { root, temporary, importer } = setup(t);
  const downloads = path.join(temporary, "downloads"), linked = path.join(temporary, "shortcut");
  const bundle = path.join(downloads, "report");
  fs.mkdirSync(bundle, { recursive: true });
  fs.writeFileSync(path.join(bundle, "SKILL.md"), "# Reports");
  fs.symlinkSync(downloads, linked, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => importer.preview(path.join(linked, "report"), root), (error: Error) => {
    assert.match(error.message, /来源路径包含链接/);
    assert.ok(error.message.includes(linked));
    return true;
  });
  assert.throws(() => importer.preview(path.join(bundle, "SKILL.md", "report"), root), /来源路径中有非目录项/);
  assert.equal(importer.preview(bundle, root).exists, false);
  assert.equal(fs.existsSync(root), false);
});

test("overlap, unmanaged target directories, and oversize packages are rejected before writing", t => {
  const { source, root, destination, importer } = setup(t);
  assert.throws(() => importer.preview(source, path.join(source, ".agents", "skills")), /重叠/);
  fs.mkdirSync(destination, { recursive: true });
  fs.writeFileSync(path.join(destination, "documents.txt"), "unrelated");
  assert.throws(() => importer.preview(source, root), /SKILL.md/);
  fs.writeFileSync(path.join(source, "too-large"), "");
  fs.truncateSync(path.join(source, "too-large"), 16 * 1024 * 1024 + 1);
  assert.throws(() => importer.preview(source, root), /16 MB/);
  assert.equal(fs.readFileSync(path.join(destination, "documents.txt"), "utf8"), "unrelated");
});

test("macOS temp aliases cannot disguise overlapping source and target packages", { skip: process.platform !== "darwin" }, t => {
  const base = fs.mkdtempSync("/tmp/aiwm-alias-skill-");
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const source = path.join(base, "demo");
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, "SKILL.md"), "# demo");
  const physicalSource = fs.realpathSync.native(source);
  assert.throws(() => new SkillImporter().preview(source, path.join(physicalSource, "nested")), /重叠/);
  assert.throws(() => new SkillImporter().preview(physicalSource, path.join(source, "nested")), /重叠/);
});

test("a failed publish restores the previous complete package and removes staging files", t => {
  const { source, root, destination, importer } = setup(t);
  fs.mkdirSync(destination, { recursive: true });
  fs.writeFileSync(path.join(destination, "SKILL.md"), "old text");
  const pending = importer.preview(source, root);
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from: string, to: string) => {
    if (path.basename(from) === "next") throw Error("publish failed");
    rename(from, to);
  });
  assert.throws(() => importer.apply(pending.token, true), /publish failed/);
  assert.equal(fs.readFileSync(path.join(destination, "SKILL.md"), "utf8"), "old text");
  assert.deepEqual(fs.readdirSync(root), ["example-skill"]);
});
