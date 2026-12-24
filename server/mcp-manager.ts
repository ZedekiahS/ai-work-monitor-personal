import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveMacSystemAlias } from "../core/macos-path.js";
import { canonicalSkillProject } from "./skill-inventory.js";

export type McpClient = "codex" | "claude-code" | "claude-desktop";
export type McpScope = "user" | "project" | "local";
export type McpBackup = { id: string; createdAt: string };
export type McpFile = {
  path: string; client: McpClient; scope: McpScope; exists: boolean;
  issue?: string; revision: string | null; backups: McpBackup[];
};
export type McpServer = {
  id: string; client: McpClient; scope: McpScope; name: string; file: string;
  transport: "stdio" | "http" | "sse" | "unknown";
  /** null when the state depends on a project that is not open. */
  enabled: boolean | null;
  canToggle: boolean; note?: string;
  command?: string; args: string[]; url?: string;
  env: { key: string; value: string; secret: boolean }[];
  headers: { key: string; value: string; secret: boolean }[];
  /** The full declaration with secret values replaced. */
  masked: Record<string, unknown>;
  secrets: number;
  revision: string;
};
export type McpInventory = { folder: string | null; files: McpFile[]; servers: McpServer[] };

export class McpConflict extends Error {
  constructor(message = "配置已被其他程序修改，请刷新后再试。") { super(message); }
}

type Json = Record<string, unknown>;
type Source = { file: McpFile; bytes: Buffer | null; text: string; doc: Json | null };
type Options = { home?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; desktopConfig?: string };

const maxBytes = 4 * 1024 * 1024;
const keepBackups = 20;
const backupId = /^\d{13}-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const hidden = "••••••";
const map = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const digest = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");
const idOf = (client: McpClient, scope: McpScope, name: string) => JSON.stringify([client, scope, name]);
const utf8 = new TextDecoder("utf-8", { fatal: true });
const bom = Buffer.from([0xef, 0xbb, 0xbf]);
export const secretName = /(key|token|secret|passw|pwd|auth|bearer|cookie|credential|session|private)/i;
export const secretValue = /^(sk-|sk_|ghp_|gho_|ghu_|github_pat_|glpat-|xox[abprs]-|AIza|ya29\.|eyJ)|^[A-Za-z0-9+_\-]{32,}={0,2}$/;
const names = { codex: "Codex", "claude-code": "Claude Code", "claude-desktop": "Claude 桌面版" } as const;

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (map(value)) return Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])]));
  return value;
}
const canonical = (value: unknown) => JSON.stringify(sorted(value));

function validName(name: string) {
  return name.trim().length > 0 && name.length <= 128 && !/[\x00-\x1f\x7f]/.test(name);
}

function transportOf(config: Json): McpServer["transport"] {
  const type = config.type ?? config.transport;
  if (type === "sse") return "sse";
  if (type === "http" || type === "streamable-http" || type === "streamable_http") return "http";
  if (type === "stdio" || (!type && typeof config.command === "string")) return "stdio";
  if (!type && typeof config.url === "string") return "http";
  return "unknown";
}

// ---- Masking ----------------------------------------------------------------

function maskUrl(raw: string) {
  try {
    const url = new URL(raw);
    let count = 0;
    if (url.password) { url.password = "hidden"; count++; }
    for (const [k] of [...url.searchParams]) if (secretName.test(k) || secretValue.test(url.searchParams.get(k) ?? "")) {
      url.searchParams.set(k, "hidden"); count++;
    }
    return { value: count ? url.toString().replace(/hidden/g, hidden) : raw, count };
  } catch { return { value: raw, count: 0 }; }
}

function maskArgs(args: unknown[]) {
  let count = 0, next = false;
  const out = args.map(arg => {
    if (typeof arg !== "string") return arg;
    const flagged = next; next = false;
    const eq = /^(--?[\w.-]+)=(.*)$/s.exec(arg);
    if (eq && secretName.test(eq[1]) && eq[2]) { count++; return eq[1] + "=" + hidden; }
    if (/^--?[\w.-]+$/.test(arg)) { next = secretName.test(arg); return arg; }
    const header = /^([\w-]+)\s*:\s*(.+)$/s.exec(arg);
    if (header && secretName.test(header[1])) { count++; return header[1] + ": " + hidden; }
    if (flagged || secretValue.test(arg)) { count++; return hidden; }
    if (/^https?:\/\//i.test(arg)) { const m = maskUrl(arg); count += m.count; return m.value; }
    return arg;
  });
  return { args: out, count };
}

// Values under env/headers are secrets regardless of their names: they are
// how MCP servers receive keys. Elsewhere, mask by key name or value shape.
function mask(value: unknown, key = "", inSecretTable = false): { value: unknown; count: number } {
  const secretTable = /^(env|headers|http_headers)$/.test(key);
  if (typeof value === "string") {
    const plain = /(_env_var|_env|env_vars|helper)$/i.test(key) || (key === "auth" && /^(oauth|chatgpt|none)$/i.test(value));
    if (inSecretTable || (secretName.test(key) && !plain) || secretValue.test(value))
      return { value: value ? hidden : value, count: value ? 1 : 0 };
    if (key === "url" || /^https?:\/\//i.test(value)) return maskUrl(value);
    return { value, count: 0 };
  }
  if (Array.isArray(value)) {
    if (key === "args") { const m = maskArgs(value); return { value: m.args, count: m.count }; }
    let count = 0;
    const out = value.map(v => { const m = mask(v, key, inSecretTable); count += m.count; return m.value; });
    return { value: out, count };
  }
  if (map(value)) {
    let count = 0;
    const out: Json = {};
    for (const [k, v] of Object.entries(value)) {
      const m = mask(v, k, inSecretTable || secretTable);
      out[k] = m.value; count += m.count;
    }
    return { value: out, count };
  }
  if ((inSecretTable || secretName.test(key)) && (typeof value === "number")) return { value: hidden, count: 1 };
  return { value, count: 0 };
}

function pairs(value: unknown, masked: unknown) {
  if (!map(value) || !map(masked)) return [];
  return Object.keys(value).map(key => ({ key, value: String(masked[key] ?? ""), secret: masked[key] !== value[key] }));
}

function describe(client: McpClient, scope: McpScope, name: string, file: string, config: Json, enabled: boolean | null,
  canToggle: boolean, note?: string): McpServer {
  const m = mask(config);
  const masked = m.value as Json;
  const headers = config.headers ?? config.http_headers;
  return {
    id: idOf(client, scope, name), client, scope, name, file, transport: transportOf(config), enabled, canToggle, note,
    command: typeof config.command === "string" ? config.command : undefined,
    args: Array.isArray(masked.args) ? masked.args.map(String) : [],
    url: typeof masked.url === "string" ? masked.url : undefined,
    env: pairs(config.env, masked.env),
    headers: pairs(headers, masked.headers ?? masked.http_headers),
    masked, secrets: m.count,
    revision: digest(canonical([config, enabled])),
  };
}

// ---- File access -------------------------------------------------------------

function readFile(file: string): Buffer | null {
  file = resolveMacSystemAlias(file);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || path.relative(file, fs.realpathSync.native(file)) !== "")
    throw Error("配置是链接或特殊文件，请直接编辑源文件。");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const info = fs.fstatSync(fd);
    if (info.size > maxBytes) throw Error("配置超过 4 MiB。");
    const bytes = Buffer.alloc(info.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = fs.readSync(fd, bytes, count, bytes.length - count, null);
      if (!n) break;
      count += n;
    }
    if (count !== info.size) throw new McpConflict();
    return bytes.subarray(0, count);
  } finally { fs.closeSync(fd); }
}

function decode(bytes: Buffer) {
  try {
    const body = bytes.subarray(0, 3).equals(bom) ? bytes.subarray(3) : bytes;
    return utf8.decode(body);
  } catch { throw Error("配置不是有效的 UTF-8 文本，未作修改。"); }
}

/** Re-encode text the way the original file was encoded (BOM, line endings). */
function encodeLike(original: Buffer, text: string) {
  const old = decode(original);
  if (old.includes("\r\n") && !/(?<!\r)\n/.test(old)) text = text.replace(/\r?\n/g, "\r\n");
  const out = Buffer.from(text, "utf8");
  return original.subarray(0, 3).equals(bom) ? Buffer.concat([bom, out]) : out;
}

function stringifyLike(old: string, doc: Json) {
  const indent = /\n([ \t]+)"/.exec(old)?.[1] ?? (old.trim().startsWith("{") && !old.includes("\n") ? "" : "  ");
  return JSON.stringify(doc, null, indent) + (old.endsWith("\n") || old === "" ? "\n" : "");
}

// TOML is parsed by Python's standard library (3.11+), as elsewhere in the platform.
function parseToml(source: string): Promise<Json> {
  const win = process.platform === "win32";
  const script = "import json,sys,tomllib; c=tomllib.loads(sys.stdin.buffer.read().decode('utf-8')); " +
    "sys.stdout.buffer.write(json.dumps(c,ensure_ascii=True,default=str).encode('ascii'))";
  return new Promise((resolve, reject) => {
    const child = execFile(win ? "py.exe" : "python3", [...(win ? ["-3"] : []), "-I", "-S", "-c", script], {
      cwd: os.tmpdir(), windowsHide: true, timeout: 8000, maxBuffer: maxBytes * 2,
    }, (error, output) => {
      if (error) { reject(Error("无法解析 Codex 的 config.toml，请检查 TOML 语法和 Python 3.11+（Windows 使用 py -3）。")); return; }
      try { const doc = JSON.parse(output); map(doc) ? resolve(doc) : reject(Error("Codex 配置格式无效。")); }
      catch { reject(Error("无法读取 Codex 配置。")); }
    });
    child.stdin?.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") reject(e); });
    child.stdin?.end(source, "utf8");
  });
}

const tomlKey = String.raw`[A-Za-z0-9_-]+|"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*'`;
const tomlHeader = new RegExp(String.raw`^[ \t]*\[[ \t]*mcp_servers[ \t]*\.[ \t]*(${tomlKey})[ \t]*\][ \t]*(?:#.*)?$`);
function tomlName(key: string) {
  if (key.startsWith("'")) return key.slice(1, -1);
  if (key.startsWith("\"")) { try { return JSON.parse(key) as string; } catch { return null; } }
  return key;
}

/**
 * Set `enabled` in the server's own `[mcp_servers.<name>]` table with a minimal
 * text edit, so comments and formatting are kept. Returns null when the server
 * is declared some other way (inline or dotted tables).
 */
export function editCodexEnabled(source: string, name: string, enabled: boolean): string | null {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex(line => { const m = tomlHeader.exec(line); return m && tomlName(m[1]) === name; });
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^[ \t]*\[/.test(lines[end])) end++;
  const flag = /^([ \t]*enabled[ \t]*=[ \t]*)(true|false)([ \t]*(?:#.*)?)$/;
  const at = lines.slice(start + 1, end).findIndex(line => flag.test(line));
  if (at >= 0) lines[start + 1 + at] = lines[start + 1 + at].replace(flag, `$1${enabled}$3`);
  else lines.splice(start + 1, 0, `enabled = ${enabled}`);
  return lines.join(eol);
}

// ---- Manager -----------------------------------------------------------------

export class McpManager {
  private readonly home: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly desktopOverride?: string;
  constructor(private readonly dataDir: string, options: Options = {}) {
    this.home = options.home ?? os.homedir();
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.desktopOverride = options.desktopConfig;
  }

  private codexUser() { return path.join(path.resolve(this.env.CODEX_HOME || path.join(this.home, ".codex")), "config.toml"); }
  private claudeUser() {
    return this.env.CLAUDE_CONFIG_DIR ? path.join(this.env.CLAUDE_CONFIG_DIR, ".claude.json") : path.join(this.home, ".claude.json");
  }
  desktopConfig() {
    if (this.desktopOverride) return this.desktopOverride;
    const name = "claude_desktop_config.json";
    if (this.platform === "darwin") return path.join(this.home, "Library", "Application Support", "Claude", name);
    if (this.platform === "win32") {
      const roaming = path.join(this.env.APPDATA || path.join(this.home, "AppData", "Roaming"), "Claude", name);
      if (fs.existsSync(roaming)) return roaming;
      // Microsoft Store installs keep the config in the package's virtualised AppData.
      const packages = path.join(this.env.LOCALAPPDATA || path.join(this.home, "AppData", "Local"), "Packages");
      try {
        for (const dir of fs.readdirSync(packages)) {
          if (!/^Claude_/i.test(dir)) continue;
          const file = path.join(packages, dir, "LocalCache", "Roaming", "Claude", name);
          if (fs.existsSync(file)) return file;
        }
      } catch { /* no packages directory */ }
      return roaming;
    }
    return path.join(this.env.XDG_CONFIG_HOME || path.join(this.home, ".config"), "Claude", name);
  }
  private stashFile() { return path.join(path.resolve(this.dataDir), "mcp-disabled.json"); }
  private backupDir(file: string) { return path.join(path.resolve(this.dataDir), "mcp-backups", digest(path.resolve(file)).slice(0, 32)); }

  private backups(file: string): McpBackup[] {
    try {
      return fs.readdirSync(this.backupDir(file)).filter(id => backupId.test(id)).sort().reverse()
        .map(id => ({ id, createdAt: new Date(Number(id.slice(0, 13))).toISOString() }));
    } catch { return []; }
  }

  private async load(client: McpClient, scope: McpScope, file: string): Promise<Source> {
    const entry: McpFile = { path: file, client, scope, exists: false, revision: null, backups: this.backups(file) };
    try {
      const bytes = readFile(file);
      if (!bytes) return { file: entry, bytes, text: "", doc: null };
      entry.exists = true; entry.revision = digest(bytes);
      const text = decode(bytes);
      const doc = client === "codex" ? await parseToml(text) : text.trim() ? JSON.parse(text) : {};
      if (!map(doc)) throw Error("配置格式无效。");
      return { file: entry, bytes, text, doc };
    } catch (error) {
      entry.issue = error instanceof SyntaxError ? "JSON 格式有误，未能读取。" :
        error instanceof Error ? error.message : "读取失败。";
      return { file: entry, bytes: null, text: "", doc: null };
    }
  }

  private readStash(): Record<string, Record<string, Json>> {
    const bytes = readFile(this.stashFile());
    if (!bytes) return {};
    const doc = JSON.parse(decode(bytes));
    return map(doc) ? doc as Record<string, Record<string, Json>> : {};
  }

  private claudeProject(doc: Json | null, folder: string | null): { key: string; entry: Json } | null {
    if (!folder || !doc || !map(doc.projects)) return null;
    for (const [key, entry] of Object.entries(doc.projects)) {
      if (!map(entry) || !path.isAbsolute(key)) continue;
      const resolved = resolveMacSystemAlias(key);
      const same = this.platform === "win32" ? path.resolve(resolved).toLowerCase() === folder.toLowerCase()
        : path.relative(resolved, folder) === "";
      if (same) return { key, entry };
    }
    return null;
  }

  async scan(folderInput?: unknown): Promise<McpInventory> {
    const folder = folderInput === undefined || folderInput === null || folderInput === "" ? null : canonicalSkillProject(folderInput as string);
    const servers: McpServer[] = [];
    const loads = await Promise.all([
      this.load("codex", "user", this.codexUser()),
      ...(folder ? [this.load("codex", "project", path.join(folder, ".codex", "config.toml"))] : []),
      this.load("claude-code", "user", this.claudeUser()),
      ...(folder ? [this.load("claude-code", "project", path.join(folder, ".mcp.json"))] : []),
      this.load("claude-desktop", "user", this.desktopConfig()),
    ]);
    const add = (src: Source, decls: unknown, build: (name: string, config: Json) => McpServer) => {
      if (decls === undefined) return;
      if (!map(decls)) { src.file.issue ??= "MCP 服务列表格式无效。"; return; }
      for (const [name, config] of Object.entries(decls)) {
        if (!validName(name) || !map(config) || servers.length >= 512) continue;
        servers.push(build(name, config));
      }
    };
    const claudeUser = loads.find(l => l.file.client === "claude-code" && l.file.scope === "user")!;
    const project = this.claudeProject(claudeUser.doc, folder);
    const disabled = new Set([
      ...(Array.isArray(project?.entry.disabledMcpServers) ? project.entry.disabledMcpServers : []),
      ...(Array.isArray(project?.entry.disabledMcpjsonServers) ? project.entry.disabledMcpjsonServers : []),
    ].filter((n): n is string => typeof n === "string"));
    const claudeNote = !folder ? "Claude Code 按项目开关，打开项目后可操作。" :
      !project ? "Claude Code 尚未在此项目运行过，先在项目中启动一次 Claude Code 后可开关。" : undefined;
    for (const src of loads) {
      if (!src.doc) continue;
      const { client, scope, path: file } = src.file;
      if (client === "codex") {
        add(src, src.doc.mcp_servers, (name, config) =>
          describe(client, scope, name, file, config, config.enabled !== false, true));
      } else if (client === "claude-code") {
        const claude = (s: McpScope, f: string) => (name: string, config: Json) =>
          describe(client, s, name, f, config, project ? !disabled.has(name) : null, !!project, claudeNote);
        if (scope === "user") {
          add(src, src.doc.mcpServers, claude("user", file));
          if (project) add(src, project.entry.mcpServers, claude("local", file));
        } else add(src, src.doc.mcpServers, claude("project", file));
      } else {
        add(src, src.doc.mcpServers, (name, config) => describe(client, scope, name, file, config, true, true));
      }
    }
    const desktop = loads.find(l => l.file.client === "claude-desktop")!;
    try {
      const stash = this.readStash()[path.resolve(desktop.file.path)] ?? {};
      for (const [name, config] of Object.entries(stash)) {
        if (!map(config) || servers.some(s => s.id === idOf("claude-desktop", "user", name))) continue;
        servers.push(describe("claude-desktop", "user", name, desktop.file.path, config, false, true,
          "已停用：配置暂存在本平台，启用时写回 Claude 桌面版配置。"));
      }
    } catch { desktop.file.issue ??= "本平台的停用清单无法读取。"; }
    const order: McpClient[] = ["codex", "claude-code", "claude-desktop"];
    servers.sort((a, b) => order.indexOf(a.client) - order.indexOf(b.client) || a.name.localeCompare(b.name));
    return { folder, files: loads.map(l => l.file), servers };
  }

  private async find(folder: unknown, id: unknown) {
    if (typeof id !== "string") throw Error("请选择 MCP 服务。");
    const inventory = await this.scan(folder);
    const server = inventory.servers.find(s => s.id === id);
    if (!server) throw new McpConflict("所选 MCP 服务已不在配置中，请刷新。");
    return { inventory, server };
  }

  /** The unmasked declaration, requested explicitly for one server. */
  async reveal(folder: unknown, id: unknown) {
    const { inventory, server } = await this.find(folder, id);
    const config = await this.declaration(inventory.folder, server);
    return { id: server.id, config };
  }

  private async declaration(folder: string | null, server: McpServer): Promise<Json> {
    if (server.client === "claude-desktop" && server.enabled === false)
      return this.readStash()[path.resolve(server.file)]?.[server.name] ?? {};
    const src = await this.load(server.client, server.scope === "local" ? "user" : server.scope, server.file);
    if (!src.doc) throw Error(src.file.issue ?? "无法读取配置。");
    const decls = server.client === "codex" ? src.doc.mcp_servers :
      server.scope === "local" ? this.claudeProject(src.doc, folder)?.entry.mcpServers : src.doc.mcpServers;
    const config = map(decls) ? decls[server.name] : undefined;
    if (!map(config)) throw new McpConflict("所选 MCP 服务已不在配置中，请刷新。");
    return config;
  }

  // Writes (and the desktop stash, which spans two files) run one at a time.
  private queue: Promise<unknown> = Promise.resolve();
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  toggle(folderInput: unknown, id: unknown, revision: unknown, enabled: unknown): Promise<McpServer> {
    return this.serial(() => this.toggleNow(folderInput, id, revision, enabled));
  }

  private async toggleNow(folderInput: unknown, id: unknown, revision: unknown, enabled: unknown): Promise<McpServer> {
    if (typeof enabled !== "boolean") throw Error("请选择启用或停用。");
    const { inventory, server } = await this.find(folderInput, id);
    if (server.revision !== revision) throw new McpConflict();
    if (!server.canToggle) throw Error(server.note ?? "此服务暂不能开关。");
    if (server.enabled === enabled) return server;
    const folder = inventory.folder;
    if (server.client === "codex") {
      await this.commit(server.file, async (text) => {
        const next = editCodexEnabled(text, server.name, enabled);
        if (next === null) throw Error(`未找到 [mcp_servers.${server.name}] 表头。此服务的写法较特殊，请在 config.toml 中手动设置 enabled。`);
        const [before, after] = await Promise.all([parseToml(text), parseToml(next)]);
        const expected = structuredClone(before);
        const decl = (expected.mcp_servers as Json)[server.name] as Json;
        decl.enabled = enabled;
        if (canonical(expected) !== canonical(after)) throw Error("自动修改会影响其他配置项，已取消。请在 config.toml 中手动设置 enabled。");
        return next;
      }, server, folder);
    } else if (server.client === "claude-code") {
      await this.commit(this.claudeUser(), async (text) => {
        const doc = JSON.parse(text);
        const project = this.claudeProject(doc, folder);
        if (!project) throw new McpConflict();
        const entry = project.entry;
        if (enabled) {
          for (const key of ["disabledMcpServers", "disabledMcpjsonServers"])
            if (Array.isArray(entry[key])) entry[key] = (entry[key] as unknown[]).filter(n => n !== server.name);
        } else {
          const list = Array.isArray(entry.disabledMcpServers) ? entry.disabledMcpServers as unknown[] : [];
          if (!list.includes(server.name)) entry.disabledMcpServers = [...list, server.name];
        }
        return stringifyLike(text, doc);
      }, server, folder);
    } else {
      await this.toggleDesktop(server, enabled);
    }
    const after = (await this.scan(folder ?? undefined)).servers.find(s => s.id === server.id);
    if (!after) throw Error("修改已保存，但刷新列表失败。");
    return after;
  }

  private async toggleDesktop(server: McpServer, enabled: boolean) {
    const key = path.resolve(server.file);
    const stash = this.readStash();
    if (!enabled) {
      const config = await this.declaration(null, server);
      await this.writeStash({ ...stash, [key]: { ...(stash[key] ?? {}), [server.name]: config } });
      try {
        await this.commit(server.file, async (text) => {
          const doc = JSON.parse(text);
          if (!map(doc.mcpServers) || canonical(doc.mcpServers[server.name]) !== canonical(config)) throw new McpConflict();
          delete doc.mcpServers[server.name];
          return stringifyLike(text, doc);
        }, server);
      } catch (error) {
        const latest = this.readStash();
        if (latest[key]) { delete latest[key][server.name]; await this.writeStash(latest); }
        throw error;
      }
    } else {
      const config = stash[key]?.[server.name];
      if (!map(config)) throw new McpConflict();
      await this.commit(server.file, async (text) => {
        const doc = text.trim() ? JSON.parse(text) : {};
        if (!map(doc)) throw Error("配置格式无效。");
        if (doc.mcpServers !== undefined && !map(doc.mcpServers)) throw Error("MCP 服务列表格式无效。");
        const servers = (doc.mcpServers ?? {}) as Json;
        if (server.name in servers) throw Error("Claude 桌面版配置中已有同名服务，请先处理重名。");
        doc.mcpServers = { ...servers, [server.name]: config };
        return stringifyLike(text, doc);
      }, null);
      const latest = this.readStash();
      if (latest[key]) { delete latest[key][server.name]; if (!Object.keys(latest[key]).length) delete latest[key]; }
      await this.writeStash(latest);
    }
  }

  private async writeStash(value: Record<string, Record<string, Json>>) {
    const file = this.stashFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx", flush: true });
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
  }

  /**
   * Back up the file, apply the change to the latest content, and replace it
   * atomically. `server` (when given) must still have the revision the user saw.
   */
  private async commit(file: string, change: (text: string) => Promise<string>, server: McpServer | null, folder: string | null = null) {
    const bytes = readFile(file);
    if (!bytes && server) throw new McpConflict();
    const text = bytes ? decode(bytes) : "";
    if (server) {
      const current = (await this.scan(folder ?? undefined)).servers.find(s => s.id === server.id);
      if (!current || current.revision !== server.revision) throw new McpConflict();
    }
    const nextText = await change(text);
    const next = bytes ? encodeLike(bytes, nextText) : Buffer.from(nextText, "utf8");
    if (bytes?.equals(next)) return;
    this.write(file, bytes, next);
  }

  private write(file: string, previous: Buffer | null, next: Buffer) {
    file = resolveMacSystemAlias(file);
    const dir = path.dirname(file);
    if (!previous && !fs.existsSync(dir)) throw Error("配置所在文件夹不存在，请先启动一次对应的应用。");
    const temp = path.join(dir, "." + path.basename(file) + "." + randomUUID() + ".tmp");
    let backup: string | undefined, committed = false;
    try {
      const mode = previous ? fs.statSync(file).mode & 0o777 : 0o600;
      fs.writeFileSync(temp, next, { flag: "wx", mode, flush: true });
      if (previous) {
        const history = this.backupDir(file);
        fs.mkdirSync(history, { recursive: true, mode: 0o700 });
        backup = path.join(history, Date.now() + "-" + randomUUID());
        fs.writeFileSync(backup, previous, { flag: "wx", mode: 0o600, flush: true });
      }
      // Last check right before replacing: another program may have written meanwhile.
      const latest = readFile(file);
      if (previous ? !latest?.equals(previous) : latest) throw new McpConflict();
      fs.renameSync(temp, file);
      committed = true;
      if (previous) for (const old of this.backups(file).slice(keepBackups))
        fs.rmSync(path.join(this.backupDir(file), old.id), { force: true });
    } finally {
      fs.rmSync(temp, { force: true });
      if (!committed && backup) fs.rmSync(backup, { force: true });
    }
  }

  restore(folderInput: unknown, file: unknown, revision: unknown, id: unknown) {
    return this.serial(() => this.restoreNow(folderInput, file, revision, id));
  }

  private async restoreNow(folderInput: unknown, file: unknown, revision: unknown, id: unknown) {
    if (typeof id !== "string" || !backupId.test(id)) throw Error("请选择备份。");
    const inventory = await this.scan(folderInput);
    const target = inventory.files.find(f => f.path === file);
    if (!target) throw Error("请选择列表中的配置文件。");
    if (target.revision !== revision) throw new McpConflict();
    const source = path.join(this.backupDir(target.path), id);
    const bytes = readFile(source);
    if (!bytes) throw Error("未找到该备份。");
    decode(bytes);
    const current = readFile(target.path);
    if ((current ? digest(current) : null) !== revision) throw new McpConflict();
    if (target.client === "claude-desktop") await this.restoreDesktop(target.path, current, bytes);
    else this.write(target.path, current, bytes);
    return this.scan(inventory.folder ?? undefined);
  }

  /**
   * Claude desktop has no "disabled" flag: a disabled server lives only in the
   * platform's stash. A restored file that lacks a server the current file has
   * would otherwise lose it, so such servers are stashed as disabled; servers
   * the restored file brings back leave the stash.
   */
  private async restoreDesktop(file: string, current: Buffer | null, next: Buffer) {
    // An unreadable file (e.g. the broken config a backup is meant to fix) has
    // no servers to reconcile; it must not block the restore itself.
    const servers = (bytes: Buffer | null): Json => {
      if (!bytes) return {};
      try {
        const text = decode(bytes);
        const doc = text.trim() ? JSON.parse(text) : {};
        return map(doc) && map(doc.mcpServers) ? doc.mcpServers : {};
      } catch { return {}; }
    };
    const now = servers(current), restored = servers(next);
    const key = path.resolve(file);
    const before = this.readStash();
    const stash = { ...before, [key]: { ...(before[key] ?? {}) } };
    for (const [name, config] of Object.entries(now))
      if (validName(name) && map(config) && !(name in restored)) stash[key][name] = config;
    for (const name of Object.keys(restored)) delete stash[key][name];
    if (!Object.keys(stash[key]).length) delete stash[key];
    const changed = canonical(stash) !== canonical(before);
    if (changed) await this.writeStash(stash);
    try { this.write(file, current, next); }
    catch (error) { if (changed) await this.writeStash(before); throw error; }
  }
}

export const mcpClientNames = names;
