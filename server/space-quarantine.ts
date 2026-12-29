import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveMacSystemAlias } from "../core/macos-path.js";
import { spaceMoveLimit, type SpaceBatch, type SpaceHistoryEntry, type SpacePurgePreview, type SpacePurgeRequest } from "../core/space-cleanup.js";
import { fingerprint } from "./space-duplicates.js";

// Only ignored files may be selected. In particular, a tracked log in a build
// folder and an uncommitted screenshot must not become clean-up suggestions.
export function checkIgnored(folder: string, items: { path: string }[], signal: AbortSignal) {
  return new Promise<Set<string>>((resolve, reject) => {
    const child = execFile("git", ["--no-optional-locks", "-c", "core.fsmonitor=false",
      "check-ignore", "--stdin", "-z"], { cwd: folder, windowsHide: true, timeout: 15000,
      encoding: "utf8", maxBuffer: 16 * 1024 * 1024, signal },
      (error, output) => {
        if (error && error.code !== 1) return reject(error);
        resolve(new Set(output.split("\0").filter(Boolean)));
      });
    child.stdin!.on("error", reject);
    child.stdin!.end(items.map(i => i.path + "\0").join(""));
  });
}

type Candidate = { path: string; stamp: string; bytes: number; modified: number; keep?: string; keepStamp?: string };
export type MoveGroup = { folder: string; name: string; files: Candidate[] };
type Project = { folder: string; name: string; location: string };
type Entry = Candidate & { project: number; digest: string };
type Manifest = { version?: 2; id: string; created: number; projects: Project[]; entries: Entry[] };
type Progress = { batch: SpaceBatch; pending: number[]; purging?: true };
const validId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const checksum = (data: string) => createHash("sha256").update(data).digest("hex");
export function fileStamp(s: BigIntStats) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
}
// A move changes ctime. File ID, size, mtime and contents must still match.
function matches(s: BigIntStats, entry: Entry) {
  return s.isFile() && fileStamp(s).split(":", 4).join(":") === entry.stamp.split(":", 4).join(":");
}
function original(folder: string, relative: string) {
  if (!path.isAbsolute(folder) || path.resolve(folder) !== folder || /[\\:\0]/.test(relative) ||
      relative.split("/").some(part => !part || part === "." || part === ".."))
    throw Error("文件路径无效");
  return path.join(folder, relative);
}
async function directory(dir: string) {
  const stat = await fs.lstat(dir, { bigint: true });
  if (!stat.isDirectory() || path.relative(resolveMacSystemAlias(dir), await fs.realpath(dir)))
    throw Error("目录已变化或经过链接");
  return stat;
}
async function statIfPresent(file: string) {
  try { return await fs.lstat(file, { bigint: true }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}

// Keep only a few open handles, and drain all outstanding work before returning
// a failure so the next operation cannot overlap pending filesystem changes.
export async function eachFile<T>(items: T[], fn: (item: T, index: number, buffer: Buffer) => Promise<void>) {
  let next = 0, failed = false;
  const work = async () => {
    const buffer = Buffer.alloc(256 * 1024);
    while (!failed && next < items.length) {
      const i = next++;
      try { await fn(items[i], i, buffer); }
      catch (error) { failed = true; throw error; }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(items.length, 8) }, work));
  const error = results.find(r => r.status === "rejected");
  if (error) throw error.reason;
}

// link() creates a name exclusively, unlike rename() which can replace a file.
// Retire the other name only after proving both resolve to the same file. If
// interrupted between these steps, restore can finish the two-name state.
async function relocate(from: string, to: string, entry: Entry, linked: boolean) {
  if (!linked) await fs.link(from, to);
  const [a, b] = await Promise.all([fs.lstat(from, { bigint: true }), fs.lstat(to, { bigint: true })]);
  if (!matches(a, entry) || !matches(b, entry) || a.nlink !== 2n || b.nlink !== 2n)
    throw Error("文件标识或链接数变化，保留两处文件名");
  await fs.unlink(from);
}

function initial(manifest: Manifest): Progress {
  const { id, created, projects, entries } = manifest;
  const batch: SpaceBatch = {
    id, created, projects: projects.map(p => p.name), locations: projects.map(p => p.location),
    count: entries.length, bytes: entries.reduce((n, e) => n + e.bytes, 0),
    moved: entries.length, restored: 0, conflicts: 0, errors: [], state: "partial",
    samples: entries.slice(0, 3).map(e => original(projects[e.project].folder, e.path)),
  };
  return { batch, pending: entries.map((_, i) => i) };
}

function message(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "EEXIST") return "原路径已占用，未覆盖";
  if (code === "ENOENT") return "目录或文件不存在，请核对路径";
  return code || (error instanceof Error ? error.message : "文件操作失败");
}

export class SpaceQuarantine {
  private root: string;
  private approval?: { id: string; token: string; expires: number; challenge: string; signature: string };
  constructor(dataDir: string) { this.root = path.resolve(dataDir, "space-quarantine"); }

  // When Monitor data is on a different volume, use a private directory
  // alongside the project. Do not fall back to copying across filesystems.
  private location(folder: string, id: string, i: number, local: boolean) {
    const root = local ? this.root : path.join(path.dirname(folder), ".aiwm-quarantine");
    return path.join(root, id, "objects-" + i);
  }

  async move(groups: MoveGroup[], invalidate: () => void) {
    const id = randomUUID(), dir = path.join(this.root, id);
    const manifest: Manifest = { version: 2, id, created: Date.now(), projects: [], entries: [] };
    const signal = new AbortController().signal;
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    const disk = (await directory(this.root)).dev;
    const seen = new Set<string>();
    for (const [i, group] of groups.entries()) {
      const { folder, name, files } = group;
      const dev = (await directory(folder)).dev;
      const location = this.location(folder, id, i, dev === disk);
      manifest.projects.push({ folder, name, location });
      const entries: Entry[] = [];
      await eachFile(files, async (file, j, buffer) => {
        const source = original(folder, file.path);
        if (seen.has(source)) throw Error("文件重复");
        seen.add(source);
        const { digest, before } = await fingerprint(folder, file, buffer, signal);
        if (fileStamp(before) !== file.stamp || before.dev !== dev)
          throw Error("文件已变化或跨卷，请重新扫描");
        let keepStamp: string | undefined;
        if (file.keep) {
          const keep = original(folder, file.keep);
          const saved = await fs.lstat(keep, { bigint: true });
          // Only independently verified, read-only image baselines may have multiple names.
          const other = await fingerprint(folder, { path: file.keep, bytes: file.bytes, modified: Number(saved.mtimeMs) },
            buffer, signal, file.keepStamp ? saved.nlink : 1n);
          if (other.digest !== digest || (file.keepStamp && fileStamp(other.before) !== file.keepStamp))
            throw Error("保留件内容已变化，请重新扫描");
          keepStamp = fileStamp(other.before);
        }
        entries[j] = { project: i, path: file.path, stamp: file.stamp, bytes: file.bytes, modified: file.modified,
          digest, keep: file.keep, keepStamp };
      });
      manifest.entries.push(...entries);
    }
    if (!manifest.entries.length || manifest.entries.length > spaceMoveLimit) throw Error("隔离数量无效");
    for (const { folder, files } of groups) {
      for (let start = 0; start < files.length; start += 4000) {
        const part = files.slice(start, start + 4000);
        const ignored = await checkIgnored(folder, part, signal);
        if (part.some(f => !ignored.has(f.path))) throw Error("Git 忽略状态已变化，请重新扫描");
      }
    }

    await fs.mkdir(dir, { mode: 0o700 });
    const created = new Set([dir]);
    for (const project of manifest.projects) {
      const batchDir = path.dirname(project.location);
      if (!created.has(batchDir)) {
        const root = path.dirname(batchDir);
        await fs.mkdir(root, { recursive: true, mode: 0o700 });
        await directory(root);
        await fs.mkdir(batchDir, { mode: 0o700 });
        created.add(batchDir);
      }
      await fs.mkdir(project.location, { mode: 0o700 });
      await directory(project.location);
    }
    // The complete recovery plan is durable before the first path changes.
    const data = JSON.stringify(manifest);
    await fs.writeFile(path.join(dir, "manifest"), checksum(data) + "\n" + data,
      { flag: "wx", mode: 0o600, flush: true });
    invalidate();
    const progress = initial(manifest);
    try {
      await eachFile(manifest.entries, async (entry, i) => {
        const project = manifest.projects[entry.project];
        const from = original(project.folder, entry.path);
        await Promise.all([directory(path.dirname(from)), directory(project.location)]);
        const stat = await fs.lstat(from, { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || fileStamp(stat) !== entry.stamp)
          throw Error("移动前文件已变化");
        await relocate(from, path.join(project.location, String(i)), entry, false);
      });
    } catch (error) {
      const result = await this.recover(manifest, progress);
      result.batch.errors.unshift("隔离中断，已尝试回退 · " + message(error));
      return this.record(result);
    }
    progress.batch.state = "quarantined";
    return this.record(progress);
  }

  private async load(id: string) {
    if (!validId.test(id)) throw Error("隔离批次无效");
    const dir = path.join(this.root, id);
    await directory(dir);
    const file = path.join(dir, "manifest");
    const stat = await statIfPresent(file);
    if (!stat) return;
    if (!stat.isFile() || stat.nlink !== 1n) throw Error("隔离清单路径异常");
    const text = await fs.readFile(file, "utf8"), data = text.slice(65);
    if (checksum(data) !== text.slice(0, 64)) throw Error("隔离清单校验失败");
    const manifest: Manifest = JSON.parse(data);
    if (manifest.id !== id || !manifest.entries.length || manifest.entries.length > spaceMoveLimit ||
        manifest.projects.some((p, i) => ![true, false].some(local => this.location(p.folder, id, i, local) === p.location)))
      throw Error("隔离清单不匹配");
    return manifest;
  }

  // Append checkpoints. A truncated final line leaves the preceding checkpoint
  // usable. A manifest on its own describes an interrupted move.
  private async progress(manifest: Manifest): Promise<Progress> {
    const file = path.join(this.root, manifest.id, "progress");
    const stat = await statIfPresent(file);
    if (stat) {
      if (!stat.isFile() || stat.nlink !== 1n) throw Error("隔离记录路径异常");
      const lines = (await fs.readFile(file, "utf8")).split("\n");
      for (const line of lines.reverse()) {
        if (line.length <= 65 || checksum(line.slice(65)) !== line.slice(0, 64)) continue;
        const progress: Progress = JSON.parse(line.slice(65));
        if (progress.batch.id !== manifest.id || new Set(progress.pending).size !== progress.pending.length ||
            progress.pending.some(i => !Number.isSafeInteger(i) || !manifest.entries[i]))
          throw Error("隔离记录与清单不匹配");
        if (progress.purging) return this.interrupted(manifest, progress);
        if (manifest.version !== 2 && progress.pending.length) {
          progress.batch.canPurge = false;
          progress.batch.errors.push("旧清单缺少保留件信息。永久删除前请先恢复，再重新隔离。");
        }
        return progress;
      }
    }
    const progress = initial(manifest);
    progress.batch.errors.push("上次操作未完成，请恢复以核对原位置和隔离区。");
    return progress;
  }
  private async record(progress: Progress) {
    const file = path.join(this.root, progress.batch.id, "progress");
    const stat = await statIfPresent(file);
    if (stat && (!stat.isFile() || stat.nlink !== 1n)) throw Error("隔离记录路径异常");
    const data = JSON.stringify(progress);
    await fs.appendFile(file, "\n" + checksum(data) + "\t" + data + "\n", { mode: 0o600, flush: true });
    return progress.batch;
  }
  async history() {
    if (!await statIfPresent(this.root)) return [];
    await directory(this.root);
    const batches: SpaceBatch[] = [];
    const unavailable: SpaceHistoryEntry[] = [];
    for (const id of await fs.readdir(this.root)) {
      if (!validId.test(id)) continue;
      try {
        const manifest = await this.load(id);
        if (manifest) batches.push((await this.progress(manifest)).batch);
      } catch (error) {
        // A damaged manifest or offline disk must not hide unrelated recovery plans.
        unavailable.push({ id, state: "unavailable", error: message(error) });
      }
    }
    return [...batches.sort((a, b) => b.created - a.created), ...unavailable];
  }

  private async purgePlan(id: string) {
    const manifest = await this.load(id);
    if (!manifest || manifest.version !== 2) throw Error("找不到可删除的隔离清单，请恢复后重新隔离");
    const { batch, pending } = await this.progress(manifest);
    if (!pending.length || batch.restored || batch.conflicts || batch.canPurge === false ||
        (batch.state !== "quarantined" && !(batch.state === "partial" && batch.canPurge)) ||
        batch.count !== manifest.entries.length || pending.length !== batch.moved ||
        pending.length + (batch.deleted ?? 0) !== batch.count)
      throw Error("此批次已删除、已恢复或隔离未完成，不能永久删除");
    return { manifest, batch, pending, signature: checksum(JSON.stringify([manifest, pending])) };
  }

  async preparePurge(input: { id: string }): Promise<SpacePurgePreview> {
    this.approval = undefined;
    if (typeof input?.id !== "string" || Object.keys(input).length !== 1) throw Error("隔离批次无效");
    const { manifest, pending, signature } = await this.purgePlan(input.id);
    const count = pending.length, challenge = "永久删除 " + count + " 项";
    const confirmation = { id: input.id, token: randomUUID(), expires: Date.now() + 120000, challenge };
    const samples = pending.slice(0, 3).map(i => {
      const e = manifest.entries[i];
      return original(manifest.projects[e.project].folder, e.path);
    });
    this.approval = { ...confirmation, signature };
    return { ...confirmation, count, samples, bytes: pending.reduce((sum, i) => sum + manifest.entries[i].bytes, 0) };
  }

  async purge(input: SpacePurgeRequest, invalidate: () => void) {
    const approval = this.approval;
    this.approval = undefined;
    if (!approval || input?.confirm !== true || Object.keys(input).length !== 4 || input.id !== approval.id ||
        input.token !== approval.token || input.phrase !== approval.challenge || Date.now() >= approval.expires)
      throw Error("删除确认无效或已过期，请重新确认批次");
    const { manifest, batch, pending, signature } = await this.purgePlan(input.id);
    if (signature !== approval.signature) throw Error("批次已变化，请重新确认");
    const signal = new AbortController().signal;
    const stamps = new Map<number, string>();
    // Verify every object and any retained copy before removing the first name.
    // Only the server's numbered quarantine entries are deletion targets.
    await eachFile(pending, async (i, _, buffer) => {
      const e = manifest.entries[i], p = manifest.projects[e.project];
      const item = { path: String(i), bytes: e.bytes, modified: e.modified };
      const saved = await fingerprint(p.location, item, buffer, signal);
      if (!matches(saved.before, e) || saved.digest !== e.digest) throw Error("隔离件已变化，整批未删除");
      if (e.keep) {
        const file = original(p.folder, e.keep);
        const stat = await statIfPresent(file);
        if (!stat || !stat.isFile() || fileStamp(stat) !== e.keepStamp) throw Error("保留件缺失或已变化，整批未删除");
        const keep = await fingerprint(p.folder, { path: e.keep, bytes: e.bytes, modified: Number(stat.mtimeMs) },
          buffer, signal, stat.nlink);
        if (keep.digest !== e.digest || fileStamp(keep.before) !== e.keepStamp)
          throw Error("保留件校验失败，整批未删除");
      }
      stamps.set(i, fileStamp(saved.before));
    });

    // Persist intent before unlinking. A restart only reconciles the result.
    // It never resumes deletion without a new preview and confirmation.
    await this.record({ batch, pending, purging: true });
    invalidate();
    const left = new Set(pending);
    batch.errors = [];
    try {
      await eachFile(pending, async i => {
        const e = manifest.entries[i], p = manifest.projects[e.project];
        const file = path.join(p.location, String(i));
        if (e.keep) {
          const keep = original(p.folder, e.keep);
          await directory(path.dirname(keep));
          if (fileStamp(await fs.lstat(keep, { bigint: true })) !== e.keepStamp)
            throw Error("保留件已变化");
        }
        await directory(p.location);
        const stat = await fs.lstat(file, { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || fileStamp(stat) !== stamps.get(i))
          throw Error("隔离件已变化");
        await fs.unlink(file);
        left.delete(i);
      });
    } catch (error) {
      batch.errors.push("删除中断，剩余项已停止处理 · " + message(error));
    }
    return this.record(this.purgeResult(manifest, batch, [...left]));
  }

  private purgeResult(manifest: Manifest, batch: SpaceBatch, pending: number[]): Progress {
    batch.deleted = batch.count - pending.length;
    batch.deletedBytes = batch.bytes - pending.reduce((sum, i) => sum + manifest.entries[i].bytes, 0);
    batch.moved = pending.length;
    batch.canPurge = pending.length > 0;
    batch.state = pending.length ? "partial" : "deleted";
    return { batch, pending };
  }

  private async interrupted(manifest: Manifest, { batch, pending }: Progress) {
    const left = new Set(pending);
    await eachFile(pending, async i => {
      const p = manifest.projects[manifest.entries[i].project];
      await directory(p.location);
      if (!await statIfPresent(path.join(p.location, String(i)))) left.delete(i);
    });
    batch.errors = ["上次删除被中断，已核对隔离区剩余项，未继续删除。"];
    return this.purgeResult(manifest, batch, [...left]);
  }

  async restore(id: string, invalidate: () => void) {
    const manifest = await this.load(id);
    if (!manifest) throw Error("未找到该批次的隔离清单");
    const progress = await this.progress(manifest);
    if (progress.batch.state === "deleted") throw Error("此批次已永久删除，无法恢复");
    this.approval = undefined;
    if (!progress.pending.length) return progress.batch;
    invalidate();
    return this.record(await this.recover(manifest, progress));
  }
  private async recover(manifest: Manifest, progress: Progress) {
    const { batch } = progress;
    const signal = new AbortController().signal;
    const pending: number[] = [];
    batch.errors = [];
    batch.conflicts = 0;
    await eachFile(progress.pending, async (i, _, buffer) => {
      const entry = manifest.entries[i], project = manifest.projects[entry.project];
      try {
        const to = original(project.folder, entry.path);
        const from = path.join(project.location, String(i));
        await Promise.all([directory(path.dirname(to)), directory(project.location)]);
        const [saved, current] = await Promise.all([statIfPresent(from), statIfPresent(to)]);
        if (current && !matches(current, entry)) {
          batch.conflicts++;
          throw Error("原路径已占用，未覆盖");
        }
        if (saved && !matches(saved, entry)) throw Error("隔离文件已变化");
        if (!saved && !current) throw Error("原路径和隔离区都未找到该文件");
        const source = saved ? from : to;
        const linked = !!saved && !!current;
        const { digest, before } = await fingerprint(path.dirname(source),
          { ...entry, path: path.basename(source) }, buffer, signal, linked ? 2n : 1n);
        if (digest !== entry.digest || !matches(before, entry)) throw Error("文件内容校验失败");
        if (saved) await relocate(from, to, entry, linked);
      } catch (error) {
        pending.push(i);
        if (batch.errors.length < 10) batch.errors.push(entry.path + " · " + message(error));
      }
    });
    batch.moved = pending.length;
    batch.restored = batch.count - pending.length - (batch.deleted ?? 0);
    batch.state = pending.length || batch.deleted ? "partial" : "restored";
    batch.canPurge = false;
    return { batch, pending };
  }
}
