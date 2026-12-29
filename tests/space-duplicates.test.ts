import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { SpaceItem } from "../core/space-cleanup.js";
import { verifyPackageCopies } from "../server/space-duplicates.js";

const release = "work/release-candidate9/assets/AI.Work.Monitor.Setup.0.2.0-candidate.9.exe";
const staged = "work/release-candidate9/source/release/AI Work Monitor Setup 0.2.0-candidate.9.exe";

function fixture() {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-copies-")));
  const folder = path.join(dir, "项目");
  function write(relative: string, data = "test") {
    const file = path.join(folder, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { flag: "wx" });
    const stat = fs.statSync(file, { bigint: true });
    return {
      path: relative, bytes: Number(stat.size), modified: Number(stat.mtimeMs),
      kind: "package", origin: "测试", reason: "package",
    } satisfies SpaceItem;
  }
  const verify = (...items: SpaceItem[]) => verifyPackageCopies(folder, items, new AbortController().signal);
  return { dir, folder, write, verify };
}

test("只读匹配 Windows 安装包中转件和两种 Mac 验收镜像，始终保留发行件", async () => {
  const { folder, write, verify } = fixture();
  const pairs = [
    [staged, release],
    ["work/release-candidate8/source/release/widget/AI.Usage.Window.Setup.0.2.0-candidate.8.exe",
      "work/release-candidate8/assets/AI.Usage.Window.Setup.0.2.0-candidate.8.exe"],
    ["work/windows-release-20261204/source/release/AI Work Monitor Setup 0.2.0.exe",
      "work/release-v0.2.0/assets/AI.Work.Monitor.Setup.0.2.0.exe"],
    ["work/mac-validation/fetch-HO2dUA/AI.Work.Monitor-0.2.0-mac-arm64.dmg",
      "work/release-v0.2.0/assets/AI.Work.Monitor-0.2.0-mac-arm64.dmg"],
    ["work/mac-validation/fetch-Tdo57l/AI.Work.Monitor-0.2.0-candidate.9-mac-x64.dmg",
      "release/macos/62a1a2a1/AI.Work.Monitor-0.2.0-candidate.9-mac-x64.dmg"],
  ] as const;
  const items = pairs.flat().map(f => write(f));
  const before = structuredClone(items);
  const result = await verify(...items);
  assert.deepEqual(result.copies, new Map(pairs));
  assert.equal(result.incomplete, false);
  assert.deepEqual(items, before);
  for (const item of items) assert.equal(fs.readFileSync(path.join(folder, item.path), "utf8"), "test");
});

test("同大小内容不同、不同版本、未知位置、空文件和普通归档均不判为重复安装包", async () => {
  const { write, verify } = fixture();
  const body = "x".repeat(1024 * 1024);
  const result = await verify(
    write(release, body + "1"), write(staged, body + "2"),
    write(staged.replace("candidate.9", "candidate.8"), body + "1"),
    write(staged.replace("source/release", "archive"), body + "1"),
    write("assets/Empty.msi", ""), write("work/release/source/release/Empty.msi", ""),
    write("assets/app-64.7z"), write("work/release/source/release/app-64.7z"),
  );
  assert.equal(result.copies.size, 0);
  assert.equal(result.incomplete, false);
});

test("拒绝路径逃逸、链接目录、硬链接以及发现后发生变化的文件", async () => {
  const { dir, folder, write, verify } = fixture();
  const keep = write(release);
  const candidate = write(staged);
  const file = path.join(folder, staged);
  fs.linkSync(file, path.join(folder, "other.exe"));
  assert.deepEqual(await verify(keep, candidate), { copies: new Map(), incomplete: true });
  const outside = path.join(dir, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "setup.exe"), "test");
  fs.symlinkSync(outside, path.join(folder, "assets"), process.platform === "win32" ? "junction" : "dir");
  const target = write("work/release/source/release/setup.exe");
  const linked = { ...target, path: "assets/setup.exe", modified: Number(fs.statSync(path.join(outside, "setup.exe"), { bigint: true }).mtimeMs) };
  assert.deepEqual(await verify(linked, target), { copies: new Map(), incomplete: true });
  assert.equal((await verify(keep, { ...candidate, path: "../" + staged })).copies.size, 0);
  const stale = write("work/windows-release-1/source/release/AI Work Monitor Setup 0.2.0-candidate.9.exe");
  fs.utimesSync(path.join(folder, stale.path), new Date(0), new Date(0));
  assert.deepEqual(await verify(keep, stale), { copies: new Map(), incomplete: true });
});

test("限制安装包校验开销并响应取消，未完成的比较不会产生建议", async () => {
  const { folder, write, verify } = fixture();
  const keep = write(release), candidate = write(staged);
  const large = [keep, candidate].map(i => ({ ...i, bytes: 5 * 1024 ** 3 }));
  assert.deepEqual(await verify(...large), { copies: new Map(), incomplete: true });
  const controller = new AbortController();
  const pending = verifyPackageCopies(folder, [keep, candidate], controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(verifyPackageCopies(folder, [], controller.signal), { name: "AbortError" });
});
