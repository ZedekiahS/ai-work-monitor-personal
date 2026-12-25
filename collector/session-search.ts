// Full-text search over what users and assistants said in recorded sessions.
//
// The index is a separate, disposable database next to monitor.sqlite. It keeps
// tokens and positions (a contentless FTS5 table) plus a pointer to each message,
// never the text: excerpts are read back from the stored Codex events or from
// Claude Code's own transcript, and a message whose original is gone is not shown.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { hash, type Session } from "../core/model.js";
import type { Store } from "../core/store.js";
import { excerpt, ftsTerm, highlight, indexText, searchTerms, spokenText, type Part } from "../core/search-text.js";
import type { SourceConfig } from "./collector.js";
import { claudeTranscript, platformOf } from "./platforms.js";
import { extendTranscriptDigest, transcriptSignature } from "./transcript-integrity.js";

const version = 1;
const chunkBytes = 1024 * 1024;
const sliceMs = 40;
const sweepMs = 10 * 60_000;
const excerptsPerSession = 3;

type Role = "user" | "assistant";
type Said = { ref: string; role: Role; at: string; text: string };
type Row = { id: number; session_id: string; role: Role; at: string; ref: string; file: string | null; pos: number; len: number };
type FileRow = { path: string; offset: number; signature: string; digest: string; restarted: number };
type Cursor = { path: string; offset: number; signature: string; digest: string | null; sessionId: string };
export type SearchHit = { ref: string; role: Role; at: string; parts: Part[] };
export type SearchItem = { session: Session; hits: number; excerpts: SearchHit[] };
export type SearchIndexStatus = { state: "building" | "ready" | "error"; percent: number };

function claudeMessage(line: string, sessionId: string): Said | null {
  const [, session, , agent = null] = sessionId.split(":");
  let row: any;
  try {
    row = JSON.parse(line);
  } catch {
    return null;
  }
  if (
    row?.sessionId !== session || (row.agentId ?? null) !== agent || !["user", "assistant"].includes(row.type) ||
    row.isMeta || row.isCompactSummary || row.isVisibleInTranscriptOnly || row.isApiErrorMessage ||
    typeof row.uuid !== "string" || !Number.isFinite(Date.parse(row.timestamp))
  )
    return null;
  const content = row.message?.content;
  const text = spokenText(
    typeof content === "string" ? content :
      (Array.isArray(content) ? content : [])
        .filter((b: any) => b?.type === "text" && typeof b.text === "string")
        .map((b: any) => b.text)
        .join("\n\n"),
  );
  return text ? { ref: row.uuid, role: row.type, at: new Date(row.timestamp).toISOString(), text } : null;
}

export class SessionSearch {
  readonly file: string;
  private db!: DatabaseSync;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private failed = false;
  private lastSweep = 0;
  private status: SearchIndexStatus = { state: "building", percent: 0 };

  constructor(private store: Store, private configs: () => SourceConfig[]) {
    this.file = path.join(store.dir, "search.sqlite");
    try {
      this.open();
    } catch {
      // Everything here can be rebuilt from the recorded sessions.
      this.discard();
      this.open();
    }
  }

  private open() {
    this.db = new DatabaseSync(this.file);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;");
    const stored = (this.db.prepare("PRAGMA user_version").get() as any).user_version;
    if (stored !== version) {
      this.db.exec(`BEGIN;
        DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS words; DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS progress;
        CREATE TABLE messages(id INTEGER PRIMARY KEY,session_id TEXT NOT NULL,role TEXT NOT NULL,at TEXT NOT NULL,ref TEXT NOT NULL,
          file TEXT,pos INTEGER,len INTEGER,digest TEXT,UNIQUE(session_id,ref));
        CREATE INDEX messages_file ON messages(file) WHERE file IS NOT NULL;
        CREATE VIRTUAL TABLE words USING fts5(text,content='',contentless_delete=1,tokenize='unicode61');
        CREATE TABLE files(path TEXT PRIMARY KEY,offset INTEGER NOT NULL,signature TEXT NOT NULL,digest TEXT NOT NULL,restarted INTEGER NOT NULL);
        CREATE TABLE progress(event_row INTEGER NOT NULL,event_id TEXT,purge INTEGER NOT NULL);
        INSERT INTO progress VALUES(0,NULL,0);
        PRAGMA user_version=${version}; COMMIT;`);
    }
    this.db.prepare("SELECT event_row FROM progress").get();
    this.db.exec("PRAGMA temp_store=MEMORY; CREATE TEMP TABLE found(id INTEGER PRIMARY KEY,terms INTEGER NOT NULL)");
  }
  private discard() {
    try {
      this.db?.close();
    } catch { /* it may never have opened */ }
    for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(this.file + suffix, { force: true });
  }

  /** Index whatever the collector recorded since the last call. Calls during a run are merged into one more pass. */
  update(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.run().finally(() => { this.running = null; });
    return this.running;
  }
  private async run() {
    try {
      do {
        this.again = false;
        while (!this.stopped && (this.step() || this.purgeStep())) await delay(5);
      } while (this.again && !this.stopped);
      if (!this.stopped) this.status = { state: "ready", percent: 100 };
      this.failed = false;
    } catch (error) {
      this.status = { ...this.status, state: "error" };
      if (!/malformed|not a database|corrupt/i.test(String((error as Error)?.message)) || this.failed) return;
      // Start a damaged index over once; a repeated failure waits for the next restart.
      this.failed = true;
      this.lastSweep = 0;
      try {
        this.discard();
        this.open();
      } catch { /* The search page reports the error; monitoring is unaffected. */ }
    }
  }
  /** Check at once for transcripts that no longer belong in the index. */
  sourcesChanged() {
    this.lastSweep = 0;
    void this.update();
  }
  /** Stop before maintenance or exit; resume() continues where the index left off. */
  async pause() {
    this.stopped = true;
    await this.running;
  }
  resume() {
    this.stopped = false;
    void this.update();
  }
  async close() {
    await this.pause();
    this.db.close();
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  /**
   * Every write goes through here. Writing to the FTS5 table can leave an internal
   * row id above 2^53 as the connection's last insert id, and Node 26 throws when it
   * has to return such an id as a number.
   */
  private write(sql: string, ...values: SQLInputValue[]) {
    const statement = this.db.prepare(sql);
    statement.setReadBigInts(true);
    return statement.run(...values);
  }
  private remove(where: string, ...values: string[]) {
    this.write(`DELETE FROM words WHERE rowid IN (SELECT id FROM messages WHERE ${where})`, ...values);
    return Number(this.write(`DELETE FROM messages WHERE ${where}`, ...values).changes);
  }
  /**
   * Deleted entries of a contentless index only disappear once their segments
   * are merged. Do that a few pages at a time (state 1 starts, 2 continues).
   */
  private purgeStep(): boolean {
    const { purge } = this.db.prepare("SELECT purge FROM progress").get() as { purge: number };
    if (!purge) return false;
    const changes = () => (this.db.prepare("SELECT total_changes() n").get() as any).n as number;
    const before = changes();
    this.write("INSERT INTO words(words,rank) VALUES('merge',?)", purge === 1 ? -200 : 200);
    // FTS5 reports a merge with nothing left to do as fewer than two changes.
    const more = changes() - before >= 2;
    this.write("UPDATE progress SET purge=?", more ? 2 : 0);
    if (!more) this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return more;
  }
  private purge() {
    this.db.exec("UPDATE progress SET purge=1");
  }
  private add(sessionId: string, said: Said, place?: { file: string; pos: number; len: number }) {
    const digest = place ? null : hash(said.role + said.text);
    // Codex logs a message both as an event and as a response item, moments apart.
    if (digest && this.db.prepare(`SELECT 1 FROM messages WHERE session_id=? AND digest=? AND abs(julianday(at)-julianday(?))<5.0/86400 LIMIT 1`)
      .get(sessionId, digest, said.at)) return;
    const added = this.write("INSERT OR IGNORE INTO messages(session_id,role,at,ref,file,pos,len,digest) VALUES(?,?,?,?,?,?,?,?)", sessionId, said.role, said.at, said.ref, place?.file ?? null, place?.pos ?? null, place?.len ?? null, digest);
    if (added.changes)
      this.write("INSERT INTO words(rowid,text) VALUES(?,?)", added.lastInsertRowid, indexText(said.text));
  }

  /** One short slice of work; true while there is more. */
  private step(): boolean {
    const deadline = performance.now() + sliceMs;
    const cursors = this.cursors();
    if (Date.now() - this.lastSweep > sweepMs) {
      this.sweep(cursors);
      this.lastSweep = Date.now();
    }
    const events = this.codexStep(deadline);
    // One query for all of them: asked one by one, a thousand transcripts take longer than the slice itself.
    const files = new Map((this.db.prepare("SELECT * FROM files").all() as unknown as FileRow[]).map((f) => [f.path, f]));
    let read = 0, total = 0, pending = false;
    for (const cursor of cursors) {
      let done = files.get(cursor.path);
      while (!this.upToDate(cursor, done) && performance.now() < deadline) {
        if (!this.claudeStep(cursor, done)) break;
        done = this.indexed(cursor.path);
        if (this.upToDate(cursor, done)) break;
      }
      if (!this.unreadable.has(cursor.path)) {
        total += cursor.offset;
        read += Math.min(done?.offset ?? 0, cursor.offset);
        if (!this.upToDate(cursor, done)) pending = true;
      }
    }
    this.unreadable.clear();
    const more = events.more || pending;
    if (more) {
      const parts = [events.total ? events.done / events.total : 1, total ? read / total : 1];
      this.status = { state: "building", percent: Math.min(99, Math.floor((parts[0] + parts[1]) * 50)) };
    }
    return more;
  }
  private unreadable = new Set<string>();

  private codexStep(deadline: number) {
    const store = this.store.db;
    const progress = this.db.prepare("SELECT event_row,event_id FROM progress").get() as { event_row: number; event_id: string | null };
    let row = progress.event_row;
    // Rows are numbered in insertion order until a recovery replaces the table.
    if (row && (store.prepare("SELECT id FROM events WHERE rowid=?").get(row) as any)?.id !== progress.event_id) {
      this.transaction(() => {
        this.remove("file IS NULL");
        this.db.exec("UPDATE progress SET event_row=0,event_id=NULL");
      });
      row = 0;
    }
    const total = (store.prepare("SELECT coalesce(max(rowid),0) n FROM events").get() as any).n as number;
    const batch = store.prepare(`SELECT rowid,id,session_id,kind,occurred_at at,
        CASE WHEN kind IN ('user_message','agent_message') AND json_extract(json,'$.provider')='codex'
          THEN json_extract(json,'$.data.text') END text
      FROM events WHERE rowid>? ORDER BY rowid LIMIT 500`);
    let id = progress.event_id;
    while (row < total && performance.now() < deadline) {
      const rows = batch.all(row) as any[];
      if (!rows.length) break;
      this.transaction(() => {
        for (const e of rows) {
          const text = spokenText(e.text);
          if (text) this.add(e.session_id, { ref: e.id, role: e.kind === "user_message" ? "user" : "assistant", at: e.at, text });
        }
        row = rows.at(-1).rowid;
        id = rows.at(-1).id;
        this.write("UPDATE progress SET event_row=?,event_id=?", row, id);
      });
    }
    return { more: row < total, done: row, total };
  }

  /** Transcripts below a Claude Code directory that is still being collected. */
  private cursors(): Cursor[] {
    const collected = this.collected();
    return (this.store.db.prepare(`SELECT path,offset,signature,json_extract(context,'$.transcriptDigest') digest,
        json_extract(context,'$.sessionId') sessionId
      FROM cursors WHERE json_extract(context,'$.platform')='claude-code' ORDER BY rowid DESC`).all() as unknown as Cursor[])
      .filter((c) => c.digest && collected(c.path));
  }
  private collected() {
    const roots = this.configs().filter((c) => platformOf(c.kind) === "claude-code").map((c) => path.resolve(c.path, "projects"));
    return (file: string) => roots.some((root) => {
      const relative = path.relative(root, path.resolve(file));
      return !relative.startsWith("..") && !path.isAbsolute(relative) && !!claudeTranscript(relative);
    });
  }
  private indexed(file: string) {
    return this.db.prepare("SELECT * FROM files WHERE path=?").get(file) as FileRow | undefined;
  }
  private upToDate(c: Cursor, done?: FileRow) {
    return !!done && done.offset === c.offset && done.signature === c.signature && done.digest === c.digest;
  }
  /** Read the next part of one transcript, only as far as the collector has. False if it cannot be read now. */
  private claudeStep(cursor: Cursor, done?: FileRow): boolean {
    const save = (offset: number, digest: string, restarted: number) =>
      this.write("INSERT OR REPLACE INTO files VALUES(?,?,?,?,?)", cursor.path, offset, cursor.signature, digest, restarted);
    if (!done || done.signature !== cursor.signature || done.offset > cursor.offset) {
      this.transaction(() => { this.remove("file=?", cursor.path); save(0, "", 0); });
      return true;
    }
    if (done.offset === cursor.offset) {
      // The file was rewritten below what was already read. Read it once more from
      // the start; if it still differs from the collector's digest, keep what is there.
      this.transaction(() => {
        if (done.restarted) save(done.offset, cursor.digest!, 0);
        else { this.remove("file=?", cursor.path); save(0, "", 1); }
      });
      return true;
    }
    let fd: number | undefined;
    try {
      fd = fs.openSync(cursor.path, "r");
      const size = fs.fstatSync(fd).size;
      if (size < cursor.offset || transcriptSignature(fd, size) !== cursor.signature) throw Error("changed");
      let bytes = Buffer.alloc(0), end = 0;
      for (let length = chunkBytes; !end; length *= 2) {
        const wanted = Math.min(length, cursor.offset - done.offset);
        bytes = Buffer.alloc(wanted);
        const n = fs.readSync(fd, bytes, 0, wanted, done.offset);
        if (n < wanted) throw Error("short read");
        end = bytes.lastIndexOf(10) + 1;
        if (!end && wanted === cursor.offset - done.offset) throw Error("incomplete line");
      }
      bytes = bytes.subarray(0, end);
      const deleted = this.deleted(cursor.sessionId);
      this.transaction(() => {
        for (let start = 0; start < bytes.length; ) {
          const stop = bytes.indexOf(10, start);
          const said = deleted ? null : claudeMessage(bytes.toString("utf8", start, stop), cursor.sessionId);
          if (said) this.add(cursor.sessionId, said, { file: cursor.path, pos: done.offset + start, len: stop - start });
          start = stop + 1;
        }
        const offset = done.offset + end, digest = extendTranscriptDigest(done.digest, bytes);
        save(offset, digest, offset === cursor.offset && digest === cursor.digest ? 0 : done.restarted);
      });
      return true;
    } catch (error) {
      if (/SQLITE|database/i.test(String((error as any)?.code) + String((error as Error)?.message))) throw error;
      // Being rewritten or temporarily unavailable; a later pass tries again.
      this.unreadable.add(cursor.path);
      return false;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  /** Forget transcripts that were deleted, or whose source is no longer collected. */
  private sweep(cursors: Cursor[]) {
    const known = new Set(cursors.map((c) => c.path));
    let removed = 0;
    for (const { path: file } of this.db.prepare("SELECT path FROM files").all() as { path: string }[]) {
      if (known.has(file) && fs.existsSync(file)) continue;
      this.transaction(() => {
        removed += this.remove("file=?", file);
        this.write("DELETE FROM files WHERE path=?", file);
      });
    }
    if (removed) this.purge();
  }
  private deleted(sessionId: string) {
    return !!this.store.db.prepare("SELECT 1 FROM tombstones WHERE session_id=?").get(sessionId);
  }
  /** Call after the monitoring record was deleted. */
  deleteSession(id: string) {
    try {
      this.forget(id);
    } catch {
      // The record is gone already; make sure its words are too.
      this.discard();
      this.open();
    }
    void this.update();
  }
  private forget(id: string) {
    const removed = this.transaction(() => {
      const n = this.remove("session_id=?", id);
      // SQLite reuses the highest row numbers once their rows are gone.
      const last = this.store.db.prepare(`SELECT rowid,id FROM events WHERE rowid<=? ORDER BY rowid DESC LIMIT 1`)
        .get((this.db.prepare("SELECT event_row FROM progress").get() as any).event_row) as { rowid: number; id: string } | undefined;
      this.write("UPDATE progress SET event_row=?,event_id=?", last?.rowid ?? 0, last?.id ?? null);
      return n;
    });
    if (removed) this.purge();
  }

  /** The message as recorded, or null when the original is gone or changed. */
  private read(row: Row): string | null {
    if (row.file === null) {
      const e = this.store.db.prepare("SELECT json_extract(json,'$.data.text') text FROM events WHERE id=?").get(row.ref) as any;
      return spokenText(e?.text) || null;
    }
    if (!this.collected()(row.file)) return null;
    let fd: number | undefined;
    try {
      fd = fs.openSync(row.file, "r");
      const bytes = Buffer.alloc(row.len);
      if (fs.readSync(fd, bytes, 0, row.len, row.pos) < row.len) return null;
      const said = claudeMessage(bytes.toString("utf8"), row.session_id);
      return said?.ref === row.ref ? said.text : null;
    } catch {
      return null;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  /** Sessions in which every keyword was said, those with all of them in one message first. */
  search(params: URLSearchParams) {
    const query = (params.get("q") ?? "").trim();
    if (query.length > 200) throw Error("搜索词最多 200 字。");
    const terms = searchTerms(query);
    const page = Math.max(1, Math.min(100_000, Math.trunc(Number(params.get("page"))) || 1));
    const pageSize = Math.max(1, Math.min(50, Math.trunc(Number(params.get("pageSize"))) || 20));
    const result = { items: [] as SearchItem[], total: 0, page, pageSize, index: this.status, searchable: !!terms.length };
    if (!terms.length) return result;
    const from = params.get("from") ?? "", platform = params.get("platform");
    const collected = this.collected();
    // Which keywords each message contains, one bit per keyword.
    this.db.exec("DELETE FROM found");
    terms.forEach((term, i) =>
      this.write("INSERT INTO found SELECT rowid,? FROM words WHERE words MATCH ? ON CONFLICT(id) DO UPDATE SET terms=terms|excluded.terms", 1 << i, ftsTerm(term)));
    const every = (1 << terms.length) - 1;
    const ranked = (this.db.prepare(`
      SELECT session_id id,count(*) hits,max(terms=${every}) complete,max(at) last,max(file) file
      FROM found CROSS JOIN messages USING(id) WHERE at>=? GROUP BY session_id
      HAVING ${terms.map((_, i) => `max(terms&${1 << i})`).join(" AND ")} ORDER BY complete DESC,last DESC,session_id
    `).all(from) as { id: string; hits: number; file: string | null }[])
      .filter((r) => (r.file === null || collected(r.file)) && (!platform || (platform === "claude-code") === r.id.startsWith("claude-code:")));
    const known = this.store.db.prepare("SELECT * FROM sessions WHERE id=?");
    const existing = ranked.filter((r) => known.get(r.id));
    result.total = existing.length;
    const messages = this.db.prepare(`SELECT messages.* FROM messages CROSS JOIN found USING(id) WHERE session_id=? AND at>=?
      ORDER BY terms=${every} DESC,at DESC,id DESC LIMIT 12`);
    result.items = existing.slice((page - 1) * pageSize, page * pageSize).map((r) => {
      const excerpts: SearchHit[] = [];
      for (const m of messages.all(r.id, from) as unknown as Row[]) {
        if (excerpts.length === excerptsPerSession) break;
        const text = this.read(m);
        if (text !== null) excerpts.push({ ref: m.ref, role: m.role, at: m.at, parts: excerpt(text, terms) });
      }
      return { session: this.store.session(known.get(r.id)), hits: r.hits, excerpts };
    });
    this.db.exec("DELETE FROM found");
    return result;
  }

  /** The found message in full with the two messages on either side. */
  context(sessionId: string, ref: string, query: string) {
    const hit = this.db.prepare("SELECT * FROM messages WHERE session_id=? AND ref=?").get(sessionId, ref) as unknown as Row | undefined;
    if (!hit || !this.store.db.prepare("SELECT 1 FROM sessions WHERE id=?").get(sessionId)) return null;
    const terms = searchTerms(query.slice(0, 200));
    const side = (compare: string, order: string) =>
      this.db.prepare(`SELECT * FROM messages WHERE session_id=? AND (at,id)${compare}(?,?) ORDER BY at ${order},id ${order} LIMIT 2`)
        .all(sessionId, hit.at, hit.id) as unknown as Row[];
    const messages = [...side("<", "DESC").reverse(), hit, ...side(">", "ASC")].flatMap((m) => {
      const text = this.read(m);
      return text === null ? [] : [{ ref: m.ref, role: m.role, at: m.at, parts: terms.length ? highlight(text, terms) : [{ text }] }];
    });
    return { messages };
  }
}
