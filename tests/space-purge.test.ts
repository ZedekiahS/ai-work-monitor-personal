import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { SpaceScanner } from "../server/space-cleanup.js";

const targets = ["work/logs/旧 1.log", "work/logs/旧 2.log"];
const bodies = ["first generated log", "second log"];
const bytes = bodies.reduce((n, b) => n + Buffer.byteLength(b), 0);
const date = new Date("2024-01-01T00:00:00Z");

async function done<T extends { state: string }>(scan: T) {
  for (let i = 0; i < 1000 && scan.state === "running"; i++) await delay(20);
  assert.equal(scan.state, "done");
  return scan;
}

function fixture(t: TestContext) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-space-purge-")));
  const folder = path.join(dir, "demo"), data = path.join(dir, "data");
  const file = (relative: string) => path.join(folder, relative);
  function write(relative: string, body: string) {
    const name = file(relative);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, body, { flag: "wx" });
    fs.utimesSync(name, date, date);
    return name;
  }
  write(".gitignore", "/work/\n/_test-output/\n");
  execFileSync("git", ["init", "-q"], { cwd: folder, windowsHide: true });
  targets.forEach((name, i) => write(name, bodies[i]));
  const other = write("work/logs/keep.log", "unselected");
  const database = write("work/logs/keep.sqlite", "protected");
  function open() {
    const db = new DatabaseSync(":memory:");
    const scanner = new SpaceScanner(() => ({
      projects: [{ folder, name: "Demo", activity: [] }],
    }), data, db);
    t.after(async () => { await scanner.stop(); db.close(); });
    return scanner;
  }
  const scanner = open();
  async function isolate(paths = targets) {
    const scan = await done(scanner.start({ folders: [folder], checkWrites: false }));
    const files = paths.map(name => scan.results[0].items.findIndex(item => item.path === name));
    assert.ok(files.every(i => i >= 0));
    const batch = await scanner.quarantine({ scanId: scan.id, selection: [{ project: 0, files }], confirm: true });
    assert.equal(batch.state, "quarantined");
    const location = batch.locations[0];
    assert.equal(location, path.join(data, "space-quarantine", batch.id, "objects-0"));
    return { id: batch.id, location, saved: (i: number) => path.join(location, String(i)) };
  }
  return { dir, scanner, open, file, write, other, database, isolate };
}

async function prepare(scanner: SpaceScanner, id: string) {
  const preview = await scanner.preparePurge({ id });
  assert.equal(preview.id, id);
  assert.ok(preview.token && preview.expires > Date.now());
  assert.equal(preview.challenge, "永久删除 " + preview.count + " 项");
  return { preview, request: { id, token: preview.token, phrase: preview.challenge, confirm: true as const } };
}

test("只删除已确认的隔离件，保留原位置的新文件和未选文件，重开后不可重复删除或恢复", async t => {
  const { scanner, open, write, other, database, isolate, file } = fixture(t);
  const { id, saved } = await isolate();
  const replacement = write(targets[0], "new file at original path");
  const { preview, request } = await prepare(scanner, id);
  assert.equal(preview.count, 2);
  assert.equal(preview.bytes, bytes);
  for (const i of [0, 1]) assert.equal(fs.readFileSync(saved(i), "utf8"), bodies[i]);
  const result = await scanner.purge(request);
  assert.equal(result.state, "deleted");
  assert.equal(result.deleted, 2);
  assert.equal(result.deletedBytes, bytes);
  assert.equal(result.moved, 0);
  assert.equal(result.restored, 0);
  assert.equal(result.errors.length, 0);
  for (const i of [0, 1]) assert.equal(fs.existsSync(saved(i)), false);
  assert.equal(fs.existsSync(file(targets[1])), false);
  assert.equal(fs.readFileSync(replacement, "utf8"), "new file at original path");
  assert.equal(fs.readFileSync(other, "utf8"), "unselected");
  assert.equal(fs.readFileSync(database, "utf8"), "protected");
  await assert.rejects(scanner.purge(request));
  await scanner.stop();
  const reopened = open();
  const [history] = await reopened.history();
  assert.equal(history.state, "deleted");
  assert.equal(history.deletedBytes, bytes);
  assert.equal(history.deleted, 2);
  await assert.rejects(reopened.preparePurge({ id }));
  await assert.rejects(reopened.restore({ id, confirm: true }));
  assert.equal(fs.readFileSync(replacement, "utf8"), "new file at original path");
});

test("删除要求二次确认且绑定批次，拒绝缺字段、错误文字、额外路径或借用其他批次的令牌", async t => {
  const { scanner, isolate, other } = fixture(t);
  const { id, saved } = await isolate();
  const second = await isolate(["work/logs/keep.log"]);
  await assert.rejects(scanner.preparePurge({ id: "../demo" }));
  await assert.rejects(scanner.preparePurge({ id, path: other } as any));
  for (const invalid of [
    { confirm: false }, { confirm: undefined }, { token: undefined }, { token: "forged" },
    { phrase: "" }, { phrase: "永久删除 1 项" }, { path: other }, { id: second.id }, { id: "../demo" },
  ]) {
    const { request } = await prepare(scanner, id);
    await assert.rejects(scanner.purge({ ...request, ...invalid } as any));
    for (const i of [0, 1]) assert.equal(fs.readFileSync(saved(i), "utf8"), bodies[i]);
    assert.equal(fs.readFileSync(second.saved(0), "utf8"), "unselected");
  }
});

test("过期或跨实例的确认令牌不能触发删除", async t => {
  const { scanner, isolate, open } = fixture(t);
  const { id, saved } = await isolate();
  const { preview, request } = await prepare(scanner, id);
  await assert.rejects(open().purge(request));
  t.mock.method(Date, "now", () => preview.expires + 1);
  await assert.rejects(scanner.purge(request));
  for (const i of [0, 1]) assert.equal(fs.readFileSync(saved(i), "utf8"), bodies[i]);
});

test("恢复后旧预览失效，部分恢复时有冲突的剩余项不可直接删除", async t => {
  const { scanner, isolate, write, file } = fixture(t);
  const { id, saved } = await isolate();
  const { request } = await prepare(scanner, id);
  const occupied = write(targets[1], "occupied");
  const partial = await scanner.restore({ id, confirm: true });
  assert.equal(partial.state, "partial");
  assert.equal(partial.conflicts, 1);
  await assert.rejects(scanner.preparePurge({ id }));
  await assert.rejects(scanner.purge(request));
  assert.equal(fs.readFileSync(saved(1), "utf8"), bodies[1]);
  fs.renameSync(occupied, occupied + ".keep");
  const restored = await scanner.restore({ id, confirm: true });
  assert.equal(restored.state, "restored");
  await assert.rejects(scanner.preparePurge({ id }));
  await assert.rejects(scanner.purge(request));
  for (const i of [0, 1]) assert.equal(fs.readFileSync(file(targets[i]), "utf8"), bodies[i]);
});

for (const change of ["等长篡改", "新增硬链接", "缺失隔离件", "目录联接"] as const) {
  test("预览后" + change + "时整批拒绝，先校验后删除", async t => {
    const { scanner, isolate, dir } = fixture(t);
    const { id, saved, location } = await isolate();
    const { request } = await prepare(scanner, id);
    const backup = path.join(dir, "backup");
    if (change === "等长篡改") {
      fs.writeFileSync(saved(1), "X".repeat(bodies[1].length));
      fs.utimesSync(saved(1), date, date);
    } else if (change === "新增硬链接") {
      fs.linkSync(saved(1), backup);
    } else if (change === "缺失隔离件") {
      fs.renameSync(saved(1), backup);
    } else {
      fs.renameSync(location, backup);
      fs.symlinkSync(backup, location, process.platform === "win32" ? "junction" : "dir");
    }
    await assert.rejects(scanner.purge(request));
    assert.equal(fs.readFileSync(saved(0), "utf8"), bodies[0]);
    const second = change === "缺失隔离件" ? backup : saved(1);
    assert.equal(fs.readFileSync(second, "utf8"), change === "等长篡改" ? "X".repeat(bodies[1].length) : bodies[1]);
  });
}

async function purgeWithBusyFile(t: TestContext) {
  const { scanner, isolate, open, file } = fixture(t);
  const { id, location, saved } = await isolate();
  const { request } = await prepare(scanner, id);
  const unlink = fs.promises.unlink;
  const block = t.mock.method(fs.promises, "unlink", async (name: string) => {
    if (name === saved(1)) throw Object.assign(Error("模拟占用"), { code: "EBUSY" });
    return unlink(name);
  });
  const partial = await scanner.purge(request);
  block.mock.restore();
  assert.equal(partial.state, "partial");
  assert.equal(partial.canPurge, true);
  assert.equal(partial.deleted, 1);
  assert.equal(partial.deletedBytes, bodies[0].length);
  assert.equal(partial.moved, 1);
  assert.equal(partial.restored, 0);
  assert.ok(partial.errors.length);
  assert.equal(fs.existsSync(saved(0)), false);
  assert.equal(fs.readFileSync(saved(1), "utf8"), bodies[1]);
  await assert.rejects(scanner.purge(request));
  await scanner.stop();
  return { open, id, location, saved, file, request };
}

test("个别隔离件被占用时记录已删与待处理数量，重开后仅重新确认并删除剩余项", async t => {
  const { open, id, saved } = await purgeWithBusyFile(t);
  const reopened = open();
  const { preview, request: retry } = await prepare(reopened, id);
  assert.equal(preview.count, 1);
  assert.equal(preview.bytes, bodies[1].length);
  const result = await reopened.purge(retry);
  assert.equal(result.state, "deleted");
  assert.equal(result.deleted, 2);
  assert.equal(result.deletedBytes, bytes);
  assert.equal(result.moved, 0);
  assert.equal(fs.existsSync(saved(1)), false);
});

test("持久化删除意图后意外退出，重启仅核对结果，不自动继续删除", async t => {
  const { open, id, location, saved, request } = await purgeWithBusyFile(t);
  // Simulate a crash halfway through writing the final checkpoint.
  const journal = path.join(path.dirname(location), "progress");
  const lines = fs.readFileSync(journal, "utf8").trimEnd().split("\n");
  const last = lines.pop()!;
  assert.equal(JSON.parse(lines.filter(Boolean).at(-1)!.slice(65)).purging, true);
  fs.writeFileSync(journal, lines.join("\n") + "\n" + last.slice(0, last.length / 2));
  const reopened = open();
  const [batch] = await reopened.history();
  assert.equal(batch.state, "partial");
  assert.equal(batch.canPurge, true);
  assert.equal(batch.deleted, 1);
  assert.equal(batch.deletedBytes, bodies[0].length);
  assert.equal(batch.moved, 1);
  assert.equal(batch.restored, 0);
  assert.match(batch.errors.join(" "), /中断/);
  await assert.rejects(reopened.purge(request));
  const { preview } = await prepare(reopened, id);
  assert.equal(preview.count, 1);
  assert.equal(preview.bytes, bodies[1].length);
  assert.equal(fs.existsSync(saved(0)), false);
  assert.equal(fs.readFileSync(saved(1), "utf8"), bodies[1]);
});

test("部分删除后恢复剩余文件，历史记录分别保留删除数和恢复数", async t => {
  const { open, id, saved, file } = await purgeWithBusyFile(t);
  const reopened = open();
  const restored = await reopened.restore({ id, confirm: true });
  await reopened.stop();
  const again = open();
  for (const batch of [restored, (await again.history())[0]]) {
    assert.equal(batch.state, "partial");
    assert.equal(batch.deleted, 1);
    assert.equal(batch.deletedBytes, bodies[0].length);
    assert.equal(batch.restored, 1);
    assert.equal(batch.moved, 0);
    assert.equal(batch.canPurge, false);
  }
  await assert.rejects(again.preparePurge({ id }));
  assert.equal(fs.existsSync(file(targets[0])), false);
  assert.equal(fs.readFileSync(file(targets[1]), "utf8"), bodies[1]);
  assert.equal(fs.existsSync(saved(1)), false);
});

test("旧版未标记版本的清单只允许恢复，不允许永久删除", async t => {
  const { scanner, isolate, open, file } = fixture(t);
  const { id, location, saved } = await isolate();
  await scanner.stop();
  const name = path.join(path.dirname(location), "manifest");
  const manifest = JSON.parse(fs.readFileSync(name, "utf8").slice(65));
  delete manifest.version;
  const legacy = JSON.stringify(manifest);
  fs.writeFileSync(name, createHash("sha256").update(legacy).digest("hex") + "\n" + legacy);
  const reopened = open();
  const [before] = await reopened.history();
  assert.equal(before.canPurge, false);
  await assert.rejects(reopened.preparePurge({ id }));
  for (const i of [0, 1]) assert.equal(fs.readFileSync(saved(i), "utf8"), bodies[i]);
  const result = await reopened.restore({ id, confirm: true });
  assert.equal(result.state, "restored");
  assert.equal(result.restored, 2);
  for (const i of [0, 1]) assert.equal(fs.readFileSync(file(targets[i]), "utf8"), bodies[i]);
});

for (const change of ["改写", "移走", "保持"] as const) {
  test("隔离图片后" + change + "保留基线，永久删除前仍须核对", async t => {
    const { scanner, write, file } = fixture(t);
    const original = "_test-output/soak-X/load/server-data/inbox/a.png";
    const run = "_test-output/recovery-lab/demo/";
    const duplicate = run + "load/server-data/inbox/a.png";
    const baseline = write(original, "fixture");
    fs.linkSync(baseline, file("baseline-link.png"));
    write(duplicate, "fixture");
    write(run + "verification.json", '{"quick_check":"ok"}');
    const scan = await done(scanner.startImages({}));
    assert.equal(scan.batches.length, 1);
    const { id, locations } = await scanner.quarantine({ imageScanId: scan.id, batch: 0, confirm: true });
    const { request } = await prepare(scanner, id);
    if (change === "改写") {
      fs.writeFileSync(baseline, "changed");
      fs.utimesSync(baseline, date, date);
    }
    if (change === "移走") fs.renameSync(baseline, baseline + ".keep");
    const saved = path.join(locations[0], "0");
    if (change === "保持") {
      const result = await scanner.purge(request);
      assert.equal(result.state, "deleted");
      assert.equal(scanner.imageStatus()?.batches[0].deleted, true);
      assert.equal(fs.existsSync(saved), false);
      assert.equal(fs.readFileSync(baseline, "utf8"), "fixture");
    } else {
      await assert.rejects(scanner.purge(request));
      assert.equal(fs.readFileSync(saved, "utf8"), "fixture");
    }
    assert.equal(fs.existsSync(file(duplicate)), false);
  });
}
