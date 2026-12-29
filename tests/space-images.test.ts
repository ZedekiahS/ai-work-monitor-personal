import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { SpaceScanner } from "../server/space-cleanup.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=", "base64");
const different = Buffer.from(png);
different[48] ^= 1;
const stamp = new Date("2024-01-01T00:00:00Z");
const baseline = "_test-output/soak-A/load/server-data/";
const run = (name: string) => "_test-output/recovery-lab/" + name + "/";
const copy = run("inc2") + "load/server-data/";
const image = "inbox/轮次 1/a.png";
const archive = "photo-archive/轮次 1/a.png";

async function finish<T extends { state: string }>(scan: T) {
  for (let i = 0; i < 1000 && scan.state === "running"; i++) await delay(20);
  assert.equal(scan.state, "done");
  return scan;
}

function fixture(t: TestContext, nested = false) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-space-images-")));
  const folder = path.join(dir, "project");
  const root = nested ? path.join(folder, "_test-output", "P1") : folder;
  const file = (relative: string) => path.join(root, relative);
  function write(relative: string, data: Buffer | string = png) {
    const name = file(relative);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, data, { flag: "wx" });
    fs.utimesSync(name, stamp, stamp);
    return name;
  }
  function git(...args: string[]) {
    return execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: root, encoding: "utf8", windowsHide: true });
  }
  function report(name: string) {
    return write(run(name) + "verification.json", JSON.stringify({ quick_check: "ok", matchedPhotos: 1 }));
  }
  write(".gitignore", "/_test-output/\n");
  if (nested) execFileSync("git", ["init", "-q"], { cwd: folder, windowsHide: true });
  git("init", "-q");
  report("inc2");
  for (const relative of [image, archive]) {
    write(baseline + relative);
    write(copy + relative);
  }

  function open() {
    const db = new DatabaseSync(":memory:");
    const scanner = new SpaceScanner(() => ({
      projects: [{ folder, name: "Demo", activity: [] }],
    }), path.join(dir, "monitor-data"), db);
    t.after(async () => { await scanner.stop(); db.close(); });
    return scanner;
  }
  const scanner = open();
  async function preview() {
    const scan = await finish(scanner.startImages({}));
    assert.equal(scanner.imageStatus()?.id, scan.id);
    const batch = scan.batches.findIndex(b => b.name === "inc2");
    assert.ok(batch >= 0, JSON.stringify(scan));
    return { scan, item: scan.batches[batch], request: { imageScanId: scan.id, batch, confirm: true as const } };
  }
  return { folder, scanner, open, file, write, git, report, preview };
}

test("按批次只隔离已核对的两类图片，保留硬链接基线、其他批次、7 张新增图和数据库，重开后可恢复", async t => {
  const { folder, scanner, open, file, write, report, preview } = fixture(t);
  fs.linkSync(file(baseline + image), file("reference.png"));
  report("inc3");
  const other = run("inc3") + "load/server-data/";
  const keep = [
    file(baseline + image), file(baseline + archive), file("reference.png"),
    write(other + image), write(other + archive),
    ...Array.from({ length: 7 }, (_, i) => write(copy + "inbox/probe-" + i + ".png")),
    write(copy + "production-trace.sqlite", "db"),
    write(copy + "outbox/receipt.json", "{}"), file(run("inc2") + "verification.json"),
    write(copy + "outbox/other.png"), write(baseline + "outbox/other.png"),
    write(copy + "inbox/config.json", "{}"), write(baseline + "inbox/config.json", "{}"),
  ].map(name => ({ name, data: fs.readFileSync(name) }));
  const ordinary = await finish(scanner.start({ folders: [folder], checkWrites: false }));
  assert.equal(ordinary.results[0].items.length, 0);
  const { scan, item, request } = await preview();
  assert.equal(scan.batches.length, 2);
  assert.equal(item.count, 2);
  assert.equal(item.bytes, 2 * png.length);
  assert.equal(item.inbox, 1);
  assert.equal(item.archive, 1);
  assert.equal(item.extra, 7);
  assert.match(item.keep, /soak-A/);
  const batch = await scanner.quarantine(request);
  assert.equal(batch.state, "quarantined");
  assert.equal(batch.moved, 2);
  assert.equal(scanner.imageStatus()?.batches[request.batch].quarantineId, batch.id);
  await assert.rejects(scanner.quarantine(request));
  for (const rel of [image, archive]) assert.equal(fs.existsSync(file(copy + rel)), false);
  for (const { name, data } of keep) assert.deepEqual(fs.readFileSync(name), data);
  await scanner.stop();
  const reopened = open();
  assert.equal((await reopened.history())[0].id, batch.id);
  const restored = await reopened.restore({ id: batch.id, confirm: true });
  assert.equal(restored.state, "restored");
  assert.equal(restored.restored, 2);
  for (const rel of [image, archive]) assert.deepEqual(fs.readFileSync(file(copy + rel)), png);
});

test("同名异内容、不同子目录、硬链接、目录联接和 Git 已跟踪图片均不隔离", async t => {
  const { scanner, file, write, git, preview } = fixture(t);
  const outside = write("outside/test.png");
  fs.symlinkSync(path.dirname(outside), file(copy + "inbox/linked"), process.platform === "win32" ? "junction" : "dir");
  write(baseline + "inbox/linked/test.png");
  write(baseline + "inbox/changed.png");
  write(baseline + "inbox/alias.png");
  write(baseline + "inbox/tracked.png");
  const protectedFiles = [
    outside, write(copy + "inbox/changed.png", different),
    write(copy + "inbox/other/a.png"), write(copy + "inbox/alias.png"),
    write(copy + "inbox/tracked.png"),
  ];
  fs.linkSync(file(copy + "inbox/alias.png"), file("alias.png"));
  git("add", "-f", "--", copy + "inbox/tracked.png");
  const { item, request } = await preview();
  assert.equal(item.count, 2);
  const batch = await scanner.quarantine(request);
  assert.equal(batch.moved, 2);
  for (const name of protectedFiles) assert.ok(fs.existsSync(name));
  assert.deepEqual(fs.readFileSync(file(copy + "inbox/changed.png")), different);
  assert.equal((await scanner.restore({ id: batch.id, confirm: true })).restored, 2);
});

test("拒绝过期扫描、伪造批次、额外路径和未确认请求", async t => {
  const { file, scanner, preview } = fixture(t);
  assert.throws(() => scanner.startImages({ folder: file(baseline) } as any), /本机项目/);
  const old = (await preview()).request;
  const { request } = await preview();
  for (const invalid of [old, { ...request, batch: -1 }, { ...request, batch: 1 },
    { ...request, batch: "0" }, { ...request, path: file(baseline + image) }, { ...request, confirm: false }]) {
    await assert.rejects(scanner.quarantine(invalid as any), /核对|批次/);
  }
  assert.deepEqual(await scanner.history(), []);
  assert.deepEqual(fs.readFileSync(file(copy + image)), png);
});

for (const [title, prefixes] of [
  ["基线", [baseline]], ["副本", [copy]], ["基线与副本一起", [baseline, copy]],
] as const) {
  test("扫描后" + title + "等长改写且还原修改时间，整批拒绝隔离", async t => {
    const { scanner, file, preview } = fixture(t);
    const { request } = await preview();
    for (const prefix of prefixes) {
      const name = file(prefix + archive);
      fs.writeFileSync(name, different);
      fs.utimesSync(name, stamp, stamp);
    }
    await assert.rejects(scanner.quarantine(request), /变化|核对/);
    assert.deepEqual(fs.readFileSync(file(copy + image)), png);
    assert.ok(fs.existsSync(file(copy + archive)));
    assert.deepEqual(await scanner.history(), []);
  });
}

test("核对后 Git 新跟踪一张图片时不能隔离该批次", async t => {
  const { scanner, file, git, preview } = fixture(t);
  const { request } = await preview();
  git("add", "-f", "--", copy + archive);
  await assert.rejects(scanner.quarantine(request), /Git/);
  for (const rel of [image, archive]) assert.deepEqual(fs.readFileSync(file(copy + rel)), png);
});

test("无验收记录的批次不参与识别，隔离前验收记录移走也不能继续", async t => {
  const { scanner, file, write, preview } = fixture(t);
  for (const rel of [image, archive]) write(run("active") + "load/server-data/" + rel);
  const { scan, request } = await preview();
  assert.deepEqual(scan.batches.map(b => b.name), ["inc2"]);
  const report = file(run("inc2") + "verification.json");
  fs.renameSync(report, report + ".saved");
  await assert.rejects(scanner.quarantine(request), /验收记录/);
  assert.deepEqual(await scanner.history(), []);
  for (const rel of [image, archive]) assert.deepEqual(fs.readFileSync(file(copy + rel)), png);
});

test("冲突恢复期间整批保持隔离标记，重试成功后清除标记，保留冲突文件", async t => {
  const { scanner, file, write, preview } = fixture(t);
  const { request } = await preview();
  const { id } = await scanner.quarantine(request);
  const conflict = write(copy + image, different);
  const partial = await scanner.restore({ id, confirm: true });
  assert.equal(partial.conflicts, 1);
  assert.equal(partial.restored, 1);
  assert.equal(scanner.imageStatus()?.batches[request.batch].quarantineId, id);
  await assert.rejects(scanner.quarantine(request), /已隔离/);
  assert.deepEqual(fs.readFileSync(conflict), different);
  fs.renameSync(conflict, conflict + ".saved");
  const complete = await scanner.restore({ id, confirm: true });
  assert.equal(complete.restored, 2);
  assert.equal(scanner.imageStatus()?.batches[request.batch].quarantineId, undefined);
  assert.deepEqual(fs.readFileSync(conflict + ".saved"), different);
  for (const rel of [image, archive]) assert.deepEqual(fs.readFileSync(file(copy + rel)), png);
});

test("多个基线选唯一匹配最多的一份，匹配数并列时保护整批", async t => {
  const { file, scanner, preview, write } = fixture(t);
  const alternative = "_test-output/soak-B/load/server-data/";
  write(alternative + image);
  const { item } = await preview();
  assert.match(item.keep, /soak-A/);
  assert.equal(item.count, 2);
  write(alternative + archive);
  const ambiguous = await finish(scanner.startImages({}));
  assert.equal(ambiguous.batches.some(b => b.count > 0), false);
  await assert.rejects(scanner.quarantine({ imageScanId: ambiguous.id, batch: 0, confirm: true }));
  assert.deepEqual(fs.readFileSync(file(copy + image)), png);
});

test("已知项目可找到测试目录下的独立 Git 工作树，不依赖写死的项目名和根路径", async t => {
  const { preview, scanner } = fixture(t, true);
  const { item, request } = await preview();
  assert.equal(item.count, 2);
  const batch = await scanner.quarantine(request);
  assert.equal(batch.moved, 2);
  assert.equal((await scanner.restore({ id: batch.id, confirm: true })).restored, 2);
});

test("重复图片核对可取消，与普通扫描和隔离互斥，取消结果不能提交", async t => {
  const { folder, scanner, preview } = fixture(t);
  const scan = scanner.startImages({});
  assert.throws(() => scanner.startImages({}));
  assert.throws(() => scanner.start({ folders: [folder], checkWrites: false }));
  await scanner.cancel(scan.id);
  assert.equal(scanner.imageStatus()?.state, "cancelled");
  await assert.rejects(scanner.quarantine({ imageScanId: scan.id, batch: 0, confirm: true }));
  const { request } = await preview();
  const moving = scanner.quarantine(request);
  assert.throws(() => scanner.startImages({}));
  const batch = await moving;
  assert.equal((await scanner.restore({ id: batch.id, confirm: true })).state, "restored");
});
