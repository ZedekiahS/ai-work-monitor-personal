const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { pipeline } = require("node:stream/promises");

async function download(url, signal) {
  // GitHub redirects release assets to a short-lived signed CDN URL.
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetch(url, { signal, redirect: "manual", headers: { "user-agent": "ai-work-monitor" } });
    if (response.status === 200 && response.body) return response.body;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || !location)
      throw Error("下载失败，GitHub 返回 HTTP " + response.status);
    const next = new URL(location, url);
    if (next.protocol !== "https:" || next.username || next.password || next.port ||
        !["release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(next.hostname))
      throw Error("安装包下载地址异常。");
    url = next.href;
  }
  throw Error("下载重定向次数过多。");
}

function createAppUpdater({
  userData, current, confirm, quit, platform = process.platform, arch = process.arch,
  execPath = process.execPath, pid = process.pid,
  lookup = async (...args) => (await import("../dist/core/update-check.js")).installerAsset(...args),
  fetchBody = download,
  prepare = platform === "win32" ? require("./update-win.cjs").prepareWindowsUpdate :
    require("./update-mac.cjs").prepareMacUpdate,
}) {
  const root = path.join(userData, "updates");
  const marker = path.join(root, "pending.json");
  const name = platform === "win32" ? "installer.exe" : "installer.dmg";
  let state = { phase: "idle" }, active, confirming = false;
  function failed(version, error) {
    state = { phase: "failed", version, error };
  }
  function checkedRoot() {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(root).isSymbolicLink()) throw Error("更新目录不可用。");
  }
  // Only acknowledge a handoff after the collector and the application window
  // have started. The macOS helper keeps its rollback copy until this point.
  function started(ready = true) {
    if (!fs.existsSync(marker)) return;
    try {
      checkedRoot();
      const { folder, version } = JSON.parse(fs.readFileSync(marker, "utf8"));
      if (!/^install-[a-zA-Z0-9]{6}$/.test(folder) || typeof version !== "string") throw Error();
      const dir = path.join(root, folder);
      if (fs.lstatSync(dir).isSymbolicLink()) throw Error();
      const receipt = path.join(dir, "started");
      const problem = path.join(dir, "failure.txt");
      if (version === current) {
        if (!ready) return;
        fs.writeFileSync(receipt, current, { flag: "wx" });
      } else {
        failed(version, fs.existsSync(problem) ? fs.readFileSync(problem, "utf8").trim().slice(0, 240) :
          "上次更新没有完成，请重试或手动安装。");
      }
      fs.unlinkSync(marker);
      // Leave the tiny helper receipt intact. The installer can still be
      // locked for a moment if the OS hasn't released its file handle yet.
      fs.rmSync(path.join(dir, name), { force: true });
    } catch {
      if (state.phase !== "failed") failed(undefined, "无法核对上次更新记录，请检查应用存储目录。");
    }
  }

  async function install(version, controller) {
    let file, handedOff = false, marked = false;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60 * 1000)]);
    try {
      const asset = await lookup(current, version, platform, arch, signal);
      signal.throwIfAborted();
      checkedRoot();
      const dir = fs.mkdtempSync(path.join(root, "install-"));
      file = path.join(dir, name);
      state = { phase: "downloading", version, received: 0, total: asset.size };
      const body = await fetchBody(asset.url, signal);
      let received = 0;
      await pipeline(body, async function* (source) {
        for await (const chunk of source) {
          received += chunk.length;
          if (received > asset.size) throw Error("安装包大小不符，已停止更新。");
          state = { ...state, received };
          yield chunk;
        }
      }, fs.createWriteStream(file, { flags: "wx", mode: 0o600, flush: true }), { signal });
      signal.throwIfAborted();
      if (received !== asset.size) throw Error("安装包下载不完整，请重试。");
      state = { phase: "verifying", version };
      const hash = createHash("sha256");
      for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
      if (hash.digest("hex") !== asset.sha256) throw Error("安装包 SHA-256 校验失败，已停止更新。");
      fs.writeFileSync(marker, JSON.stringify({ folder: path.basename(dir), version }), { flag: "wx" });
      marked = true;
      const launch = await prepare({ file, version, arch, execPath, pid, dir, sha256: asset.sha256 });
      state = { phase: "installing", version };
      await launch();
      handedOff = true;
      quit();
    } catch (error) {
      if (controller.signal.aborted) state = { phase: "idle" };
      else if (signal.aborted) failed(version, "下载超时，请检查网络后重试。");
      else if (error.code === "ENOSPC") failed(version, "磁盘空间不足，请清理后重试。");
      else failed(version, error.message === "fetch failed" ? "无法连接 GitHub，请检查网络后重试。" : error.message);
    } finally {
      if (!handedOff) {
        try {
          if (marked) fs.unlinkSync(marker);
          if (file) fs.rmSync(file, { force: true });
        } catch {
          failed(version, "没能清理未完成的更新，请检查应用存储目录。");
        }
        active = undefined;
      }
    }
  }

  async function handle(action, version) {
    if (action === "status") return state;
    if (action === "cancel") {
      if (state.phase === "downloading") active?.abort();
      return state;
    }
    if (action !== "start" || typeof version !== "string" || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version))
      throw Error("更新请求无效。");
    if (active || confirming) return state;
    confirming = true;
    try {
      if (!await confirm(version)) return state;
      active = new AbortController();
      state = { phase: "downloading", version, received: 0 };
      void install(version, active);
      return state;
    } finally {
      confirming = false;
    }
  }
  // Read a failed attempt before the renderer asks for its initial status.
  started(false);
  return { handle, started, stop: () => { if (state.phase === "downloading") active?.abort(); } };
}

module.exports = { createAppUpdater, download };
