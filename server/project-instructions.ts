import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { instructionProfiles, resolveGlobalInstructionPath } from "../core/instruction-profiles.js";
import { importPaths } from "./instructions-check.js";

type Backup = { id: string; createdAt: string };
export type InstructionFile = {
  path: string;
  scope: "project" | "global";
  agents: string[];
  text: string;
  revision: string | null;
  writable: boolean;
  /** A global file that can be edited after the user explicitly unlocks it. */
  unlockable?: boolean;
  issue?: string;
  backups: Backup[];
  references: string[];
};
export type InstructionProject = { folder: string; files: InstructionFile[] };

export type WriteOptions = { unlockGlobal?: boolean };

export class InstructionConflict extends Error {
  constructor() { super("文件已被修改，请重新读取后核对差异。"); }
}

const limit = 1024 * 1024;
const backupId = /^\d{13}-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const key = (file: string) => process.platform === "win32" ? file.toLowerCase() : file;
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";
const utf8 = new TextDecoder("utf-8", { fatal: true });

function readBytes(file: string) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.size > limit) throw Error("只支持 1 MB 以内的指令文本文件。");
    const bytes = Buffer.alloc(info.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = fs.readSync(fd, bytes, count, bytes.length - count, null);
      if (!n) break;
      count += n;
    }
    if (count !== info.size) throw new InstructionConflict();
    return { bytes: bytes.subarray(0, count), info };
  } finally { fs.closeSync(fd); }
}

function decode(bytes: Buffer) {
  try {
    if (bytes.includes(0)) throw Error();
    return utf8.decode(bytes);
  } catch { throw Error("文件不是有效的 UTF-8 文本，已保留原文件。"); }
}

function projectFolder(folder: string) {
  if (typeof folder !== "string" || !path.isAbsolute(folder)) throw Error("请选择项目文件夹的完整路径。");
  const real = fs.realpathSync.native(folder);
  if (!fs.statSync(real).isDirectory()) throw Error("所选路径不是文件夹。");
  return real;
}

// Resolve existing ancestors even for a missing file. A dangling link is not
// a missing instruction file that the editor may create.
function location(file: string): { real: string; linked: boolean } {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat) {
    const real = fs.realpathSync.native(file);
    return { real, linked: stat.isSymbolicLink() || key(real) !== key(file) };
  }
  const parent = path.dirname(file);
  if (parent === file) return { real: file, linked: false };
  const base = location(parent);
  return { real: path.join(base.real, path.basename(file)), linked: base.linked };
}

type Registered = { path: string; scope: InstructionFile["scope"]; agents: string[] };
function registry(home: string, env: NodeJS.ProcessEnv) {
  const project = new Map<string, Registered>(), global = new Map<string, Registered>();
  for (const profile of instructionProfiles) {
    const add = (map: Map<string, Registered>, name: string, scope: Registered["scope"]) => {
      const item = map.get(name) ?? { path: name, scope, agents: [] };
      if (!item.agents.includes(profile.id)) item.agents.push(profile.id);
      map.set(item.path, item);
    };
    for (const rel of profile.projectFiles) add(project, rel, "project");
    for (const rel of profile.globalFiles) add(global, resolveGlobalInstructionPath(rel, home, env, profile), "global");
  }
  return { project, global };
}

// Kimi falls back to a lowercase spelling. The host OS alone cannot tell if
// the directory is case sensitive (for example an NTFS directory or WSL).
function sameSpelling(first: string, second: string) {
  if (first === second) return true;
  if (first.toLowerCase() !== second.toLowerCase()) return false;
  try {
    const a = fs.lstatSync(first, { bigint: true, throwIfNoEntry: false });
    const b = fs.lstatSync(second, { bigint: true, throwIfNoEntry: false });
    if (!a && !b) return true; // Offer only the primary spelling for a new file.
    if (!a || !b) return false;
    return a.ino !== 0n ? a.dev === b.dev && a.ino === b.ino : fs.realpathSync.native(first) === fs.realpathSync.native(second);
  } catch (error) {
    if (!(error as NodeJS.ErrnoException).code) throw error;
    return false; // Keep unavailable candidates separate so they show their own issue.
  }
}

function fileEntries(entries: Map<string, Registered>, folder: string) {
  const files = new Map<string, Registered>();
  for (const entry of entries.values()) {
    const full = path.resolve(folder, entry.path);
    const alias = [...files.values()].find(other => sameSpelling(path.resolve(folder, other.path), full));
    if (alias) alias.agents = [...new Set([...alias.agents, ...entry.agents])];
    else files.set(entry.path, { ...entry });
  }
  return files;
}

export class ProjectInstructions {
  private readonly entries;
  private readonly opened = new Set<string>();
  constructor(private readonly dataDir: string, home = os.homedir(), env = process.env) {
    this.entries = registry(home, env);
  }

  // Global files keep one history whichever project they were edited from.
  private backupDir(folder: string, rel: string, global = false) {
    const base = location(path.resolve(this.dataDir)).real;
    const history = path.join(base, "instruction-backups", digest(JSON.stringify(global ? ["global", rel] : [folder, rel])));
    if (location(history).linked) throw Error("备份目录是链接，请检查本机备份位置。");
    return history;
  }

  private backups(folder: string, rel: string, global = false): Backup[] {
    try {
      return fs.readdirSync(this.backupDir(folder, rel, global)).filter(id => backupId.test(id)).sort().reverse()
        .map(id => ({ id, createdAt: new Date(Number(id.slice(0, 13))).toISOString() }));
    } catch (error) { if (missing(error)) return []; throw error; }
  }

  private globalTargets() {
    // Global config directories can themselves be symlinks. Resolve protected
    // paths before offering project edits, including for files not created yet.
    const targets = new Set<string>();
    for (const file of this.entries.global.keys()) {
      targets.add(file);
      try { targets.add(location(file).real); }
      catch (error) {
        // The global entry carries its own issue when opened. One unavailable
        // file must not hide unrelated rules in the current project.
        if (!(error as NodeJS.ErrnoException).code) throw error;
      }
    }
    return targets;
  }

  private inspect(folder: string, entry: Registered, project: Map<string, Registered>, protectedFiles = this.globalTargets(), unlocked = false) {
    const global = entry.scope === "global";
    const wanted = global ? entry.path : path.join(folder, entry.path);
    const { real, linked } = location(wanted);
    const inside = real.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);
    if (!global && (!inside || (linked && ![...project.keys()].some(rel => sameSpelling(path.join(folder, rel), real)))))
      throw Error("链接指向其他位置，请在源文件所在的项目中打开。");
    const isGlobal = global || [...protectedFiles].some(file => sameSpelling(file, real));
    const exists = fs.lstatSync(real, { throwIfNoEntry: false });
    if (exists && !exists.isFile()) throw Error("此路径不是普通指令文件。");
    const raw = exists ? readBytes(real) : null;
    const text = raw ? decode(raw.bytes) : "";
    const readOnly = raw && !(raw.info.mode & 0o222);
    // A global config folder reached through a linked parent (for example
    // macOS /var -> /private/var, or a dotfiles link) is still the file the
    // agent reads; only a linked file itself stays read-only.
    const fileLinked = global ? !!fs.lstatSync(wanted, { throwIfNoEntry: false })?.isSymbolicLink() : linked;
    const plain = !fileLinked && !(raw && raw.info.nlink > 1) && !readOnly;
    // A missing global file may be created only inside an existing config
    // directory, so unlocking never creates ~/.codex or ~/.claude itself.
    const unlockable = global && plain && (!!raw || !!fs.statSync(path.dirname(real), { throwIfNoEntry: false })?.isDirectory());
    const writable = global ? unlocked && unlockable : !isGlobal && plain;
    const issue = fileLinked || (raw && raw.info.nlink > 1) ? "链接文件只读，请编辑规则的源文件。" :
      isGlobal && !global ? "这是全局指令，请在全局指令中解锁后编辑。" : readOnly ? "此文件的权限为只读。" : undefined;
    const refs = !global && /(?:^|\/)CLAUDE(?:\.local)?\.md$/.test(entry.path)
      ? importPaths(text).map(rel => path.resolve(path.dirname(wanted), rel)) : [];
    const file: InstructionFile = {
      ...entry, text, revision: raw ? digest(raw.bytes) : null, writable, issue,
      ...(global && { unlockable }),
      backups: this.backups(folder, entry.path, global),
      references: [...project.keys()].filter(rel => refs.some(ref => sameSpelling(ref, path.join(folder, rel)))),
    };
    return { file, real, raw };
  }

  async open(folder: string): Promise<InstructionProject> {
    const root = projectFolder(folder);
    const protectedFiles = this.globalTargets();
    const project = fileEntries(this.entries.project, root), global = fileEntries(this.entries.global, root);
    const files = [...project.values(), ...global.values()].map(entry => {
      try { return this.inspect(root, entry, project, protectedFiles).file; }
      catch (error) {
        return { ...entry, text: "", revision: null, writable: false, backups: [], references: [],
          issue: error instanceof Error ? error.message : "读取指令文件失败。" };
      }
    });
    this.opened.add(root);
    return { folder: root, files };
  }

  async save(folder: string, rel: string, revision: string | null, text: string, options: WriteOptions = {}) {
    if (typeof text !== "string" || text.includes("\0") || Buffer.byteLength(text) > limit)
      throw Error("请提供 1 MB 以内的 UTF-8 指令文本。");
    return this.replace(folder, rel, revision, current => {
      const old = current ? decode(current) : "";
      if (current && old.replace(/\r\n/g, "\n") === text.replace(/\r\n/g, "\n")) return current;
      if (old.includes("\r\n") && !/(?<!\r)\n/.test(old)) text = text.replace(/\r?\n/g, "\r\n");
      if (current?.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) text = "\ufeff" + text;
      return Buffer.from(text);
    }, options);
  }

  async restore(folder: string, rel: string, revision: string | null, id: string, options: WriteOptions = {}) {
    if (typeof id !== "string" || !backupId.test(id)) throw Error("请选择该文件的备份。");
    return this.replace(folder, rel, revision, (_current, root, global) => {
      const file = path.join(this.backupDir(root, rel, global), id);
      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw Error("未找到该文件的备份。");
      const { bytes } = readBytes(file);
      decode(bytes);
      return bytes;
    }, options);
  }

  // The bounded commit is synchronous so two requests carrying the same
  // revision cannot both commit in this server. Re-read immediately before
  // replacement to detect intervening edits by other applications as well.
  private replace(folder: string, rel: string, revision: string | null,
    content: (current: Buffer | null, root: string, global: boolean) => Buffer, options: WriteOptions): InstructionFile {
    const root = projectFolder(folder);
    if (!this.opened.has(root)) throw Error("请先打开所选项目。");
    const project = fileEntries(this.entries.project, root);
    // Global paths are only addressable with an explicit unlock, so a project
    // request can never reach a file outside the project by accident.
    const unlocked = options.unlockGlobal === true;
    const global = unlocked ? fileEntries(this.entries.global, root).get(rel) : undefined;
    const entry = global ?? (unlocked ? undefined : project.get(rel));
    if (!entry) {
      if (revision && this.entries.project.has(rel)) throw new InstructionConflict();
      throw Error(unlocked ? "请选择已登记的全局指令文件。" : "请选择已登记的项目指令文件。");
    }
    const isGlobal = !!global;
    const protectedFiles = this.globalTargets();
    const state = this.inspect(root, entry, project, protectedFiles, isGlobal);
    if (!state.file.writable) throw Error(state.file.issue
      ?? (isGlobal && !state.raw ? "全局配置文件夹不存在，请先运行一次对应的 Agent。" : "该文件只读。"));
    if (state.file.revision !== revision) throw new InstructionConflict();
    const next = content(state.raw?.bytes ?? null, root, isGlobal);
    if (next.length > limit) throw Error("文件编码后超过 1 MB。");
    if (state.raw?.bytes.equals(next)) return state.file;
    const dir = path.dirname(state.real);
    if (!isGlobal) fs.mkdirSync(dir, { recursive: true });
    const temp = path.join(dir, ".instructions-" + randomUUID() + ".tmp");
    let backup: string | undefined;
    let committed = false;
    try {
      fs.writeFileSync(temp, next, { flag: "wx", mode: state.raw ? state.raw.info.mode & 0o777 : 0o600, flush: true });
      if (state.raw && process.platform !== "win32") fs.chmodSync(temp, state.raw.info.mode & 0o777);
      if (state.raw) {
        const history = this.backupDir(root, rel, isGlobal);
        fs.mkdirSync(history, { recursive: true, mode: 0o700 });
        backup = path.join(history, Date.now() + "-" + randomUUID());
        fs.writeFileSync(backup, state.raw.bytes, { flag: "wx", mode: 0o600, flush: true });
      }
      const latest = this.inspect(root, entry, project, protectedFiles, isGlobal);
      if (!latest.file.writable || latest.file.revision !== revision || latest.real !== state.real) throw new InstructionConflict();
      if (state.raw) fs.renameSync(temp, state.real);
      else {
        // Publish without clobbering a file created after the final check.
        try { fs.linkSync(temp, state.real); }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "EEXIST") throw new InstructionConflict();
          if (!["ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(code ?? "")) throw error;
          try { fs.copyFileSync(temp, state.real, fs.constants.COPYFILE_EXCL); }
          catch (copyError) {
            if ((copyError as NodeJS.ErrnoException).code === "EEXIST") throw new InstructionConflict();
            throw copyError;
          }
        }
      }
      committed = true;
    } finally {
      fs.rmSync(temp, { force: true });
      if (!committed && backup) fs.rmSync(backup, { force: true });
    }
    return this.inspect(root, entry, project, protectedFiles, isGlobal).file;
  }
}
