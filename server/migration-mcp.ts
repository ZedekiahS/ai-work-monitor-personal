import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { MigrationMcp, MigrationScope } from "../core/environment-migration.js";
import { canonicalSkillProject } from "./skill-inventory.js";

const clients = ["Claude Code", "Codex", "Kimi Code"];
const transports = ["stdio", "http", "sse", "unknown"] as const;
const maxConfigBytes = 4 * 1024 * 1024;
const map = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const idOf = (client: string, scope: MigrationScope, name: string) => JSON.stringify([client, scope, name]);
const networkOrDevice = (file: string) => /^[\\/]{2}/.test(file);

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
      cwd: os.tmpdir(), windowsHide: true, timeout: 5000, maxBuffer: maxConfigBytes,
    }, (error, output) => {
      if (error) { reject(Error("无法解析 Codex TOML，请检查配置和 Python 3.11+（Windows 使用 py -3）。")); return; }
      try { resolve(JSON.parse(output)); } catch { reject(Error("无法读取 Codex MCP 配置。")); }
    });
    child.stdin?.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") reject(e); });
    child.stdin?.end(source, "utf8");
  });
}

function readConfig(file: string) {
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

function localPaths(config: Record<string, unknown>, localOnly: boolean) {
  const args = Array.isArray(config.args) ? config.args : [];
  // A value after a credential/header option can start with "/" without naming a file.
  const privateOption = /^(?:-H|--[\w-]*(?:key|token|secret|pass(?:word|wd)?|credentials?|authorization|headers?))$/i;
  const values = [config.command, config.cwd, ...args.filter((_, i) =>
    !localOnly || typeof args[i - 1] !== "string" || !privateOption.test(args[i - 1]))];
  return [...new Set(values.filter((v): v is string => typeof v === "string" &&
    (!localOnly || !/[\r\n\0]|\?[^\/\\]*=|\s--?[a-z]/i.test(v)) &&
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

async function readMcpDeclarations(folder: unknown, home: string, env: NodeJS.ProcessEnv, localOnly: boolean) {
  if (localOnly && typeof folder === "string" && networkOrDevice(folder)) throw Error("请选择本机项目文件夹。");
  const project = folder === undefined || folder === null || folder === "" ? null : canonicalSkillProject(folder as string);
  const declarations: { item: MigrationMcp; paths: string[]; configFile: string }[] = [];
  const ids = new Set<string>();
  const warnings: { message: string; configFile: string }[] = [];
  const incomplete = new Set<string>();
  if (!project) for (const client of clients) incomplete.add(client + "/project");
  const user = (dir: string, key: string) => path.resolve(env[key] || path.join(home, dir));
  async function read(client: string, scope: MigrationScope, file: string, localClaude = false) {
    const scopeKey = client + "/" + scope;
    try {
      if (localOnly && networkOrDevice(file)) throw Error();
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
            path.isAbsolute(p) && path.relative(p, project) === "")?.[1];
          if (map(config)) add(client, "project", file, config.mcpServers);
        }
      }
      add(client, scope, file, declarations);
    } catch {
      incomplete.add(scopeKey);
      if (localClaude && project) incomplete.add(client + "/project");
      const message = client + " 的" + (scope === "project" ? "项目级" : "用户级") + " MCP 配置未能完整读取。" +
        (client === "Codex" ? "请检查 TOML 语法及 Python 3.11+（Windows 使用 py -3）。" : "请检查 JSON 格式、文件大小和访问权限。");
      warnings.push({ message, configFile: path.resolve(file) });
    }
  }
  function add(client: string, scope: MigrationScope, file: string, servers: unknown) {
    if (servers === undefined) return;
    if (!map(servers)) throw Error();
    for (const [name, config] of Object.entries(servers)) {
      if (!validName(name) || !map(config) || ids.size >= 256) throw Error();
      const transport = transportOf(config, client);
      const paths = localPaths(config, localOnly), id = idOf(client, scope, name);
      const requiresAuth = transport === "http" || transport === "sse" ||
        ["env", "env_vars", "headers", "http_headers", "oauth", "bearer_token_env_var", "env_http_headers"].some(k => k in config);
      ids.add(id);
      declarations.push({ item: { id, client, scope, name, transport, requiresAuth, checkPaths: paths.length > 0 },
        paths, configFile: path.resolve(file) });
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
  return { declarations, incomplete, warnings };
}

export async function scanMigrationMcp(folder: unknown, home = os.homedir(), env = process.env) {
  const { declarations, incomplete, warnings } = await readMcpDeclarations(folder, home, env, false);
  const entries = new Map(declarations.map(({ item, paths }) => [item.id, { item, paths }]));
  return { entries, incomplete, warnings: warnings.map(w => w.message) };
}

function checkPaths(paths: string[]) {
  const missingPathNames: string[] = [];
  let uncheckedPaths = 0, missingPaths = 0;
  for (const p of paths) {
    if (networkOrDevice(p)) { uncheckedPaths++; continue; }
    if (!path.isAbsolute(p) || !fs.existsSync(p)) {
      if (++missingPaths <= 10) missingPathNames.push(p);
    }
  }
  return { missingPaths, missingPathNames, uncheckedPaths };
}

export async function inspectEnvironmentMcp(folder: unknown, home = os.homedir(), env = process.env) {
  const { declarations, warnings } = await readMcpDeclarations(folder, home, env, true);
  const services = declarations.map(({ item: { client, scope, name, transport }, configFile, paths }) =>
    ({ client, scope, name, transport, configFile, ...checkPaths(paths) }));
  services.sort((a, b) => a.client.localeCompare(b.client) || a.scope.localeCompare(b.scope) ||
    a.name.localeCompare(b.name) || a.configFile.localeCompare(b.configFile));
  return { services, warnings: warnings.map(w => w.configFile + "：" + w.message) };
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
    const { missingPaths, missingPathNames } = checkPaths(found?.paths ?? []);
    return { ...item, targetState, missingPaths, missingPathNames };
  });
}
