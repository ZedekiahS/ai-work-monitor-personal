import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { captureRuntimeStart } from "../server/runtime-info.js";

function fixture(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-runtime-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  function pkg(root: string, gitHead?: string) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "1.2.3", gitHead }));
  }
  function git(...args: string[]) {
    return execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-C", dir, ...args], {
      windowsHide: true, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(dir, "fixture.gitconfig") },
    }).trim();
  }
  return { dir, pkg, git };
}

test("startup captures the source HEAD only once and treats build provenance independently", t => {
  const { dir, pkg, git } = fixture(t);
  pkg(dir);
  git("init", "--quiet", "-b", "initial");
  git("add", "package.json");
  git("commit", "--quiet", "-m", "first");
  const first = git("rev-parse", "HEAD");
  const manifest = path.join(dir, "dist", "core", "build-info.json");
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(manifest, JSON.stringify({ commit: first, dirty: true }));
  git("switch", "--quiet", "-c", "new-branch");
  git("commit", "--quiet", "--allow-empty", "-m", "second");
  const second = git("rev-parse", "HEAD");
  const startup = captureRuntimeStart(dir);
  assert.equal(startup.root, dir);
  assert.equal(startup.kind, "source");
  assert.equal(startup.version, "1.2.3");
  assert.equal(startup.commit, second);
  assert.equal(startup.branch, "new-branch");
  assert.equal(startup.buildCommit, first);
  assert.equal(startup.buildDirty, true);
  const dev = captureRuntimeStart(dir, "source", false);
  assert.equal(dev.commit, second);
  assert.equal(dev.buildCommit, null);
  assert.equal(dev.buildDirty, null);
  assert.ok(Number.isFinite(Date.parse(startup.startedAt)));

  const worktree = path.join(dir, "detached");
  git("worktree", "add", "--quiet", "--detach", worktree, first);
  const other = captureRuntimeStart(worktree);
  assert.equal(other.commit, first);
  assert.equal(other.branch, null);
  assert.equal(other.buildCommit, null);
  git("switch", "--quiet", "initial");
  assert.equal(startup.commit, second);
  assert.equal(startup.branch, "new-branch");
  assert.equal(captureRuntimeStart(dir).commit, first);

  const archive = path.join(dir, "source-archive");
  pkg(archive);
  assert.equal(captureRuntimeStart(archive).commit, null);
});

test("installed layouts report only a validated package or build revision", t => {
  const { dir, pkg } = fixture(t);
  const root = path.join(dir, "resources", "app");
  pkg(root, "unexpected");
  fs.mkdirSync(path.join(dir, "resources", "runtime"));
  fs.writeFileSync(path.join(dir, "resources", "runtime", "node.exe"), "");
  assert.equal(captureRuntimeStart(root).kind, "installed");
  assert.equal(captureRuntimeStart(root).commit, null);
  const hash = "b".repeat(40);
  pkg(root, hash);
  assert.equal(captureRuntimeStart(root).commit, hash);
  const file = path.join(root, "dist", "core", "build-info.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const invalid of ['{broken', '{"commit":"abc","dirty":false}', JSON.stringify({ commit: hash, dirty: "false" })]) {
    fs.writeFileSync(file, invalid);
    assert.equal(captureRuntimeStart(root).buildCommit, null);
    assert.equal(captureRuntimeStart(root).buildDirty, null);
  }
  const build = "a".repeat(64);
  fs.writeFileSync(file, JSON.stringify({ commit: build, dirty: null }));
  const archived = captureRuntimeStart(root);
  assert.equal(archived.buildCommit, build);
  assert.equal(archived.buildDirty, null);
  fs.writeFileSync(file, JSON.stringify({ commit: build, dirty: false }));
  const info = captureRuntimeStart(root);
  assert.equal(info.branch, null);
  assert.equal(info.commit, build);
  assert.equal(info.buildCommit, build);
  assert.equal(info.buildDirty, false);
});
