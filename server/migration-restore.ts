import fs from "node:fs";
import path from "node:path";
import { resolveMacSystemAlias } from "../core/macos-path.js";
import { createHash, randomUUID } from "node:crypto";
import { migrationId, migrationLimits, type MigrationEntry } from "../core/environment-migration.js";
import type { MigrationInventory } from "./migration-inventory.js";

export class MigrationConflict extends Error {
  constructor(message = "目标已变更，请重新预览后恢复。") { super(message); }
}

type FileChange = {
  path: string; state: "new" | "changed" | "same"; before?: string; after?: string; summary?: string;
};
export type MigrationPreviewItem = Omit<MigrationEntry, "files"> & {
  id: string; destination?: string; status: "new" | "changed" | "same" | "blocked"; files: FileChange[]; reason?: string;
};
type FilePlan = { destination: string; signature: string | null; changed: boolean; mode: number };
type ItemPlan = { entry: MigrationEntry; files: FilePlan[]; status: MigrationPreviewItem["status"] };
type Result = { restored: number; unchanged: number };
type Plan = { expires: number; folder: unknown; items: Map<string, ItemPlan>; done?: { key: string; result: Result } };
type Stage = { file: FilePlan; dir: string; digest: string; moved: boolean; published: boolean };

const utf8 = new TextDecoder("utf-8", { fatal: true });
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const exists = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });
const targetKey = (file: string) => path.normalize(file).normalize("NFC").toLowerCase();
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
function text(bytes: Buffer) {
  if (!bytes.includes(0)) try { return utf8.decode(bytes); } catch { /* binary */ }
  return undefined;
}

function entries(bundle: unknown) {
  const b = bundle as { format?: unknown; version?: unknown; items?: unknown } | null;
  if (b?.format !== "ai-work-environment" || b.version !== 1 || !Array.isArray(b.items) || b.items.length > migrationLimits.items)
    throw Error("不是受支持的 AI 工作环境备份包，或项目数量超限。");
  const keys = new Set<string>();
  let total = 0, count = 0;
  return b.items.map((raw: unknown): MigrationEntry => {
    const e = raw as Partial<MigrationEntry> | null;
    if (!e || (e.kind !== "instruction" && e.kind !== "skill") || (e.scope !== "project" && e.scope !== "user") ||
        typeof e.root !== "string" || typeof e.name !== "string" || !Array.isArray(e.files) || !e.files.length)
      throw Error("备份项格式无效。");
    const entry: MigrationEntry = { kind: e.kind, scope: e.scope, root: e.root, name: e.name, files: [] };
    const key = targetKey(migrationId(entry));
    if (keys.has(key)) throw Error("备份包含重名或重复的项目。");
    keys.add(key);
    for (const f of e.files) {
      if (++count > migrationLimits.files || !f || typeof f.path !== "string" || typeof f.data !== "string" ||
          f.data.length > Math.ceil((migrationLimits.bytes - total) / 3) * 4)
        throw Error("备份文件格式无效或超过数量、大小限制。");
      const bytes = Buffer.from(f.data, "base64");
      total += bytes.length;
      if (total > migrationLimits.bytes || bytes.toString("base64") !== f.data) throw Error("备份文件内容编码或大小无效。");
      if (e.kind === "instruction" && (bytes.length > 1024 * 1024 || text(bytes) === undefined)) throw Error("指令文件必须是 1 MiB 以内的 UTF-8 文本。");
      if (e.kind === "skill" && f.path === "SKILL.md" && !text(bytes)?.trim()) throw Error("SKILL.md 必须是非空 UTF-8 文本。");
      entry.files.push({ path: f.path, data: f.data });
    }
    return entry;
  });
}

// Reject redirected directories even when the leaf does not exist yet.
function directories(dir: string, create?: string[]) {
  dir = resolveMacSystemAlias(dir);
  const parent = path.dirname(dir);
  if (parent !== dir) directories(parent, create);
  const info = exists(dir);
  if (info && (!info.isDirectory() || info.isSymbolicLink())) throw Error("目标路径经过链接或非目录项。");
  if (!info && create) { fs.mkdirSync(dir, { mode: 0o700 }); create.push(dir); }
}

function snapshot(file: string) {
  directories(path.dirname(file));
  const expected = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!expected) return null;
  if (!expected.isFile() || expected.nlink !== 1n) throw Error("目标包含链接或特殊文件。");
  if (expected.size > BigInt(migrationLimits.bytes)) throw Error("已有目标文件超过 16 MiB，无法核对。");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    if (info.ino !== expected.ino || info.dev !== expected.dev || !info.isFile() || info.nlink !== 1n ||
        info.size !== expected.size) throw new MigrationConflict();
    const buf = Buffer.alloc(Number(info.size) + 1);
    let offset = 0;
    while (offset < buf.length) {
      const n = fs.readSync(fd, buf, offset, buf.length - offset, null);
      if (!n) break;
      offset += n;
    }
    directories(path.dirname(file));
    const last = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!last || offset !== Number(info.size) || last.ino !== info.ino || last.dev !== info.dev ||
        last.ctimeNs !== info.ctimeNs || last.nlink !== 1n) throw new MigrationConflict();
    const bytes = buf.subarray(0, offset), digest = sha(bytes), mode = Number(info.mode & 0o777n);
    return { bytes, digest, mode, signature: [info.dev, info.ino, info.mtimeNs, mode, digest].join(":") };
  } finally { fs.closeSync(fd); }
}

function describe(relative: string, before: ReturnType<typeof snapshot>, after: Buffer): FileChange {
  const digest = sha(after);
  if (before?.digest === digest) return { path: relative, state: "same" };
  const size = (bytes: Buffer, hash: string) => `${bytes.length} B · SHA-256 ${hash.slice(0, 12)}`;
  const change: FileChange = {
    path: relative, state: before ? "changed" : "new",
    summary: (before ? size(before.bytes, before.digest) + " → " : "") + size(after, digest),
  };
  const a = before && text(before.bytes), b = text(after);
  if (a === undefined || b === undefined) { change.summary += " · 二进制文件"; return change; }
  let first = 0;
  if (a) while (first < a.length && first < b.length && a[first] === b[first]) first++;
  const excerpt = (s: string) => {
    const start = Math.max(0, Math.min(first - 200, s.length - 2048));
    return (start ? "…\n" : "") + s.slice(start, start + 2048) + (start + 2048 < s.length ? "\n…" : "");
  };
  if (a !== null) change.before = excerpt(a);
  change.after = excerpt(b);
  if ((a?.length ?? 0) > 2048 || b.length > 2048) change.summary += " · 文本节选";
  return change;
}

function requireCurrent(file: FilePlan, at = file.destination) {
  if ((snapshot(at)?.signature ?? null) !== file.signature) throw new MigrationConflict();
}

// The link publishes a completed file without overwriting any newly arrived
// file. FAT/exFAT need the exclusive copy path instead.
function publish(from: string, to: string) {
  try { fs.linkSync(from, to); }
  catch (e) {
    if (!["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
}

function commit(files: { file: FilePlan; data: string }[]) {
  const stages: Stage[] = [], created: string[] = [], retained = new Set<string>();
  let complete = false;
  try {
    for (const { file, data } of files) {
      const parent = path.dirname(file.destination);
      directories(parent, created);
      const dir = fs.mkdtempSync(path.join(parent, ".aiwm-restore-"));
      const bytes = Buffer.from(data, "base64");
      stages.push({ file, dir, digest: sha(bytes), moved: false, published: false });
      const next = path.join(dir, "next");
      fs.writeFileSync(next, bytes, { flag: "wx", mode: file.mode, flush: true });
      if (process.platform !== "win32") fs.chmodSync(next, file.mode);
    }
    for (const s of stages) {
      directories(s.dir);
      const dest = s.file.destination, old = path.join(s.dir, "previous"), next = path.join(s.dir, "next");
      requireCurrent(s.file);
      if (s.file.signature !== null) {
        fs.renameSync(dest, old);
        s.moved = true;
        requireCurrent(s.file, old);
      }
      publish(next, dest);
      s.published = true;
      fs.unlinkSync(next);
    }
    complete = true;
  } catch (e) {
    // If an external editor writes after our publish, keep its version and
    // the previous file instead of clobbering either during rollback.
    for (const s of stages.slice().reverse()) {
      if (!s.moved && !s.published) continue;
      try {
        directories(s.dir);
        if (s.published) {
          if (snapshot(s.file.destination)?.digest !== s.digest) throw new MigrationConflict();
          fs.unlinkSync(s.file.destination);
        }
        if (s.moved) publish(path.join(s.dir, "previous"), s.file.destination);
      } catch { retained.add(s.dir); }
    }
    if (retained.size) throw Error(`恢复中断，部分目标需要手动核对。现场保存在 ${[...retained].join("、")}。原因：${message(e)}`);
    throw e;
  } finally {
    for (const s of stages) {
      if (retained.has(s.dir)) continue;
      directories(s.dir);
      for (const name of ["next", "previous"]) fs.rmSync(path.join(s.dir, name), { force: true });
      fs.rmdirSync(s.dir);
    }
    if (!complete) for (const dir of created.reverse()) {
      try { directories(dir); fs.rmdirSync(dir); }
      catch (e) { if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e; }
    }
  }
}

export class MigrationRestore {
  private plans = new Map<string, Plan>();
  constructor(private readonly inventory: Pick<MigrationInventory, "targets">) {}

  preview(folder: unknown, bundle: unknown) {
    const plan: Plan = { expires: Date.now() + 600000, folder, items: new Map() };
    const items: MigrationPreviewItem[] = [];
    const destinations = new Set<string>();
    for (const entry of entries(bundle)) {
      const { kind, scope, root, name } = entry, id = migrationId(entry);
      const item: MigrationPreviewItem = { id, kind, scope, root, name, status: "blocked", files: [] };
      const files: FilePlan[] = [];
      try {
        const target = this.inventory.targets(folder, entry);
        item.destination = kind === "instruction" ? target.files[0].destination : target.base;
        const incoming = new Map(entry.files.map(f => [f.path, f.data]));
        for (const file of target.files) {
          const before = snapshot(file.destination);
          const after = Buffer.from(incoming.get(file.relative)!, "base64");
          const change = describe(file.relative, before, after);
          if (change.state === "changed" && before && !(before.mode & 0o222)) throw Error("已有目标文件为只读。");
          item.files.push(change);
          files.push({ destination: file.destination, signature: before?.signature ?? null, changed: change.state !== "same", mode: before?.mode ?? 0o600 });
        }
        item.status = item.files.some(f => f.state === "changed") ? "changed" : item.files.some(f => f.state === "new") ? "new" : "same";
      } catch (e) { item.reason = message(e); item.files = []; files.length = 0; }
      for (const file of files) {
        const key = targetKey(file.destination);
        if (destinations.has(key)) throw Error("备份中多个文件映射到同一目标。");
        destinations.add(key);
      }
      items.push(item);
      plan.items.set(id, { entry, files, status: item.status });
    }
    for (const file of destinations) {
      let dir = path.dirname(file);
      while (dir !== path.dirname(dir)) {
        if (destinations.has(dir)) throw Error("同一目标同时用作文件和目录。");
        dir = path.dirname(dir);
      }
    }
    for (const [key, p] of this.plans) if (p.expires <= Date.now()) this.plans.delete(key);
    if (this.plans.size >= 4) this.plans.delete(this.plans.keys().next().value!);
    const token = randomUUID();
    this.plans.set(token, plan);
    return { token, items, warnings: [] as string[] };
  }

  apply(token: unknown, ids: unknown, overwrite: unknown): Result {
    const plan = typeof token === "string" ? this.plans.get(token) : undefined;
    if (!plan || plan.expires <= Date.now()) throw new MigrationConflict("恢复预览已失效，请重新预览。");
    if (!Array.isArray(ids) || !ids.length || ids.length > migrationLimits.items ||
        !ids.every(id => typeof id === "string" && plan.items.has(id)) || new Set(ids).size !== ids.length)
      throw Error("请选择当前预览中的恢复项。");
    const key = JSON.stringify([...ids].sort());
    if (plan.done) {
      if (key !== plan.done.key) throw new MigrationConflict("本次恢复已完成，请重新预览其他选项。");
      return plan.done.result;
    }
    const writes: { file: FilePlan; data: string }[] = [];
    let unchanged = 0;
    for (const id of ids) {
      const item = plan.items.get(id)!;
      if (item.status === "blocked") throw Error("选择的项目包含无法恢复的文件。");
      if (item.status === "changed" && overwrite !== true) throw Error("请确认覆盖所选项目中已有的不同文件。");
      // Resolve the mapping again in case the user remapped a directory or
      // replaced the project root with a link after preview.
      let current;
      try { current = this.inventory.targets(plan.folder, item.entry); }
      catch (e) { throw new MigrationConflict("无法核对目标，请重新预览。" + message(e)); }
      if (current.files.length !== item.files.length) throw new MigrationConflict();
      const data = new Map(item.entry.files.map(f => [f.path, f.data]));
      current.files.forEach((f, index) => {
        const file = item.files[index];
        if (file?.destination !== f.destination) throw new MigrationConflict();
        requireCurrent(file);
        if (file.changed) writes.push({ file, data: data.get(f.relative)! });
      });
      if (item.status === "same") unchanged++;
    }
    commit(writes);
    const result = { restored: ids.length - unchanged, unchanged };
    plan.done = { key, result };
    return result;
  }
}
