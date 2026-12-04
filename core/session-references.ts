import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveMacSystemAlias } from "./macos-path.js";
import { indexedClaudeTranscript } from "../collector/transcript-integrity.js";
import { claudeTranscriptEvents, injected, redact } from "./session-export.js";

type Provider = "codex" | "claude-code";
type Summary = { id: string; provider: Provider; title: string; updatedAt: string };
type Candidate = Summary & { projectId: string; sourceId: string; sourcePath: string; deviceId: string; unknownFork: number };
type Quote = { index: number; role: "user" | "assistant"; at: string; text: string };
type Page = { offset?: number; limit?: number };

// A project label (or another session with a matching project ID) is not evidence
// of this session's location. Bind its own source and path to the local device.
const candidates = `
  WITH local AS (SELECT json_extract(value,'$') deviceId FROM settings WHERE key='deviceId'),
  active AS (SELECT j.value config FROM settings,json_each(settings.value) j WHERE settings.key='sourceConfigs'),
  evidence AS (
    SELECT e.session_id id,e.source_id sourceId,e.project_id projectId,'codex' provider,
           coalesce(json_extract(e.json,'$.data.forked') AND json_extract(e.json,'$.data.cutoff') IS NULL,0) unknownFork
    FROM events e,local WHERE e.kind='session_meta' AND json_extract(e.json,'$.provider')='codex'
      AND json_extract(e.json,'$.deviceId')=local.deviceId AND current_project(json_extract(e.json,'$.data.projectPath'))
    UNION ALL
    SELECT json_extract(context,'$.sessionId'),json_extract(context,'$.sourceId'),json_extract(context,'$.projectId'),'claude-code',0
    FROM cursors,local WHERE json_extract(context,'$.platform')='claude-code'
      AND json_extract(context,'$.deviceId')=local.deviceId AND current_project(json_extract(context,'$.projectPath'))
  )
  SELECT s.id,e.provider,s.updated_at updatedAt,e.projectId,e.sourceId,
    json_extract(a.config,'$.path') sourcePath,local.deviceId,max(e.unknownFork) unknownFork,
    CASE WHEN EXISTS (SELECT 1 FROM events other WHERE other.session_id=s.id
      AND other.kind IN ('session_meta','user_message') AND (other.source_id<>s.source_id OR other.project_id<>s.project_id
        OR json_extract(other.json,'$.deviceId')<>local.deviceId))
      THEN e.provider ELSE s.title END title
  FROM evidence e JOIN sessions s ON s.id=e.id AND s.source_id=e.sourceId AND s.project_id=e.projectId
  JOIN active a ON json_extract(a.config,'$.id')=e.sourceId,local
  WHERE e.projectId<>'unknown'
    AND e.provider=CASE WHEN json_extract(a.config,'$.kind')='claude-code' THEN 'claude-code' ELSE 'codex' END
    AND ($id IS NULL OR s.id=$id) AND ($provider IS NULL OR e.provider=$provider)
  GROUP BY s.id,e.provider,e.sourceId,e.projectId ORDER BY updatedAt DESC,s.id LIMIT $count OFFSET $offset
`;

function pagination({ offset = 0, limit }: Page, initial: number, maximum: number) {
  limit ??= initial;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > maximum || !Number.isSafeInteger(offset) || offset < 0)
    throw Error("分页参数超出范围。");
  return { offset, limit };
}

function ordinaryPath(folder: string) {
  if (process.platform !== "win32") return folder;
  return folder.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
}

function absoluteFolder(folder: string) {
  // On Windows, "/work/app" is considered absolute by path.isAbsolute and
  // path.relative supplies the current drive. A POSIX/WSL cwd is a different project.
  return process.platform === "win32" ? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(folder) : path.isAbsolute(folder);
}

export function projectDirectoryMatcher(projectRoot: string) {
  if (!absoluteFolder(projectRoot)) throw Error("请选择项目的绝对目录。");
  const root = ordinaryPath(fs.realpathSync.native(projectRoot));
  const suppliedRoot = resolveMacSystemAlias(path.resolve(ordinaryPath(projectRoot)));
  const identity = fs.statSync(root, { bigint: true });
  if (!identity.isDirectory()) throw Error("请选择项目目录。");
  return (folder: unknown) => {
    if (typeof folder !== "string" || !absoluteFolder(folder)) return false;
    const recorded = resolveMacSystemAlias(path.resolve(ordinaryPath(folder)));
    if (recorded === root) return true;
    const caseVariant = process.platform === "win32" ? path.relative(root, recorded) === "" :
      process.platform === "darwin" && [root, suppliedRoot].some(name => name.toLowerCase() === recorded.toLowerCase());
    if (recorded !== suppliedRoot && !caseVariant) return false;
    // APFS and NTFS support both case modes. The selected path may itself be
    // an alias (e.g. macOS /var). Verify identity before accepting either spelling.
    try {
      const other = fs.statSync(recorded, { bigint: true, throwIfNoEntry: false });
      return !!other && identity.ino !== 0n && other.dev === identity.dev && other.ino === identity.ino;
    } catch (error) {
      if (["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
      throw error;
    }
  };
}

function visibleText(text: string) {
  const visible = text.replace(/<system-reminder\b[^>]*>[\s\S]*?(?:<\/system-reminder>|$)/gi, "").trim();
  return visible && !injected(visible) ? redact(visible) : "";
}

function summary({ id, provider, title, updatedAt, unknownFork }: Candidate): Summary {
  // A projected title can be the first user message, including inherited text.
  return { id, provider, title: unknownFork ? provider : visibleText(title).slice(0, 180) || provider, updatedAt };
}

export class ProjectSessionReferences {
  private db: DatabaseSync;
  private sameProject: (folder: unknown) => boolean;
  constructor(databasePath: string, projectRoot: string) {
    this.sameProject = projectDirectoryMatcher(projectRoot);
    this.db = new DatabaseSync(databasePath, { readOnly: true });
    this.db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1500");
    this.db.function("current_project", folder => this.sameProject(folder) ? 1 : 0);
  }

  private rows(id: string | null, provider: Provider | null, count: number, offset: number) {
    return this.db.prepare(candidates).all({ id, provider, count, offset }) as unknown as Candidate[];
  }

  private *quotes(row: Candidate): Generator<Quote> {
    if (row.unknownFork) return; // Cannot separate inherited messages from this fork.
    let messages: Iterable<{ kind: string; at: string; text: string }>;
    if (row.provider === "claude-code") {
      const raw = indexedClaudeTranscript(this.db, { id: row.sourceId, path: row.sourcePath }, row.id,
        { deviceId: row.deviceId, projectId: row.projectId, sameProject: this.sameProject });
      if (raw === null) return;
      messages = claudeTranscriptEvents(raw, row.id, this.sameProject).filter(e => typeof e.data.text === "string")
        .map(e => ({ kind: e.kind, at: e.occurredAt, text: e.data.text }));
    } else {
      messages = this.db.prepare(`
        SELECT kind,occurred_at at,json_extract(json,'$.data.text') text FROM events
        WHERE session_id=? AND source_id=? AND project_id=? AND json_extract(json,'$.deviceId')=?
          AND json_extract(json,'$.provider')='codex' AND kind IN ('user_message','agent_message')
          AND coalesce(json_extract(json,'$.data.inherited'),0)=0 AND json_type(json,'$.data.text')='text'
        ORDER BY json_extract(json,'$.sequence'),occurred_at,id
      `).iterate(row.id, row.sourceId, row.projectId, row.deviceId) as unknown as Iterable<{ kind: string; at: string; text: string }>;
    }
    let index = 0;
    for (const m of messages) {
      const text = visibleText(m.text);
      if (text) yield { index: index++, role: m.kind === "user_message" ? "user" : "assistant", at: m.at, text };
    }
  }

  list(options: Page & { provider?: Provider; query?: string } = {}) {
    const { limit, offset } = pagination(options, 20, 50);
    if (options.provider !== undefined && !["codex", "claude-code"].includes(options.provider)) throw Error("未知平台。");
    if (options.query !== undefined && (typeof options.query !== "string" || options.query.length > 200)) throw Error("搜索词最多 200 字。");
    const query = options.query?.trim().toLowerCase();
    const scan = query ? 25 : limit;
    const sessions: (Summary & { match?: Quote })[] = [];
    this.db.exec("BEGIN");
    try {
      const rows = this.rows(null, options.provider ?? null, scan + 1, offset);
      let examined = 0;
      for (const row of rows.slice(0, scan)) {
        examined++;
        const item = summary(row);
        if (!query || item.title.toLowerCase().includes(query) || item.id.toLowerCase().includes(query)) sessions.push(item);
        else {
          for (const quote of this.quotes(row)) {
            const match = quote.text.toLowerCase().indexOf(query);
            if (match < 0) continue;
            sessions.push({ ...item, match: { ...quote, text: quote.text.slice(Math.max(0, match - 48), match + query.length + 72) } });
            break;
          }
        }
        if (sessions.length === limit) break;
      }
      return { sessions, nextOffset: rows.length > examined ? offset + examined : null };
    } finally { this.db.exec("ROLLBACK"); }
  }

  read(options: Page & { id: string }) {
    const { limit, offset } = pagination(options, 6, 20);
    if (typeof options.id !== "string" || !options.id.trim() || options.id.length > 512) throw Error("无效的会话编号。");
    this.db.exec("BEGIN");
    try {
      const [row] = this.rows(options.id, null, 1, 0);
      if (!row) throw Error("找不到当前项目中的这条会话。");
      const messages: (Quote & { truncated: boolean })[] = [];
      let seen = 0, nextOffset: number | null = null;
      for (const quote of this.quotes(row)) {
        if (seen++ < offset) continue;
        if (messages.length === limit) { nextOffset = offset + limit; break; }
        messages.push({ ...quote, text: quote.text.slice(0, 3000), truncated: quote.text.length > 3000 });
      }
      return { session: summary(row), messages, nextOffset, availability: seen ? "available" as const : "metadata-only" as const };
    } finally { this.db.exec("ROLLBACK"); }
  }

  close() { this.db.close(); }
}
