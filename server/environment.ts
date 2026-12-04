import { execFile } from "node:child_process";
import fs from "node:fs";
import { open, opendir } from "node:fs/promises";
import path from "node:path";
import { historyDirectories, isTranscript, type Platform } from "../collector/platforms.js";
import { resolveCliCommand as cliCommand } from "../collector/codex-command.js";
export { cliCommand };

type DirectoryState = "readable" | "missing" | "unreadable";

export function newSourcePath(value: unknown, configured: readonly { path: string }[]) {
  if (typeof value !== "string" || !path.isAbsolute(value)) throw Error("需要可读的绝对数据目录");
  const folder = path.resolve(value);
  const target = fs.statSync(folder, { bigint: true, throwIfNoEntry: false });
  if (!target?.isDirectory()) throw Error("需要可读的绝对数据目录");
  const duplicate = configured.some(source => {
    if (folder === path.resolve(source.path)) return true;
    try {
      const existing = fs.statSync(source.path, { bigint: true, throwIfNoEntry: false });
      if (!existing?.isDirectory()) return false;
      if (existing.ino !== 0n && target.ino !== 0n)
        return existing.dev === target.dev && existing.ino === target.ino;
      return fs.realpathSync.native(source.path) === fs.realpathSync.native(folder);
    } catch (error) {
      // An old source can be inaccessible after its volume is unmounted or permissions change.
      if (["EACCES", "EPERM", "ENOTDIR", "ENOENT", "ELOOP", "ESTALE", "ENODEV"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
      throw error;
    }
  });
  if (duplicate) throw Error("此数据目录已存在");
  return folder;
}

async function directoryState(directory: string): Promise<DirectoryState> {
  try {
    const dir = await opendir(directory);
    try {
      await dir.read();
      return "readable";
    } finally {
      await dir.close();
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? "missing"
      : "unreadable";
  }
}

async function sessionFiles(directory: string, platform: Platform) {
  let visited = 0;
  let opened = false;
  try {
    const dir = await opendir(directory, { recursive: true });
    opened = true;
    for await (const entry of dir) {
      const full = path.join(entry.parentPath, entry.name);
      if (entry.isFile() && isTranscript(platform, path.relative(directory, full))) {
        const file = await open(full, "r");
        await file.close();
        return "found" as const;
      }
      if (++visited >= 2048) return "limited" as const;
    }
    return "empty" as const;
  } catch (error) {
    return !opened && (error as NodeJS.ErrnoException).code === "ENOENT"
      ? ("missing" as const)
      : ("unreadable" as const);
  }
}

export async function inspectSourceDirectories(root: string, platform: Platform = "codex") {
  const directory = await directoryState(root);
  const [sessions, archived] =
    directory === "readable"
      ? await Promise.all(
          historyDirectories(platform).map((name) =>
            sessionFiles(path.join(root, name), platform),
          ),
        )
      : [null, null];
  return { directory, sessions, archived: archived ?? null };
}

type CliResult = {
  code: number | string | null;
  stdout: string;
  stderr: string;
};
type RunCli = (args: string[], timeout: number, platform?: Platform) => Promise<CliResult>;
const runCli: RunCli = async (args, timeout, platform = "codex") => {
  const [command, ...prefix] = await cliCommand(platform);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.toUpperCase().startsWith("AIWM_"),
    ),
  );
  return new Promise((resolve) => {
    const child = execFile(
      command,
      [...prefix, ...args],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout,
        maxBuffer: 2 * 1024 * 1024,
        env,
      },
      (error, stdout, stderr) => {
        let code: CliResult["code"] = error ? (error.code ?? null) : 0;
        if (error?.killed && code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
          code = "timeout";
        resolve({ code, stdout, stderr });
      },
    );
    child.stdin?.end();
  });
};

export async function cliPresence(run = runCli, platform: Platform = "codex") {
  const result = await run(["--version"], 5_000, platform);
  if (result.code === "ENOENT")
    return { status: "missing", version: null } as const;
  if (result.code === "timeout")
    return { status: "timeout", version: null } as const;
  if (result.code !== 0)
    return { status: "unavailable", version: null } as const;
  const version = result.stdout
    .trim()
    .match(platform === "claude-code"
      ? /^(\d+(?:\.\d+)+(?:[-+][\w.+-]+)?)(?:\s+\(Claude Code\))?$/i
      : /^codex(?:-cli)?\s+(\d+(?:\.\d+)+(?:[-+][\w.+-]+)?)$/i)?.[1];
  if (version) return { status: "available", version } as const;
  return { status: "unrecognized", version: null } as const;
}

const categories = {
  auth: "登录",
  background: "后台服务",
  config: "配置",
  desktop: "桌面应用",
  disk: "磁盘",
  git: "Git",
  install: "安装",
  mcp: "MCP",
  network: "网络",
  runtime: "运行时",
  sandbox: "沙箱",
  security: "安全",
  system: "系统",
  updates: "更新",
} as const;
type Category = keyof typeof categories;
export type DoctorFinding = (typeof categories)[Category] | "其他检查";
type CheckStatus = "ok" | "warning" | "fail";
const isStatus = (value: unknown): value is CheckStatus =>
  value === "ok" || value === "warning" || value === "fail";

export async function runCodexDoctor(run = runCli) {
  const help = await run(["doctor", "--help"], 5_000);
  if (help.code === "ENOENT") return { state: "missing" } as const;
  if (help.code === "timeout") return { state: "timeout" } as const;
  const supported =
    /\bUsage:\s*codex(?:\.exe)? doctor\b/i.test(help.stdout) &&
    /--json\b/.test(help.stdout);
  if (
    (help.code === 0 && !supported) ||
    /(?:unrecognized subcommand|unknown command)\s+['"]?doctor\b/i.test(
      help.stderr,
    )
  )
    return { state: "unsupported" } as const;
  if (help.code !== 0) return { state: "failed" } as const;

  const result = await run(["doctor", "--json"], 60_000);
  if (result.code === "ENOENT") return { state: "missing" } as const;
  if (result.code === "timeout") return { state: "timeout" } as const;
  if (result.code !== 0 && result.code !== 1)
    return { state: "failed" } as const;
  if (result.code !== 0 && !result.stdout.trim())
    return { state: "failed" } as const;
  try {
    // Only return fixed labels and counts. The raw report can contain local paths and account details.
    const report = JSON.parse(result.stdout) as {
      schemaVersion?: unknown;
      overallStatus?: unknown;
      checks?: unknown;
    };
    if (
      report.schemaVersion !== 1 ||
      !isStatus(report.overallStatus) ||
      !report.checks ||
      typeof report.checks !== "object" ||
      Array.isArray(report.checks)
    )
      return { state: "incompatible_report" } as const;
    const counts = { ok: 0, warning: 0, fail: 0 };
    const attention = new Set<DoctorFinding>();
    for (const check of Object.values(report.checks) as {
      status?: unknown;
      category?: unknown;
    }[]) {
      if (!check || !isStatus(check.status))
        return { state: "incompatible_report" } as const;
      counts[check.status]++;
      if (check.status !== "ok")
        attention.add(
          typeof check.category === "string" &&
            Object.hasOwn(categories, check.category)
            ? categories[check.category as Category]
            : "其他检查",
        );
    }
    const overall = counts.fail ? "fail" : counts.warning ? "warning" : "ok";
    if (
      !Object.keys(report.checks).length ||
      report.overallStatus !== overall ||
      (result.code === 1 && overall !== "fail")
    )
      return { state: "incompatible_report" } as const;
    return {
      state: "complete",
      overall: report.overallStatus,
      counts,
      attention: [...attention],
    } as const;
  } catch {
    return { state: "incompatible_report" } as const;
  }
}
