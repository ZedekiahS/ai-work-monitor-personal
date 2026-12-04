import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { skillManifestName } from "../core/skill-metadata.js";
import { resolveMacSystemAlias } from "../core/macos-path.js";

export type SkillImportChange = {
  path: string;
  status: "added" | "modified" | "removed" | "unchanged";
  before?: string;
  after?: string;
  summary?: string;
};
export type SkillImportPreview = {
  token: string; name: string; destination: string; exists: boolean; changes: SkillImportChange[];
};

export class SkillImportConflict extends Error {
  constructor(message = "预览后文件发生变化，请重新预览。") { super(message); }
}

type Entry = { bytes?: Buffer; mode: number; hash: string };
type Package = { entries: Map<string, Entry>; revision: string; mode: number };
type Pending = { source: string; destination: string; incoming: string; existing?: string; expires: number };
const maxBytes = 16 * 1024 * 1024;
const maxEntries = 512;
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const decode = new TextDecoder("utf-8", { fatal: true });

// Check missing paths component by component as their existing parent can be a junction.
function checkAncestors(dir: string, role: "来源" | "目标") {
  dir = resolveMacSystemAlias(dir);
  const parent = path.dirname(dir);
  if (parent !== dir) checkAncestors(parent, role);
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw Error(`${role}路径包含链接，请选择不经过链接的${role}文件夹。链接位置为 ${dir}`);
  if (stat && !stat.isDirectory()) throw Error(`${role}路径中有非目录项，请选择文件夹。请检查 ${dir}`);
}

function overlaps(first: string, second: string) {
  const relative = path.relative(resolveMacSystemAlias(first), resolveMacSystemAlias(second));
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

function readPackage(dir: string, source: boolean): Package {
  checkAncestors(dir, source ? "来源" : "目标");
  const manifest = path.join(dir, "SKILL.md");
  if (!fs.lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) throw Error(`目录缺少普通文件 SKILL.md：${dir}`);
  const entries = new Map<string, Entry>();
  let total = 0;
  function walk(relative: string, depth: number) {
    if (depth > 24) throw Error("Skill 目录层级超过 24 层。");
    const current = path.join(dir, relative);
    const reader = fs.opendirSync(current);
    try {
      for (let child; (child = reader.readSync());) {
        const name = child.name;
        if (name.toLowerCase() === ".git") {
          if (source) continue; // Import only the working tree of a cloned Skill.
          throw Error("目标 Skill 包含 Git 元数据，请通过其仓库更新。");
        }
        if (entries.size >= maxEntries) throw Error(`Skill 超过 ${maxEntries} 个文件和目录。`);
        const rel = relative ? `${relative}/${name}` : name;
        const file = path.join(dir, rel);
        const stat = fs.lstatSync(file);
        const mode = stat.mode & 0o777;
        if (stat.isDirectory()) {
          entries.set(rel, { mode, hash: "directory" });
          walk(rel, depth + 1);
          continue;
        }
        if (!stat.isFile() || stat.nlink !== 1) throw Error(`Skill 中含有链接或特殊文件：${rel}`);
        if (stat.size > maxBytes - total) throw Error("Skill 总大小超过 16 MB。");
        // Bound the read even if an editor grows the file between stat and read.
        const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
        let bytes: Buffer;
        try {
          const opened = fs.fstatSync(fd);
          if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== stat.dev || opened.ino !== stat.ino) throw new SkillImportConflict();
          const buffer = Buffer.alloc(stat.size + 1);
          let count = 0;
          while (count < buffer.length) {
            const read = fs.readSync(fd, buffer, count, buffer.length - count, null);
            if (!read) break;
            count += read;
          }
          if (count !== stat.size) throw new SkillImportConflict();
          bytes = buffer.subarray(0, count);
        } finally { fs.closeSync(fd); }
        total += bytes.length;
        entries.set(rel, { bytes, mode, hash: sha(bytes) });
      }
    } finally { reader.closeSync(); }
  }
  walk("", 0);
  if (!text(entries.get("SKILL.md"))?.trim()) throw Error("SKILL.md 必须是非空的 UTF-8 文本。");
  const revision = sha(JSON.stringify([...entries.keys()].sort().map(name => {
    const entry = entries.get(name)!;
    return [name, entry.hash, entry.mode];
  })));
  return { entries, revision, mode: fs.statSync(dir).mode & 0o777 };
}

function existingPackage(destination: string) {
  checkAncestors(destination, "目标");
  return fs.lstatSync(destination, { throwIfNoEntry: false }) ? readPackage(destination, false) : undefined;
}

function recheck(dir: string, source: boolean, revision?: string) {
  let current: Package | undefined;
  try { current = source ? readPackage(dir, true) : existingPackage(dir); }
  catch (error) { throw new SkillImportConflict(`无法核对已预览的目录，请重新预览。${error instanceof Error ? error.message : ""}`); }
  if (current?.revision !== revision) throw new SkillImportConflict();
  return current;
}

function text(entry?: Entry) {
  if (!entry?.bytes || entry.bytes.includes(0)) return undefined;
  try { return decode.decode(entry.bytes); } catch { return undefined; }
}

function description(entry?: Entry) {
  if (!entry) return "无";
  const size = entry.bytes ? `${entry.bytes.length} B · SHA-256 ${entry.hash.slice(0, 12)}` : "目录";
  return `${size} · 权限 ${entry.mode.toString(8)}`;
}

function differences(incoming: Package, existing?: Package): SkillImportChange[] {
  const names = [...new Set([...incoming.entries.keys(), ...(existing?.entries.keys() ?? [])])].sort();
  return names.map(path => {
    const a = existing?.entries.get(path), b = incoming.entries.get(path);
    const status = !a ? "added" : !b ? "removed" : a.hash === b.hash && a.mode === b.mode ? "unchanged" : "modified";
    const change: SkillImportChange = { path, status };
    if (status === "unchanged") return change;
    change.summary = `${description(a)} → ${description(b)}`;
    const before = text(a), after = text(b);
    // Show a bounded excerpt around the first difference even in large scripts.
    let first = 0;
    if (before !== undefined && after !== undefined) {
      while (first < before.length && first < after.length && before[first] === after[first]) first++;
    }
    const excerpt = (s?: string) => {
      if (s === undefined || s.length <= 2048) return s;
      const start = Math.max(0, Math.min(first - 200, s.length - 2048));
      const end = start + 2048;
      return (start ? "…\n" : "") + s.slice(start, end) + (end < s.length ? "\n…" : "");
    };
    change.before = excerpt(before);
    change.after = excerpt(after);
    if ((before?.length ?? 0) > 2048 || (after?.length ?? 0) > 2048) change.summary += " · 长文本显示节选";
    return change;
  });
}

function stage(incoming: Package, dir: string, rootMode: number) {
  fs.mkdirSync(dir, { mode: 0o700 });
  for (const [name, entry] of incoming.entries) {
    const file = path.join(dir, name);
    if (entry.bytes === undefined) fs.mkdirSync(file, { mode: 0o700 });
    else {
      fs.writeFileSync(file, entry.bytes, { flag: "wx", mode: 0o600 });
      fs.chmodSync(file, entry.mode);
    }
  }
  // Apply directory permissions after writing their children.
  if (process.platform !== "win32") for (const [name, entry] of [...incoming.entries].reverse()) {
    if (!entry.bytes) fs.chmodSync(path.join(dir, name), entry.mode);
  }
  if (process.platform !== "win32") fs.chmodSync(dir, rootMode);
}

export class SkillImporter {
  private readonly previews = new Map<string, Pending>();

  // The caller resolves destinationRoot through the inventory's importable roots.
  preview(sourceFolder: string, destinationRoot: string): SkillImportPreview {
    if (typeof sourceFolder !== "string" || !path.isAbsolute(sourceFolder) || !path.isAbsolute(destinationRoot))
      throw Error("请选择 Skill 文件夹的完整路径。");
    if (process.platform === "win32" && [sourceFolder, destinationRoot].some(dir => /^[\\/]{2}/.test(dir)))
      throw Error("请选择本机磁盘上的 Skill 文件夹。");
    const source = path.resolve(sourceFolder);
    const incoming = readPackage(source, true);
    const declared = skillManifestName(text(incoming.entries.get("SKILL.md"))!);
    if (declared === null) throw Error("无法识别 SKILL.md 的名称，请检查文件头的 name 字段。");
    const name = declared ?? path.basename(source);
    if (name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name))
      throw Error("Skill 名称请使用小写字母、数字和单个连字符，最长 64 个字符，且须可作目录名。");
    const destination = path.resolve(destinationRoot, name);
    if (overlaps(source, destination) || overlaps(destination, source)) throw Error("来源与目标目录重叠，请另选来源。");
    const existing = existingPackage(destination);
    const token = randomUUID();
    for (const [key, item] of this.previews) if (item.expires <= Date.now()) this.previews.delete(key);
    if (this.previews.size >= 32) this.previews.delete(this.previews.keys().next().value!);
    this.previews.set(token, { source, destination, incoming: incoming.revision, existing: existing?.revision, expires: Date.now() + 600_000 });
    return { token, name, destination, exists: !!existing, changes: differences(incoming, existing) };
  }

  apply(token: string, overwrite: boolean) {
    const plan = this.previews.get(token);
    if (!plan || plan.expires <= Date.now()) throw new SkillImportConflict("导入预览已失效，请重新预览。");
    if (plan.existing !== undefined && overwrite !== true) throw Error("请先确认覆盖已安装的同名 Skill。");
    this.previews.delete(token);
    const { source, destination } = plan;
    const incoming = recheck(source, true, plan.incoming)!;
    const existing = recheck(destination, false, plan.existing);
    if (incoming.revision === existing?.revision) return { destination };
    const root = path.dirname(destination);
    fs.mkdirSync(root, { recursive: true });
    checkAncestors(root, "目标");
    const transaction = fs.mkdtempSync(path.join(root, ".skill-import-"));
    const next = path.join(transaction, "next"), previous = path.join(transaction, "previous");
    let moved = false, keepPrevious = false;
    try {
      stage(incoming, next, existing?.mode ?? incoming.mode);
      checkAncestors(root, "目标");
      recheck(source, true, plan.incoming);
      recheck(destination, false, plan.existing);
      if (existing) {
        fs.renameSync(destination, previous);
        moved = true;
        recheck(previous, false, plan.existing);
      }
      if (fs.lstatSync(destination, { throwIfNoEntry: false })) throw new SkillImportConflict();
      fs.renameSync(next, destination);
      moved = false;
    } catch (error) {
      if (moved) {
        try {
          if (fs.lstatSync(destination, { throwIfNoEntry: false })) throw new SkillImportConflict();
          fs.renameSync(previous, destination);
        } catch {
          keepPrevious = true;
          throw Error(`导入未完成，目标目录无法还原。原版本保存在 ${previous}`);
        }
      }
      throw error;
    } finally {
      if (!keepPrevious) fs.rmSync(transaction, { recursive: true, force: true });
    }
    return { destination };
  }
}
