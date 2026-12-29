import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { SpaceScanner } from "../server/space-cleanup.js";

const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
const capture = "work/screenshots/测试 截图.png";

function fixture(t: TestContext) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-space-quarantine-")));
  const root = path.join(dir, "demo");
  const data = path.join(dir, "monitor-data");
  function write(relative: string, content: Buffer | string) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, { flag: "wx" });
    const old = new Date("2024-01-01T00:00:00Z");
    fs.utimesSync(file, old, old);
    return file;
  }
  function git(...args: string[]) {
    return execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
      cwd: root, encoding: "utf8", windowsHide: true,
    });
  }
  write(".gitignore", "/work/\n");
  git("init", "-q");
  const file = write(capture, image);
  function open() {
    const db = new DatabaseSync(":memory:");
    const scanner = new SpaceScanner(() => ({
      projects: [{ folder: root, name: "demo", activity: [] }],
    }), data, db);
    t.after(async () => { await scanner.stop(); db.close(); });
    return scanner;
  }
  const scanner = open();
  async function preview(files = [0]) {
    const scan = scanner.start({ folders: [root], checkWrites: false });
    for (let i = 0; i < 1000 && scan.state === "running"; i++) await delay(20);
    assert.equal(scan.state, "done");
    assert.equal(scan.results[0].items[0].path, capture);
    return { scanId: scan.id, selection: [{ project: 0, files }], confirm: true as const };
  }
  return { dir, root, scanner, file, open, preview, write, git };
}

test("仅隔离勾选的截图，重启后仍可同盘恢复到原路径，保留内容、文件标识和修改时间", async t => {
  const { scanner, file, open, preview, write } = fixture(t);
  const other = write("work/screenshots/other.png", "keep");
  const before = fs.statSync(file, { bigint: true });
  const batch = await scanner.quarantine(await preview());
  assert.equal(batch.state, "quarantined");
  assert.equal(batch.count, 1);
  assert.equal(batch.moved, 1);
  assert.equal(batch.bytes, image.length);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(other, "utf8"), "keep");
  assert.equal(batch.locations.length, 1);
  assert.equal(fs.statSync(batch.locations[0], { bigint: true }).dev, before.dev);
  await scanner.stop();
  const reopened = open();
  const [pending] = await reopened.history();
  assert.equal(pending.id, batch.id);
  assert.equal(pending.moved, 1);
  await assert.rejects(reopened.restore({ id: batch.id, confirm: false } as any), /确认/);
  assert.equal(fs.existsSync(file), false);
  const restored = await reopened.restore({ id: batch.id, confirm: true });
  assert.equal(restored.state, "restored");
  assert.equal(restored.moved, 0);
  assert.equal(restored.restored, 1);
  assert.deepEqual(fs.readFileSync(file), image);
  const after = fs.statSync(file, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.equal((await reopened.history())[0].state, "restored");
});

test("损坏的隔离清单单独报错，重启后其余批次仍能正常恢复", async t => {
  const { scanner, dir, preview, open, file } = fixture(t);
  const valid = await scanner.quarantine(await preview());
  await scanner.stop();
  const id = randomUUID();
  const broken = path.join(dir, "monitor-data", "space-quarantine", id);
  fs.mkdirSync(broken);
  fs.writeFileSync(path.join(broken, "manifest"), "truncated");
  const reopened = open();
  const rows = await reopened.history();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, valid.id);
  assert.deepEqual(rows[1], { id, state: "unavailable", error: "隔离清单校验失败" });
  await assert.rejects(reopened.restore({ id, confirm: true }), /校验失败/);
  await assert.rejects(reopened.preparePurge({ id }), /校验失败/);
  assert.equal((await reopened.restore({ id: valid.id, confirm: true })).state, "restored");
  assert.deepEqual(fs.readFileSync(file), image);
});

test("部分恢复遇到同名文件不覆盖，移开冲突文件后只重试未恢复的项", async t => {
  const { scanner, file, preview, write } = fixture(t);
  const second = write("work/screenshots/second.png", "two");
  const { id } = await scanner.quarantine(await preview([0, 1]));
  assert.equal(fs.existsSync(second), false);
  write(capture, "new");
  const partial = await scanner.restore({ id, confirm: true });
  assert.equal(partial.state, "partial");
  assert.equal(partial.conflicts, 1);
  assert.equal(partial.restored, 1);
  assert.equal(fs.readFileSync(file, "utf8"), "new");
  assert.equal(fs.readFileSync(second, "utf8"), "two");
  fs.renameSync(file, file + ".saved");
  fs.appendFileSync(second, " edited");
  const retried = await scanner.restore({ id, confirm: true });
  assert.equal(retried.state, "restored");
  assert.equal(retried.conflicts, 0);
  assert.equal(retried.restored, 2);
  assert.deepEqual(fs.readFileSync(file), image);
  assert.equal(fs.readFileSync(file + ".saved", "utf8"), "new");
  assert.equal(fs.readFileSync(second, "utf8"), "two edited");
});

test("拒绝未确认、过期扫描、伪造项目或文件索引，不能先移走合法项", async t => {
  const { scanner, file, preview } = fixture(t);
  const old = await preview();
  const request = await preview();
  for (const invalid of [old, { ...request, confirm: false },
    { ...request, selection: [{ project: 1, files: [0] }] },
    { ...request, selection: [{ project: 0, files: [0, 1] }] },
    { ...request, selection: [{ project: 0, files: [0, 0] }] },
  ]) {
    await assert.rejects(scanner.quarantine(invalid as any), /扫描|隔离|可选范围/);
    assert.deepEqual(fs.readFileSync(file), image);
  }
  assert.deepEqual(await scanner.history(), []);
});

test("扫描后如有文件变化，整批停止且保留最新内容", async t => {
  const { scanner, file, preview, write } = fixture(t);
  const second = write("work/screenshots/second.png", "two");
  const stale = await preview([0, 1]);
  fs.appendFileSync(second, "changed");
  await assert.rejects(scanner.quarantine(stale), /变化/);
  assert.deepEqual(fs.readFileSync(file), image);
  assert.equal(fs.readFileSync(second, "utf8"), "twochanged");
});

test("扫描后被 Git 跟踪的截图不能隔离", async t => {
  const { scanner, file, preview, git } = fixture(t);
  const request = await preview();
  git("add", "-f", "--", capture);
  await assert.rejects(scanner.quarantine(request), /Git/);
  assert.deepEqual(fs.readFileSync(file), image);
});

test("扫描后新增硬链接，原文件和别名都不能移动", async t => {
  const { scanner, file, preview } = fixture(t);
  const stale = await preview();
  const alias = file + ".linked";
  fs.linkSync(file, alias);
  await assert.rejects(scanner.quarantine(stale), /链接/);
  assert.deepEqual(fs.readFileSync(file), image);
  assert.deepEqual(fs.readFileSync(alias), image);
});

test("恢复前父目录被替换为链接，不写入外部目录且保留隔离件", async t => {
  const { dir, scanner, file, preview } = fixture(t);
  const { id, locations } = await scanner.quarantine(await preview());
  const outside = path.join(dir, "outside");
  fs.mkdirSync(outside);
  const parent = path.dirname(file);
  fs.renameSync(parent, parent + ".saved");
  fs.symlinkSync(outside, parent, process.platform === "win32" ? "junction" : "dir");
  const blocked = await scanner.restore({ id, confirm: true });
  assert.equal(blocked.state, "partial");
  assert.equal(blocked.moved, 1);
  assert.match(blocked.errors[0], /目录|链接/);
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.deepEqual(fs.readFileSync(path.join(locations[0], "0")), image);
});

test("隔离件内容被篡改，即使长度和修改时间相同也不恢复", async t => {
  const { scanner, file, preview } = fixture(t);
  const { id, locations } = await scanner.quarantine(await preview());
  const saved = path.join(locations[0], "0");
  const { mtime } = fs.statSync(saved);
  const altered = Buffer.alloc(image.length, 0x42);
  fs.writeFileSync(saved, altered);
  fs.utimesSync(saved, mtime, mtime);
  const blocked = await scanner.restore({ id, confirm: true });
  assert.equal(blocked.state, "partial");
  assert.match(blocked.errors[0], /校验/);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(fs.readFileSync(saved), altered);
});

test("扫描、隔离和恢复操作互斥，操作完成后可重新使用", async t => {
  const { root, scanner, file, preview } = fixture(t);
  const start = () => scanner.start({ folders: [root], checkWrites: false });
  const request = await preview();
  const pending = scanner.quarantine(request);
  assert.throws(start, /等待/);
  await assert.rejects(scanner.quarantine(request), /等待/);
  const { id, state } = await pending;
  assert.equal(state, "quarantined");
  const restore = () => scanner.restore({ id, confirm: true });
  start();
  await assert.rejects(restore(), /等待/);
  await scanner.stop();
  const restoring = restore();
  assert.throws(start, /等待/);
  await assert.rejects(restore(), /等待/);
  assert.equal((await restoring).state, "restored");
  assert.deepEqual(fs.readFileSync(file), image);
  await preview();
});

test("隔离中断时回退双文件名状态，重复恢复不覆盖后续编辑", async t => {
  const { scanner, file, preview } = fixture(t);
  const unlink = fs.promises.unlink;
  t.mock.method(fs.promises, "unlink", async (name: string) => {
    if (name === file) throw Error("模拟原文件被占用");
    return unlink(name);
  });
  const batch = await scanner.quarantine(await preview());
  assert.equal(batch.state, "restored");
  assert.equal(batch.moved, 0);
  assert.match(batch.errors[0], /回退.*模拟原文件被占用/);
  assert.deepEqual(fs.readFileSync(file), image);
  assert.equal(fs.statSync(file).nlink, 1);
  fs.appendFileSync(file, " edited");
  const retry = await scanner.restore({ id: batch.id, confirm: true });
  assert.equal(retry.state, "restored");
  assert.deepEqual(fs.readFileSync(file), Buffer.concat([image, Buffer.from(" edited")]));
});
