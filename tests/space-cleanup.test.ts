import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { spaceProjectLimit, type SpaceScan } from "../core/space-cleanup.js";
import { SpaceScanner } from "../server/space-cleanup.js";

function fixture(t: TestContext) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-space-scan-")));
  const db = new DatabaseSync(":memory:");
  const root = path.join(dir, "demo");
  const folders = [root];
  const scanner = new SpaceScanner(() => ({
    projects: folders.map(folder => ({ folder, name: path.basename(folder), activity: [] })),
  }), path.join(root, "monitor-data"), db);
  t.after(async () => { await scanner.stop(); db.close(); });
  function write(relative: string, contents = "sample") {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    return file;
  }
  function git(...args: string[]) {
    return execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
      cwd: root, encoding: "utf8", windowsHide: true,
    });
  }
  function start() {
    return scanner.start({ folders, checkWrites: false });
  }
  return { dir, root, folders, scanner, write, git, start };
}

async function finished(scan: SpaceScan) {
  for (let i = 0; i < 1000 && scan.state === "running"; i++) await delay(20);
  assert.equal(scan.state, "done");
  assert.equal(scan.completed, scan.total);
  assert.equal(scan.files, scan.results.reduce((n, r) => n + r.files, 0));
  for (const result of scan.results) {
    const groups = [...result.protected, ...(result.anomalies ?? [])];
    assert.equal(groups.reduce((n, g) => n + g.count, 0) + result.items.length, result.files);
    assert.equal(groups.reduce((n, g) => n + g.bytes, 0)
      + result.items.reduce((n, i) => n + i.bytes, 0), result.bytes);
  }
  return scan.results;
}

test("仅预览 Git 已忽略的产物，保留已跟踪和未提交文件，不读取文件正文作为来源", async t => {
  const { root, write, git, start, scanner } = fixture(t);
  write(".gitignore", "/work/\n/playwright-report/\n/node_modules/\n/coverage/\n");
  git("init", "-q");
  git("config", "core.excludesFile", path.join(root, ".git", "info", "exclude"));
  write("work/tracked.log");
  git("add", "-f", "work/tracked.log");
  write("work/tracked.log", "私密改动");
  write("screenshots/untracked.png", "未提交");
  write("work/release-v1/安装 包.zip", "ABCD");
  write("work/logs/build.log", "1");
  write("playwright-report/screenshots/shot.png", "22");
  write("coverage/index.html", "333");
  const cache = write("node_modules/.vite/deps/state.json", "12345");
  const old = new Date(Date.now() - 10 * 86400000);
  fs.utimesSync(cache, old, old);
  const beforeModification = fs.statSync(cache, { bigint: true }).mtimeNs;
  write("work/test-results/case.test.ts", "保留测试代码");
  write("work/test-results/store.sqlite-wal", "私密正文");
  write("work/archives/trace.log");
  write("node_modules/tool/coverage/result.json");
  const before = git("status", "--porcelain");
  const [result] = await finished(start());
  assert.equal(result.error, undefined);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.items.map(i => [i.path, i.kind, i.bytes]), [
    ["node_modules/.vite/deps/state.json", "cache", 5],
    ["work/release-v1/安装 包.zip", "package", 4],
    ["coverage/index.html", "report", 3],
    ["playwright-report/screenshots/shot.png", "capture", 2],
    ["work/logs/build.log", "log", 1],
  ]);
  assert.equal(result.items[0].reason, "cache");
  assert.equal(result.items[0].origin, "Vite");
  assert.ok(result.items.slice(1).every(i => i.reason === "recent"));
  assert.equal(result.items[3].origin, "Playwright");
  assert.ok(result.items.every(i => !i.writer));
  const protectedBy = (reason: string) => result.protected.filter(g => g.reason === reason)
    .flatMap(g => g.examples.map(e => e.path)).sort();
  assert.deepEqual(protectedBy("unverified"), ["screenshots/untracked.png", "work/tracked.log"]);
  assert.deepEqual(protectedBy("database"), ["work/test-results/store.sqlite-wal"]);
  assert.deepEqual(protectedBy("dependencies"), ["node_modules/tool/coverage/result.json"]);
  assert.doesNotMatch(JSON.stringify(scanner.status()), /私密改动|未提交|私密正文|保留测试代码/);
  assert.equal(git("status", "--porcelain"), before);
  assert.equal(fs.readFileSync(path.join(root, "work/tracked.log"), "utf8"), "私密改动");
  assert.equal(fs.readFileSync(cache, "utf8"), "12345");
  assert.equal(fs.statSync(cache, { bigint: true }).mtimeNs, beforeModification);
});

test("未建仓库时保护所有文件，同类按大小仅展示前三项但计入全部文件", async t => {
  const { write, start } = fixture(t);
  for (let n = 1; n <= 5; n++) write("logs/run" + n + ".log", "x".repeat(n));
  const [result] = await finished(start());
  assert.equal(result.items.length, 0);
  assert.equal(result.protected.length, 1);
  assert.equal(result.protected[0].reason, "unverified");
  assert.equal(result.protected[0].count, 5);
  assert.equal(result.protected[0].bytes, 15);
  assert.deepEqual(result.protected[0].examples.map(i => i.bytes), [5, 4, 3]);
});

test("跨项目按根路径分开统计，跳过嵌套仓库、工作树、私有目录和监控数据", async t => {
  const { root, write, folders, start } = fixture(t);
  folders.push(path.join(root, "second"));
  write("alpha.txt", "a");
  write("second/beta.txt", "bb");
  write("other/.git/HEAD");
  write("other/ignored.txt");
  write("work/copy/.git", "gitdir: ../.git/worktrees/copy");
  write("work/copy/ignored.txt");
  write(".codex/session.jsonl");
  write(".data/store.db");
  write("monitor-data/private.log");
  const [first, second] = await finished(start());
  assert.deepEqual([first.files, first.bytes, second.files, second.bytes], [1, 1, 1, 2]);
  assert.equal(first.skipped.projects, 3);
  assert.equal(first.skipped.private, 3);
  assert.equal(first.skipped.errors, 0);
});

test("不跟随目录链接，跨项目硬链接只计算一次，缺失项目不影响其余结果", async t => {
  const { dir, root, write, folders, start } = fixture(t);
  const external = path.join(dir, "external"), second = path.join(dir, "second");
  fs.mkdirSync(external);
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(external, "private.log"), "private");
  const original = write("work/logs/test.log", "123");
  fs.linkSync(original, path.join(second, "duplicate.log"));
  const link = path.join(root, "redirect");
  fs.symlinkSync(external, link, process.platform === "win32" ? "junction" : "dir");
  folders.push(link, path.join(dir, "absent"), second);
  const [first, linked, absent, last] = await finished(start());
  assert.equal(first.skipped.links, 1);
  assert.equal(first.bytes, 3);
  assert.equal(first.protected[0].reason, "linked");
  assert.ok(linked.error && absent.error);
  assert.equal(linked.files + absent.files, 0);
  assert.equal(last.skipped.duplicates, 1);
  assert.equal(last.bytes, 0);
  assert.equal(last.error, undefined);
});

test("仅接受精确匹配的已知项目，拒绝任意路径、私有目录、空选、重复与越界参数", t => {
  const { scanner, folders, root } = fixture(t);
  const privateDir = path.join(root, ".ssh");
  folders.push(privateDir, os.homedir(), path.parse(root).root);
  for (const paths of [[], [root, root], [path.dirname(root)], [root, path.join(root, "outside")],
    [privateDir], [os.homedir()], [path.parse(root).root],
    Array.from({ length: spaceProjectLimit + 1 }, (_, n) => path.join(root, String(n)))]) {
    assert.throws(() => scanner.start({ folders: paths, checkWrites: false }));
  }
  assert.throws(() => scanner.start({ folders: [root], checkWrites: false, remove: true } as any));
  assert.throws(() => scanner.start({ folders: [root], checkWrites: "false" } as any));
  assert.equal(scanner.status(), null);
});

test("进行中拒绝重复扫描和过期停止请求，停止后可以重新扫描", async t => {
  const { write, scanner, start } = fixture(t);
  write("keep.txt");
  const first = start();
  assert.throws(start, /扫描/);
  await assert.rejects(scanner.cancel("not-this-scan"));
  await scanner.cancel(first.id);
  assert.equal(scanner.status()?.state, "cancelled");
  assert.equal(first.completed, 0);
  const second = start();
  assert.notEqual(second.id, first.id);
  const [result] = await finished(second);
  assert.equal(result.files, 1);
  await assert.rejects(scanner.cancel(first.id));
  assert.equal(scanner.status()?.state, "done");
});

test("大测试目录与大文件完整计数但不可选，小目录与独立数据库仍保护", async t => {
  const { write, git, start } = fixture(t);
  write(".gitignore", "*\n");
  git("init", "-q");
  const large = write("_test-output/run/a.png");
  write("_test-output/run/trace.sqlite", "12");
  write("_test-output/run2/test.log", "345");
  write("example/test-output/small/result.png", "6789");
  const model = write("models/weights.bin");
  const db = write("app.sqlite");
  // Simulate sizes at the threshold without allocating gigabytes on disk.
  const lstat = fs.promises.lstat.bind(fs.promises);
  t.mock.method(fs.promises, "lstat", async (file: string, options?: { bigint: true }) => {
    const stat = await lstat(file, options);
    if (options?.bigint && [large, db, model].includes(file)) Object.assign(stat, { size: 1024n ** 3n });
    return stat;
  });
  const [result] = await finished(start());
  assert.equal(result.items.length, 0);
  const [tree, single] = result.anomalies!;
  assert.equal(tree.path, "_test-output");
  assert.equal(tree.bytes, 1024 ** 3 + 5);
  assert.equal(tree.count, 3);
  assert.match(tree.origin, /数据库/);
  assert.deepEqual(tree.children, [
    { path: "_test-output/run", count: 2, bytes: 1024 ** 3 + 2 },
    { path: "_test-output/run2", count: 1, bytes: 3 },
  ]);
  assert.equal(single.path, "models/weights.bin");
  assert.equal(result.protected.find(g => g.reason === "database")?.bytes, 1024 ** 3);
  assert.ok(result.protected.some(g => g.examples.some(e => e.path.endsWith("small/result.png"))));
});

test("测试批次合并不同产物，缓存遵守七天界限，虚拟环境和安装依赖保留", async t => {
  const { write, git, start } = fixture(t);
  write(".gitignore", "*\n");
  git("init", "-q");
  write("work/full-qa-abc/logs/screen.log");
  write("work/full-qa-abc/screenshots/web.png");
  write("test-results/case-1/a.json");
  write("test-results/case-2/a.json");
  write("venv/lib/__pycache__/module.pyc");
  write("work/acceptance/pgsql/lib/helper.exe");
  write(".vite/current.bin");
  const old = write(".vite/old.bin");
  fs.utimesSync(old, new Date(0), new Date(0));
  const [result] = await finished(start());
  assert.equal(result.protected.find(g => g.reason === "dependencies")?.count, 2);
  assert.deepEqual(result.items.map(i => i.batch).sort(), [
    ".vite", ".vite", "test-results/case-1", "test-results/case-2", "work/full-qa-abc", "work/full-qa-abc",
  ]);
  assert.deepEqual(result.items.filter(i => i.reason === "cache").map(i => i.path), [".vite/old.bin"]);
});

test("已核实的旧安装包副本进入建议，近期副本仍需确认，保留件不可勾选", async t => {
  const { write, git, start } = fixture(t);
  write(".gitignore", "*\n");
  git("init", "-q");
  const keep = "work/release-v1/assets/Monitor.Setup.exe";
  const staged = "work/release-v1/source/release/Monitor Setup.exe";
  write(keep, "copy");
  const copy = write(staged, "copy");
  write("work/release-v2/source/release/Monitor Setup.exe", "copy");
  write("work/release-v3/source/release/Monitor Setup.exe", "diff");
  fs.utimesSync(copy, new Date(0), new Date(0));
  const [result] = await finished(start());
  assert.deepEqual(result.items.filter(i => i.reason === "duplicate").map(i => [i.path, i.keep]), [[staged, keep]]);
  assert.equal(result.items.filter(i => i.reason === "recent").length, 2);
  assert.equal(result.protected.find(g => g.reason === "reference")?.examples[0].path, keep);
});
