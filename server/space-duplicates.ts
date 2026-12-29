import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveMacSystemAlias } from "../core/macos-path.js";
import type { SpaceItem } from "../core/space-cleanup.js";

// Only pair a staged installer with a separately kept release artifact.
// Equal content in two arbitrary directories says nothing about which to keep.
function packageRole(file: string) {
  if (!/\.(?:exe|msi|dmg|appimage)$/i.test(file) || /[\\:\0]/.test(file)
    || file.split("/").some(part => !part || part === "." || part === "..")) return;
  const dir = path.posix.dirname(file);
  if (/^(?:(?:work\/release(?:[-_][^/]+)?\/)?assets|release\/macos(?:\/[^/]+)?)$/i.test(dir)) return "keep";
  if (/^work\/(?:(?:release|windows-release)(?:[-_][^/]+)?\/source\/release(?:\/widget)?|mac-validation\/fetch-[^/]+)$/i.test(dir))
    return "staged";
}

async function regular(file: string, links = 1n) {
  const stat = await fs.lstat(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== links || path.relative(resolveMacSystemAlias(file), await fs.realpath(file)) !== "")
    throw Error("文件路径已变化或经过链接");
  return stat;
}

function unchanged(before: BigIntStats, after: BigIntStats) {
  if (!after.isFile() || after.nlink !== before.nlink || before.dev !== after.dev || before.ino !== after.ino ||
      before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs)
    throw Error("核对时文件已变化");
}

export async function fingerprint(folder: string, item: Pick<SpaceItem, "path" | "bytes" | "modified">,
  buffer: Buffer, signal: AbortSignal, links = 1n) {
  const file = path.resolve(folder, item.path);
  const before = await regular(file, links);
  if (Number(before.size) !== item.bytes || Number(before.mtimeMs) !== Math.trunc(item.modified))
    throw Error("扫描后文件已变化");
  const hash = createHash("sha256");
  const fd = await fs.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    unchanged(before, await fd.stat({ bigint: true }));
    let left = item.bytes;
    while (left > 0) {
      signal.throwIfAborted();
      const { bytesRead } = await fd.read(buffer, 0, Math.min(buffer.length, left));
      if (!bytesRead) throw Error("无法完整读取安装包");
      hash.update(buffer.subarray(0, bytesRead));
      left -= bytesRead;
    }
    unchanged(before, await fd.stat({ bigint: true }));
  } finally {
    await fd.close();
  }
  return { file, before, relative: item.path, digest: hash.digest("hex") };
}

// The caller supplies only Git-ignored files from a single project.
export async function verifyPackageCopies(folder: string, items: SpaceItem[], signal: AbortSignal) {
  signal.throwIfAborted();
  const groups = new Map<string, { keep: SpaceItem[]; staged: SpaceItem[] }>();
  for (const item of items) {
    if (item.kind !== "package" || !Number.isSafeInteger(item.bytes) || item.bytes <= 0) continue;
    const role = packageRole(item.path);
    if (!role) continue;
    const name = path.posix.basename(item.path).toLowerCase().replaceAll(" ", ".");
    const key = item.bytes + ":" + name;
    const group = groups.get(key) ?? { keep: [], staged: [] };
    group[role].push(item);
    groups.set(key, group);
  }

  const copies = new Map<string, string>();
  let remainingFiles = 64, remainingBytes = 4 * 1024 ** 3, incomplete = false;
  let buffer: Buffer | undefined;
  for (const { keep, staged } of groups.values()) {
    if (!keep.length || !staged.length) continue;
    const saved = new Map<string, Awaited<ReturnType<typeof fingerprint>>>();
    for (const item of [...keep, ...staged]) {
      signal.throwIfAborted();
      if (!remainingFiles || item.bytes > remainingBytes) { incomplete = true; continue; }
      remainingFiles--;
      remainingBytes -= item.bytes;
      try {
        const current = await fingerprint(folder, item, buffer ??= Buffer.alloc(1024 * 1024), signal);
        if (packageRole(item.path) === "keep") {
          saved.set(current.digest, current);
          continue;
        }
        const original = saved.get(current.digest);
        if (!original) continue;
        // Recheck both paths after hashing. A release may have been replaced
        // while we were reading its staged copy.
        unchanged(original.before, await regular(original.file));
        unchanged(current.before, await regular(current.file));
        copies.set(current.relative, original.relative);
      } catch {
        signal.throwIfAborted();
        incomplete = true;
      }
    }
  }
  signal.throwIfAborted();
  return { copies, incomplete };
}
