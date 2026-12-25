import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveMacSystemAlias } from "../core/macos-path.js";
import type { MigrationMcp, MigrationScope } from "../core/environment-migration.js";
import { canonicalSkillProject } from "./skill-inventory.js";

const clients = ["Claude Code", "Codex", "Kimi Code"];
const transports = ["stdio", "http", "sse", "unknown"] as const;
const maxConfigBytes = 4 * 1024 * 1024;
const map = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const idOf = (client: string, scope: MigrationScope, name: string) => JSON.stringify([client, scope, name]);

function validName(name: unknown): name is string {
  return typeof name === "string" && name.trim().length > 0 && name.length <= 128 && !/[\x00-\x1f\x7f]/.test(name);
}

// TOML supports dotted keys, quoted names, inline tables and multiline strings.
// Use the standard parser when present. No config is executed or passed as arguments.
function codexDeclarations(source: string): Promise<unknown> {
  const win = process.platform === "win32";
  const script = "import json,sys,tomllib; c=tomllib.loads(sys.stdin.buffer.read().decode('utf-8-sig')); sys.stdout.buffer.write(json.dumps(c.get('mcp_servers',{}),ensure_ascii=True,default=str).encode('ascii'))";
  return new Promise((resolve, reject) => {
    const child = execFile(win ? "py.exe" : "python3", [...(win ? ["-3"] : []), "-I", "-S", "-c", script], {
      // The first start of Python on a busy Windows computer alone can take over five seconds.
      cwd: os.tmpdir(), windowsHide: true, timeout: 20_000, maxBuffer: maxConfigBytes,
    }, (error, output) => {
      if (error) { reject(Error("无法解析 Codex TOML，请检查配置和 Python 3.11+（Windows 使用 py -3）。")); return; }
      try { resolve(JSON.parse(output)); } catch { reject(Error("无法读取 Codex MCP 配置。")); }
    });
    child.stdin?.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") reject(e); });
    child.stdin?.end(source, "utf8");
  });
}

function readConfig(file: string) {
  file = resolveMacSystemAlias(file);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxConfigBytes ||
      path.relative(file, fs.realpathSync.native(file)) !== "") throw Error("配置为链接、特殊文件或超过 4 MiB。");
  const descriptor = fs.openSync(file, "r");
  try {
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > maxConfigBytes)
      throw Error("读取期间配置发生变化。");
    const buffer = Buffer.alloc(opened.size + 1);
    const read = fs.readSync(descriptor, buffer, 0, buffer.length, 0);
    if (read !== opened.size) throw Error("读取期间配置发生变化。");
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, read));
  } finally { fs.closeSync(descriptor); }
}

function localPaths(config: Record<string, unknown>) {
  const values = [config.command, config.cwd, ...(Array.isArray(config.args) ? config.args : [])];
  return [...new Set(values.filter((v): v is string => typeof v === "string" &&
    (path.win32.isAbsolute(v) || path.posix.isAbsolute(v))))];
}

function transportOf(config: Record<string, unknown>, client: string): MigrationMcp["transport"] {
  const type = config.type ?? config.transport;
  if (type === "sse") return "sse";
  if (type === "http" || type === "streamable-http" || type === "streamable_http") return "http";
  if (type === "stdio" || (!type && typeof config.command === "string")) return "stdio";
  if (!type && typeof config.url === "string" && client !== "Claude Code") return "http";
  return "unknown";
}

export async function scanMigrationMcp(folder: unknown, home = os.homedir(), env = process.env) {
  const project = folder === undefined || folder === null || folder === "" ? null : canonicalSkillProject(folder as string);
  const entries = new Map<string, { item: MigrationMcp; paths: string[] }>();
  const warnings: string[] = [];
  const incomplete = new Set<string>();
  if (!project) for (const client of clients) incomplete.add(client + "/project");
  const user = (dir: string, key: string) => path.resolve(env[key] || path.join(home, dir));
  async function read(client: string, scope: MigrationScope, file: string, localClaude = false) {
    const scopeKey = client + "/" + scope;
    try {
      const source = readConfig(file);
      if (source === null) return;
      let declarations: unknown;
      if (client === "Codex") declarations = await codexDeclarations(source);
      else {
        const doc: unknown = JSON.parse(source);
        if (!map(doc)) throw Error();
        declarations = doc.mcpServers;
        if (localClaude && project) {
          const config = map(doc.projects) && Object.entries(doc.projects).find(([p]) =>
            path.isAbsolute(p) && path.relative(resolveMacSystemAlias(p), project) === "")?.[1];
          if (map(config)) add(client, "project", config.mcpServers);
        }
      }
      add(client, scope, declarations);
    } catch {
      incomplete.add(scopeKey);
      if (localClaude && project) incomplete.add(client + "/project");
      warnings.push(client + " 的" + (scope === "project" ? "项目级" : "用户级") + " MCP 配置未能完整读取。" +
        (client === "Codex" ? "请检查 TOML 语法及 Python 3.11+（Windows 使用 py -3）。" : "请检查 JSON 格式、文件大小和访问权限。"));
    }
  }
  function add(client: string, scope: MigrationScope, declarations: unknown) {
    if (declarations === undefined) return;
    if (!map(declarations)) throw Error();
    for (const [name, config] of Object.entries(declarations)) {
      if (!validName(name) || !map(config) || entries.size >= 256) throw Error();
      const transport = transportOf(config, client);
      const paths = localPaths(config), id = idOf(client, scope, name);
      const requiresAuth = transport === "http" || transport === "sse" ||
        ["env", "env_vars", "headers", "http_headers", "oauth", "bearer_token_env_var", "env_http_headers"].some(k => k in config);
      entries.set(id, { item: { id, client, scope, name, transport, requiresAuth, checkPaths: paths.length > 0 }, paths });
    }
  }
  if (project) await read("Claude Code", "project", path.join(project, ".mcp.json"));
  const claudeUser = env.CLAUDE_CONFIG_DIR ? path.join(env.CLAUDE_CONFIG_DIR, ".claude.json") : path.join(home, ".claude.json");
  await read("Claude Code", "user", claudeUser, true);
  await Promise.all([
    read("Kimi Code", "user", path.join(user(".kimi-code", "KIMI_CODE_HOME"), "mcp.json")),
    read("Codex", "user", path.join(user(".codex", "CODEX_HOME"), "config.toml")),
    ...(project ? [read("Kimi Code", "project", path.join(project, ".kimi-code", "mcp.json")),
      read("Codex", "project", path.join(project, ".codex", "config.toml"))] : []),
  ]);
  return { entries, incomplete, warnings };
}

export function selectMcp(inventory: Awaited<ReturnType<typeof scanMigrationMcp>>, ids: unknown) {
  if (!Array.isArray(ids) || ids.length > 256 || new Set(ids).size !== ids.length) throw Error("MCP 选择无效。");
  return ids.map(id => {
    const entry = inventory.entries.get(id);
    if (!entry) throw Error("所选 MCP 服务已变化，请重新扫描。");
    return entry.item;
  });
}

export function validateMcp(value: unknown): MigrationMcp[] {
  if (!Array.isArray(value) || value.length > 256) throw Error("备份包的 MCP 清单无效。");
  const seen = new Set<string>();
  return value.map(v => {
    if (!map(v) || typeof v.client !== "string" || !clients.includes(v.client) ||
        (v.scope !== "project" && v.scope !== "user") || !validName(v.name) ||
        !transports.some(t => t === v.transport) || typeof v.checkPaths !== "boolean" || typeof v.requiresAuth !== "boolean")
      throw Error("备份包内的 MCP 服务信息无效。");
    const id = idOf(v.client, v.scope, v.name);
    if (id !== v.id || seen.has(id)) throw Error("MCP 服务标识重复或无效。");
    seen.add(id);
    return { id, client: v.client, scope: v.scope, name: v.name, transport: v.transport as MigrationMcp["transport"],
      requiresAuth: v.requiresAuth, checkPaths: v.checkPaths };
  });
}

export function compareMcp(items: MigrationMcp[], target: Awaited<ReturnType<typeof scanMigrationMcp>>) {
  return items.map(item => {
    const found = target.entries.get(item.id);
    const unknown = target.incomplete.has(item.client + "/" + item.scope);
    const targetState = found ? (found.item.transport === item.transport ? "matched" : "different") : unknown ? "unknown" : "missing";
    // UNC/device paths may trigger an outbound connection; leave those for manual review.
    const missing = found?.paths.filter(p => !/^[\\/]{2}/.test(p) && (!path.isAbsolute(p) || !fs.existsSync(p))) ?? [];
    return { ...item, targetState, missingPaths: missing.length, missingPathNames: missing.slice(0, 10) };
  });
}
