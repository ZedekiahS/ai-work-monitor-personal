import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { captureRuntimeStart } from "../server/runtime-info.js";
const { RuntimeManager } = createRequire(import.meta.url)("../desktop/runtime-manager.cjs");

// Implements the candidate.8/.9 IPC protocol: credentials and an actual port, no runtimeInfo.
const service = `
import http from "node:http";
import {createHash} from "node:crypto";
let signature;
const server = http.createServer((req, res) => {
  if (new URL(req.url, "http://localhost").searchParams.get("launch") !== process.env.AIWM_LAUNCH_TOKEN) {
    res.writeHead(401).end(); return;
  }
  res.end(JSON.stringify({signature, data:process.env.AIWM_DATA_DIR, home:process.env.HOME, codex:process.env.CODEX_HOME,
    claude:process.env.CLAUDE_CONFIG_DIR, cwd:process.cwd(), quota:process.env.AIWM_QUOTA_DISABLED, port:process.env.AIWM_PORT}));
});
process.on("message", msg => {
  if (msg.type === "shutdown") server.close(() => process.exit(0));
  if (msg.type === "credential-key") {
    signature = createHash("sha256").update(msg.key).digest("hex");
    server.listen(Number(process.env.AIWM_PORT), "127.0.0.1", () => process.send({type:"listening", port:server.address().port}));
  }
});
process.send({type:"credential-key-request"});
`;

function setup(t: TestContext, options = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-runtime-")));
  const desk = new RuntimeManager({
    runtime: process.execPath, stateRoot: path.join(dir, "desk"), snapshot: captureRuntimeStart, shutdownMs: 2000,
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (value: string) => Buffer.from(value),
      decryptStringAsync: async (value: Buffer) => ({ result: value.toString() }),
    }, ...options,
  });
  t.after(async () => {
    await desk.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  function target(name: string, code = service, installed = false) {
    const folder = path.join(dir, name), root = installed ? path.join(folder, "resources/app") : folder;
    fs.mkdirSync(path.join(root, "dist/server"), { recursive: true });
    fs.mkdirSync(path.join(root, "dist/ui"), { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "ai-work-monitor", type: "module", version: "0.2.0-candidate.9" }));
    fs.writeFileSync(path.join(root, "dist/server/index.js"), code);
    fs.writeFileSync(path.join(root, "dist/ui/index.html"), "<!DOCTYPE html>");
    return { folder, root, selected: desk.prepare(folder) };
  }
  return { dir, desk, target };
}

test("the desk opens isolated source and installed previews, preserves their own state across restart, and stops by ownership", async t => {
  const { desk, target, dir } = setup(t);
  const source = target("source"), installed = target("installed", service, true);
  const alias = path.join(dir, "alias");
  fs.symlinkSync(source.root, alias, "junction");
  assert.equal(desk.prepare(alias).id, source.selected.id);
  assert.equal(desk.prepare(installed.root).id, installed.selected.id);
  assert.equal(desk.prepare(installed.folder).kind, "installed");
  const starting = desk.start(source.selected);
  await assert.rejects(desk.start(source.selected), /另一项操作/);
  const [a, b] = await Promise.all([starting, desk.start(installed.selected)]);
  assert.equal(a.state, "running");
  assert.equal(a.kind, "source");
  assert.notEqual(a.port, b.port);
  assert.equal(b.buildCommit, null);
  assert.deepEqual(await desk.start(desk.prepare(alias)), a);
  const oldUrl = desk.openTarget(a.id).url;
  const read = async (id: string) => {
    const { url, base } = desk.openTarget(id);
    assert.equal(new URL(url).origin, base);
    const res = await fetch(url);
    assert.equal(res.status, 200);
    return await res.json() as Record<string, string>;
  };
  const sa = await read(a.id), sb = await read(b.id);
  for (const state of [sa, sb]) {
    for (const key of ["data", "home", "codex", "claude"]) assert.ok(state[key].startsWith(path.join(dir, "desk") + path.sep));
    assert.equal(state.port, "0");
    assert.equal(state.quota, "1");
  }
  assert.notEqual(sa.data, sb.data);
  assert.notEqual(sa.signature, sb.signature);
  assert.equal(sa.cwd, source.root);
  assert.equal(sb.cwd, installed.root);
  assert.ok(!JSON.stringify(desk.list()).includes(new URL(oldUrl).searchParams.get("launch")!));
  assert.throws(() => desk.openTarget("unknown"), /不属于/);
  await assert.rejects(desk.stop("unknown"), /不属于/);
  const stopped = await desk.stop(a.id);
  assert.equal(stopped.port, null);
  assert.equal(stopped.state, "stopped");
  assert.throws(() => desk.openTarget(a.id));
  assert.equal((await read(b.id)).signature, sb.signature);
  await desk.restart(a.id);
  assert.equal((await read(a.id)).signature, sa.signature);
  assert.notEqual(desk.openTarget(a.id).url, oldUrl);
  await desk.close();
  assert.ok(desk.list().every((x: {state:string}) => x.state === "stopped"));
  await assert.rejects(desk.restart(a.id), /正在退出/);
});

test("invalid or incomplete projects do not launch; a failed start can be retried after rebuilding", async t => {
  const { desk, target, dir } = setup(t);
  assert.throws(() => desk.prepare(dir), /未找到/);
  const { selected, root } = target("broken", 'process.send({type:"listening",port:65536});process.on("message",m=>{if(m.type==="shutdown")process.exit(0)});');
  await assert.rejects(desk.start(selected), /有效端口/);
  assert.equal(desk.list()[0].state, "failed");
  assert.throws(() => desk.openTarget(selected.id));
  fs.writeFileSync(path.join(root, "dist/server/index.js"), service);
  assert.equal((await desk.restart(selected.id)).state, "running");
  await desk.stop(selected.id);
  fs.renameSync(path.join(root, "dist/ui/index.html"), path.join(root, "dist/ui/incomplete.html"));
  await assert.rejects(desk.restart(selected.id), /构建文件/);
  assert.equal(desk.list()[0].port, null);
});

test("an unexpected exit revokes the old link and a slow start is interrupted by desk shutdown", async t => {
  const { desk, target } = setup(t, { shutdownMs: 300 });
  const crash = target("exits", 'process.send({type:"listening",port:4318});setTimeout(()=>process.exit(3),100);');
  await desk.start(crash.selected);
  for (let i = 0; i < 100 && desk.list()[0].state === "running"; i++) await delay(10);
  assert.equal(desk.list()[0].state, "failed");
  assert.throws(() => desk.openTarget(crash.selected.id));
  const slow = target("slow", 'setInterval(()=>{},1000);');
  const pending = assert.rejects(desk.start(slow.selected));
  await delay(100);
  await Promise.all([desk.close(), pending]);
  assert.throws(() => desk.openTarget(slow.selected.id));
});

test("the child reports its own startup snapshot; a mismatched identity falls back to the launcher's evidence", async t => {
  const { desk, target } = setup(t);
  const selectedCommit = "a".repeat(40), builtCommit = "b".repeat(40);
  function code(root: string) {
    return service.replace('type:"listening", port:server.address().port', `type:"listening", port:server.address().port,
      runtimeInfo:{port:server.address().port,root:${root},version:"0.2.0-candidate.9",kind:"source",branch:"at-launch",
        startedAt:"2026-11-30T12:00:00.000Z",commit:"${selectedCommit}",buildCommit:"${builtCommit}",buildDirty:true,
        unrelated:"PRIVATE-FIXTURE"}`);
  }
  const current = await desk.start(target("current", code("process.cwd()")).selected);
  assert.equal(current.commit, selectedCommit);
  assert.equal(current.buildCommit, builtCommit);
  assert.equal(current.buildDirty, true);
  assert.equal(current.branch, "at-launch");
  assert.equal(current.startedAt, "2026-11-30T12:00:00.000Z");
  assert.ok(!JSON.stringify(current).includes("PRIVATE-FIXTURE"));
  const mismatch = await desk.start(target("other", code('"incorrect"')).selected);
  assert.equal(mismatch.commit, null);
  assert.equal(mismatch.buildCommit, null);
  assert.equal(mismatch.kind, "source");
});
