import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  spaceMoveLimit, spaceProjectLimit, type SpaceAnomaly, type SpaceDirectory, type SpaceItem, type SpaceKind, type SpaceProject,
  type SpaceQuarantineRequest, type SpaceRestoreRequest, type SpaceImageScan, type SpaceImageRequest, type SpacePurgeRequest,
  type SpaceReason, type SpaceResult, type SpaceScan,
} from "../core/space-cleanup.js";
import { projectDirectory } from "./project-names.js";
import { spaceEvidence, spaceWrites } from "./space-evidence.js";
import { verifyPackageCopies } from "./space-duplicates.js";
import { imageGroup, scanImages } from "./space-images.js";
import { checkIgnored, fileStamp, SpaceQuarantine, type MoveGroup } from "./space-quarantine.js";
import { resolveMacSystemAlias } from "../core/macos-path.js";

const day = 86400000;
const limit = 120000;
const fileLimit = 8_000_000;
const directoryLimit = 3_000_000;
const privateDir = /^(?:\.git|\.svn|\.hg|\.data|\.aiwm-quarantine|\.claude|\.codex|\.ssh|\.aws|\.gnupg|\.trash|\.Trash-\d+|\$recycle\.bin|system volume information)$/i;
// Identity belongs to the live scan, never to the request or a saved preview.
const stamps = new WeakMap<SpaceItem, string>();
const key = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;
const localPath = (folder: string) => path.isAbsolute(folder) && !/^[/\\]{2}/.test(folder)
  && (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(folder));
const within = (root: string, file: string) => {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
};

function projectPath(folder: string) {
  if (!localPath(folder)) return false;
  const name = path.resolve(folder);
  return name !== path.parse(name).root && !within(name, os.homedir())
    && !name.split(path.sep).some(part => privateDir.test(part))
    && !/^(?:[a-z]:[\\/](?:windows|program files(?: \(x86\))?|programdata|users)|\/(?:etc|usr|bin|proc|dev|sys|system|library|applications|users|home|volumes))$/i.test(name);
}

export function spaceDirectory(db: DatabaseSync, recent: string[] = []): SpaceDirectory {
  const byPath = new Map<string, SpaceProject>();
  function add(folder: string, activity: SpaceProject["activity"]) {
    if (typeof folder !== "string" || !projectPath(folder)) return;
    const full = path.resolve(folder);
    if (!byPath.has(key(full))) byPath.set(key(full), { folder: full, name: path.basename(full), activity });
  }
  for (const [folder, activity] of spaceEvidence(db)) add(folder, activity);
  for (const folder of recent) add(folder, []);
  const projects = [...byPath.values()];
  const { names, nameWarning } = projectDirectory(projects.map(p => p.folder));
  for (const project of projects) project.name = names[project.folder] || project.name;
  return { projects, warning: nameWarning };
}

const rules: Record<string, [SpaceKind, string]> = {
  ".vite": ["cache", "Vite"], ".turbo": ["cache", "Turborepo"], ".parcel-cache": ["cache", "Parcel"],
  ".pytest_cache": ["cache", "pytest"], "__pycache__": ["cache", "Python"], ".ruff_cache": ["cache", "Ruff"],
  "playwright-report": ["report", "Playwright"], "blob-report": ["report", "Playwright"],
  "test-results": ["report", "测试输出目录"], "coverage": ["report", "覆盖率报告"],
};
function identify(file: string): [SpaceKind, string] {
  const lower = file.toLowerCase(), parts = lower.split("/"), name = parts.pop()!;
  if (/\.(?:sqlite\d*|db|db3|mdb|duckdb|realm|sql|bak|sqlite3?\.bak)(?:-(?:wal|shm|journal))?$/.test(name)
    || parts.some(p => /^(?:leveldb|indexeddb|databases|session storage|local storage)$/.test(p)))
    return ["database", "数据库格式或目录"];
  if (parts.some(p => /^(?:backups?|archives?|saves?|screenshots-original|sessions|\.env|secrets?|credentials|\.config)$/.test(p)))
    return ["other", "存档或配置目录"];
  if (parts.includes("node_modules") && !lower.includes("node_modules/.vite/") ||
      parts.some(p => /^(?:\.?venv|vendor|builder-cache|pgsql)$/.test(p)))
    return ["dependencies", "依赖目录"];
  const output = parts.some(p => /^(?:work|out|dist|release|releases|build|artifacts|test-results|playwright-report|logs|screenshots|\.tmp|tmp)$/.test(p));
  if (output && /\.(?:png|jpe?g|webp)$/.test(name) &&
      (parts.some(p => /^(?:screenshots?|playwright-report|test-results|.*(?:acceptance|smoke|preview|validation|[-_]qa)(?:[-_].*)?)$/.test(p))
      || /^(?:screenshot|capture|preview|smoke)[-_.]/.test(name)))
    return ["capture", parts.includes("playwright-report") ? "Playwright" : "截图路径与格式"];
  if (output && /\.(?:zip|dmg|msi|appimage|exe|blockmap|7z|tar\.gz)$/.test(name)
      && !parts.some(p => /(?:unpacked|resources|runtime|\.app|bin|backups?)$/.test(p))
      && (parts.some(p => /(?:^|[-_])(?:release|releases|artifacts|installers?|packaging|dist|acceptance|validation)(?:[-_]|$)/.test(p))
        || /(?:setup|installer|win-x64|mac-arm64|mac-x64)/.test(name)))
    return ["package", name.endsWith(".blockmap") ? "安装包差分索引"
      : parts.some(p => p.startsWith("nsis-")) ? "NSIS 打包目录"
      : parts.some(p => p.startsWith("verify-")) ? "安装验证目录"
      : parts.some(p => p.includes("acceptance")) ? "验收目录"
      : parts.some(p => p.includes("validation")) ? "验证目录"
      : "发布路径与格式"];
  if (output && /\.log(?:\.\d+)?$/.test(name)) return ["log", "日志路径与格式"];
  if (/\.(?:[cm]?[jt]sx?|py|rb|java|go|rs|cpp|h|css|vue|svelte|sh|cmd|bat|ps1|md|toml|yaml|yml|env|key|pem)$/.test(name) || name.startsWith(".env"))
    return ["other", "源码或配置"];
  for (const part of parts) if (Object.hasOwn(rules, part)) return rules[part];
  if (lower.includes(".next/cache/")) return ["cache", "Next.js"];
  if (/\.tsbuildinfo$/.test(name)) return ["cache", "TypeScript"];
  return ["other", "未确定"];
}

// Collapse a test run even when it contains both logs and screenshots.
function batchPath(item: SpaceItem) {
  const parts = item.path.split("/");
  parts.pop();
  const i = parts.findIndex(p => /^(?:work|test-results|tmp|\.tmp|artifacts|logs|screenshots|out|dist|build|release|releases)$/i.test(p));
  if (i !== -1) return parts.slice(0, i + 2).join("/");
  const tool = parts.findIndex(p => Object.hasOwn(rules, p.toLowerCase()) || p === ".next");
  return (tool === -1 ? parts : parts.slice(0, tool + 1)).join("/") || ".";
}

function keepExample(list: SpaceItem[], item: SpaceItem) {
  if (list.length === 3 && list[2].bytes >= item.bytes) return;
  list.push(item);
  list.sort((a, b) => b.bytes - a.bytes);
  if (list.length > 3) list.pop();
}

// Large test datasets can include databases, replay fixtures and screenshots.
// Aggregate metadata as we walk. Never turn their individual files into cleanup items.
function testOutput(file: string) {
  const match = /^(.*?\/)?_?test-output(?:s)?\//i.exec(file);
  return match?.[0].slice(0, -1);
}

type Context = {
  signal: AbortSignal; roots: Set<string>; seen: Set<string>; dataDir: string;
  now: number; left: number; files: number; dirs: number;
};
async function inspect(project: SpaceProject, ctx: Context, db?: DatabaseSync): Promise<SpaceResult> {
  const result: SpaceResult = { ...project, bytes: 0, files: 0, items: [], protected: [], warnings: [],
    skipped: { errors: 0, links: 0, private: 0, projects: 0, duplicates: 0 }, checkedWrites: !!db };
  const { folder } = project, { signal } = ctx;
  try {
    if (!projectPath(folder) || within(ctx.dataDir, folder) || key(await fs.realpath(folder)) !== key(resolveMacSystemAlias(folder)) ||
      !(await fs.lstat(folder)).isDirectory()) throw Error();
  } catch {
    result.error = "目录不存在、不可访问或经过链接";
    return result;
  }
  const candidates: SpaceItem[] = [];
  const writers = new Map<string, SpaceItem["writer"]>();
  if (db) {
    try {
      const evidence = await spaceWrites(db, folder, signal);
      for (const [file, provider] of evidence.writes) writers.set(key(file), provider);
      if (evidence.incomplete) result.warnings.push("只核对了部分近期写入记录。");
    } catch { signal.throwIfAborted(); result.warnings.push("无法核对近期写入记录。"); }
  }
  type Child = NonNullable<SpaceAnomaly["children"]>[number];
  const outputs = new Map<string, SpaceAnomaly & { protected: SpaceResult["protected"]; dirs: Map<string, Child> }>();
  const anomalies: SpaceAnomaly[] = [];
  function protect(item: SpaceItem, reason: SpaceReason, groups = result.protected) {
    let bucket = groups.find(g => g.kind === item.kind && g.reason === reason);
    if (!bucket) {
      bucket = { kind: item.kind, reason, bytes: 0, count: 0, examples: [] };
      groups.push(bucket);
    }
    bucket.count++;
    bucket.bytes += item.bytes;
    bucket.modified = Math.max(bucket.modified ?? 0, item.modified);
    item.reason = reason;
    if (item.writer) {
      (bucket.written ??= []).push(item);
    }
    keepExample(bucket.examples, item);
  }

  const pending = [folder];
  let repository = false;
  async function walk(dir: string) {
    signal.throwIfAborted();
    let entries;
    try {
      if (dir !== folder && key(await fs.realpath(dir)) !== key(resolveMacSystemAlias(dir))) { result.skipped.links++; return; }
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch { result.skipped.errors++; return; }
    const git = entries.find(e => e.name.toLowerCase() === ".git");
    if (git && dir !== folder) { result.skipped.projects++; return; }
    if (git) repository = git.isFile() || git.isDirectory();
    for (let i = 0; i < entries.length; i += 12) {
      signal.throwIfAborted();
      if (ctx.files >= fileLimit) return;
      await Promise.all(entries.slice(i, i + 12).map(async entry => {
        const file = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) { result.skipped.links++; return; }
        if (privateDir.test(entry.name) || key(file) === key(ctx.dataDir)) { result.skipped.private++; return; }
        if (entry.isDirectory()) {
          if (ctx.roots.has(key(file))) result.skipped.projects++;
          else pending.push(file);
          return;
        }
        if (!entry.isFile()) return;
        let stat;
        try { stat = await fs.lstat(file, { bigint: true }); }
        catch { result.skipped.errors++; return; }
        if (!stat.isFile()) { result.skipped.links++; return; }
        const linked = stat.nlink > 1n;
        if (linked) {
          const id = stat.dev + ":" + stat.ino;
          if (ctx.seen.has(id)) { result.skipped.duplicates++; return; }
          ctx.seen.add(id);
        }
        const relative = file.slice(folder.length + 1).split(path.sep).join("/");
        const [kind, origin] = identify(relative);
        const bytes = Number(stat.size), modified = Number(stat.mtimeMs);
        result.files++; ctx.files++; result.bytes += bytes;
        const item: SpaceItem = { path: relative, kind, bytes, modified, origin, reason: "other" };
        const writer = writers.get(key(file));
        if (writer) item.writer = writer;
        const output = testOutput(relative);
        if (output) {
          let tree = outputs.get(output);
          if (!tree) {
            tree = { path: output, bytes: 0, count: 0, modified: 0, examples: [], protected: [], origin: "测试输出", dirs: new Map() };
            outputs.set(output, tree);
          }
          tree.bytes += bytes;
          tree.count++;
          tree.modified = Math.max(tree.modified, modified);
          const slash = relative.indexOf("/", output.length + 1);
          if (slash > 0) {
            const folder = relative.slice(0, slash);
            let child = tree.dirs.get(folder);
            if (!child && tree.dirs.size < 4096) {
              child = { path: folder, count: 0, bytes: 0 };
              tree.dirs.set(folder, child);
            }
            if (child) { child.count++; child.bytes += bytes; }
          }
          keepExample(tree.examples, item);
          protect(item, linked ? "linked" : kind === "database" ? "database" : "other", tree.protected);
          return;
        }
        if (linked) return protect(item, "linked");
        if (kind === "other" && origin === "未确定" && bytes >= 1024 ** 3 && anomalies.length < 500) {
          anomalies.push({ path: relative, bytes, count: 1, modified, examples: [item], origin: "单个文件 ≥ 1 GiB" });
          return;
        }
        if (kind === "other" || kind === "database" || kind === "dependencies") return protect(item, kind);
        if (!repository || relative.includes("\uFFFD")) return protect(item, "unverified");
        if (candidates.length >= ctx.left) return protect(item, "limit");
        item.reason = ctx.now - modified < day * 7 ? "recent" : kind;
        stamps.set(item, fileStamp(stat));
        candidates.push(item);
      }));
    }
  }
  while (pending.length) {
    if (ctx.dirs >= directoryLimit || ctx.files >= fileLimit) {
      result.warnings.push("达到本次扫描数量上限，仅显示已读取的部分。");
      break;
    }
    const batch = pending.splice(-12);
    ctx.dirs += batch.length;
    await Promise.all(batch.map(walk));
  }

  signal.throwIfAborted();
  if (ctx.files >= fileLimit && !result.warnings.length) result.warnings.push("文件过多，扫描结果可能不完整。");
  for (const { protected: groups, dirs, ...tree } of outputs.values()) {
    if (tree.bytes >= 1024 ** 3 || tree.count >= 10000) {
      tree.origin = tree.bytes >= 1024 ** 3 ? "测试输出 ≥ 1 GiB" : "测试输出 ≥ 1 万个文件";
      if (groups.some(g => g.kind === "database")) tree.origin += " · 含数据库";
      tree.children = [...dirs.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 12);
      anomalies.push(tree);
    } else {
      for (const group of groups) {
        const existing = result.protected.find(g => g.kind === group.kind && g.reason === group.reason);
        if (!existing) result.protected.push(group);
        else {
          existing.count += group.count;
          existing.bytes += group.bytes;
          existing.modified = Math.max(existing.modified ?? 0, group.modified ?? 0);
          for (const example of group.examples) keepExample(existing.examples, example);
          if (group.written) (existing.written ??= []).push(...group.written);
        }
      }
    }
  }
  result.anomalies = anomalies.sort((a, b) => b.bytes - a.bytes);
  if (candidates.length) {
    let matches = new Set<string>();
    try { matches = await checkIgnored(folder, candidates, signal); }
    catch { signal.throwIfAborted(); result.warnings.push("无法核对 Git 忽略规则，相关文件全部保护。"); }
    const ignored = candidates.filter(item => matches.has(item.path));
    const { copies, incomplete } = await verifyPackageCopies(folder, ignored, signal);
    if (incomplete) result.warnings.push("部分安装包未能完成内容核对，未将其标作重复副本。");
    const keepers = new Set(copies.values());
    for (const item of candidates) {
      if (!matches.has(item.path)) { protect(item, "unverified"); continue; }
      if (keepers.has(item.path) || item.kind === "package" && /(?:^|\/)(?:assets|release\/macos|tools)(?:\/|$)/i.test(item.path)) {
        protect(item, "reference");
        continue;
      }
      const keep = copies.get(item.path);
      if (keep && item.reason !== "recent") {
        item.keep = keep;
        item.reason = "duplicate";
      }
      item.batch = batchPath(item);
      result.items.push(item);
    }
  }
  if (result.protected.some(g => g.reason === "limit")) result.warnings.push("明细已达本次预览上限，超出部分已保护。");
  ctx.left -= result.items.length;
  result.items.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  result.protected.sort((a, b) => b.bytes - a.bytes);
  return result;
}

// One in-memory snapshot shared by this local instance. Polling and revisiting
// the page never start a scan or reopen session logs.
export class SpaceScanner {
  private scan?: SpaceScan;
  private images?: SpaceImageScan;
  private controller?: AbortController;
  private directory?: SpaceDirectory;
  private task?: Promise<void>;
  private moving?: Promise<unknown>;
  private readonly isolation: SpaceQuarantine;
  constructor(private discover: () => SpaceDirectory, private dataDir: string, private db: DatabaseSync) {
    this.isolation = new SpaceQuarantine(dataDir);
  }

  projects() {
    this.directory = this.discover();
    return this.directory;
  }
  status() {
    if (this.scan?.state === "running") return { ...this.scan, results: [] };
    return this.scan ?? null;
  }
  start(input: { folders: string[]; checkWrites: boolean }) {
    if (this.moving) throw Error("请等待隔离或恢复完成");
    if (this.controller) throw Error("已有扫描正在进行");
    if (!input || Object.keys(input).some(k => k !== "folders" && k !== "checkWrites") ||
        typeof input.checkWrites !== "boolean" || !Array.isArray(input.folders) || !input.folders.length ||
        input.folders.length > spaceProjectLimit || new Set(input.folders).size !== input.folders.length)
      throw Error("请选择 1 至 " + spaceProjectLimit + " 个不同的项目");
    const known = this.directory ?? this.projects();
    const chosen = input.folders.map(folder => {
      const p = known.projects.find(p => p.folder === folder);
      if (!p || !projectPath(p.folder)) throw Error("项目不在本机列表中，请刷新后重新选择");
      return p;
    });
    const started = Date.now(), controller = new AbortController();
    const scan: SpaceScan = { id: randomUUID(), started, total: chosen.length, state: "running",
      files: 0, completed: 0, results: [] };
    this.scan = scan;
    this.controller = controller;
    const ctx: Context = { signal: controller.signal, roots: new Set(chosen.map(p => key(p.folder))),
      now: started, dataDir: path.resolve(this.dataDir), seen: new Set(), left: limit, dirs: 0,
      get files() { return scan.files; }, set files(n) { scan.files = n; } };
    this.task = (async () => {
      try {
        for (const project of chosen) {
          scan.current = project.name;
          const result = await inspect(project, ctx, input.checkWrites ? this.db : undefined);
          controller.signal.throwIfAborted();
          scan.results.push(result);
          scan.completed++;
        }
        scan.state = "done";
      } catch (error) {
        if (controller.signal.aborted) scan.state = "cancelled";
        else {
          scan.state = "failed";
          scan.error = "扫描意外中断，仅保留已完成项目。";
          console.error("空间扫描失败", (error as NodeJS.ErrnoException)?.code ?? "unknown");
        }
      } finally {
        scan.finished = Date.now();
        delete scan.current;
        this.controller = undefined;
      }
    })();
    return scan;
  }
  imageStatus() { return this.images ?? null; }
  startImages(input: Record<string, never>) {
    if (this.moving || this.controller) throw Error("请等待当前扫描、隔离或恢复完成");
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length)
      throw Error("请从本机项目核对图片");
    const projects = this.projects().projects.filter(p => projectPath(p.folder) && !within(this.dataDir, p.folder));
    const scan: SpaceImageScan = { id: randomUUID(), started: Date.now(), state: "running",
      current: "查找测试批次", completed: 0, total: 0, batches: [], warnings: [] };
    this.images = scan;
    const controller = this.controller = new AbortController();
    this.task = (async () => {
      try {
        await scanImages(projects, scan, controller.signal);
        controller.signal.throwIfAborted();
        scan.state = "done";
      } catch (error) {
        scan.state = controller.signal.aborted ? "cancelled" : "failed";
        if (scan.state === "failed") scan.error = error instanceof Error ? error.message : "重复图片核对失败";
      } finally {
        scan.finished = Date.now();
        delete scan.current;
        this.controller = undefined;
      }
    })();
    return scan;
  }
  async history() {
    if (this.moving) await Promise.allSettled([this.moving]);
    return this.isolation.history();
  }
  private async exclusive<T>(run: (store: SpaceQuarantine, invalidate: () => void) => Promise<T>) {
    if (this.controller || this.moving) throw Error("请等待当前扫描、隔离或恢复完成");
    const task = run(this.isolation, () => { this.scan = undefined; });
    this.moving = task;
    try { return await task; }
    finally { this.moving = undefined; }
  }
  async preparePurge(input: { id: string }) {
    return this.exclusive(store => store.preparePurge(input));
  }
  async purge(input: SpacePurgeRequest) {
    return this.exclusive(async (store, invalidate) => {
      const result = await store.purge(input, invalidate);
      const batch = this.images?.batches.find(b => b.quarantineId === result.id);
      if (batch && result.state === "deleted") {
        delete batch.quarantineId;
        batch.deleted = true;
      } else if (batch && result.deleted) {
        this.images = undefined;
      }
      return result;
    });
  }
  async quarantine(input: SpaceQuarantineRequest | SpaceImageRequest) {
    if (input && typeof input === "object" && "imageScanId" in input) {
      const images = this.images;
      if (!images || images.state !== "done" || images.id !== input.imageScanId || input.confirm !== true ||
          Object.keys(input).length !== 3 || !Number.isSafeInteger(input.batch))
        throw Error("请完成图片核对并确认批次");
      const batch = images.batches[input.batch];
      if (!batch || batch.quarantineId || batch.deleted) throw Error("批次不可用、已隔离或已删除");
      return this.exclusive(async (store, invalidate) => {
        const result = await store.move([await imageGroup(batch)], invalidate);
        if (result.moved) batch.quarantineId = result.id;
        return result;
      });
    }
    const scan = this.scan;
    if (!scan || scan.state !== "done" || input?.scanId !== scan.id || input.confirm !== true ||
        Object.keys(input).length !== 3 || !Array.isArray(input.selection) || !input.selection.length)
      throw Error("请完成扫描、选择文件并确认隔离");
    let count = 0;
    const groups: MoveGroup[] = [];
    const seen = new Set<number>();
    for (const s of input.selection) {
      if (!s || Object.keys(s).length !== 2 || !Number.isSafeInteger(s.project) || seen.has(s.project) ||
          !Array.isArray(s.files) || !s.files.length || new Set(s.files).size !== s.files.length)
        throw Error("隔离选择无效或重复");
      const result = scan.results[s.project];
      if (!result || result.error) throw Error("请选择已扫描的项目");
      seen.add(s.project);
      count += s.files.length;
      if (count > spaceMoveLimit) throw Error("超过单批文件上限");
      const files = s.files.map(i => {
        const item = result.items[i];
        const stamp = stamps.get(item);
        if (!Number.isSafeInteger(i) || !item || !stamp) throw Error("文件不在可选范围内");
        return { path: item.path, bytes: item.bytes, modified: item.modified, keep: item.keep, stamp };
      });
      groups.push({ name: result.name, folder: result.folder, files });
    }
    return this.exclusive((store, invalidate) => store.move(groups, invalidate));
  }
  async restore(input: SpaceRestoreRequest) {
    if (input?.confirm !== true || Object.keys(input).length !== 2 || typeof input.id !== "string")
      throw Error("请确认恢复的批次");
    return this.exclusive(async (store, invalidate) => {
      const result = await store.restore(input.id, invalidate);
      const batch = this.images?.batches.find(b => b.quarantineId === input.id);
      if (batch && result.state === "restored") delete batch.quarantineId;
      return result;
    });
  }
  async cancel(id: unknown) {
    if (this.controller && this.images?.state === "running" && id === this.images.id) {
      await this.stop();
      return this.images;
    }
    if (!this.controller || this.scan?.state !== "running" || id !== this.scan.id) throw Error("这次扫描已结束");
    await this.stop();
    return this.status();
  }
  async stop() {
    this.controller?.abort();
    await Promise.allSettled([this.task, this.moving]);
  }
}
