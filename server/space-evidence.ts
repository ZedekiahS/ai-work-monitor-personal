import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { claudeTranscript, historyDirectories } from "../collector/platforms.js";
import { readIndexedTranscript, transcriptSignature, type TranscriptCursor } from "../collector/transcript-integrity.js";
import { resolveMacSystemAlias } from "../core/macos-path.js";
import type { SpaceActivity } from "../core/space-cleanup.js";

type Provider = SpaceActivity["provider"];
type Session = {
  id: string; provider: Provider; folder: string; lastActive: string;
  source: string; root: string; project: string; device: string;
};
function absolute(file: unknown): file is string {
  // WSL /work/... must never be interpreted relative to the current Windows drive.
  return typeof file === "string" && (process.platform === "win32" ? /^[a-z]:[\\/]/i.test(file) : path.isAbsolute(file));
}
function sessions(db: DatabaseSync) {
  // Codex records cwd in the session header. Seek each session's first matching
  // header via events_session_time so we need not scan the entire events table.
  const rows = db.prepare(`
    WITH local AS (SELECT json_extract(value,'$') device FROM settings WHERE key='deviceId'),
    active AS (
      SELECT json_extract(j.value,'$.id') source,json_extract(j.value,'$.path') root,
        CASE WHEN json_extract(j.value,'$.kind')='claude-code' THEN 'claude-code' ELSE 'codex' END provider
      FROM settings,json_each(settings.value) j WHERE settings.key='sourceConfigs'
    )
    SELECT s.id,s.updated_at lastActive,a.provider,a.source,a.root,s.project_id project,local.device,(
      SELECT json_extract(e.json,'$.data.projectPath')
      FROM events e
      WHERE e.session_id=s.id AND e.kind='session_meta' AND e.source_id=s.source_id AND e.project_id=s.project_id
        AND json_extract(e.json,'$.provider')='codex' AND json_extract(e.json,'$.deviceId')=local.device
      ORDER BY e.occurred_at,e.id LIMIT 1
    ) folder
    FROM sessions s JOIN active a ON a.source=s.source_id,local
    WHERE a.provider='codex' AND s.project_id<>'unknown'
    UNION ALL
    SELECT s.id,s.updated_at,a.provider,a.source,a.root,s.project_id,local.device,json_extract(c.context,'$.projectPath')
    FROM cursors c JOIN sessions s ON s.id=json_extract(c.context,'$.sessionId')
      AND s.project_id=json_extract(c.context,'$.projectId') AND s.source_id=json_extract(c.context,'$.sourceId')
    JOIN active a ON a.source=s.source_id,local
    WHERE a.provider='claude-code' AND s.project_id<>'unknown'
      AND json_extract(c.context,'$.platform')='claude-code' AND json_extract(c.context,'$.deviceId')=local.device
    ORDER BY lastActive DESC
  `).all() as Session[];
  const seen = new Set<string>();
  return rows.filter(({ id, folder }) => {
    if (!absolute(folder) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

// The index omits tool arguments. A session is evidence of project activity,
// never of who wrote an individual file.
export function spaceEvidence(db: DatabaseSync): Map<string, SpaceActivity[]> {
  const byFolder = new Map<string, SpaceActivity[]>();
  for (const { provider, folder, lastActive } of sessions(db)) {
    const key = path.normalize(folder);
    const activity = byFolder.get(key) ?? [];
    const existing = activity.find(a => a.provider === provider);
    if (existing) existing.sessions++;
    else activity.push({ provider, sessions: 1, lastActive });
    byFolder.set(key, activity);
  }
  return byFolder;
}

// Restrict the optional lookup to already indexed bytes in active local
// source directories. No user-supplied path is opened as a transcript.
const maxSessions = 8;
const maxBytes = 12 * 1024 * 1024;
const headBytes = 64 * 1024;
type Cursor = TranscriptCursor & { session: string; project: string; source: string; device: string; provider: Provider };

function inside(root: string, file: string) {
  const rel = path.relative(root, file);
  return !!rel && !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}
function readLog(s: Session, c: Cursor, bytes: number) {
  if (!absolute(s.root) || !absolute(c.path) || !c.path.endsWith(".jsonl")) return null;
  const roots = historyDirectories(s.provider).map(d => path.join(s.root, d));
  if (!roots.some(root => inside(root, c.path))) return null;
  const file = path.resolve(c.path);
  if (path.relative(fs.realpathSync.native(file), resolveMacSystemAlias(file)) !== "") return null;
  const info = fs.lstatSync(file);
  const partial = bytes < c.offset;
  if (!info.isFile() || info.size < c.offset || (!partial && info.size !== c.offset)) return null;
  if (s.provider === "claude-code") {
    const entry = claudeTranscript(path.relative(roots[0], file));
    if (!entry || "claude-code:" + entry.session + (entry.agent ? ":agent:" + entry.agent : "") !== s.id) return null;
    return readIndexedTranscript({ ...c, path: file });
  }
  // Codex cursors have a header signature but no full digest. Check the
  // header, indexed length and identity again on the opened descriptor.
  const fd = fs.openSync(file, "r");
  try {
    const live = fs.fstatSync(fd);
    if (live.ino !== info.ino || live.dev !== info.dev || live.size !== info.size ||
        transcriptSignature(fd, live.size) !== c.signature) return null;
    const buf = Buffer.alloc(bytes);
    if (!partial) {
      if (fs.readSync(fd, buf, 0, bytes, 0) !== bytes || buf.at(-1) !== 10) return null;
      return buf.toString("utf8");
    }
    // Large Codex logs may have grown. Check the original session_meta line
    // and read a complete-line suffix ending exactly at the indexed offset.
    if (fs.readSync(fd, buf, 0, headBytes, 0) !== headBytes) return null;
    const first = buf.indexOf(10);
    if (first < 0 || JSON.parse(buf.toString("utf8", 0, first))?.type !== "session_meta") return null;
    const tail = bytes - headBytes;
    if (fs.readSync(fd, buf, headBytes, tail, c.offset - tail) !== tail || buf.at(-1) !== 10) return null;
    const start = buf.indexOf(10, headBytes);
    if (start < 0 || start === bytes - 1) return null;
    return buf.toString("utf8", 0, first + 1) + buf.toString("utf8", start + 1);
  } finally { fs.closeSync(fd); }
}

function patchSucceeded(output: unknown): boolean {
  if (typeof output === "string") {
    if (/^Exit code:\s*0\s*(?:\r?\n|$)/.test(output)) return true;
    try { output = JSON.parse(output); } catch { return false; }
  }
  return (output as { metadata?: { exit_code?: number } } | null)?.metadata?.exit_code === 0;
}

// Retain only matched paths. Ignore shell strings, mentions, reads, deletions
// and calls without a successful result, even if a path looks familiar.
function confirmedFiles(s: Session, text: string, folder: string, partial: boolean) {
  const pending = new Map<string, string[]>(), files = new Set<string>();
  function record(target: string) {
    // A clipped transcript may have skipped a cwd change.
    if (!target || /[\r\n\x00]/.test(target) || (!absolute(target) && (partial || path.parse(target).root))) return;
    const file = path.resolve(folder, target);
    if (inside(folder, file)) files.add(file);
  }
  function finish(id: string, success: boolean) {
    const targets = pending.get(id);
    pending.delete(id);
    if (!targets || !success) return;
    for (const target of targets) record(target);
  }
  let header = false;
  const [, session, , agent = null] = s.id.split(":");
  for (const line of text.split("\n")) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (s.provider === "claude-code") {
      if (row?.sessionId !== session || (row.agentId ?? null) !== agent) continue;
      if (row.cwd && (!absolute(row.cwd) || path.resolve(row.cwd) !== folder)) continue;
      if (!Array.isArray(row.message?.content)) continue;
      for (const block of row.message.content) {
        if (row.type === "assistant" && block?.type === "tool_use" &&
            ["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(block.name) && typeof block.id === "string" && block.id) {
          const file = block.input?.file_path ?? block.input?.notebook_path;
          if (typeof file === "string") pending.set(block.id, [file]);
        } else if (row.type === "user" && block?.type === "tool_result") {
          finish(block.tool_use_id, !block.is_error);
        }
      }
      continue;
    }
    const p = row?.payload;
    if (row?.type === "session_meta") {
      if (header || (p?.id ?? p?.session_id) !== s.id || !absolute(p.cwd) ||
          path.resolve(p.cwd) !== folder || p.forked_from_id || p.subagent_history_start_ordinal) return null;
      header = true;
    }
    // A relative patch path is ambiguous after switching the session's working directory.
    if (row?.type === "turn_context" && p?.cwd && (!absolute(p.cwd) || path.resolve(p.cwd) !== folder)) return null;
    if (!header) continue;
    if (row?.type === "event_msg" && p?.type === "patch_apply_end" && p.success === true &&
        (p.status === undefined || p.status === "completed") && p.changes && typeof p.changes === "object" && !Array.isArray(p.changes)) {
      for (const [file, change] of Object.entries(p.changes as Record<string, {type?: string; move_path?: string}>)) {
        if ((change?.type === "add" || change?.type === "update") && change.move_path == null) record(file);
      }
    }
    if (row?.type !== "response_item" || typeof p?.call_id !== "string" || !p.call_id) continue;
    if (p.type === "custom_tool_call" && p.name === "apply_patch" && typeof p.input === "string") {
      const paths = [...p.input.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)].map(m => m[1].trim());
      if (!/^\*\*\* Move to:/m.test(p.input)) pending.set(p.call_id, paths);
    } else if (p.type === "custom_tool_call_output") {
      finish(p.call_id, (!p.status || p.status === "completed") && patchSucceeded(p.output));
    }
  }
  return s.provider === "codex" && !header ? null : files;
}

export async function spaceWrites(db: DatabaseSync, folder: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const writes = new Map<string, Provider>(), ambiguous = new Set<string>();
  if (!absolute(folder)) return { writes, incomplete: true };
  folder = path.resolve(folder);
  const matching = sessions(db).filter(s => path.resolve(s.folder) === folder);
  // Alternate providers in recency order. Fill remaining slots from the other
  // provider if one side has fewer than four sessions.
  const first = matching.filter(s => s.provider === matching[0].provider);
  const second = matching.filter(s => s.provider !== matching[0].provider);
  const recent: Session[] = [];
  for (let i = 0; i < maxSessions && recent.length < maxSessions; i++) {
    if (first[i]) recent.push(first[i]);
    if (second[i] && recent.length < maxSessions) recent.push(second[i]);
  }
  let incomplete = matching.length > maxSessions;
  if (!recent.length) return { writes, incomplete };
  const cursors = db.prepare(`
    SELECT path,offset,signature,json_extract(context,'$.transcriptDigest') digest,
      json_extract(context,'$.sessionId') session,json_extract(context,'$.projectId') project,
      json_extract(context,'$.sourceId') source,json_extract(context,'$.deviceId') device,
      coalesce(json_extract(context,'$.platform'),'codex') provider
    FROM cursors WHERE json_extract(context,'$.sessionId') IN (SELECT value FROM json_each(?))
    ORDER BY offset DESC
  `).all(JSON.stringify(recent.map(s => s.id))) as unknown as Cursor[];
  let remaining = maxBytes;
  for (const s of recent) {
    await setImmediate();
    signal.throwIfAborted();
    const cursor = cursors.find(c => c.session === s.id && c.source === s.source && c.provider === s.provider &&
      c.project === s.project && c.device === s.device);
    if (!cursor || !Number.isSafeInteger(cursor.offset) || cursor.offset <= 0) {
      incomplete = true;
      continue;
    }
    // Include header signature reads in the budget. Claude requires a complete
    // digest; only large Codex transcripts can safely use a bounded suffix.
    const oversized = s.provider === "codex" && cursor.offset > maxBytes;
    const bytes = oversized ? Math.min(maxBytes / 2, remaining - 128) : cursor.offset;
    if (oversized) incomplete = true;
    if (bytes + 128 > remaining || (oversized && bytes <= headBytes)) {
      incomplete = true;
      continue;
    }
    remaining -= bytes + 128;
    try {
      const text = readLog(s, cursor, bytes);
      const files = text && confirmedFiles(s, text, folder, oversized);
      if (!files) { incomplete = true; continue; }
      for (const file of files) {
        if (ambiguous.has(file)) continue;
        if (writes.has(file) && writes.get(file) !== s.provider) {
          ambiguous.add(file);
          writes.delete(file);
          incomplete = true;
        } else writes.set(file, s.provider);
      }
    } catch (error) {
      if (!(error instanceof SyntaxError) && !(error as NodeJS.ErrnoException).code) throw error;
      incomplete = true; // an unreadable or changed log cannot establish attribution
    }
  }
  return { writes, incomplete };
}
