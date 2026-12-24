import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";

export type ProcessRow = {
  pid: number; ppid: number;
  /** Executable path where the system reveals it, otherwise its name. */
  exe: string;
  command: string;
  /** Epoch milliseconds, or null when the system hides it. */
  startedAt: number | null;
  /** User plus kernel time since the process started. */
  cpuMs: number;
  memory: number;
};
export type ProcessSample = { at: number; rows: ProcessRow[] };

function run(file: string, args: string[], env = process.env) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(file, args, {
      encoding: "utf8", windowsHide: true, timeout: 20_000, maxBuffer: 32 * 1024 * 1024, env,
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin?.end();
  });
}

// Task Manager's "memory" is the private working set. Win32_Process only has the full
// working set, which counts pages shared between an Electron app's processes repeatedly.
const windowsScript = (memory: boolean) => [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
  "$private = @{}",
  ...(memory ? ["try { Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property IDProcess,WorkingSetPrivate | " +
    "ForEach-Object { $private[[string]$_.IDProcess] = [double]$_.WorkingSetPrivate } } catch {}"] : []),
  "$epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)",
  "$at = ([DateTime]::UtcNow - $epoch).TotalMilliseconds",
  "$rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine," +
    "CreationDate,KernelModeTime,UserModeTime,WorkingSetSize | ForEach-Object {",
  "  $m = $private[[string]$_.ProcessId]; if ($null -eq $m) { $m = [double]$_.WorkingSetSize }",
  "  $s = $null; if ($_.CreationDate) { $s = ($_.CreationDate.ToUniversalTime() - $epoch).TotalMilliseconds }",
  "  $e = $_.ExecutablePath; if (-not $e) { $e = $_.Name }",
  "  [pscustomobject]@{ p = $_.ProcessId; q = $_.ParentProcessId; e = [string]$e; c = [string]$_.CommandLine; s = $s;",
  "    t = ([double]$_.KernelModeTime + [double]$_.UserModeTime) / 10000; m = $m } })",
  "ConvertTo-Json -Compress -InputObject @{ at = $at; rows = $rows }",
].join("\n");

export function parseWindowsSample(output: string): ProcessSample {
  const data = JSON.parse(output) as {
    at: number; rows: { p: number; q: number; e: string; c: string; s: number | null; t: number; m: number }[];
  };
  return { at: data.at, rows: data.rows.map(r => ({
    pid: r.p, ppid: r.q, exe: r.e, command: r.c, startedAt: r.s, cpuMs: r.t, memory: r.m,
  })) };
}

/** ps prints [[dd-]hh:]mm:ss[.cc]. */
function cpuTime(value: string) {
  const [, days = "0", clock] = /^(?:(\d+)-)?([\d:.]+)$/.exec(value) ?? [];
  if (!clock) return 0;
  return (Number(days) * 86400 + clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0)) * 1000;
}

const units: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
export function parseTopMemory(output: string) {
  const result = new Map<number, number>();
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\*?\s+([\d.]+)([BKMGT])[+-]?\s*$/.exec(line);
    if (match) result.set(Number(match[1]), Number(match[2]) * units[match[3]]);
  }
  return result;
}

export function parsePosixSample(at: number, processes: string, names: string, footprints = new Map<number, number>()): ProcessSample {
  const executables = new Map<number, string>();
  for (const line of names.split("\n")) {
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (match) executables.set(Number(match[1]), match[2]);
  }
  const rows: ProcessRow[] = [];
  for (const line of processes.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s?(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]), command = match[6].trim();
    const name = executables.get(pid) ?? "", first = command.split(" ")[0];
    const started = Date.parse(match[5]);
    rows.push({
      pid, ppid: Number(match[2]), command,
      // macOS prints the full path; Linux only a short name, so use the command there.
      exe: name.includes("/") || !first.includes("/") ? name || first : first,
      startedAt: Number.isFinite(started) ? started : null,
      cpuMs: cpuTime(match[4]), memory: footprints.get(pid) ?? Number(match[3]) * 1024,
    });
  }
  return { at, rows };
}

/** Read every process once. Without `memory`, skip the slower private-memory lookup. */
export async function sampleProcesses(memory = true): Promise<ProcessSample> {
  if (process.platform === "win32") {
    const shell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return parseWindowsSample(await run(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsScript(memory)]));
  }
  // English dates to parse, UTF-8 so ps does not escape paths with Chinese characters.
  const { LC_ALL: _, ...rest } = process.env;
  const env = { ...rest, LC_TIME: "C", LC_CTYPE: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8" };
  // Activity Monitor shows the memory footprint. Only top reports it without extra privileges.
  const footprints = memory && process.platform === "darwin"
    ? await run("/usr/bin/top", ["-l", "1", "-stats", "pid,mem"], env).then(parseTopMemory, () => undefined) : undefined;
  const at = Date.now();
  const [processes, names] = await Promise.all([
    run("ps", ["-axww", "-o", "pid=,ppid=,rss=,time=,lstart=,command="], env),
    run("ps", ["-axww", "-o", "pid=,comm="], env),
  ]);
  return parsePosixSample(at, processes, names, footprints);
}

export const machine = () => ({ cores: os.availableParallelism(), totalMemory: os.totalmem() });
