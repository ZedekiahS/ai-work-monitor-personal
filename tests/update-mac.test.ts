import assert from "node:assert/strict";
import cp from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const filename = require.resolve("../desktop/update-mac.cjs");
const source = fs.readFileSync(filename, "utf8");
const product = "AI Work Monitor";
const executable = path.join("Contents", "MacOS", product);

// The test treats a disposable directory as ~/Applications. Neither the real
// Applications folder nor the system launcher are reachable from the helper.
function fixture(t: TestContext, arch = "arm64", dmg?: string) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-mac-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, "user data");
  const app = path.join(home, "Applications", product + ".app");
  const execPath = path.join(app, executable);
  const file = dmg || path.join(dir, "更新.dmg");
  const version = dmg ? require("../package.json").version : "0.2.7";
  fs.mkdirSync(dir);
  fs.mkdirSync(path.dirname(execPath), { recursive: true });
  fs.writeFileSync(execPath, "old");
  if (!dmg) fs.writeFileSync(file, "image");
  const config = { arch, version, file, pid: 123, dir, execPath,
    sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex") };
  const options = { fail: "", wrongArch: false, stillRunning: false, confirm: true };
  const calls: string[] = [];
  const binary = () => fs.readFileSync(execPath).subarray(0, 3).toString();
  let plan: any, now = 0;
  const tools = {
    spawn(command: string, args: string[], opts: cp.SpawnOptions) {
      assert.equal(command, execPath);
      assert.deepEqual([...args], [filename]);
      assert.equal(opts.detached, true);
      assert.equal(opts.env?.ELECTRON_RUN_AS_NODE, "1");
      const child = Object.assign(new EventEmitter(), {
        send(value: object, cb: () => void) { plan = value; cb(); },
        disconnect() {}, unref() {},
      });
      queueMicrotask(() => options.fail === "spawn" ? child.emit("error", Error()) : child.emit("message", "ready"));
      return child;
    },
    execFile(cmd: string, args: string[], opts: cp.ExecFileOptions, cb: (err: Error | null, stdout: string) => void) {
      const tool = cmd === "/usr/bin/hdiutil" ? args[0] : path.basename(cmd);
      calls.push(tool);
      if (options.fail === tool && (tool !== "open" || binary() !== "old")) return cb(Error(tool), "");
      if (tool === "open") {
        assert.deepEqual([...args], ["-n", app]);
        if (options.confirm && binary() !== "old") fs.writeFileSync(path.join(dir, "started"), version);
        return cb(null, "");
      }
      if (dmg) {
        assert.ok(["/usr/bin/hdiutil", "/usr/bin/ditto", "/usr/bin/plutil", "/usr/bin/codesign"].includes(cmd));
        return cp.execFile(cmd, args, opts, cb);
      }
      if (tool === "attach") {
        assert.deepEqual([...args].slice(0, 4), ["attach", "-readonly", "-nobrowse", "-mountpoint"]);
        assert.equal(args.at(-1), file);
      }
      if (tool === "ditto") {
        const next = path.join(args[1], executable);
        fs.mkdirSync(path.dirname(next), { recursive: true });
        fs.writeFileSync(path.join(args[1], "Contents", "Info.plist"), "plist");
        const header = Buffer.alloc(8);
        header.writeUInt32LE(0xfeedfacf);
        header.writeUInt32LE((arch === "arm64") !== options.wrongArch ? 0x0100000c : 0x01000007, 4);
        fs.writeFileSync(next, header);
      }
      if (tool === "plutil") {
        const metadata = { CFBundleIdentifier: "local.ai.work.monitor",
          CFBundleShortVersionString: version, CFBundleExecutable: product };
        return cb(null, options.fail === args[1] ? "other" : metadata[args[1] as keyof typeof metadata]);
      }
      cb(null, "");
    },
  };
  const mod = { exports: {} };
  const { prepareMacUpdate, install } = vm.runInNewContext(source + "\n;({ prepareMacUpdate, install })", {
    module: mod, __filename: filename, Buffer, clearTimeout, setTimeout,
    require: (id: string) => id === "node:child_process" ? tools : id === "node:os" ? { homedir: () => home } :
      id === "node:timers/promises" ? { setTimeout: async () => { now += 300001; } } : require(id),
    Date: { now: () => now },
    process: {
      env: {}, kill(pid: number, signal: number) {
        assert.equal(pid, config.pid);
        assert.equal(signal, 0);
        if (!options.stillRunning) throw Object.assign(Error(), { code: "ESRCH" });
      },
    },
  });
  return {
    config, options, calls, prepare: () => prepareMacUpdate(config), binary, plan: () => plan,
    failure: () => fs.readFileSync(path.join(dir, "failure.txt"), "utf8"),
    async apply() {
      await (await prepareMacUpdate(config))();
      assert.equal(binary(), "old");
      await install(plan);
    },
  };
}

for (const arch of ["arm64", "x64"]) {
  test("Mac " + arch + " 只读挂载和验证后，等待退出再替换，重启成功后移除中转目录", async t => {
    const f = fixture(t, arch);
    await f.apply();
    assert.notEqual(f.binary(), "old");
    assert.equal(fs.existsSync(f.plan().stage), false);
    assert.deepEqual(f.calls.slice(0, 4), ["verify", "attach", "ditto", "detach"]);
    assert.equal(f.calls.filter(x => x === "codesign").length, 2);
    assert.equal(f.calls.at(-1), "open");
  });
}

test("Mac 错误包和助手启动失败均在退出前中止，复制中断仍推出磁盘", async t => {
  for (const scenario of ["digest", "arch", "CFBundleIdentifier", "CFBundleShortVersionString", "codesign", "ditto", "spawn"]) {
    const f = fixture(t);
    f.options.fail = scenario;
    if (scenario === "arch") f.options.wrongArch = true;
    if (scenario === "digest") fs.appendFileSync(f.config.file, "changed");
    await assert.rejects(f.apply(), /校验失败|不符|无法/);
    assert.equal(f.binary(), "old");
    if (scenario === "ditto") assert.equal(f.calls.at(-1), "detach");
    if (scenario === "digest") assert.equal(f.calls.length, 0);
  }
  const outside = fixture(t);
  outside.config.execPath = path.join(outside.config.dir, "other", executable);
  await assert.rejects(outside.prepare(), /应用程序/);
});

test("Mac 旧进程未退出不覆盖，系统拒绝打开新版时回滚，未确认启动时保留备份", async t => {
  const timeout = fixture(t);
  timeout.options.stillRunning = true;
  await timeout.apply();
  assert.equal(timeout.binary(), "old");
  assert.match(timeout.failure(), /未退出/);
  const rollback = fixture(t);
  rollback.options.fail = "open";
  await rollback.apply();
  assert.equal(rollback.binary(), "old");
  assert.match(rollback.failure(), /保留旧版/);
  assert.deepEqual(rollback.calls.slice(-2), ["open", "open"]);
  const delayed = fixture(t);
  delayed.options.confirm = false;
  await delayed.apply();
  assert.match(delayed.failure(), /未确认/);
  assert.equal(fs.readFileSync(path.join(delayed.plan().stage, "previous", executable), "utf8"), "old");
});

test("独立助手通过 IPC 接收计划，等待原进程退出后拒绝覆盖已经变化的应用", async t => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-assistant-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = path.join(dir, "AI Work Monitor.app");
  const stage = path.join(dir, ".aiwm-update-test");
  fs.mkdirSync(app);
  fs.mkdirSync(stage);
  const previous = cp.spawnSync(process.execPath, ["--version"], { windowsHide: true });
  assert.equal(previous.status, 0);
  const { startAssistant } = vm.runInNewContext(source + "\n;({ startAssistant })", {
    module: { exports: {} }, require, __filename: filename, process, setTimeout, clearTimeout,
  });
  await startAssistant(process.execPath, { pid: previous.pid, app, stage, dir, inode: "changed" });
  const failure = path.join(dir, "failure.txt");
  for (let i = 0; i < 100 && !fs.statSync(failure, { throwIfNoEntry: false })?.size; i++) await delay(50);
  assert.match(fs.readFileSync(failure, "utf8"), /已被替换/);
  assert.ok(fs.existsSync(app));
});

// The repository's macOS workflow packages the DMG before running npm test.
if (process.platform === "darwin" && process.env.GITHUB_ACTIONS === "true") {
  test("Mac 安装包在临时应用目录中通过真实 DMG 挂载、签名、架构与替换验证", async t => {
    const image = fs.readdirSync("release").filter(name => name.endsWith("-mac-" + process.arch + ".dmg"));
    assert.equal(image.length, 1);
    const f = fixture(t, process.arch, path.resolve("release", image[0]));
    await f.apply();
    assert.notEqual(f.binary(), "old");
    assert.equal(f.calls.at(-1), "open");
  });
}
