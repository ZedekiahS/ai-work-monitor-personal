import { setTimeout as delay } from "node:timers/promises";
import type { McpClient } from "./mcp-manager.js";
import { secretName, secretValue } from "./mcp-manager.js";
import { machine, sampleProcesses, type ProcessRow, type ProcessSample } from "./process-sampler.js";

export type ToolId = "codex" | "claude-desktop" | "claude-code";
export type GroupId = ToolId | "mcp" | "commands";
export type ProcessInfo = { pid: number; cpu: number; memory: number; startedAt: string | null };
export type ProcessEntry = {
  /** "desktop" for a desktop app's own windows and helpers. */
  name: string;
  /** The AI tool that started it, another program's name, or null once that program has exited. */
  owner: string | null;
  /** Running copies of an MCP service (each may use several processes), otherwise the process count. */
  copies: number;
  cpu: number; memory: number; processes: ProcessInfo[];
};
export type ProcessGroup = { id: GroupId; cpu: number; memory: number; count: number; entries: ProcessEntry[] };
export type Leftover = {
  kind: "mcp" | "tool" | "command"; name: string; pid: number;
  /** Processes in its tree, itself included. */
  count: number; cpu: number; memory: number; startedAt: string | null;
};
export type ProcessReport = {
  sampledAt: string; platform: NodeJS.Platform; cores: number; totalMemory: number;
  cpu: number; memory: number; groups: ProcessGroup[]; leftovers: Leftover[];
};
export type KnownMcp = { client: McpClient; name: string; command: string; args: string[] };

const stem = (file: string) => file.replace(/\\/g, "/").split("/").pop()!.replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
const shells = /^(cmd|sh|bash|zsh|dash|fish|powershell|pwsh)$/;
const runtimes = /^(node|bun|bunx|deno|npm|npx|pnpm|yarn|uv|uvx|pipx|docker|java|dotnet|py|pythonw?[\d.]*)$/;
const claudeVersion = /[\\/]claude[\\/]versions[\\/][^\\/]+$/i;
const verbs = /^(run|exec|x|dlx|tool|uvx|npx|npm)$/;

function tokens({ command, exe }: ProcessRow) {
  const rest = command.startsWith(exe) ? "_" + command.slice(exe.length) : command;
  return [...rest.matchAll(/(?:"[^"]*"|[^\s"])+/g)].map(m => m[0].replace(/"/g, "")).slice(1);
}

/**
 * A short name for what a process runs: its program, or the script or package given to a
 * runtime. The full command line can hold keys and prompts, so it never leaves the server.
 */
export function programLabel(row: ProcessRow) {
  // Claude Code's installer names the program after its version.
  if (claudeVersion.test(row.exe)) return "claude";
  const program = stem(row.exe);
  if (!runtimes.test(program) && !shells.test(program)) return program;
  let skip = false, launching = !shells.test(program);
  for (const token of tokens(row)) {
    if (skip) { skip = false; continue; }
    if (/^-/.test(token)) {
      if (launching && /^(-e|-p|-c|--eval|--print)$/.test(token)) return program;
      skip = secretName.test(token) && !token.includes("=");
      continue;
    }
    const file = token.replace(/\\/g, "/");
    if (/^\/\w$/.test(file) || verbs.test(token) || /\/(npm|npx)-cli\.js$|\/bin\/(npm|npx)$/.test(file)) continue;
    if (runtimes.test(stem(file))) { launching = true; continue; }
    if (shells.test(stem(file))) continue;
    // A shell's argument is usually an inline command, so only name a plain script file.
    if (!launching && !/^\S+\.(sh|bash|zsh|ps1|cmd|bat)$/i.test(file)) return program;
    // Anything else, such as a URL or inline script, is not a name.
    if (!/^[\p{L}\p{N}@._:/+~ -]{1,400}$/u.test(file) || file.includes("://")) continue;
    const installed = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file)?.[1];
    if (installed && installed !== ".bin") return installed;
    if (file.startsWith("@")) return file.replace(/(.)@[^/@]*$/, "$1");
    const parts = file.split("/").filter(Boolean);
    let name = parts.pop() ?? "";
    if (/^(index|main|cli|server|stdio|__main__)\.\w+$/.test(name) && parts.length) {
      const folder = parts.filter(part => !/^(dist|build|src|bin|lib|out)$/.test(part)).pop();
      if (folder) name = folder + "/" + name;
    } else if (!parts.length) name = name.replace(/@[^@]*$/, "") || name;
    if (!secretValue.test(name)) return name;
  }
  return program;
}

function toolOf(row: ProcessRow, label: string, unified: string[], electron: Set<string>): ToolId | null {
  const exe = row.exe.replace(/\\/g, "/"), program = stem(exe);
  if (label === "@openai/codex") return "codex";
  if (label === "@anthropic-ai/claude-code") return "claude-code";
  // Claude Code also ships as claude.app inside the desktop app's data folder.
  if (claudeVersion.test(exe) || (program === "claude" && /claude-code/i.test(exe))) return "claude-code";
  if (/\/(AnthropicClaude|Claude\.app)\/|\/WindowsApps\/Claude_/i.test(exe)) return "claude-desktop";
  if (program === "claude") return electron.has(row.exe) ? "claude-desktop" : "claude-code";
  if (/^codex(-(x86_64|aarch64)-.+)?$/.test(program) || /\/Codex\.app\/|\/OpenAI\.Codex_/i.test(exe)) return "codex";
  return unified.some(root => exe.startsWith(root)) ? "codex" : null;
}

function knownService(row: ProcessRow, known: KnownMcp[], tool: ToolId | null) {
  const pythonless = (name: string) => /^py(thonw?[\d.]*)?$/.test(name) ? "python" : name.replace(/-cli\.js$/, "");
  const program = pythonless(stem(row.exe));
  // Only a shell or runtime can be running another launcher; elsewhere its name is just an argument.
  const launchers = new Set([program, ...(shells.test(program) || runtimes.test(program)
    ? tokens(row).flatMap(token => token.split(/\s+/)).map(token => pythonless(stem(token))) : [])]);
  const line = row.command.replace(/\\/g, "/").toLowerCase();
  const matches = known.filter(({ command, args }) => {
    const wanted = pythonless(stem(command));
    // npx renames its own process to "npm exec <package>".
    const started = launchers.has(wanted) || (wanted === "npx" && line.startsWith("npm exec"));
    // Masked arguments cannot be compared.
    const visible = args.filter(arg => !arg.includes("•")).map(arg => arg.replace(/\\/g, "/").toLowerCase());
    const distinctive = visible.filter(arg => !arg.startsWith("-") && arg.length > 5 && /[/@.-]/.test(arg));
    if (!started) return false;
    if (distinctive.length) return distinctive.every(arg => line.includes(arg));
    if (runtimes.test(wanted) || shells.test(wanted)) return false;
    return program === wanted && (visible.length ? visible.every(arg => line.includes(arg)) : !/^(claude|codex)$/.test(program));
  });
  return (matches.find(m => m.client === tool) ?? matches[0])?.name ?? null;
}

const looksMcp = (label: string, row: ProcessRow) => /(^|[^a-z])mcp([^a-z]|$)|modelcontextprotocol/i.test(label) ||
  /ms-playwright[\\/]+mcp-/.test(row.command);

type Role = { group: GroupId; tool: ToolId | null; service?: string; root: ProcessRow };
const keyOf = (row: ProcessRow) => `${row.pid}:${row.startedAt === null ? "" : Math.round(row.startedAt / 1000)}`;

/** `seen` remembers what earlier samples attributed, so a command is still known after its tool exits. */
export function summarize(sample: ProcessSample, previous: ProcessSample | null, options: {
  known: KnownMcp[]; self: number; platform: NodeJS.Platform; cores: number; totalMemory: number;
  seen: Map<string, { group: GroupId; service?: string }>;
}): ProcessReport {
  const { known, self, platform, cores, totalMemory, seen } = options;
  const byPid = new Map(sample.rows.map(row => [row.pid, row]));
  const parentOf = (row: ProcessRow) => {
    const parent = row.ppid === row.pid ? undefined : byPid.get(row.ppid);
    // Windows keeps the old parent id, which another program may have taken since.
    return parent && row.startedAt !== null && parent.startedAt !== null && parent.startedAt > row.startedAt + 1000
      ? undefined : parent;
  };
  const orphaned = (row: ProcessRow) => !parentOf(row) || (platform !== "win32" && row.ppid <= 1);
  const labels = new Map(sample.rows.map(row => [row.pid, programLabel(row)]));
  const electron = new Set(sample.rows.filter(row => / --type=/.test(row.command)).map(row => row.exe));
  // The current ChatGPT desktop app includes Codex. The classic one has no codex binary.
  const unified = sample.rows.flatMap(row => /^(.*\/ChatGPT\.app\/)Contents\/Resources\/codex$/.exec(row.exe)?.[1] ?? []);

  const own: Role = { group: "commands", tool: null, root: byPid.get(self)! };
  const roles = new Map<number, Role | null>();
  const roleOf = (row: ProcessRow): Role | null => {
    if (roles.has(row.pid)) return roles.get(row.pid)!;
    roles.set(row.pid, null); // guards against a parent cycle
    const parent = parentOf(row);
    const inherited = parent ? roleOf(parent) : null;
    // What this platform starts, e.g. a quota check, is not the person's own usage.
    if (row.pid === self || inherited === own) { roles.set(row.pid, own); return own; }
    const label = labels.get(row.pid)!;
    const role = (): Role | null => {
      if (/^(conhost|openconsole)$/.test(stem(row.exe))) return inherited;
      if (inherited?.group === "mcp" && !toolOf(row, label, unified, electron)) return inherited;
      const service = knownService(row, known, inherited?.tool ?? null);
      const tool = toolOf(row, label, unified, electron);
      const runtime = runtimes.test(stem(row.exe)) || !tool;
      if (service || (runtime && looksMcp(label, row)))
        return { group: "mcp", tool: inherited?.tool ?? null, service: service ?? label, root: row };
      if (tool) return { group: tool, tool, root: inherited?.group === tool ? inherited.root : row };
      if (inherited) return inherited.group === "commands" ? inherited : { group: "commands", tool: inherited.tool, root: row };
      const before = seen.get(keyOf(row));
      return before && orphaned(row)
        ? { group: before.group === "mcp" ? "mcp" : "commands", tool: null, service: before.service, root: row } : null;
    };
    const result = role();
    roles.set(row.pid, result);
    return result;
  };

  const before = new Map(previous?.rows.map(row => [keyOf(row), row]));
  const elapsed = previous ? sample.at - previous.at : 0;
  const cpuOf = (row: ProcessRow) => {
    if (!previous || elapsed <= 0) return 0;
    const old = before.get(keyOf(row));
    // Without an earlier reading, only a process born since then has a known interval.
    if (!old && (row.startedAt === null || row.startedAt < previous.at - 1000)) return 0;
    return Math.min(100, Math.max(0, (row.cpuMs - (old?.cpuMs ?? 0)) / elapsed / cores * 100));
  };

  const groups = new Map<GroupId, ProcessGroup>((["codex", "claude-desktop", "claude-code", "mcp", "commands"] as const)
    .map(id => [id, { id, cpu: 0, memory: 0, count: 0, entries: [] }]));
  const entries = new Map<string, ProcessEntry & { roots: Set<number> }>();
  const leftovers = new Map<number, Leftover>();
  const live = new Set<string>();
  // An npx or shell wrapper is not what a person would call the program that started a service.
  const starter = (row: ProcessRow) => {
    let current = parentOf(row);
    let child = row;
    while (current && !orphaned(child) && (shells.test(stem(current.exe)) || runtimes.test(stem(current.exe)))) {
      child = current;
      current = parentOf(current);
    }
    return orphaned(child) ? null : current!;
  };
  for (const row of sample.rows) {
    const role = roleOf(row);
    if (!role || role === own) continue;
    live.add(keyOf(row));
    seen.set(keyOf(row), { group: role.group, service: role.service });
    const info: ProcessInfo = { pid: row.pid, cpu: cpuOf(row), memory: row.memory,
      startedAt: row.startedAt === null ? null : new Date(row.startedAt).toISOString() };
    const group = groups.get(role.group)!;
    group.cpu += info.cpu; group.memory += info.memory; group.count++;
    const isTool = role.group === role.tool;
    const from = isTool ? null : role.tool ? null : starter(role.root);
    const owner = isTool || role.tool ? role.tool : from ? stem(from.exe) : null;
    const name = isTool && (electron.has(row.exe) || isDesktopLauncher(row)) ? "desktop" : role.service ?? labels.get(row.pid)!;
    const id = JSON.stringify([role.group, name, owner]);
    let entry = entries.get(id);
    if (!entry) {
      entry = { name, owner, copies: 0, cpu: 0, memory: 0, processes: [], roots: new Set() };
      entries.set(id, entry);
      group.entries.push(entry);
    }
    entry.cpu += info.cpu; entry.memory += info.memory; entry.processes.push(info);
    entry.roots.add(role.root.pid);
    entry.copies = role.group === "mcp" ? entry.roots.size : entry.processes.length;

    // A graphical app is normally detached, and a daemon is meant to be.
    const detached = isTool
      ? role.tool !== "claude-desktop" && orphaned(role.root) && !electron.has(role.root.exe) &&
        /^(codex|claude|node|bun|\d+\.\d)/.test(stem(role.root.exe)) && !/\bdaemon\b/.test(role.root.command) &&
        !isDesktopLauncher(role.root)
      : !role.tool && !from;
    if (!detached) continue;
    let left = leftovers.get(role.root.pid);
    if (!left) {
      const { startedAt, pid } = role.root;
      left = { kind: isTool ? "tool" : role.group === "mcp" ? "mcp" : "command", pid, count: 0, cpu: 0, memory: 0,
        name: role.service ?? labels.get(pid)!, startedAt: startedAt === null ? null : new Date(startedAt).toISOString() };
      leftovers.set(pid, left);
    }
    left.count++; left.cpu += info.cpu; left.memory += info.memory;
  }
  for (const key of seen.keys()) if (!live.has(key)) seen.delete(key);

  const heavier = (a: { memory: number }, b: { memory: number }) => b.memory - a.memory;
  for (const group of groups.values()) {
    group.entries = group.entries.sort(heavier).map(({ name, owner, copies, cpu, memory, processes }) =>
      ({ name, owner, copies, cpu, memory, processes: processes.sort(heavier) }));
  }
  const all = [...groups.values()];
  return {
    sampledAt: new Date(sample.at).toISOString(), platform, cores, totalMemory,
    cpu: all.reduce((n, g) => n + g.cpu, 0), memory: all.reduce((n, g) => n + g.memory, 0),
    groups: all, leftovers: [...leftovers.values()].sort(heavier),
  };
}

// The desktop app's main process, which has no "--type=" of its own.
const isDesktopLauncher = (row: ProcessRow) =>
  /\/(Codex|ChatGPT|Claude)\.app\/Contents\/MacOS\//.test(row.exe) || /[\\/]OpenAI\.Codex_[^\\/]+[\\/]app[\\/][^\\/]+$/i.test(row.exe);

export class ProcessMonitor {
  private previous: ProcessSample | null = null;
  private latest: ProcessReport | null = null;
  private pending: Promise<ProcessReport> | null = null;
  private seen = new Map<string, { group: GroupId; service?: string }>();
  private services: { at: number; known: KnownMcp[] } | null = null;
  constructor(private readonly loadServices: () => Promise<KnownMcp[]>, private readonly sample = sampleProcesses) {}

  report() {
    this.pending ??= this.read().finally(() => { this.pending = null; });
    return this.pending;
  }

  private async read() {
    const age = this.previous ? Date.now() - this.previous.at : Infinity;
    // Several open pages share one reading.
    if (this.latest && age >= 0 && age < 2000) return this.latest;
    if (!this.services || Date.now() - this.services.at > 5 * 60_000)
      this.services = { at: Date.now(), known: await this.loadServices().catch(() => []) };
    try {
      if (age < 0 || age > 60_000) {
        this.previous = await this.sample(false);
        await delay(1000);
      }
      const current = await this.sample();
      this.latest = summarize(current, this.previous, {
        known: this.services.known, self: process.pid, platform: process.platform, seen: this.seen, ...machine(),
      });
      this.previous = current;
      return this.latest;
    } catch {
      throw Error("无法读取本机进程，请稍后重试。");
    }
  }
}
