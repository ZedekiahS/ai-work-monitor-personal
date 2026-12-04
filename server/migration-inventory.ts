import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveMacSystemAlias } from "../core/macos-path.js";
import { instructionProfiles, resolveGlobalInstructionPath } from "../core/instruction-profiles.js";
import { hasEmbeddedCredential } from "../core/embedded-credential.js";
import { migrationId, migrationLimits, type MigrationEntry, type MigrationItem } from "../core/environment-migration.js";
import { canonicalSkillProject, resolveSkillRoots } from "./skill-inventory.js";

type Slot = {
  kind: MigrationEntry["kind"]; scope: MigrationEntry["scope"]; root: string;
  base: string; name?: string; agents: string[];
};
type FileInfo = { path: string; size: number; data?: string };
const instructionLimit = 1024 * 1024;
const manifest = "SKILL.md";
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const folded = (s: string) => s.normalize("NFC").toLowerCase();
const same = (a: string, b: string) => path.relative(resolveMacSystemAlias(a), resolveMacSystemAlias(b)) === "";
function within(parent: string, child: string) {
  const rel = path.relative(resolveMacSystemAlias(parent), resolveMacSystemAlias(child));
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}

function portable(part: string) {
  if (!part || part === "." || part === ".." || part.length > 255 ||
    /[<>:"/\\|?*\u0000-\u001f\u007f]|[. ]$|~[1-9]\d*(?:\.|$)/u.test(part) ||
    /^(?:con|aux|prn|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(part))
    throw Error("路径含有无法跨机器安全还原的文件名：" + part);
}

const omittedSkillName = /^(?:\.git|node_modules)$/i;

function skillPart(part: string) {
  portable(part);
  if (omittedSkillName.test(part)) throw Error("备份包不能包含 Git 元数据或依赖目录：" + part);
  if (/^(?:\.ssh|\.aws|\.gnupg|\.env(?:\..*)?|\.npmrc|\.pypirc|\.?netrc|\.git-credentials|auth\.json|\.credentials\.json|(?:credentials|secrets?)(?:\..*)?|id_(?:rsa|ed25519|ecdsa|dsa))$|\.(?:pem|key|p12|pfx|jks|keystore)$/i.test(part))
    throw Error("Skill 包含不支持迁移的凭据文件：" + part);
}

// Existing parents may be junctions even when the final target does not exist.
function checkDirectory(dir: string) {
  dir = resolveMacSystemAlias(dir);
  const parent = path.dirname(dir);
  if (parent !== dir) checkDirectory(parent);
  const info = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (info && (info.isSymbolicLink() || !info.isDirectory())) throw Error("目录经过链接或非目录项：" + dir);
}

function regular(file: string) {
  checkDirectory(path.dirname(file));
  const info = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (info && (!info.isFile() || info.nlink !== 1n)) throw Error("不支持链接或特殊文件：" + file);
  return info;
}

function checkContents(bytes: Buffer, name: string, expected?: "instruction" | "manifest") {
  let text: string;
  if (expected) {
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw Error("文件不是 UTF-8 文本：" + name); }
    if (bytes.includes(0) || (expected === "manifest" && !text.trim())) throw Error("入口文件内容无效：" + name);
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder("utf-16le").decode(bytes);
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder("utf-16be").decode(bytes);
  } else {
    if (bytes.includes(0)) {
      if (/\.(?:jsonc?|json5|ya?ml|toml|ini|cfg|conf|properties)$/i.test(name))
        throw Error(name + " 含有无法核对的配置文本，请保存为 UTF-8 或带字节顺序标记的 UTF-16 后重新扫描。");
      return;
    }
    text = bytes.toString("utf8");
  }
  if (hasEmbeddedCredential(text, name)) throw Error(name + " 疑似含有明文凭据，请改用环境变量后重新扫描。");
}

function fileInfo(base: string, name: string, budget: number, content: boolean, expected?: "instruction" | "manifest"): FileInfo {
  const file = path.join(base, name);
  const before = regular(file);
  if (!before) throw Error("文件已移除：" + name);
  if (before.size > BigInt(budget)) throw Error("文件或备份总大小超过限制：" + name);
  const size = Number(before.size);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stable = (s: fs.BigIntStats | undefined) => s && s.dev === before.dev && s.ino === before.ino &&
      s.isFile() && s.nlink === 1n && s.size === before.size && s.ctimeNs === before.ctimeNs;
    if (!stable(fs.fstatSync(fd, { bigint: true }))) throw Error("读取时文件发生变化：" + name);
    const bytes = Buffer.alloc(size);
    let used = 0;
    while (used < size) {
      const n = fs.readSync(fd, bytes, used, size - used, null);
      if (!n) break;
      used += n;
    }
    if (used !== size || !stable(regular(file))) throw Error("读取时文件发生变化：" + name);
    checkContents(bytes, name, expected);
    return { path: name, size, data: content ? bytes.toString("base64") : undefined };
  } finally { fs.closeSync(fd); }
}

function* children(dir: string, limit: number) {
  checkDirectory(dir);
  const reader = fs.opendirSync(dir);
  try {
    let count = 0;
    for (let child; (child = reader.readSync());) {
      if (omittedSkillName.test(child.name)) continue;
      if (++count > limit) throw Error("目录条目超过扫描上限。");
      yield child;
    }
  } finally { reader.closeSync(); }
}

function skillFiles(base: string, content: boolean, maxBytes: number) {
  const files: FileInfo[] = [];
  let bytes = 0, entries = 0;
  function walk(relative: string, depth: number) {
    if (depth > 24) throw Error("Skill 路径超过 24 层。");
    const names = new Set<string>();
    for (const child of children(path.join(base, relative), migrationLimits.files * 2)) {
      if (++entries > migrationLimits.files * 2) throw Error("Skill 内文件和目录过多。");
      skillPart(child.name);
      const key = folded(child.name);
      if (names.has(key)) throw Error("文件名在目标系统可能冲突：" + child.name);
      names.add(key);
      const name = relative ? relative + "/" + child.name : child.name;
      if (child.isDirectory() && !child.isSymbolicLink()) { walk(name, depth + 1); continue; }
      if (files.length >= migrationLimits.files) throw Error("Skill 文件数超过上限。");
      const file = fileInfo(base, name, maxBytes - bytes, content, name === manifest ? "manifest" : undefined);
      files.push(file); bytes += file.size;
    }
  }
  walk("", 0);
  if (!files.some(f => f.path === manifest)) throw Error("缺少 SKILL.md。");
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

function validateTree(files: MigrationEntry["files"]) {
  const directories = new Map<string, string>();
  const leaves = new Set<string>();
  for (const { path: name } of files) {
    if (typeof name !== "string") throw Error("无效的备份路径。");
    const parts = name.split("/");
    if (parts.length > 25) throw Error("Skill 路径超过 24 层。");
    let key = "";
    parts.forEach((part, index) => {
      skillPart(part);
      key = key ? key + "/" + folded(part) : folded(part);
      if (leaves.has(key)) throw Error("备份内文件路径冲突：" + name);
      if (index === parts.length - 1) {
        if (directories.has(key)) throw Error("备份内目录与文件冲突：" + name);
        leaves.add(key);
      } else {
        if (directories.has(key) && directories.get(key) !== part) throw Error("备份内目录大小写冲突：" + name);
        directories.set(key, part);
      }
    });
  }
  if (!files.some(f => f.path === manifest)) throw Error("Skill 缺少 SKILL.md。");
}

export class MigrationInventory {
  constructor(private readonly home = os.homedir(), private readonly env: NodeJS.ProcessEnv = process.env) {}

  private registry(folder: unknown) {
    const project = folder === undefined || folder === null || folder === "" ? null : canonicalSkillProject(folder as string);
    const slots: Slot[] = [], globalDirs = new Map<string, string>();
    const register = (slot: Slot) => {
      const existing = slots.find(s => s.kind === slot.kind && s.scope === slot.scope && s.root === slot.root && s.name === slot.name);
      if (existing) existing.agents = [...new Set([...existing.agents, ...slot.agents])];
      else slots.push(slot);
    };
    for (const profile of instructionProfiles) {
      for (const file of profile.globalFiles) {
        const base = path.dirname(resolveGlobalInstructionPath(file, this.home, this.env, profile));
        const dir = path.posix.dirname(file);
        const root = profile.globalRootOverrides[dir] === "DSH_AGENTS_HOME" ? "dsh-shared" : dir;
        globalDirs.set(root, base);
        register({ kind: "instruction", scope: "user", root, base, name: path.posix.basename(file), agents: [profile.id] });
      }
      if (project) for (const file of profile.projectFiles) {
        const root = path.posix.dirname(file);
        register({ kind: "instruction", scope: "project", root, base: path.join(project, root), name: path.posix.basename(file), agents: [profile.id] });
      }
    }
    const protectedDirs = new Set(globalDirs.values());
    for (const dir of globalDirs.values()) {
      if (fs.existsSync(dir)) protectedDirs.add(fs.realpathSync.native(dir));
    }
    const userRoots = [...protectedDirs];
    if (project && (same(project, this.home) || project === path.parse(project).root ||
      userRoots.some(base => within(base, project)))) throw Error("请选择单独的项目目录，用户配置可在不选项目时迁移。");
    for (const root of resolveSkillRoots(project, this.home, this.env)) {
      if (root.scope === "global") {
        for (const [key, base] of globalDirs) {
          if (same(path.join(base, "skills"), root.path)) register({
            kind: "skill", scope: "user", root: key + "/skills", base: root.path, agents: root.agents,
          });
        }
      } else if (project && same(path.dirname(path.dirname(root.path)), project)) {
        const key = path.relative(project, root.path).split(path.sep).join("/");
        register({ kind: "skill", scope: "project", root: key, base: root.path, agents: root.agents });
      }
    }
    // A user can point CLAUDE_CONFIG_DIR or another global home inside a repo.
    // Such files must still require an explicitly selected user-scope restore.
    return slots.filter(slot => slot.scope === "user" || !userRoots.some(dir => within(dir, slot.base)));
  }

  private find(slots: Slot[], entry: Pick<MigrationEntry, "kind" | "scope" | "root" | "name">): Slot {
    const slot = slots.find(s => s.kind === entry.kind && s.scope === entry.scope && s.root === entry.root &&
      (s.kind === "skill" || s.name === entry.name));
    if (!slot || typeof entry.name !== "string") throw Error("未登记的迁移位置。项目级文件需要选择目标项目。");
    if (slot.kind === "skill") {
      skillPart(entry.name);
      if (entry.name.startsWith(".")) throw Error("仅支持非隐藏目录式 Skill。");
    }
    return slot;
  }

  private collect(slot: Slot, name: string, content: boolean, budget: number) {
    if (slot.kind === "skill") return skillFiles(path.join(slot.base, name), content, budget);
    return [fileInfo(slot.base, name, Math.min(instructionLimit, budget), content, "instruction")];
  }

  scan(folder: unknown) {
    const items: MigrationItem[] = [], warnings: string[] = [];
    const seen = new Map<string, MigrationItem>();
    for (const slot of this.registry(folder)) {
      const inspect = (name: string) => {
        const itemPath = path.join(slot.base, name);
        try {
          this.find([slot], { ...slot, name });
          if (slot.kind === "instruction") regular(itemPath);
          else checkDirectory(itemPath);
          const identity = fs.realpathSync.native(itemPath);
          const current = seen.get(identity);
          if (current) { current.agents = [...new Set([...current.agents, ...slot.agents])]; return; }
          const files = this.collect(slot, name, false, migrationLimits.bytes);
          const entry = { kind: slot.kind, scope: slot.scope, root: slot.root, name };
          const item = { ...entry, id: migrationId(entry), agents: [...slot.agents], fileCount: files.length,
            bytes: files.reduce((n, f) => n + f.size, 0) };
          items.push(item); seen.set(identity, item);
        } catch (e) { warnings.push(slot.root + "/" + name + "：" + message(e)); }
      };
      try {
        checkDirectory(slot.base);
        if (slot.kind === "instruction") {
          if (fs.lstatSync(path.join(slot.base, slot.name!), { throwIfNoEntry: false })) inspect(slot.name!);
        } else if (fs.existsSync(slot.base)) {
          for (const child of children(slot.base, 2000)) {
            if (child.name.startsWith(".")) continue;
            if (child.isSymbolicLink()) { warnings.push(slot.root + "/" + child.name + "：跳过链接目录。"); continue; }
            if (child.isDirectory() && fs.lstatSync(path.join(slot.base, child.name, manifest), { throwIfNoEntry: false })) inspect(child.name);
          }
        }
      } catch (e) { warnings.push(slot.root + "：" + message(e)); }
    }
    return { items, warnings: [...new Set(warnings)] };
  }

  pack(folder: unknown, ids: unknown): MigrationEntry[] {
    if (!Array.isArray(ids) || ids.length > migrationLimits.items || new Set(ids).size !== ids.length)
      throw Error("请选择有效且不重复的备份项目。");
    const slots = this.registry(folder);
    let bytes = 0, count = 0;
    const sources = new Set<string>();
    return ids.map(id => {
      if (typeof id !== "string") throw Error("无效的备份项目编号。");
      const [kind, scope, root, name] = JSON.parse(id);
      const item = { kind, scope, root, name };
      if (migrationId(item) !== id) throw Error("无效的备份项目编号。");
      const slot = this.find(slots, item);
      const source = fs.realpathSync.native(path.join(slot.base, name));
      if (sources.has(source)) throw Error("请勿重复备份同一个文件或 Skill。");
      sources.add(source);
      const files = this.collect(slot, name, true, migrationLimits.bytes - bytes);
      count += files.length;
      if (count > migrationLimits.files) throw Error("备份包文件数超过上限。");
      bytes += files.reduce((n, f) => n + f.size, 0);
      return { ...item, files: files.map(f => ({ path: f.path, data: f.data! })) };
    });
  }

  targets(folder: unknown, entry: MigrationEntry) {
    const slot = this.find(this.registry(folder), entry);
    if (!Array.isArray(entry.files) || !entry.files.length || entry.files.length > migrationLimits.files)
      throw Error("无效的备份文件列表。");
    const base = slot.kind === "skill" ? path.join(slot.base, entry.name) : slot.base;
    if (slot.kind === "skill") validateTree(entry.files);
    else if (entry.files.length !== 1 || entry.files[0].path !== entry.name) throw Error("指令文件名与登记项不一致。");
    return { base, files: entry.files.map(f => {
      const destination = path.join(base, f.path);
      regular(destination);
      return { relative: f.path, destination };
    }) };
  }
}
