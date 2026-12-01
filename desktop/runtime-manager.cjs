const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createHash, randomBytes } = require("node:crypto");
const { pathToFileURL } = require("node:url");

function targetFromFolder(folder) {
  if (typeof folder !== "string" || !path.isAbsolute(folder))
    throw Error("请选择本地工具箱的完整目录。");
  const selected = fs.realpathSync.native(folder);
  for (const candidate of [selected, path.join(selected, "resources", "app")]) {
    const manifest = path.join(candidate, "package.json");
    const stat = fs.statSync(manifest, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 1024 * 1024) continue;
    const content = fs.readFileSync(manifest, "utf8");
    let pkg;
    try { pkg = JSON.parse(content); }
    catch { throw Error("所选目录的 package.json 不是有效的 JSON。"); }
    if (pkg?.name !== "ai-work-monitor" || typeof pkg.version !== "string" || !pkg.version) continue;
    const root = fs.realpathSync.native(candidate);
    for (const file of ["dist/server/index.js", "dist/ui/index.html"]) {
      const absolute = path.join(root, file);
      if (!fs.statSync(absolute, { throwIfNoEntry: false })?.isFile() ||
          path.relative(absolute, fs.realpathSync.native(absolute)) !== "")
        throw Error("缺少可启动的构建文件，请先在源码目录运行 npm run build，或选择完整的安装目录。");
    }
    const installed = path.basename(root).toLowerCase() === "app" &&
      path.basename(path.dirname(root)).toLowerCase() === "resources";
    return Object.freeze({
      id: createHash("sha256").update(root).digest("hex"),
      kind: installed ? "installed" : "source", root, version: pkg.version,
    });
  }
  throw Error("所选目录未找到 AI Work Monitor。请选择其源码根目录或 Windows 安装目录。");
}

// Use a known interpreter, never resolve a bare executable in the selected project's cwd.
function runtimePath(runtime) {
  if (path.isAbsolute(runtime) && fs.statSync(runtime, { throwIfNoEntry: false })?.isFile()) return runtime;
  if (runtime === "node" || runtime === "node.exe") {
    for (const entry of (process.env.PATH || "").split(path.delimiter)) {
      if (!path.isAbsolute(entry)) continue;
      const file = path.join(entry, process.platform === "win32" ? "node.exe" : "node");
      if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    }
  }
  throw Error("运行台找不到用于启动预览的 Node 程序。");
}

function previewEnvironment(profile, data, kind, token) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(?:PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|LANG|LC_ALL|TZ)$/i.test(name))
      env[name] = value;
  }
  const home = path.join(profile, "home"), temp = path.join(profile, "temp");
  for (const dir of [home, temp, data]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return {
    ...env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"), TMP: temp, TEMP: temp, TMPDIR: temp,
    CODEX_HOME: path.join(home, ".codex"), CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    KIMI_CODE_HOME: path.join(home, ".kimi-code"), DSH_HOME: path.join(home, ".dsh"),
    DSH_AGENTS_HOME: path.join(home, ".agents"), AIWM_DATA_DIR: data,
    AIWM_PORT: "0", AIWM_LAUNCH_TOKEN: token, AIWM_RUNTIME_KIND: kind,
    AIWM_QUOTA_DISABLED: "1", NODE_ENV: "production",
  };
}

async function previewKey(data, storage) {
  if (!await storage?.isAsyncEncryptionAvailable())
    throw Error("系统凭据保护不可用，无法启动独立预览。");
  const file = path.join(data, "credential-key.dpapi");
  if (!fs.existsSync(file)) {
    const value = randomBytes(32).toString("base64");
    const ciphertext = await storage.encryptStringAsync(value);
    if ((await storage.decryptStringAsync(ciphertext)).result !== value)
      throw Error("系统凭据保护校验失败。");
    fs.writeFileSync(file, ciphertext, { flag: "wx", mode: 0o600 });
    return value;
  }
  const { result } = await storage.decryptStringAsync(fs.readFileSync(file));
  if (typeof result !== "string" || Buffer.from(result, "base64").length !== 32)
    throw Error("独立预览的凭据密钥无法读取。");
  return result;
}

async function captureStart(root, kind) {
  // Import the host's own build. Older managed versions do not report their source revision.
  const moduleUrl = pathToFileURL(path.join(__dirname, "../dist/server/runtime-info.js")).href;
  const { captureRuntimeStart } = await import(moduleUrl);
  return captureRuntimeStart(root, kind);
}

function childSnapshot(info, target, port) {
  if (!info || info.port !== port || info.root !== target.root || info.kind !== target.kind ||
      info.version !== target.version || typeof info.startedAt !== "string" || !Number.isFinite(Date.parse(info.startedAt))) return null;
  const commitId = value => typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value) ? value : null;
  return {
    startedAt: info.startedAt, commit: commitId(info.commit), buildCommit: commitId(info.buildCommit),
    branch: typeof info.branch === "string" && !/[\x00-\x1f\x7f]/.test(info.branch) ? info.branch : null,
    buildDirty: typeof info.buildDirty === "boolean" ? info.buildDirty : null,
  };
}

async function within(promise, ms, description) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(description)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

class RuntimeManager {
  constructor({ runtime, stateRoot, safeStorage, onUnavailable, startupMs = 60000, shutdownMs = 10000, snapshot = captureStart }) {
    this.runtime = runtime;
    this.stateRoot = stateRoot;
    this.storage = safeStorage;
    this.onUnavailable = onUnavailable;
    this.startupMs = startupMs;
    this.shutdownMs = shutdownMs;
    this.snapshot = snapshot;
    this.entries = new Map();
    this.closing = null;
  }
  prepare(folder) { return targetFromFolder(folder); }
  list() { return Array.from(this.entries.values(), e => ({ ...e.row })); }

  entry(id) {
    const entry = this.entries.get(id);
    if (!entry) throw Error("此实例不属于当前运行台。");
    return entry;
  }
  async action(entry, run) {
    if (this.closing) throw Error("运行台正在退出。");
    if (entry.action) throw Error("该实例正在处理另一项操作。");
    entry.action = Promise.resolve().then(run);
    try { await entry.action; return { ...entry.row }; }
    finally { entry.action = null; }
  }
  async start(target) {
    const fresh = this.prepare(target.root);
    if (fresh.id !== target.id || fresh.version !== target.version || fresh.kind !== target.kind)
      throw Error("选定的构建已发生变化，请重新选择目录。");
    if (this.closing) throw Error("运行台正在退出。");
    let entry = this.entries.get(fresh.id);
    if (!entry) {
      entry = { row: { ...fresh, state: "stopped", port: null, startedAt: null, commit: null,
        branch: null, buildCommit: null, buildDirty: null }, run: null, action: null };
      this.entries.set(fresh.id, entry);
    }
    return this.action(entry, () => entry.row.state === "running" ? undefined : this.launch(entry));
  }
  async restart(id) {
    const entry = this.entry(id);
    return this.action(entry, async () => { await this.halt(entry); await this.launch(entry); });
  }
  async stop(id) {
    const entry = this.entry(id);
    return this.action(entry, () => this.halt(entry));
  }
  openTarget(id) {
    const { row, run } = this.entry(id);
    if (row.state !== "running" || !run?.child.connected ||
        run.child.exitCode !== null || run.child.signalCode !== null)
      throw Error("预览实例尚未运行或已经退出。");
    const base = "http://127.0.0.1:" + row.port;
    return { base, url: base + "/?launch=" + run.token + "#home" };
  }

  async launch(entry) {
    const row = entry.row;
    if (entry.run) throw Error("上一个预览进程尚未退出。");
    row.state = "starting"; row.port = null; row.startedAt = null;
    row.commit = row.branch = row.buildCommit = row.buildDirty = null;
    delete row.error;
    try {
      const target = this.prepare(row.root);
      if (target.id !== row.id) throw Error("目标目录已改变，请重新选择。");
      const executable = runtimePath(this.runtime);
      const profile = path.join(this.stateRoot, row.id), data = path.join(profile, "data");
      const token = randomBytes(32).toString("base64url");
      const env = previewEnvironment(profile, data, target.kind, token);
      const key = await previewKey(data, this.storage);
      const snapshot = await this.snapshot(target.root, target.kind);
      if (this.closing) throw Error("运行台正在退出。");
      Object.assign(row, snapshot, target);
      const child = spawn(executable, [path.join(target.root, "dist/server/index.js")], {
        cwd: target.root, env, stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true, shell: false,
      });
      const ready = Promise.withResolvers(), exited = Promise.withResolvers();
      const run = { child, token, exited: exited.promise, stop: null };
      entry.run = run;
      const finish = code => {
        if (entry.run !== run) return;
        entry.run = null;
        row.port = null;
        if (row.state === "stopping") row.state = "stopped";
        else {
          row.state = "failed";
          row.error = "预览服务退出" + (code == null ? "" : "（退出码 " + code + "）") + "。";
          this.onUnavailable?.(row.id);
        }
        ready.reject(Error(row.error || "预览服务已停止。"));
        exited.resolve();
      };
      child.once("exit", finish);
      child.once("close", finish); // Failed spawn can close without an exit event.
      child.on("error", () => ready.reject(Error("预览服务启动或通信失败。")));
      child.on("message", msg => {
        if (entry.run !== run || row.state !== "starting") return;
        if (msg?.type === "credential-key-request")
          child.send({ type: "credential-key", key }, err => { if (err) ready.reject(Error("无法初始化预览凭据。")); });
        if (msg?.type === "listening") {
          if (Number.isInteger(msg.port) && msg.port >= 1 && msg.port <= 65535) ready.resolve(msg);
          else ready.reject(Error("预览服务没有返回有效端口。"));
        }
      });
      const listening = await within(ready.promise, this.startupMs, "等待预览服务启动超时。");
      if (entry.run !== run || row.state !== "starting" || this.closing) throw Error("预览启动已中止。");
      Object.assign(row, childSnapshot(listening.runtimeInfo, target, listening.port));
      row.port = listening.port; row.state = "running";
    } catch (error) {
      await this.halt(entry);
      row.state = "failed"; row.error = error.message;
      throw error;
    }
  }

  async halt(entry) {
    const run = entry.run;
    if (!run) return;
    if (run.stop) return run.stop;
    entry.row.state = "stopping"; entry.row.port = null;
    this.onUnavailable?.(entry.row.id);
    run.stop = (async () => {
      if (run.child.connected) run.child.send({ type: "shutdown" }, () => {});
      try { await within(run.exited, this.shutdownMs, "等待关闭超时"); }
      catch {
        // Kill only the ChildProcess handle this generation created. Never use a stored PID or port.
        if (entry.run === run && run.child.exitCode === null && run.child.signalCode === null) run.child.kill("SIGKILL");
        await within(run.exited, this.shutdownMs, "未能确认预览服务退出，已取消重新启动。");
      }
    })();
    try { await run.stop; }
    catch (error) { entry.row.state = "failed"; entry.row.error = error.message; throw error; }
    finally { run.stop = null; }
  }
  close() {
    if (!this.closing) this.closing = Promise.resolve().then(async () => {
      await Promise.all(Array.from(this.entries.values(), async entry => {
        await this.halt(entry);
        await entry.action?.catch(() => {}); // An interrupted start reports its own failure to the caller.
      }));
    }).catch(error => { this.closing = null; throw error; });
    return this.closing;
  }
}

module.exports = { RuntimeManager };
