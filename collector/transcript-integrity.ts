import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { hash } from "../core/model.js";
import { claudeTranscript } from "./platforms.js";

export function transcriptSignature(fd: number, size: number) {
  const head = Buffer.alloc(Math.min(128, size));
  const read = fs.readSync(fd, head, 0, head.length, 0);
  return hash(head.subarray(0, read).toString("hex"));
}

// Chain complete JSONL lines so the collector can resume from a saved digest.
// The same bytes yield the same digest regardless of read or scan boundaries.
export function extendTranscriptDigest(previous: string, bytes: Buffer) {
  let digest = previous;
  let start = 0;
  while (start < bytes.length) {
    const end = bytes.indexOf(10, start);
    if (end < 0) throw Error("转录记录不完整");
    digest = createHash("sha256").update(digest).update(bytes.subarray(start, end + 1)).digest("hex");
    start = end + 1;
  }
  return digest;
}

export interface TranscriptCursor {
  path: string;
  offset: number;
  signature: string;
  digest: string | null;
}

export function indexedClaudeTranscript(db: DatabaseSync, source: { id: string; path: string },
  sessionId: string, scope?: { projectId: string; deviceId: string; sameProject: (folder: string) => boolean }) {
  const rows = db.prepare(`
    SELECT path,offset,signature,json_extract(context,'$.transcriptDigest') digest,
      json_extract(context,'$.projectId') projectId,json_extract(context,'$.projectPath') folder,
      json_extract(context,'$.deviceId') deviceId
    FROM cursors WHERE json_extract(context,'$.sessionId')=? AND json_extract(context,'$.sourceId')=?
      AND json_extract(context,'$.platform')='claude-code' ORDER BY offset DESC,path
  `).all(sessionId, source.id) as unknown as (TranscriptCursor & { projectId: string; folder: string; deviceId: string })[];
  for (const cursor of rows) {
    if (scope && (scope.deviceId !== cursor.deviceId || scope.projectId !== cursor.projectId || !scope.sameProject(cursor.folder))) continue;
    const relative = path.relative(path.resolve(source.path, "projects"), path.resolve(cursor.path));
    if (relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) continue;
    const parsed = claudeTranscript(relative);
    if (!parsed || sessionId !== "claude-code:" + parsed.session + (parsed.agent ? ":agent:" + parsed.agent : "")) continue;
    const text = readIndexedTranscript(cursor);
    if (text !== null) return text;
  }
  return null;
}

export function readIndexedTranscript(cursor: TranscriptCursor): string | null {
  if (!cursor.digest || cursor.offset <= 0) return null;
  let fd: number | undefined;
  try {
    fd = fs.openSync(cursor.path, "r");
    const size = fs.fstatSync(fd).size;
    if (size < cursor.offset || transcriptSignature(fd, size) !== cursor.signature) return null;
    const bytes = Buffer.alloc(cursor.offset);
    let read = 0;
    while (read < bytes.length) {
      const n = fs.readSync(fd, bytes, read, bytes.length - read, read);
      if (!n) return null;
      read += n;
    }
    if (bytes.at(-1) !== 10 || extendTranscriptDigest("", bytes) !== cursor.digest) return null;
    return bytes.toString("utf8");
  } catch (error) {
    // The caller still has indexed lifecycle events if the file is unavailable.
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "EBUSY", "EISDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
