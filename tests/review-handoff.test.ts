import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { inspectHandoff, readHandoffDiff } from "../server/review-handoff.js";

function setup(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-handoff-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8", windowsHide: true,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(dir, ".git", "fixture.gitconfig") },
    }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "local@example.test");
  git("config", "user.name", "Local");
  git("config", "core.autocrlf", "false");
  git("config", "commit.gpgsign", "false");
  const write = (file: string, value: string | Buffer) => {
    const full = path.join(dir, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, value);
  };
  return { dir, git, write };
}

test("handoff opens an unborn repository and reads only the index or selected commit", async t => {
  const { dir, git, write } = setup(t);
  assert.deepEqual(await inspectHandoff(dir), {
    folder: fs.realpathSync.native(dir), project: path.basename(dir), revision: "staged", commits: [], files: [],
  });
  write("changed.ts", "original staged content\n");
  git("add", "changed.ts");
  write("changed.ts", "different worktree content\n");
  write("untracked.ts", "private untracked content\n");
  assert.deepEqual((await inspectHandoff(dir)).files, [{ path: "changed.ts", status: "A" }]);
  const staged = await readHandoffDiff(dir, "staged", ["changed.ts"]);
  assert.match(staged.diff, /\+original staged content/);
  assert.doesNotMatch(staged.diff, /different worktree|private untracked/);
  await assert.rejects(readHandoffDiff(dir, "staged", ["untracked.ts"]), /清单/);
  git("commit", "-qm", "first");
  const root = git("rev-parse", "HEAD");
  assert.equal((await inspectHandoff(dir)).revision, root);
  git("add", "changed.ts");
  git("commit", "-qm", "second");
  assert.match((await readHandoffDiff(dir, root, ["changed.ts"])).diff, /\+original staged content/);
  assert.deepEqual((await inspectHandoff(dir)).commits.map(c => c.subject), ["second", "first"]);
});

test("handoff uses literal file selections and rejects directories, special files and binary content", async t => {
  const { dir, git, write } = setup(t);
  write("src/[a].ts", "literal bracket file\n");
  write("src/a.ts", "must not appear\n");
  write("src/中文 文件.ts", "Unicode path\n");
  write(".env.local", "SHOULD_NOT_EXPORT\n");
  write("credentials.pem", "SHOULD_NOT_EXPORT\n");
  write("dep/node_modules/pkg/a.js", "dependency\n");
  write("data.bin", Buffer.from([0, 255, 1]));
  git("add", "-f", ".");
  const { files } = await inspectHandoff(dir, "staged");
  const excluded = new Map(files.map(f => [f.path, f.excluded]));
  for (const file of [".env.local", "credentials.pem", "dep/node_modules/pkg/a.js", "data.bin"]) {
    assert.ok(excluded.get(file));
    await assert.rejects(readHandoffDiff(dir, "staged", [file]));
  }
  await assert.rejects(readHandoffDiff(dir, "staged", ["src"]), /清单/);
  await assert.rejects(readHandoffDiff(dir, "staged", ["../outside"]));
  await assert.rejects(inspectHandoff(path.join(dir, "src")), /根目录/);
  await assert.rejects(inspectHandoff(dir, "HEAD~1"), /提交 ID/);
  const result = await readHandoffDiff(dir, "staged", ["src/[a].ts", "src/中文 文件.ts"]);
  assert.match(result.diff, /literal bracket file/);
  assert.match(result.diff, /Unicode path/);
  assert.doesNotMatch(result.diff, /must not appear|SHOULD_NOT_EXPORT/);
});

test("handoff compares merges to their first parent and reports a rename as independently selectable paths", async t => {
  const { dir, git, write } = setup(t);
  write("initial.txt", "base\n");
  git("add", "."); git("commit", "-qm", "base");
  git("switch", "-qc", "topic");
  git("mv", "initial.txt", "renamed.txt");
  git("commit", "-qm", "rename");
  git("switch", "-q", "main");
  write("on-main.txt", "unrelated\n"); git("add", "."); git("commit", "-qm", "main");
  git("merge", "-q", "--no-ff", "-m", "merge topic", "topic");
  const { revision, files } = await inspectHandoff(dir);
  assert.deepEqual(files, [{ path: "initial.txt", status: "D" }, { path: "renamed.txt", status: "A" }]);
  const result = await readHandoffDiff(dir, revision, ["renamed.txt"]);
  assert.match(result.diff, /new file mode/);
  assert.doesNotMatch(result.diff, /initial\.txt|on-main/);
});

test("handoff rejects oversized diffs and bypasses configured external diff and textconv programs", async t => {
  const { dir, git, write } = setup(t);
  write("big.txt", "abcdef\n".repeat(90000));
  write("small.txt", "raw text\n");
  write(".gitattributes", "small.txt diff=handoff\n");
  git("add", ".");
  git("config", "diff.external", "missing-handoff-external");
  git("config", "diff.handoff.textconv", "missing-handoff-converter");
  assert.match((await readHandoffDiff(dir, "staged", ["small.txt"])).diff, /\+raw text/);
  await assert.rejects(readHandoffDiff(dir, "staged", ["big.txt"]), /512 KiB|过大/);
});
