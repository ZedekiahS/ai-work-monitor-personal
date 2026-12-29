import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveMacSystemAlias } from "../core/macos-path.js";
import { spaceMoveLimit, type SpaceImageBatch, type SpaceImageScan, type SpaceProject } from "../core/space-cleanup.js";
import { fingerprint } from "./space-duplicates.js";
import { checkIgnored, eachFile, fileStamp, type MoveGroup } from "./space-quarantine.js";

// Recovery tests copy a soak dataset and add probe photos. Keep this separate
// from ordinary cleanup: only completed recovery runs can ever supply candidates.
const lab = "_test-output/recovery-lab";
const suffix = "/load/server-data";
const imageRoots = ["inbox", "photo-archive"];
const proofs = new WeakMap<SpaceImageBatch, string>();
type Dataset = { folder: string; project: string; runs: string[]; bases: string[] };
type Reference = { root: string; rel: string; stamp?: string; digest?: string };
type Index = Map<string, Reference[]>;
type Match = MoveGroup["files"][number] & { rel: string; digest: string };

async function stat(file: string) {
  try { return await fs.lstat(file, { bigint: true }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}
async function plainDir(dir: string) {
  return (await stat(dir))?.isDirectory() && !path.relative(resolveMacSystemAlias(dir), await fs.realpath(dir));
}
const safe = (name: string) => !/^[.]|[\\:\uFFFD]/.test(name);
async function children(dir: string) {
  if (!await plainDir(dir)) return [];
  return (await fs.readdir(dir, { withFileTypes: true })).filter(d => d.isDirectory() && safe(d.name)).map(d => d.name);
}
async function repo(folder: string) {
  const git = await stat(path.join(folder, ".git"));
  return git?.isFile() || git?.isDirectory();
}
async function runs(folder: string) {
  const names = [];
  for (const name of await children(path.join(folder, lab))) {
    const dir = path.join(folder, lab, name);
    if (await plainDir(dir) && (await stat(path.join(dir, "verification.json")))?.isFile() &&
        await plainDir(path.join(dir, suffix))) names.push(name);
  }
  return names;
}

async function discover(projects: SpaceProject[], scan: SpaceImageScan, signal: AbortSignal) {
  const found: Dataset[] = [], seen = new Set<string>();
  async function add(folder: string, project: string) {
    const key = process.platform === "win32" ? folder.toLowerCase() : folder;
    if (seen.has(key) || !await plainDir(folder) || !await repo(folder)) return;
    seen.add(key);
    const names = await runs(folder);
    if (!names.length) return;
    const bases = (await children(path.join(folder, "_test-output"))).filter(d => /^soak-.+/i.test(d))
      .map(d => "_test-output/" + d + suffix);
    if (!bases.length) { scan.warnings.push(project + " · 没有可用的保留基线"); return; }
    found.push({ folder, project, runs: names, bases });
    scan.total += names.length;
  }
  for (const { folder, name } of projects) {
    signal.throwIfAborted();
    try {
      await add(folder, name);
      // The project index often knows just the parent of a test worktree.
      for (const sub of await children(path.join(folder, "_test-output"))) {
        signal.throwIfAborted();
        const nested = path.join(folder, "_test-output", sub);
        if (await repo(nested)) await add(nested, name + " · " + sub);
      }
    } catch { signal.throwIfAborted(); scan.warnings.push(name + " · 无法读取测试目录"); }
  }
  return found;
}

// Restrict traversal to the two image trees, outside nested repositories.
// Bound the number of directory reads in flight even with thousands of captures.
async function pictures(folder: string, root: string, signal: AbortSignal) {
  const images: string[] = [], pending: string[] = [];
  let skipped = 0, visited = 0;
  if (!await plainDir(path.join(folder, root))) throw Error("测试目录不存在或经过链接");
  for (const name of imageRoots) {
    if (await plainDir(path.join(folder, root, name))) pending.push(name);
  }
  while (pending.length) {
    signal.throwIfAborted();
    if (visited > 200000 || images.length > 200000) throw Error("图片目录过大，已保护");
    const dirs = pending.splice(-12);
    visited += dirs.length;
    await Promise.all(dirs.map(async dir => {
      const full = path.join(folder, root, dir);
      if (path.relative(resolveMacSystemAlias(full), await fs.realpath(full))) throw Error("目录经过链接");
      const entries = await fs.readdir(full, { withFileTypes: true });
      if (entries.some(e => e.name.toLowerCase() === ".git")) { skipped++; return; }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) { skipped++; continue; }
        if (!safe(entry.name)) continue;
        const rel = dir + "/" + entry.name;
        if (entry.isDirectory()) pending.push(rel);
        else if (entry.isFile() && /\.png$/i.test(entry.name)) images.push(rel);
      }
    }));
  }
  return { images, skipped };
}

async function references(folder: string, bases: string[], signal: AbortSignal) {
  const index: Index = new Map();
  for (const root of bases) {
    if (!await plainDir(path.join(folder, root))) continue;
    const { images } = await pictures(folder, root, signal);
    for (const rel of images) {
      const refs = index.get(rel) ?? [];
      refs.push({ root, rel });
      index.set(rel, refs);
      if (index.size > 250000) throw Error("基线图片过多，已保护");
    }
  }
  return index;
}

async function compare(folder: string, project: string, name: string, index: Index, signal: AbortSignal) {
  const root = lab + "/" + name + suffix;
  if (!(await stat(path.join(folder, lab, name, "verification.json")))?.isFile() || !await repo(folder))
    throw Error("验收记录或代码库已变化");
  const list = await pictures(folder, root, signal);
  let extra = 0;
  const byBase = new Map<string, Match[]>();
  await eachFile(list.images, async (rel, _, buffer) => {
    signal.throwIfAborted();
    const refs = index.get(rel);
    if (!refs) { extra++; return; }
    const file = root + "/" + rel;
    const s = await stat(path.join(folder, file));
    if (!s?.isFile() || s.nlink !== 1n || !s.size) return;
    const item = { path: file, bytes: Number(s.size), modified: Number(s.mtimeMs) };
    const { digest, before } = await fingerprint(folder, item, buffer, signal);
    for (const ref of refs) {
      const keep = ref.root + "/" + rel;
      if (!ref.stamp) {
        const saved = await stat(path.join(folder, keep));
        if (!saved?.isFile() || saved.size !== s.size) continue;
        const other = await fingerprint(folder, { path: keep, bytes: item.bytes, modified: Number(saved.mtimeMs) },
          buffer, signal, saved.nlink);
        ref.digest = other.digest;
        ref.stamp = fileStamp(other.before);
      }
      if (ref.digest !== digest) continue;
      const files = byBase.get(ref.root) ?? [];
      files.push({ ...item, rel, keep, digest, stamp: fileStamp(before), keepStamp: ref.stamp });
      byBase.set(ref.root, files);
    }
  });
  const ranked = [...byBase].sort((a, b) => b[1].length - a[1].length);
  if (!ranked.length) return;
  const [keep, candidates] = ranked[0];
  if (ranked[1]?.[1].length === candidates.length) throw Error("无法唯一确定保留基线，已保护");
  const files: Match[] = [];
  for (let i = 0; i < candidates.length; i += 4000) {
    const part = candidates.slice(i, i + 4000);
    const ignored = await checkIgnored(folder, part, signal);
    for (const file of part) if (ignored.has(file.path)) files.push(file);
  }
  if (!files.length) return;
  if (files.length > spaceMoveLimit) throw Error("超过单批隔离上限，已保护");
  files.sort((a, b) => a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);
  const inbox = files.filter(f => f.rel.startsWith("inbox/")).length;
  const batch: SpaceImageBatch = { project, folder, name, path: root, keep, count: files.length,
    bytes: files.reduce((n, f) => n + f.bytes, 0), extra, skipped: list.skipped + list.images.length - extra - files.length,
    inbox, archive: files.length - inbox, samples: files.slice(0, 3).map(f => f.rel) };
  // Bind the preview to exact paths, file identities, modification times and
  // bytes. ctime alone changes when restoring a file under its original name.
  const proof = createHash("sha256");
  for (const f of files) proof.update(JSON.stringify([f.path, f.keep, f.stamp.split(":", 4), f.keepStamp, f.digest]));
  proofs.set(batch, proof.digest("hex"));
  return { batch, files };
}

export async function scanImages(projects: SpaceProject[], scan: SpaceImageScan, signal: AbortSignal) {
  const datasets = await discover(projects, scan, signal);
  for (const { folder, project, runs, bases } of datasets) {
    scan.current = project + " · 保留基线";
    const index = await references(folder, bases, signal);
    for (const name of runs) {
      signal.throwIfAborted();
      scan.current = project + " · " + name;
      try {
        const result = await compare(folder, project, name, index, signal);
        if (result) scan.batches.push(result.batch);
      } catch (e) {
        signal.throwIfAborted();
        scan.warnings.push(project + " · " + name + " · " + (e instanceof Error ? e.message : "核对失败"));
      }
      scan.completed++;
    }
  }
}

export async function imageGroup(batch: SpaceImageBatch): Promise<MoveGroup> {
  const signal = new AbortController().signal;
  const { folder, project, name, keep } = batch;
  const index = await references(folder, [keep], signal);
  const result = await compare(folder, project, name, index, signal);
  if (!result || !proofs.has(batch) || proofs.get(batch) !== proofs.get(result.batch))
    throw Error("图片、保留基线或 Git 状态已变化，请重新核对");
  return { name: project + " · " + name, folder, files: result.files };
}
