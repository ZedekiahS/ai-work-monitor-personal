import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL("../desktop/update-win.cjs", import.meta.url), "utf8");
function prepare(start: Function, files: unknown = fs) {
  const mod = { exports: {} as any };
  runInNewContext(source, {
    module: mod, process, setTimeout, clearTimeout,
    require: (name: string) => name === "node:child_process" ? { spawn: start }
      : name === "node:fs" ? files : require(name),
  });
  return mod.exports.prepareWindowsUpdate;
}
const options = {
  file: "C:\\Music & Downloads\\setup.exe", execPath: "C:\\My Apps\\AI Work Monitor.exe",
  version: "0.2.7", dir: "C:\\Music & Downloads", arch: "x64", pid: 42,
  sha256: createHash("sha256").update("fixture").digest("hex"),
};

test("Windows upgrade rejects unsupported targets and unsafe NSIS installation paths", async () => {
  const plan = prepare(() => assert.fail("must not start"));
  for (const patch of [{ arch: "arm64" }, { file: "setup.exe" }, { sha256: "abc" },
    { execPath: "C:\\Tools\\other.exe" }, { execPath: "C:\\O'Brien\\AI Work Monitor.exe" }])
    await assert.rejects(plan({ ...options, ...patch }), /手动下载/);
});

test("Windows helper receives paths as data and quits only after positive acknowledgement", async () => {
  for (const ready of [false, true]) {
    const child = Object.assign(new EventEmitter(), { exitCode: ready ? null : 1, unref() {} });
    let reply = "";
    const start = await prepare((file: string, args: string[], opts: any) => {
      assert.match(file, /System32\\cmd.exe$/i);
      assert.ok(opts.windowsHide && opts.detached);
      assert.equal(opts.stdio, "ignore");
      assert.deepEqual([...args].slice(0, 3), ["/d", "/c", ".\\WindowsPowerShell\\v1.0\\powershell.exe"]);
      assert.doesNotMatch(args.at(-1)!, /[%"\r\n]/);
      assert.equal(opts.env.AIWM_SETUP_FILE, options.file);
      assert.equal(opts.env.AIWM_RESTART_EXE, options.execPath);
      assert.ok(args.every(s => !s.includes(options.file) && !s.includes(options.execPath)));
      return child;
    }, {
      existsSync: () => ready,
      writeFileSync: (name: string) => { reply = name; },
    })(options);
    const started = start();
    assert.equal(reply, "");
    child.emit("spawn");
    if (ready) await started;
    else await assert.rejects(started, /无法启动/);
    assert.equal(reply, ready ? path.win32.join(options.dir, "helper-go") : "");
  }
});

// Exercise Windows PowerShell, PID waiting, SHA-256, arguments and post-install
// verification. Replace the registry lookup and both process starts with fixture
// observations so this can never install anything or touch an existing copy.
if (process.platform === "win32") {
  for (const variant of ["valid", "changed", "wrong-version", "reader", "collector"]) {
    test("Windows update survives parent exit with a fake installer: " + variant, async () => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm 更新 & test-"));
      const dir = path.join(base, "下载");
      const app = path.join(base, "App $ Test");
      const file = path.join(dir, "setup.exe");
      const track = path.join(dir, "events.txt");
      const execPath = path.join(app, "AI Work Monitor.exe");
      fs.mkdirSync(dir);
      fs.mkdirSync(path.join(app, "resources/app"), { recursive: true });
      fs.writeFileSync(file, "fixture");
      fs.writeFileSync(path.join(app, "Uninstall AI Work Monitor.exe"), "");
      fs.writeFileSync(path.join(app, "resources/app/package.json"), JSON.stringify({
        name: "ai-work-monitor", version: variant === "wrong-version" ? "0.2.6" : options.version,
      }));
      const busy = variant === "reader" || variant === "collector";
      const script = source
        .replace("$busy = Get-Process |", busy ?
          "$busy = [pscustomobject]@{Path=$runtime;Id=4} |" : "$busy = Get-Process |")
        .replace(/\$command = \(Get-CimInstance.+/, "$command = $env:FIXTURE_COMMAND;")
        .replace("$i -lt 40", "$i -lt 1")
        .replace(/\$registered = \[Microsoft.Win32.Registry\].+/, "$registered = $folder;")
        .replace("$_.ProcessName -eq 'AI Work Monitor'", "$false")
        .replace("$installer = [Diagnostics.Process]::Start($info)",
          "[IO.File]::AppendAllText($env:TRACE, $info.Arguments); $installer = $owner")
        .replace("$null = [Diagnostics.Process]::Start($start)",
          "[IO.File]::AppendAllText($env:TRACE, '|restart|' + $start.FileName)");
      assert.doesNotMatch(script, /Win32\.Registry|Process\]::Start\(/);
      const owner = spawnSync(process.execPath, ["--input-type=commonjs", "-"], {
        input: script + `
          const opts = JSON.parse(process.env.FIXTURE);
          prepareWindowsUpdate({...opts, pid: process.pid}).then(start => start()).then(() => {
            if (fs.existsSync(process.env.TRACE)) throw Error("installed before exit");
            if (opts.tamper) fs.appendFileSync(opts.file, "tampered");
          });
        `,
        encoding: "utf8", windowsHide: true, timeout: 25000,
        env: { ...process.env, TRACE: track, FIXTURE_COMMAND:
          '"' + app + '\\resources\\runtime\\node.exe" "' + app + '\\resources\\app\\dist\\server\\' +
          (variant === "reader" ? "session-reference-mcp" : "index") + '.js" --project "C:\\demo"',
          FIXTURE: JSON.stringify({
          ...options, file, execPath, dir, tamper: variant === "changed",
        }) },
      });
      assert.equal(owner.status, 0, owner.stderr);
      for (let i = 0; i < 200; i++) {
        if (fs.existsSync(track) && fs.readFileSync(track, "utf8").includes("|restart|")) break;
        await delay(50);
      }
      const trace = fs.readFileSync(track, "utf8");
      assert.equal(trace, (variant === "changed" || variant === "collector" ? "" : "/S --updated /currentuser /D=" + app) + "|restart|" + execPath);
      const failure = path.join(dir, "failure.txt");
      if (variant === "valid" || variant === "reader") assert.equal(fs.existsSync(failure), false);
      else if (variant === "collector") assert.match(fs.readFileSync(failure, "utf8"), /占用安装目录/);
      else assert.match(fs.readFileSync(failure, "utf8"), variant === "changed" ? /校验失败/ : /版本不匹配/);
    });
  }
}
