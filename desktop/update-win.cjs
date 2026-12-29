const { spawn } = require("node:child_process");
const fs = require("node:fs");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const path = require("node:path").win32;

// Keep this command static. Paths (including spaces and PowerShell metacharacters)
// travel as data. No script file, profile, elevated shell or execution policy change.
// NSIS uses electron-builder's GUID for local.ai.work.monitor. It may close
// running copies, so wait for the old process group first. Keep the installer
// read-locked from SHA-256 through execution and use /D= last, unquoted.
// Omitting --force-run lets us check the version before a single restart.
// The read-only MCP server lives as long as its external client. NSIS moves
// its running node.exe aside during --updated, so leave that reader running.
const helper = String.raw`
$ErrorActionPreference = 'Stop';
$app = $env:AIWM_RESTART_EXE;
$folder = [IO.Path]::GetDirectoryName($app);
$setup = $env:AIWM_SETUP_FILE;
$failure = $env:AIWM_FAILURE_FILE;
$version = $env:AIWM_SETUP_VERSION;
$expected = $env:AIWM_SETUP_SHA256;

function Confirm-InstallLocation {
  $registered = [Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\Software\b1f76a5a-f110-5de4-93c1-b816f3b313ea', 'InstallLocation', '');
  if (!$registered -or $registered.TrimEnd('\') -ne $folder -or
      ![IO.File]::Exists([IO.Path]::Combine($folder, 'Uninstall AI Work Monitor.exe'))) {
    throw '安装位置与当前用户的安装记录不符，请手动更新。'
  }
};

try {
  Confirm-InstallLocation;
  $owner = [Diagnostics.Process]::GetProcessById([int]$env:AIWM_OWNER_PID);
  $null = $owner.Handle;
  [IO.File]::Create($env:AIWM_SETUP_READY).Dispose();
  for ($i = 0; $i -lt 300 -and ![IO.File]::Exists($env:AIWM_SETUP_GO); $i++) {
    Start-Sleep -Milliseconds 100
  };
  if (![IO.File]::Exists($env:AIWM_SETUP_GO)) { exit 1 }
} catch { exit 1 };

$restart = $false;
$message = '';
try {
  if (!$owner.WaitForExit(120000) -or $owner.ExitCode -ne 0) {
    throw '应用未正常退出，已停止更新。'
  };
  $restart = $true;
  $runtime = [IO.Path]::Combine($folder, 'resources\runtime\node.exe');
  $reader = [IO.Path]::Combine($folder, 'resources\app\dist\server\session-reference-mcp.js');
  $readerPattern = '^[\x22]?'+[regex]::Escape($runtime)+'[\x22]?\s+[\x22]?'+[regex]::Escape($reader)+'[\x22]?\s+--project\s';
  for ($i = 0; $i -lt 40; $i++) {
    $busy = Get-Process | Where-Object {
      if ($_.Path -eq $runtime) {
        $command = (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $_.Id)).CommandLine;
        !$command -or $command -notmatch $readerPattern
      } else {
        $_.ProcessName -eq 'AI Work Monitor' -or
        ($_.Path -and $_.Path.StartsWith($folder + '\', [StringComparison]::OrdinalIgnoreCase))
      }
    };
    if (!$busy) { break };
    Start-Sleep -Milliseconds 250
  };
  if ($busy) { throw '仍有程序占用安装目录，请退出后重试。' };
  Confirm-InstallLocation;
  $stream = [IO.File]::OpenRead($setup);
  try {
    $sha = [Security.Cryptography.SHA256]::Create();
    try { $digest = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
    finally { $sha.Dispose() };
    if ($digest -ne $expected) { throw '安装包校验失败，请重新下载。' };
    $info = [Diagnostics.ProcessStartInfo]::new($setup, '/S --updated /currentuser /D=' + $folder);
    $info.UseShellExecute = $false;
    $info.CreateNoWindow = $true;
    $installer = [Diagnostics.Process]::Start($info);
    $installer.WaitForExit();
    if ($installer.ExitCode -ne 0) { throw ('安装程序返回错误 ' + $installer.ExitCode + '，请手动更新。') }
  } finally { $stream.Dispose() };
  $metadata = [IO.Path]::Combine($folder, 'resources\app\package.json');
  $package = [IO.File]::ReadAllText($metadata) | ConvertFrom-Json;
  if ($package.name -ne 'ai-work-monitor' -or $package.version -ne $version) {
    throw '安装后的版本不匹配，请手动更新。'
  }
} catch {
  $message = $_.Exception.Message;
  [IO.File]::WriteAllText($failure, $message)
};
if ($restart) {
  try {
    $start = [Diagnostics.ProcessStartInfo]::new($app);
    $start.UseShellExecute = $false;
    $start.WorkingDirectory = $folder;
    $null = [Diagnostics.Process]::Start($start)
  } catch { [IO.File]::WriteAllText($failure, $message + ' 无法重新打开应用，请手动启动或重新安装。') }
}
`.replace(/\s*[\r\n]+\s*/g, " ").trim();

async function prepareWindowsUpdate({ file, version, arch, execPath, dir, pid, sha256 }) {
  const folder = path.dirname(execPath);
  // NSIS's own running-app check embeds the install directory in a quoted command.
  if (arch !== "x64" || path.basename(execPath) !== "AI Work Monitor.exe" ||
      ![execPath, dir, file].every(p => /^[a-z]:\\/i.test(p)) || path.extname(file).toLowerCase() !== ".exe" ||
      /['‘’\r\n"]/.test(folder) || !Number.isSafeInteger(pid) || pid < 1 || !/^[a-f0-9]{64}$/i.test(sha256))
    throw Error("此安装位置不支持应用内更新，请手动下载安装包。");
  const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
  return async () => {
    const ready = path.join(dir, "helper-ready"), go = path.join(dir, "helper-go");
    // Windows PowerShell exits without executing the command if directly
    // detached. The system command processor gives it a new process group.
    const child = spawn(path.join(system, "cmd.exe"),
      ["/d", "/c", ".\\WindowsPowerShell\\v1.0\\powershell.exe",
        "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", helper], {
        cwd: system, windowsHide: true, detached: true, stdio: "ignore",
        env: {
          ...process.env, AIWM_SETUP_FILE: file, AIWM_RESTART_EXE: execPath,
          AIWM_FAILURE_FILE: path.join(dir, "failure.txt"), AIWM_SETUP_VERSION: version,
          AIWM_SETUP_SHA256: sha256, AIWM_OWNER_PID: String(pid),
          AIWM_SETUP_READY: ready, AIWM_SETUP_GO: go,
        },
      });
    await once(child, "spawn");
    child.unref();
    // A delayed helper cannot update on a later quit if the handshake failed.
    for (let i = 0; i < 150 && child.exitCode === null; i++) {
      if (fs.existsSync(ready)) {
        fs.writeFileSync(go, "", { flag: "wx" });
        return;
      }
      await delay(100);
    }
    throw Error("无法启动更新助手，请确认已为当前用户安装，或手动更新。");
  };
}

module.exports = { prepareWindowsUpdate };
