import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

const { createAppStorage } = createRequire(import.meta.url)("../desktop/app-storage.cjs");

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-app-storage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const data = path.join(dir, "data");
  function write(relative: string, bytes: number) {
    const file = path.join(data, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(bytes));
    return file;
  }
  write("monitor.sqlite", 10);
  write("monitor.sqlite-wal", 4);
  write("monitor.sqlite-shm", 2);
  write("search.sqlite", 12);
  write("search.sqlite-journal", 1);
  write("pets/skin/pack.png", 3);
  write("backups/pre-upgrade/monitor.sqlite", 23);
  write("mcp-backups/host/entry", 4);
  write("space-quarantine/id/objects-0/0", 22);
  write("diagnostics.json", 5);
  write("other-project/file.txt", 1024);
  const session = {
    bytes: 48,
    async getCacheSize() { return this.bytes; },
    async clearCache() { this.bytes = 0; },
  };
  const opened: string[] = [];
  const shell = { async openPath(folder: string) { opened.push(folder); return ""; } };
  const storage = createAppStorage({ data, userData: dir, session, shell });
  return { data, session, storage, shell, opened };
}

test("application storage counts SQLite journals and in-directory data once without following links", async t => {
  const { data, storage, opened } = fixture(t);
  fs.linkSync(path.join(data, "monitor.sqlite"), path.join(data, "monitor.sqlite-journal"));
  fs.symlinkSync(path.join(data, "other-project"), path.join(data, "pets", "shortcut"), "junction");
  const { items, cacheBytes } = await storage("summary");
  assert.deepEqual(items.map(({ label, bytes }: { label: string; bytes: number }) => [label, bytes]), [
    ["监控数据库", 16], ["会话搜索索引", 13], ["历史与配置备份", 27],
    ["桌宠形象", 3], ["隔离目录", 22], ["其他应用数据", 5],
  ]);
  assert.match(items.find((item: { label: string }) => item.label === "隔离目录").note, /数据目录/);
  assert.equal(cacheBytes, 48);
  assert.deepEqual(opened, []);
});

test("application storage only opens its fixed directory and clears HTTP cache, preserving all data", async t => {
  const { storage, data, opened, session } = fixture(t);
  const original = await storage("open");
  await assert.rejects(storage({ action: "open", path: os.tmpdir() }), /未知/);
  await assert.rejects(storage("clearStorageData"), /未知/);
  assert.deepEqual(opened, [data]);
  assert.equal(session.bytes, 48);
  const result = await storage("clearCache");
  assert.equal(result.cacheBytes, 0);
  assert.deepEqual(result.items, original.items);
});

test("failed OS or cache operations are surfaced", async t => {
  const { storage, session, shell } = fixture(t);
  shell.openPath = async () => "failed";
  session.clearCache = async () => { throw Error("denied"); };
  await assert.rejects(storage("open"), /打开/);
  await assert.rejects(storage("clearCache"), /denied/);
});
