// Read one session's original transcript to explain where its tokens went.
// Nothing read here is stored; only the computed hints are returned.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { DatabaseSync } from "node:sqlite";
import { TranscriptAnalyzer, type Hint, type TranscriptStats } from "../core/waste-diagnosis.js";
import type { SourceConfig } from "./collector.js";
import { platformOf } from "./platforms.js";

export interface TranscriptDiagnosis {
  available: boolean;
  limitation: string | null;
  hints: Hint[];
  stats: TranscriptStats | null;
}
const unavailable = (limitation: string): TranscriptDiagnosis => ({ available: false, limitation, hints: [], stats: null });
/** Larger rollouts are skipped rather than read on a request. */
export const maxTranscriptBytes = 512 * 1024 * 1024;

export async function diagnoseTranscript(
  db: DatabaseSync,
  sources: SourceConfig[],
  session: { id: string; sourceId: string },
  maxInput: number,
  claudeText: (id: string, sourceId: string) => string | null,
): Promise<TranscriptDiagnosis> {
  const source = sources.find((c) => c.id === session.sourceId);
  if (!source) return unavailable("这条会话的来源已停用或已移除");
  if (platformOf(source.kind) === "claude-code") {
    const text = claudeText(session.id, session.sourceId);
    if (text === null) return unavailable("没能读取这条会话的 Claude Code 记录文件（文件已移动、被改写或不可读）");
    const [, id, , agent = null] = session.id.split(":");
    const a = new TranscriptAnalyzer("claude-code", { session: id, agent });
    for (const line of text.split("\n")) a.line(line);
    const r = a.result({ maxInput });
    return { available: true, limitation: null, ...r };
  }
  const cursors = db
    .prepare(`SELECT path,json_extract(context,'$.cutoff') cutoff FROM cursors
      WHERE json_extract(context,'$.sessionId')=? AND json_extract(context,'$.sourceId')=?
        AND coalesce(json_extract(context,'$.platform'),'codex')!='claude-code' ORDER BY offset DESC`)
    .all(session.id, session.sourceId) as { path: string; cutoff: number | null }[];
  const root = path.resolve(source.path);
  for (const c of cursors) {
    const file = path.resolve(c.path);
    const rel = path.relative(root, file);
    if (rel.startsWith("..") || path.isAbsolute(rel) || !/\.jsonl$/i.test(file)) continue;
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      continue;
    }
    if (size > maxTranscriptBytes) return unavailable("记录文件超过 512 MB，没有读取");
    const a = new TranscriptAnalyzer("codex", { skipBefore: c.cutoff });
    try {
      const lines = readline.createInterface({ input: fs.createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
      for await (const line of lines) a.line(line);
    } catch {
      continue;
    }
    return { available: true, limitation: null, ...a.result({ maxInput }) };
  }
  return unavailable("没找到这条会话的 Codex 记录文件（可能已删除或移动）");
}
