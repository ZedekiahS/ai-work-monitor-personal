const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const cp = require("node:child_process");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");

const product = "AI Work Monitor";
const appName = product + ".app";
const executable = path.join("Contents", "MacOS", product);
const cpu = { arm64: 0x0100000c, x64: 0x01000007 };

function run(command, args, failure) {
  return new Promise((resolve, reject) => {
    cp.execFile(command, args, { timeout: 120000 }, (error, out) =>
      error ? reject(Error(failure)) : resolve(out.trim()));
  });
}

async function verifyBundle(app, version, arch) {
  const metadata = path.join(app, "Contents", "Info.plist");
  const binary = path.join(app, executable);
  if (await fs.realpath(binary) !== binary || await fs.realpath(metadata) !== metadata)
    throw Error("更新包中的应用路径异常。");
  for (const [key, value] of [
    ["CFBundleIdentifier", "local.ai.work.monitor"],
    ["CFBundleShortVersionString", version],
    ["CFBundleExecutable", product],
  ]) {
    const field = await run("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", metadata], "无法读取应用信息。");
    if (field !== value) throw Error("更新包的应用标识或版本不符。");
  }
  // Both published DMGs contain a single 64-bit Mach-O. Reading its header
  // avoids requiring Xcode's lipo on an end user's computer.
  const handle = await fs.open(binary, "r");
  try {
    const header = Buffer.alloc(8);
    await handle.read(header, 0, header.length, 0);
    if (header.readUInt32LE(0) !== 0xfeedfacf || header.readUInt32LE(4) !== cpu[arch])
      throw Error("更新包的芯片类型与当前应用不符。");
  } finally { await handle.close(); }
  await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], "新版应用的代码签名校验失败。");
}

async function prepareMacUpdate({ file, version, arch, execPath, dir, pid, sha256 }) {
  const app = path.resolve(execPath, "../../..");
  const parent = path.dirname(app);
  if (![path.resolve("/Applications"), path.join(os.homedir(), "Applications")].includes(parent) ||
      path.basename(app) !== appName || path.join(app, executable) !== execPath ||
      await fs.realpath(execPath) !== execPath)
    throw Error("请将应用放入「应用程序」后再更新。");
  const original = await fs.stat(app, { bigint: true });
  const hash = createHash("sha256");
  const image = await fs.open(file, "r");
  try {
    for await (const bytes of image.createReadStream({ autoClose: false })) hash.update(bytes);
  } finally { await image.close(); }
  if (hash.digest("hex") !== sha256) throw Error("磁盘映像校验失败，请重新下载。");

  // Staging next to the live app also tests write access before quitting.
  // userData, which holds the download, may be on a different volume.
  let stage;
  try { stage = await fs.mkdtemp(path.join(parent, ".aiwm-update-")); }
  catch { throw Error("无法写入「应用程序」，请手动安装更新。"); }
  const next = path.join(stage, appName);
  try {
    const mount = await fs.mkdtemp(path.join(dir, "volume-"));
    await run("/usr/bin/hdiutil", ["verify", file], "磁盘映像验证失败。");
    await run("/usr/bin/hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, file], "无法挂载磁盘映像。");
    try {
      await run("/usr/bin/ditto", [path.join(mount, appName), next], "无法复制新版应用，请检查磁盘空间和权限。");
    } finally {
      await run("/usr/bin/hdiutil", ["detach", mount], "无法推出更新映像，请在访达中推出后重试。");
    }
    await verifyBundle(next, version, arch);
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true });
    throw error;
  }
  const plan = { pid, app, stage, dir, version, arch, inode: String(original.ino) };
  return async () => {
    try { await startAssistant(execPath, plan); }
    catch (error) {
      await fs.rm(stage, { recursive: true, force: true });
      throw error;
    }
  };
}

// The installed collector already uses this executable as Node. Wait until
// this module has loaded in a detached process before allowing app.quit().
function startAssistant(execPath, plan) {
  return new Promise((resolve, reject) => {
    const child = cp.spawn(execPath, [__filename], {
      cwd: plan.dir, detached: true, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    const fail = () => {
      clearTimeout(timer);
      reject(Error("无法启动更新助手。"));
    };
    const timer = setTimeout(() => { child.kill(); fail(); }, 15000);
    child.once("error", fail);
    child.once("exit", fail);
    child.once("message", () => {
      child.send(plan, error => {
        if (error) return fail();
        clearTimeout(timer);
        child.removeListener("exit", fail);
        child.disconnect();
        child.unref();
        resolve();
      });
    });
  });
}

async function waitFor(check, ms) {
  const end = Date.now() + ms;
  do {
    if (await check()) return true;
    await delay(250);
  } while (Date.now() < end);
  return false;
}

async function install({ pid, app, stage, dir, version, arch, inode }) {
  const next = path.join(stage, appName);
  const old = path.join(stage, "previous");
  const report = text => fs.writeFile(path.join(dir, "failure.txt"), text, "utf8");
  const open = () => run("/usr/bin/open", ["-n", app], "无法启动新版应用。");
  const stopped = await waitFor(() => {
    try { process.kill(pid, 0); return false; }
    catch (error) { return error.code === "ESRCH"; }
  }, 120000);
  if (!stopped) {
    await report("旧版应用未退出，更新已取消。");
    await fs.rm(stage, { recursive: true, force: true });
    return;
  }

  let saved = false, replaced = false;
  try {
    if (String((await fs.lstat(app, { bigint: true })).ino) !== inode) {
      await fs.rm(stage, { recursive: true, force: true });
      return report("应用已被替换，请重新检查更新。");
    }
    await verifyBundle(next, version, arch);
    await fs.rename(app, old);
    saved = true;
    await fs.rename(next, app);
    replaced = true;
    await open();
  } catch {
    if (saved) {
      try {
        if (replaced) await fs.rename(app, next);
        await fs.rename(old, app);
      } catch { return report("恢复旧版失败，旧版保留在 " + old); }
    }
    await report("无法替换或启动应用，已保留旧版。请检查「应用管理」权限或手动安装。");
    await open();
    await fs.rm(stage, { recursive: true, force: true });
    return;
  }
  // LaunchServices accepting the request is not proof that startup worked.
  // A Keychain prompt can delay the new process. Never move a running bundle.
  const started = await waitFor(async () => {
    try { return (await fs.readFile(path.join(dir, "started"), "utf8")).trim() === version; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }, 300000);
  if (!started) return report("未确认新版启动，旧版备份保留在 " + old);
  await fs.rm(stage, { recursive: true, force: true });
}

if (require.main === module && process.send) {
  delete process.env.ELECTRON_RUN_AS_NODE;
  process.once("message", plan => {
    install(plan).catch(async () => {
      process.exitCode = 1;
      await fs.writeFile(path.join(plan.dir, "failure.txt"),
        "更新助手执行中断，请检查「应用程序」及暂存目录 " + plan.stage, { flag: "wx" })
        .catch(error => { if (error.code !== "EEXIST") throw error; });
    });
  });
  process.send("ready");
}

module.exports = { prepareMacUpdate };
