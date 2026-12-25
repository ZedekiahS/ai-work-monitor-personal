import { DatabaseSync, backup } from "node:sqlite";
import { mkdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { encodeCursor, decodeCursor } from "./pagination.js";
import { Credentials, protectedSettings } from "./credentials.js";
import { lookbackMinutes, quotaForecast } from "./quota-forecast.js";
import {
  budgetAlerts,
  defaultAlertSettings,
  emptyResetState,
  quotaAlerts,
  quotaProvider,
  resetAlerts,
  wasteAlerts,
  type Alert,
  type AlertSettings,
  type FiredAlert,
  type FiredReset,
  type ResetState,
} from "./quota-alerts.js";
import { petOf, petStatus, type PetId, type PetSession, type PetStatus } from "./pet.js";
import { breakReminder, defaultBreakSettings, type BreakSettings, type UseStretch } from "./break-reminder.js";
import { defaultPrices, estimateCost, isLegacyHaikuRate, pendingReview, periodOf, type ModelPrice, type ReportRow, type ReportUsage } from "./usage-report.js";
import { catalogLookup, type PriceCatalog, type PriceCatalogStatus } from "./price-catalog.js";
import { legacyResponseCacheKnown } from "./usage.js";
import {
  Event,
  Session,
  Source,
  Usage,
  zeroUsage,
  reconcileUsage,
  applyState,
  claudeStopReasons,
  presentState,
  Quota,
  hash,
} from "./model.js";
export const derivedProjectionVersion = 7;
type ReportPoint = {
  usage: string; platform: string; day: string; at: string; model: string; project: string; project_id: string;
  /** usage_response is one response; a checkpoint delta can span several. */
  kind: string | null;
  lastUsage: string | null;
  cacheReadKnown: number | null; legacyResponse: number | null;
};
const emptyReportUsage = (): ReportUsage => ({ ...zeroUsage(), cacheKnownInput: 0, cacheKnownRead: 0 });

/** Minutes east of UTC at a moment, for an IANA zone name or a fixed offset. */
export function localOffset(tz: string | null): (t: number) => number {
  if (tz && !/^[-+]?\d+$/.test(tz)) {
    let format: Intl.DateTimeFormat | null = null;
    try {
      format = new Intl.DateTimeFormat("en-US", {
        timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
        hour: "numeric", minute: "numeric",
      });
    } catch { /* unknown zone: fall back to UTC */ }
    if (!format) return () => 0;
    const cache = new Map<number, number>();
    return (t) => {
      // Offsets only change on whole quarter hours; cache per UTC quarter hour.
      const slot = Math.floor(t / 900_000);
      let offset = cache.get(slot);
      if (offset === undefined) {
        const at = slot * 900_000;
        const p = Object.fromEntries(format!.formatToParts(at).map((x) => [x.type, x.value]));
        offset = Number.isNaN(at) ? 0 :
          Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - at) / 60_000);
        cache.set(slot, offset);
      }
      return offset;
    };
  }
  const fixed = Math.max(-840, Math.min(840, Math.trunc(Number(tz)) || 0));
  return () => fixed;
}

/** The machine's own IANA zone; the server and its UI run on the same computer. */
export const systemZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || String(-new Date().getTimezoneOffset());

/** Local calendar date (YYYY-MM-DD) of an ISO time; the UTC date if it does not parse. */
export function localDay(at: string, offsetAt: (t: number) => number) {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return at.slice(0, 10);
  return new Date(t + offsetAt(t) * 60_000).toISOString().slice(0, 10);
}

/**
 * UTC bounds of the local day that contains `now`, for a time zone as
 * `localOffset` takes it. Offsets only change on UTC quarter hours, so the day
 * starts at the first quarter hour that falls on it and ends before the first
 * that falls after it. That also covers zones whose clocks skip or repeat midnight.
 */
export function localDayBounds(tz: string | null, now = Date.now()) {
  const offsetAt = localOffset(tz);
  const dayOf = (t: number) => new Date(t + offsetAt(t) * 60_000).toISOString().slice(0, 10);
  const day = dayOf(now);
  const quarter = 900_000, midnight = Date.parse(day + "T00:00:00Z");
  let start = midnight - 15 * 3_600_000;
  while (dayOf(start) < day) start += quarter;
  let end = Math.max(start, Math.floor(now / quarter) * quarter);
  while (dayOf(end) <= day) end += quarter;
  return { day, from: new Date(start).toISOString(), to: new Date(end - 1).toISOString() };
}

function addReportPoint(sum: ReportUsage, point: ReportPoint) {
  const usage = JSON.parse(point.usage) as Usage;
  for (const key of Object.keys(usage) as (keyof Usage)[]) sum[key] += usage[key];
  if (point.cacheReadKnown === 1 || (point.cacheReadKnown === null && point.legacyResponse === 1 &&
      legacyResponseCacheKnown(point.platform, usage))) {
    sum.cacheKnownInput += usage.input;
    sum.cacheKnownRead += usage.cached;
  }
  return usage;
}

export const resolvedBindingsSql = `SELECT b.id,b.account_id,b.source_id,b.from_at,b.to_at,b.evidence,
  CASE WHEN a.provider != CASE WHEN json_extract(s.json,'$.kind')='claude-code' THEN 'claude-code' ELSE 'codex' END
    AND s.id IS NOT NULL THEN 1 ELSE b.revoked END AS revoked
  FROM bindings b LEFT JOIN sources s ON s.id=b.source_id LEFT JOIN accounts a ON a.id=b.account_id`;
export class Store {
  db: DatabaseSync;
  file: string;
  dirty = new Set<string>();
  private credentials: Credentials;
  constructor(public dir: string) {
    mkdirSync(dir, { recursive: true });
    this.credentials = new Credentials(dir);
    this.file = path.join(dir, "monitor.sqlite");
    this.db = new DatabaseSync(this.file);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;",
    );
    this.migrate();
    for (const key of protectedSettings) this.getSetting(key, null);
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }
  migrate() {
    const version = (this.db.prepare("PRAGMA user_version").get() as any)
      .user_version;
    if (version > 3) throw new Error("数据库版本高于此程序，拒绝降级");
    this.db
      .exec(`BEGIN; CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,turn_id TEXT,kind TEXT NOT NULL,occurred_at TEXT NOT NULL,source_id TEXT NOT NULL,account_id TEXT,project_id TEXT NOT NULL,json TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS events_session_time ON events(session_id,occurred_at,id); CREATE INDEX IF NOT EXISTS events_time ON events(occurred_at); CREATE INDEX IF NOT EXISTS events_account_time ON events(account_id,occurred_at);
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,title TEXT NOT NULL,project TEXT NOT NULL,project_id TEXT NOT NULL,model TEXT NOT NULL,source_id TEXT NOT NULL,account_id TEXT,parent_id TEXT,relation TEXT,started_at TEXT NOT NULL,updated_at TEXT NOT NULL,turn_id TEXT,state TEXT NOT NULL,evidence TEXT NOT NULL,usage TEXT NOT NULL,total_tokens INTEGER NOT NULL DEFAULT 0,uncertain INTEGER NOT NULL DEFAULT 0,notes TEXT NOT NULL DEFAULT '',pinned INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS sessions_updated ON sessions(updated_at DESC); CREATE INDEX IF NOT EXISTS sessions_parent ON sessions(parent_id); CREATE INDEX IF NOT EXISTS sessions_state ON sessions(state,updated_at DESC); CREATE INDEX IF NOT EXISTS sessions_project ON sessions(project_id,updated_at DESC);
 CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS cursors(path TEXT PRIMARY KEY,offset INTEGER NOT NULL,signature TEXT NOT NULL,context TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,label TEXT NOT NULL,provider TEXT NOT NULL,evidence TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),source_id TEXT NOT NULL,from_at TEXT NOT NULL,to_at TEXT NOT NULL,evidence TEXT NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS quotas(id TEXT PRIMARY KEY,account_id TEXT,pool TEXT NOT NULL,window TEXT NOT NULL,observed_at TEXT NOT NULL,json TEXT NOT NULL); CREATE INDEX IF NOT EXISTS quotas_latest ON quotas(account_id,pool,window,observed_at DESC);
 CREATE TABLE IF NOT EXISTS tombstones(session_id TEXT PRIMARY KEY,deleted_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS annotations(session_id TEXT PRIMARY KEY,notes TEXT NOT NULL,pinned INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT NOT NULL,action TEXT NOT NULL,subject TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY,json TEXT NOT NULL,acked INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,event_id TEXT NOT NULL,grant_id TEXT NOT NULL,json TEXT NOT NULL,acked INTEGER NOT NULL DEFAULT 0,UNIQUE(event_id,grant_id));
 CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY,json TEXT NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS pending_projection(session_id TEXT PRIMARY KEY); INSERT OR IGNORE INTO pending_projection SELECT DISTINCT session_id FROM events WHERE session_id NOT IN (SELECT id FROM sessions); CREATE TABLE IF NOT EXISTS usage_points(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,occurred_at TEXT NOT NULL,model TEXT NOT NULL,project_id TEXT NOT NULL,account_id TEXT,usage TEXT NOT NULL,event_json TEXT NOT NULL); CREATE INDEX IF NOT EXISTS usage_points_time ON usage_points(occurred_at); CREATE INDEX IF NOT EXISTS usage_points_session ON usage_points(session_id);
 CREATE TABLE IF NOT EXISTS usage_uncertainty(session_id TEXT NOT NULL,provider TEXT NOT NULL,occurred_at TEXT NOT NULL,PRIMARY KEY(session_id,provider,occurred_at));
 CREATE INDEX IF NOT EXISTS usage_uncertainty_time ON usage_uncertainty(occurred_at,provider);
 CREATE VIEW IF NOT EXISTS resolved_bindings AS ${resolvedBindingsSql};
 COMMIT;`);
    // Reinterpret terminal facts recorded by the old Claude parser without rewriting
    // the archived events. Prefer the native failure if the transcript was reread.
    const reasonList = (values: string[]) => values.map((reason) => `'${reason}'`).join(",");
    const legacyOutcome = `e.kind='turn_completed' AND json_extract(e.json,'$.provider') IS 'claude-code'
      AND json_extract(e.json,'$.data.stopReason') IS NOT NULL
      AND json_extract(e.json,'$.data.stopReason') NOT IN (${reasonList(claudeStopReasons.turn_completed)})`;
    this.db.exec(`CREATE VIEW IF NOT EXISTS projected_events AS
      SELECT e.rowid AS rowid,e.* FROM events e WHERE NOT (${legacyOutcome})
      UNION ALL
      SELECT e.rowid,e.id,e.session_id,e.turn_id,'turn_failed',e.occurred_at,e.source_id,e.account_id,e.project_id,
        json_set(e.json,'$.kind','turn_failed') FROM events e
      WHERE ${legacyOutcome} AND json_extract(e.json,'$.data.stopReason') IN (${reasonList(claudeStopReasons.turn_failed)})
        AND NOT EXISTS (SELECT 1 FROM events f WHERE f.session_id=e.session_id AND f.occurred_at=e.occurred_at
          AND f.turn_id IS e.turn_id AND f.kind='turn_failed'
          AND json_extract(f.json,'$.data.stopReason')=json_extract(e.json,'$.data.stopReason')
          AND json_extract(f.json,'$.sequence')=json_extract(e.json,'$.sequence'))`);
    const sessionColumns = new Set(
      (this.db.prepare("PRAGMA table_info(sessions)").all() as any[]).map(
        (r) => r.name,
      ),
    );
    if (!sessionColumns.has("state_at"))
      this.db.exec("ALTER TABLE sessions ADD COLUMN state_at TEXT");
    if (!sessionColumns.has("state_observed_at"))
      this.db.exec("ALTER TABLE sessions ADD COLUMN state_observed_at TEXT");
    this.db.exec("PRAGMA user_version=3");
  }
  transaction<T>(fn: () => T): T {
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
  getSetting<T>(key: string, fallback: T): T {
    const r = this.db
      .prepare("SELECT value FROM settings WHERE key=?")
      .get(key) as any;
    if (!r) return fallback;
    const value = JSON.parse(r.value);
    if (!protectedSettings.has(key)) return value;
    try {
      const plain = this.credentials.open(value);
      if (
        value?.encrypted !== 1 &&
        plain &&
        (!Array.isArray(plain) || plain.length)
      )
        this.setSetting(key, plain);
      return plain;
    } catch {
      return fallback;
    }
  }
  setSetting(key: string, value: any) {
    this.db
      .prepare(
        "INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(
        key,
        JSON.stringify(
          protectedSettings.has(key) &&
            value &&
            (!Array.isArray(value) || value.length)
            ? this.credentials.seal(value)
            : value,
        ),
      );
  }
  audit(action: string, subject: string) {
    this.db
      .prepare("INSERT INTO audit(at,action,subject) VALUES(?,?,?)")
      .run(new Date().toISOString(), action, subject);
  }
  source(s: Source) {
    this.db
      .prepare(
        "INSERT INTO sources VALUES(?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json",
      )
      .run(s.id, JSON.stringify(s));
  }
  sources(): Source[] {
    return (this.db.prepare("SELECT json FROM sources").all() as any[]).map(
      (r) => JSON.parse(r.json),
    );
  }
  insert(e: Event): boolean {
    if (
      this.db
        .prepare("SELECT 1 FROM tombstones WHERE session_id=?")
        .get(e.sessionId)
    )
      return false;
    const result = this.db
      .prepare("INSERT OR IGNORE INTO events VALUES(?,?,?,?,?,?,?,?,?)")
      .run(
        e.id,
        e.sessionId,
        e.turnId,
        e.kind,
        e.occurredAt,
        e.sourceId,
        e.accountId,
        e.projectId,
        JSON.stringify(e),
      );
    if (!result.changes) return false;
    if (e.accountId)
      this.db
        .prepare("INSERT OR IGNORE INTO accounts VALUES(?,?,?,?)")
        .run(
          e.accountId,
          "Codex 创建账号 " + e.accountId.slice(-6),
          "codex",
          "session_header",
        );
    this.dirty.add(e.sessionId);
    this.db
      .prepare("INSERT OR IGNORE INTO pending_projection VALUES(?)")
      .run(e.sessionId);
    if (e.kind === "usage_snapshot" && e.data.rateLimits) {
      const limits = e.data.rateLimits;
      for (const [key, v] of Object.entries(limits)) {
        if (!v || typeof v !== "object") continue;
        const w = v as any;
        if (typeof w.used_percent !== "number") continue;
        const duration = w.window_minutes ?? key;
        this.addQuota({
          id: "quota:" + hash(e.id + key),
          accountId: "unknown:source:" + e.sourceId,
          identityEvidence: "unconfirmed",
          pool: limits.limit_id ?? "codex",
          window: String(duration),
          remainingPercent: Math.max(0, Math.min(100, 100 - w.used_percent)),
          resetsAt:
            typeof w.resets_at === "number"
              ? new Date(w.resets_at * 1000).toISOString()
              : null,
          observedAt: e.occurredAt,
          freshness: "stale",
          sourceId: e.sourceId,
        });
      }
    }
    const notifications = this.getSetting<any>("preferences", {}).notifications;
    if (
      notifications?.enabled &&
      [
        "turn_completed",
        "turn_failed",
        "turn_cancelled",
        "waiting_user",
        "waiting_approval",
      ].includes(e.kind) &&
      Date.now() - Date.parse(e.occurredAt) < 60000
    ) {
      const d = new Date();
      const hour = d.getHours();
      const start = Number(notifications.quietStart ?? 22),
        end = Number(notifications.quietEnd ?? 8);
      const quiet =
        start === end
          ? false
          : start > end
            ? hour >= start || hour < end
            : hour >= start && hour < end;
      if (!quiet)
        this.db
          .prepare("INSERT OR IGNORE INTO notifications(id,json) VALUES(?,?)")
          .run(
            e.id,
            JSON.stringify({
              id: e.id,
              title: "任务状态更新",
              body: e.kind,
              createdAt: e.occurredAt,
            }),
          );
    }
    return true;
  }
  addQuota(q: Quota): boolean {
    const added = this.db
      .prepare("INSERT OR IGNORE INTO quotas VALUES(?,?,?,?,?,?)")
      .run(
        q.id,
        q.accountId,
        q.pool,
        q.window,
        q.observedAt,
        JSON.stringify(q),
      );
    return added.changes > 0;
  }
  notify(id: string, title: string, body: string) {
    const pref = this.getSetting<any>("preferences", {}).notifications;
    if (!pref?.enabled) return;
    const hour = new Date().getHours(),
      start = Number(pref.quietStart ?? 22),
      end = Number(pref.quietEnd ?? 8);
    if (
      start !== end &&
      (start > end ? hour >= start || hour < end : hour >= start && hour < end)
    )
      return;
    this.db
      .prepare("INSERT OR IGNORE INTO notifications(id,json) VALUES(?,?)")
      .run(
        id,
        JSON.stringify({
          id,
          title,
          body,
          createdAt: new Date().toISOString(),
        }),
      );
  }
  /** True inside the user's quiet hours (local time). */
  private quietNow(now = new Date()) {
    const pref = this.getSetting<any>("preferences", {}).notifications ?? {};
    const hour = now.getHours(),
      start = Number(pref.quietStart ?? 22),
      end = Number(pref.quietEnd ?? 8);
    return start !== end && (start > end ? hour >= start || hour < end : hour >= start && hour < end);
  }
  private pushNotification(alert: Alert) {
    this.db
      .prepare("INSERT OR IGNORE INTO notifications(id,json) VALUES(?,?)")
      .run(alert.id, JSON.stringify({ ...alert, createdAt: new Date().toISOString() }));
  }
  alertSettings(): AlertSettings {
    return { ...defaultAlertSettings, ...this.getSetting<Partial<AlertSettings>>("alerts", {}) };
  }
  /**
   * Quota and budget alerts for every source that stored a quota. Called on a
   * timer, so sources need no alert code of their own. Nothing is marked as
   * announced during quiet hours; a still-low quota is announced afterwards.
   */
  checkAlerts(now = Date.now()) {
    if (this.quietNow(new Date(now))) return [];
    const settings = this.alertSettings();
    const threshold = Number(this.getSetting<any>("preferences", {}).notifications?.quotaThreshold ?? 15);
    const out: Alert[] = [];
    const quotas = this.quotas();
    if (settings.quota) {
      const result = quotaAlerts(quotas, { quota: true, forecast: settings.forecast, threshold }, this.getSetting<FiredAlert[]>("quotaAlertsFired", []), now);
      this.setSetting("quotaAlertsFired", result.fired);
      out.push(...result.alerts);
    }
    // Kept up to date even when off, so turning it on does not replay old resets.
    const reset = resetAlerts(quotas, { reset: settings.reset, threshold }, this.getSetting<ResetState>("quotaResetState", emptyResetState), now);
    this.setSetting("quotaResetState", reset.state);
    out.push(...reset.alerts);
    const waste = wasteAlerts(quotas, { wastePercent: settings.wastePercent, threshold }, this.getSetting<FiredReset[]>("quotaWasteFired", []), now);
    this.setSetting("quotaWasteFired", waste.fired);
    out.push(...waste.alerts);
    if (settings.dailyBudgetUsd || settings.monthlyBudgetUsd) {
      const d = new Date(now);
      const pad = (n: number) => String(n).padStart(2, "0");
      const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const month = day.slice(0, 7);
      const sum = (from: Date) =>
        this.usageReport(new URLSearchParams({ from: from.toISOString(), period: "month" }), new Map()).rows.reduce(
          (total, r) => total + (r.cost ?? 0),
          0,
        );
      const result = budgetAlerts(
        {
          day,
          dayUsd: settings.dailyBudgetUsd ? sum(new Date(d.getFullYear(), d.getMonth(), d.getDate())) : 0,
          month,
          monthUsd: settings.monthlyBudgetUsd ? sum(new Date(d.getFullYear(), d.getMonth(), 1)) : 0,
        },
        settings,
        this.getSetting<string[]>("budgetAlertsFired", []),
      );
      this.setSetting("budgetAlertsFired", result.fired);
      out.push(...result.alerts);
    }
    for (const alert of out) this.pushNotification(alert);
    return out;
  }
  breakSettings(): BreakSettings {
    return { ...defaultBreakSettings, ...this.getSetting<Partial<BreakSettings>>("breakReminder", {}) };
  }
  private useStretch: UseStretch | null = null;
  private idleReadAt = 0;
  private breakRaisedAt: string | null = null;
  /** Takes one system idle reading from the desktop app; true when a reminder was raised. */
  checkBreak(idleSeconds: number, now = Date.now()) {
    this.idleReadAt = now;
    const result = breakReminder(this.useStretch, idleSeconds, this.breakSettings(), now, this.quietNow(new Date(now)));
    if (result.alert) {
      this.pushNotification(result.alert);
      this.breakRaisedAt = new Date(now).toISOString();
    }
    this.useStretch = result.stretch;
    return !!result.alert;
  }
  /** `available` is false when no desktop app is sending idle readings. */
  breakStatus(now = Date.now()) {
    const available = now - this.idleReadAt < 60_000;
    const s = available ? this.useStretch : null;
    return { available, activeMinutes: s ? Math.floor((s.lastInputAt - s.startedAt) / 60_000) : null };
  }
  /** Tasks each AI has worked on since local midnight. */
  petsToday(now = Date.now()): Record<PetId, number> {
    const today = { codex: 0, claude: 0 };
    const rows = this.db.prepare(
      `SELECT json_extract(e.json,'$.provider') provider,count(DISTINCT e.session_id) tasks FROM events e JOIN sessions s ON s.id=e.session_id
       WHERE e.occurred_at>=? AND e.kind='turn_started' AND s.relation IS NOT 'spawn' GROUP BY provider`,
    ).all(new Date(new Date(now).setHours(0, 0, 0, 0)).toISOString()) as any[];
    for (const { provider, tasks } of rows) today[petOf(provider)] += tasks;
    return today;
  }
  /** What each desktop pet should act out now. Polled, so it only looks at recent sessions. */
  pets(now = Date.now(), claudeWaits = new Map<string, string>()): PetStatus[] {
    const since = new Date(now - 12 * 3_600_000).toISOString();
    const rows = this.db
      .prepare("SELECT id,title,project,state,state_at,turn_id,relation FROM sessions WHERE updated_at>=? ORDER BY updated_at DESC LIMIT 200")
      .all(since) as any[];
    const last = (kinds: string[]) => this.db.prepare(
      `SELECT json,occurred_at FROM events WHERE session_id=? ${kinds.length ? `AND kind IN (${kinds.map((k) => `'${k}'`).join(",")})` : ""} ORDER BY occurred_at DESC,id DESC LIMIT 1`,
    );
    const any = last([]), model = last(["agent_message", "tool_started"]);
    // An interrupted turn can leave a tool without a result; it says nothing about the next turn.
    const tool = this.db.prepare(
      "SELECT json,occurred_at FROM events WHERE session_id=? AND occurred_at>=? AND kind='tool_started' AND turn_id IS ? ORDER BY occurred_at DESC,id DESC LIMIT 1",
    );
    const result = this.db.prepare(
      "SELECT 1 FROM events WHERE session_id=? AND occurred_at>=? AND kind='tool_finished' AND json_extract(json,'$.data.callId') IS ? LIMIT 1",
    );
    const sessions: PetSession[] = [];
    for (const r of rows) {
      const event = any.get(r.id) as any;
      if (!event) continue;
      const active = ["running", "waiting_user", "waiting_approval"].includes(r.state);
      const started = active ? (tool.get(r.id, since, r.turn_id) as any) : null;
      const call = started ? JSON.parse(started.json).data : null;
      sessions.push({
        id: r.id,
        // Codex sessions stay unnamed until they have a first message.
        title: r.title === "Codex 会话" ? `${r.title} · ${r.project}` : r.title,
        provider: JSON.parse(event.json).provider,
        state: r.state,
        stateAt: r.state_at,
        child: r.relation === "spawn",
        reportedWaitAt: claudeWaits.get(r.id) ?? null,
        lastEventAt: event.occurred_at,
        lastModelAt: active ? ((model.get(r.id) as any)?.occurred_at ?? null) : null,
        tool: call
          ? { name: String(call.name ?? ""), at: started.occurred_at, open: !!call.callId && !result.get(r.id, started.occurred_at, call.callId) }
          : null,
      });
    }
    const quotas = this.quotas().map((q: any) => ({
      provider: quotaProvider(q),
      group: q.displayGroup,
      window: q.window,
      remainingPercent: q.remainingPercent,
      resetsAt: q.resetsAt,
      observedAt: q.observedAt,
      fresh: q.freshness === "fresh",
    }));
    const lowThreshold = Number(this.getSetting<any>("preferences", {}).notifications?.quotaThreshold ?? 15);
    const reset = this.db.prepare(
      "SELECT max(json_extract(json,'$.createdAt')) at FROM notifications WHERE id>=? AND id<?",
    );
    const resetAt = (provider: string) => (reset.get(`quota-reset:${provider}:`, `quota-reset:${provider};`) as any).at;
    // Having rested (or no longer being at the computer) ends the reminder.
    const breakAt = this.useStretch ? this.breakRaisedAt : null;
    return [
      petStatus("codex", { sessions, quotas, lowThreshold, resetAt: resetAt("codex"), breakAt }, now),
      petStatus("claude", { sessions, quotas, lowThreshold, resetAt: resetAt("claude-code"), breakAt }, now),
    ];
  }
  quotas(): Quota[] {
    const now = Date.now();
    const groupedFrom = (where = "") => `WITH mapped AS (
      SELECT q.*, (SELECT b.account_id FROM resolved_bindings b WHERE b.source_id=json_extract(q.json,'$.sourceId') AND b.revoked=0 AND b.evidence='manual' AND b.from_at<=q.observed_at AND b.to_at>q.observed_at ORDER BY b.from_at DESC LIMIT 1) mapped_account FROM quotas q ${where}
    ), grouped AS (SELECT *, CASE
      WHEN mapped_account IS NOT NULL THEN 'account:'||mapped_account
      WHEN account_id IS NOT NULL AND account_id NOT LIKE 'unknown:%' THEN 'account:'||account_id
      WHEN json_extract(json,'$.displaySourceId') IS NOT NULL THEN 'observation:'||json_extract(json,'$.displaySourceId')
      WHEN json_extract(json,'$.sourceId') LIKE 'quota-probe:%' THEN 'observation:legacy-local-quota-probe'
      ELSE 'observation:'||COALESCE(json_extract(json,'$.sourceId'),'unknown') END display_group FROM mapped
    )`;
    const rows = this.db
      .prepare(
        `${groupedFrom()} SELECT json,mapped_account,display_group,history_count FROM (SELECT *, ROW_NUMBER() OVER(PARTITION BY display_group,pool,window ORDER BY observed_at DESC,id DESC) rn, COUNT(*) OVER(PARTITION BY display_group,pool,window) history_count FROM grouped) WHERE rn=1`,
      )
      .all() as any[];
    // History for the forecast, which looks back a bounded time.
    const recent = this.db.prepare(
      `${groupedFrom("WHERE q.observed_at>=?")} SELECT json FROM grouped WHERE display_group=? AND pool=? AND window=? ORDER BY observed_at`,
    );
    const visible = rows.filter(
      (r) =>
        r.display_group !== "observation:legacy-local-quota-probe" ||
        !rows.some((other) => {
          const a = JSON.parse(r.json),
            b = JSON.parse(other.json);
          return (
            b.displaySourceId && a.pool === b.pool && a.window === b.window
          );
        }),
    );
    return visible.map((r) => {
      const q = JSON.parse(r.json),
        accountId = r.mapped_account ?? q.accountId;
      return {
        ...q,
        accountId,
        identityEvidence: r.mapped_account ? "manual" : q.identityEvidence,
        displayGroup: r.display_group,
        unbound: !accountId || accountId.startsWith("unknown:"),
        historyCount: r.history_count,
        forecast: quotaForecast(
          (
            recent.all(
              new Date(now - (lookbackMinutes + 1) * 60_000).toISOString(),
              r.display_group,
              q.pool,
              q.window,
            ) as any[]
          )
            .map((x) => JSON.parse(x.json))
            .concat(q),
          q.window,
          now,
        ),
        freshness:
          // The Claude desktop app samples every 5 to 60 minutes, not on demand.
          now - Date.parse(q.observedAt) <
            (q.pool === "claude-code" ? 30 * 60_000 : 120000) &&
          (!q.resetsAt || Date.parse(q.resetsAt) > now)
            ? "fresh"
            : "stale",
      };
    });
  }
  allEvents(id: string): Event[] {
    return (
      this.db
        .prepare(
          "SELECT json FROM projected_events WHERE session_id=? ORDER BY occurred_at,id",
        )
        .all(id) as any[]
    )
      .map((r) => JSON.parse(r.json))
      .sort(
        (a, b) =>
          a.occurredAt.localeCompare(b.occurredAt) || a.sequence - b.sequence,
      );
  }
  projectDirty() {
    for (const r of this.db
      .prepare("SELECT session_id FROM pending_projection")
      .all() as any[])
      this.dirty.add(r.session_id);
    for (const id of this.dirty) {
      this.db.exec("BEGIN");
      try {
        const events = this.allEvents(id);
        if (!events.length) {
          this.db.exec("COMMIT");
          continue;
        }
        const old = (this.db
          .prepare("SELECT notes,pinned FROM sessions WHERE id=?")
          .get(id) ??
          this.db
            .prepare("SELECT notes,pinned FROM annotations WHERE session_id=?")
            .get(id)) as any;
        const meta =
          events.find(
            (e) =>
              e.kind === "session_meta" && e.data.sourceKind !== "database",
          ) ?? events.find((e) => e.kind === "session_meta");
        const metadataOnly = meta?.data.metadataOnly === true;
        const ownedEvents = events.filter((e) => !e.data.inherited);
        const first = ownedEvents[0] ?? events[0];
        const last = ownedEvents.at(-1) ?? events.at(-1)!;
        const result = reconcileUsage(events);
        const hookParents = [
          ...new Set(
            events
              .filter(
                (e) =>
                  e.data.relationEvidence === "hook_contract" &&
                  typeof e.data.parentId === "string" &&
                  e.data.parentId !== id,
              )
              .map((e) => e.data.parentId as string),
          ),
        ];
        const fallbackParent = hookParents.length === 1 ? hookParents[0] : null;
        let state: {
          state: Session["state"];
          turnId: string | null;
          at: string;
          evidence: Session["evidence"];
          observedAt?: string;
        } = {
          state: "unknown" as Session["state"],
          turnId: null as string | null,
          at: first.occurredAt,
          observedAt: first.observedAt,
          evidence: "unknown" as Session["evidence"],
        };
        let model = "未知";
        let title = meta?.data.title ?? "Codex 会话";
        for (const e of ownedEvents) {
          state = applyState(state, e);
          if (e.data.model) model = e.data.model;
          if (
            title === "Codex 会话" &&
            e.kind === "user_message" &&
            e.data.text &&
            !e.data.text.startsWith("<")
          )
            title = e.data.text.replace(/\s+/g, " ").slice(0, 100);
        }
        this.db
          .prepare(
            `INSERT INTO sessions(id,title,project,project_id,model,source_id,account_id,parent_id,relation,started_at,updated_at,turn_id,state,evidence,usage,total_tokens,uncertain,notes,pinned,state_at,state_observed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,project=excluded.project,project_id=excluded.project_id,model=excluded.model,account_id=excluded.account_id,parent_id=excluded.parent_id,relation=excluded.relation,started_at=excluded.started_at,updated_at=excluded.updated_at,turn_id=excluded.turn_id,state=excluded.state,evidence=excluded.evidence,usage=excluded.usage,total_tokens=excluded.total_tokens,uncertain=excluded.uncertain,state_at=excluded.state_at,state_observed_at=excluded.state_observed_at`,
          )
          .run(
            id,
            title,
            meta?.data.projectLabel ?? "未知项目",
            first.projectId,
            model,
            first.sourceId,
            meta?.accountId ?? first.accountId,
            meta?.data.parentId ?? fallbackParent,
            meta?.data.relation ?? (fallbackParent ? "spawn" : null),
            first.occurredAt,
            metadataOnly
              ? (meta?.data.databaseUpdatedAt ?? last.occurredAt)
              : last.occurredAt,
            state.turnId,
            state.state,
            state.evidence,
            JSON.stringify(result.usage),
            result.usage.total,
            metadataOnly ? 2 : result.uncertain ? 1 : 0,
            old?.notes ?? "",
            old?.pinned ?? 0,
            state.at,
            state.observedAt ?? null,
          );
        this.db.prepare("DELETE FROM usage_uncertainty WHERE session_id=?").run(id);
        const mark = this.db.prepare("INSERT OR IGNORE INTO usage_uncertainty VALUES(?,?,?)");
        if (!metadataOnly) for (const e of result.uncertainEvents) mark.run(id, e.provider, e.occurredAt);
        this.replaceUsagePoints(id, result.points.map((p) => [
          p.id,
          id,
          p.event.occurredAt,
          p.event.data.model ?? model,
          p.event.projectId,
          p.event.accountId,
          JSON.stringify(p.usage),
          JSON.stringify(p.event),
        ]));
        this.db
          .prepare("DELETE FROM pending_projection WHERE session_id=?")
          .run(id);
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    }
    this.dirty.clear();
  }
  /** Write only the points that differ: a long session has thousands, and one new message changes one of them. */
  private replaceUsagePoints(id: string, points: (string | null)[][]) {
    const stored = new Map(
      (this.db.prepare("SELECT * FROM usage_points WHERE session_id=?").all(id) as any[]).map((r) => [r.id as string, JSON.stringify(Object.values(r))]),
    );
    const changed = points.filter((p) => {
      const same = stored.get(p[0]!) === JSON.stringify(p);
      if (same) stored.delete(p[0]!);
      return !same;
    });
    const remove = this.db.prepare("DELETE FROM usage_points WHERE id=? AND session_id=?");
    for (const old of stored.keys()) remove.run(old, id);
    const add = this.db.prepare("INSERT OR IGNORE INTO usage_points VALUES(?,?,?,?,?,?,?,?)");
    for (const p of changed) add.run(...p);
  }
  /** What every session row needs, read once for a whole list. */
  private rowContext() {
    return {
      bindings: this.db
        .prepare("SELECT account_id,source_id,from_at,to_at FROM resolved_bindings WHERE revoked=0 ORDER BY from_at DESC")
        .all() as { account_id: string; source_id: string; from_at: string; to_at: string }[],
      staleMs: this.getSetting<any>("preferences", {}).staleMs ?? 15000,
    };
  }
  effectiveAccount(r: any, { bindings } = this.rowContext()) {
    const b = bindings.find((b) => b.source_id === r.source_id && b.from_at <= r.started_at && b.to_at > r.started_at);
    return b?.account_id ?? r.account_id ?? null;
  }
  session(r: any, context = this.rowContext()): Session {
    // A full source header proves session identity, not a measured zero. Keep
    // availability separate from metadataOnly; a real zero usage event counts.
    const usageAvailable =
      r.uncertain !== 2 &&
      (r.total_tokens > 0 ||
        !!this.db
          .prepare(
            "SELECT 1 FROM events WHERE session_id=? AND kind IN ('usage_response','usage_snapshot') LIMIT 1",
          )
          .get(r.id));
    return presentState(
      {
        id: r.id,
        title: r.title,
        project: r.project,
        model: r.model,
        sourceId: r.source_id,
        accountId: this.effectiveAccount(r, context),
        parentId: r.parent_id,
        relation: r.relation,
        startedAt: r.started_at,
        updatedAt: r.updated_at,
        stateOccurredAt: r.state_at,
        stateObservedAt: r.state_observed_at,
        turnId: r.turn_id,
        state: r.state,
        lastState: r.state,
        evidence: r.evidence,
        freshness: "stale",
        totalTokens: usageAvailable ? r.total_tokens : null,
        metadataOnly: r.uncertain === 2,
        usageAvailable,
        usageUncertain: r.uncertain === 1,
        pinned: !!r.pinned,
        notes: r.notes,
        jumpUrl: null,
      },
      Date.now(),
      context.staleMs,
    );
  }
  sessions(params: URLSearchParams) {
    let where = "1=1";
    const args: any[] = [];
    for (const [param, col] of [
      ["model", "model"],
      ["source", "source_id"],
      ["project", "project_id"],
    ] as const) {
      const v = params.get(param);
      if (v) {
        where += ` AND ${col}=?`;
        args.push(v);
      }
    }
    const account = params.get("account");
    if (account) {
      const expr =
        "COALESCE((SELECT b.account_id FROM resolved_bindings b WHERE b.source_id=sessions.source_id AND b.revoked=0 AND b.from_at<=sessions.started_at AND b.to_at>sessions.started_at ORDER BY b.from_at DESC LIMIT 1),account_id)";
      where +=
        account === "unknown"
          ? " AND " + expr + " IS NULL"
          : " AND " + expr + "=?";
      if (account !== "unknown") args.push(account);
    }
    const platform = params.get("platform");
    if (platform === "claude-code") where += " AND id LIKE 'claude-code:%'";
    else if (platform === "codex") where += " AND id NOT LIKE 'claude-code:%'";
    const q = params.get("q");
    if (q) {
      where +=
        " AND (title LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\')";
      const safe = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
      args.push(safe, safe, safe);
    }
    for (const [param, op] of [
      ["from", ">="],
      ["to", "<="],
    ]) {
      const v = params.get(param);
      if (v) {
        where += ` AND updated_at${op}?`;
        args.push(v);
      }
    }
    const state = params.get("status");
    if (state) {
      if (state === "unknown") {
        where += ` AND (state='unknown' OR (state NOT IN ('completed','failed','cancelled') AND (COALESCE(state_at,updated_at)<=? OR COALESCE(state_at,updated_at)>?)))`;
        args.push(
          new Date(
            Date.now() -
              (this.getSetting<any>("preferences", {}).staleMs ?? 15000),
          ).toISOString(),
          new Date(Date.now() + 1000).toISOString(),
        );
      } else {
        where += " AND state=?";
        args.push(state);
        if (!["completed", "failed", "cancelled"].includes(state)) {
          where +=
            " AND COALESCE(state_at,updated_at)>? AND COALESCE(state_at,updated_at)<=?";
          args.push(
            new Date(
              Date.now() -
                (this.getSetting<any>("preferences", {}).staleMs ?? 15000),
            ).toISOString(),
            new Date(Date.now() + 1000).toISOString(),
          );
        }
      }
    }
    const page = Math.max(
      1,
      Math.min(1000000, Number(params.get("page")) || 1),
    );
    const pageSize = Math.max(
      1,
      Math.min(200, Number(params.get("pageSize")) || 50),
    );
    const total = (
      this.db
        .prepare(`SELECT count(*) n FROM sessions WHERE ${where}`)
        .get(...args) as any
    ).n;
    const rows = this.db
      .prepare(
        `SELECT * FROM sessions WHERE ${where} ORDER BY pinned DESC,updated_at DESC,id DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, pageSize, (page - 1) * pageSize);
    const context = this.rowContext();
    return { items: rows.map((r) => this.session(r, context)), total, page, pageSize };
  }
  detail(id: string, before?: string | null) {
    const r = this.db
      .prepare("SELECT * FROM sessions WHERE id=?")
      .get(id) as any;
    if (!r) return null;
    const agents = this.db
      .prepare(
        `WITH RECURSIVE family(id) AS (SELECT ? UNION SELECT s.id FROM sessions s JOIN family f ON s.parent_id=f.id WHERE s.relation='spawn') SELECT s.* FROM sessions s JOIN family f ON s.id=f.id LIMIT 1000`,
      )
      .all(id)
      .map((x) => this.session(x));
    let cursor: { at: string; id: string; watermark: number } | null = null;
    if (before?.startsWith("ev1:")) {
      cursor = decodeCursor(before.slice(4));
      if (
        !cursor ||
        typeof cursor.at !== "string" ||
        !Number.isFinite(Date.parse(cursor.at)) ||
        typeof cursor.id !== "string" ||
        !Number.isSafeInteger(cursor.watermark)
      )
        throw Error("无效事件游标");
    }
    const watermark =
      cursor?.watermark ??
      (
        this.db
          .prepare(
            "SELECT COALESCE(MAX(rowid),0) n FROM events WHERE session_id=?",
          )
          .get(id) as any
      ).n;
    const rows = this.db
      .prepare(
        "SELECT id,occurred_at,json FROM projected_events WHERE session_id=? AND rowid<=? AND (occurred_at<? OR (occurred_at=? AND id<?)) ORDER BY occurred_at DESC,id DESC LIMIT 201",
      )
      .all(
        id,
        watermark,
        cursor?.at ?? before ?? "9999",
        cursor?.at ?? before ?? "9999",
        cursor?.id ?? "",
      ) as any[];
    const page = rows.slice(0, 200),
      last = page.at(-1);
    const nextBefore =
      rows.length > 200 && last
        ? "ev1:" +
          encodeCursor({ at: last.occurred_at, id: last.id, watermark })
        : null;
    const events = page.map((x) => JSON.parse(x.json)).reverse();
    const session = this.session(r);
    return {
      session,
      agents,
      events,
      nextBefore,
      usage: session.usageAvailable ? JSON.parse(r.usage) : null,
      notes: r.notes,
      pinned: !!r.pinned,
      usageUncertain: !!r.uncertain,
    };
  }
  private reportPoints(from: string, to: string, platform: string | null) {
    return this.db.prepare(`
      SELECT u.usage,u.model,s.project,s.project_id,substr(u.occurred_at,1,10) day,u.occurred_at at,
        json_extract(u.event_json,'$.kind') kind,
        CASE WHEN json_extract(u.event_json,'$.data.usageBasis')='cumulative_checkpoint_delta'
          AND coalesce(json_extract(u.event_json,'$.data.usageUncertain'),0)=0
          THEN json_extract(u.event_json,'$.data.lastUsage') END lastUsage,
        json_extract(u.event_json,'$.provider') platform,
        json_extract(u.event_json,'$.data.cacheReadKnown') cacheReadKnown,
        ((json_extract(u.event_json,'$.data.usageBasis')='response_record'
          OR (json_extract(u.event_json,'$.data.usageBasis')='mixed_coverage_lower_bound'
              AND json_extract(u.event_json,'$.kind')='usage_response'))
          AND coalesce(json_extract(u.event_json,'$.data.usageUncertain'),0)=0) legacyResponse
      FROM usage_points u JOIN sessions s ON s.id=u.session_id
      WHERE u.occurred_at>=? AND u.occurred_at<=? AND (? IS NULL OR platform=?)
    `).all(from, to, platform, platform) as ReportPoint[];
  }
  usage(params = new URLSearchParams()) {
    const from = params.get("from") ?? "", to = params.get("to") ?? "9999";
    const days = new Map<string, ReportUsage>(),
      models = new Map<string, number>(),
      platforms = new Map<string, number>(),
      projects = new Map<string, number>();
    const only = params.get("platform") || null;
    // Days and weekday x hour totals in the caller's time zone: an IANA name
    // (offset resolved at each event, so DST changes land right) or minutes
    // east of UTC. Without one, days stay UTC dates.
    const offsetAt = localOffset(params.get("tz"));
    const hours = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    const uncertain = !!this.db.prepare(
      "SELECT 1 FROM usage_uncertainty WHERE occurred_at>=? AND occurred_at<=? AND (? IS NULL OR provider=?) LIMIT 1",
    ).get(from, to, only, only);
    for (const r of this.reportPoints(from, to, only)) {
      const date = localDay(r.at, offsetAt);
      const day = days.get(date) ?? emptyReportUsage();
      const total = addReportPoint(day, r).total;
      const t = Date.parse(r.at);
      const local = new Date(t + offsetAt(t) * 60_000);
      if (!Number.isNaN(local.getTime())) hours[(local.getUTCDay() + 6) % 7][local.getUTCHours()] += total;
      days.set(date, day);
      models.set(r.model, (models.get(r.model) ?? 0) + total);
      platforms.set(r.platform, (platforms.get(r.platform) ?? 0) + total);
      projects.set(r.project, (projects.get(r.project) ?? 0) + total);
    }
    return {
      days: [...days]
        .map(([date, u]) => ({ date, ...u }))
        .sort((a, b) => a.date.localeCompare(b.date)),
      models: [...models].map(([model, total]) => ({ model, total })),
      platforms: [...platforms].map(([platform, total]) => ({ platform, total })),
      projects: [...projects].map(([project, total]) => ({ project, total })),
      /** Rows Monday..Sunday, columns hour 0..23, in the `tz` offset. */
      hours,
      quotas: this.quotas(),
      quotaHistory: (
        this.db
          .prepare(
            "SELECT json FROM quotas ORDER BY observed_at DESC LIMIT 200",
          )
          .all() as any[]
      ).map((r) => ({ ...JSON.parse(r.json), freshness: "historical" })),
      officialUsage: (
        this.db
          .prepare(
            "SELECT value FROM settings WHERE key LIKE 'officialUsage:%' ORDER BY json_extract(value,'$.observedAt') DESC LIMIT 10",
          )
          .all() as any[]
      ).map((r) => JSON.parse(r.value)),
      attribution:
        (params.get("tz") ? "Local" : "UTC") + " response event date; input includes cached and output includes reasoning",
      usageUncertain: uncertain,
    };
  }
  projectFolders() {
    const folders = new Map<string, string>();
    const rows = this.db.prepare(`
      SELECT DISTINCT project_id id,json_extract(json,'$.data.projectPath') folder
      FROM events WHERE kind='session_meta' AND json_extract(json,'$.data.projectPath') IS NOT NULL
      UNION
      SELECT s.project_id,json_extract(c.context,'$.projectPath')
      FROM cursors c JOIN sessions s ON s.id=json_extract(c.context,'$.sessionId')
        AND s.project_id=json_extract(c.context,'$.projectId')
      WHERE json_extract(c.context,'$.platform')='claude-code' AND json_extract(c.context,'$.projectPath') IS NOT NULL
    `).all() as { id: string; folder: string }[];
    for (const row of rows) {
      if (row.id !== "unknown" && path.isAbsolute(row.folder)) folders.set(row.id, path.normalize(row.folder));
    }
    return folders;
  }
  /** The cached automatic price list, or null when off or never downloaded. */
  priceCatalog(): PriceCatalog | null {
    if (this.getSetting<boolean>("autoPrices", true) === false) return null;
    return this.getSetting<PriceCatalog | null>("priceCatalog", null);
  }
  priceCatalogStatus(): PriceCatalogStatus {
    const catalog = this.getSetting<PriceCatalog | null>("priceCatalog", null);
    const attempt = this.getSetting<{ at: string; error: string | null } | null>("priceCatalogAttempt", null);
    return {
      enabled: this.getSetting<boolean>("autoPrices", true) !== false,
      source: catalog?.source ?? null,
      fetchedAt: catalog?.fetchedAt ?? null,
      count: catalog?.prices.length ?? 0,
      lastAttemptAt: attempt?.at ?? null,
      lastError: attempt?.error ?? null,
    };
  }
  /** An explicitly saved price wins, followed by the catalog and the built-in fallback. */
  priceLookup(prices = this.getSetting<ModelPrice[]>("priceTable", defaultPrices)) {
    const typed = new Map(prices.map((p) => [p.model, p]));
    const catalog = this.priceCatalog();
    const auto = catalog ? catalogLookup(catalog.prices) : () => undefined;
    type Match = { price: ModelPrice; source: "manual" | "auto" | "builtin" };
    const cache = new Map<string, Match | undefined>();
    return (model: string) => {
      if (cache.has(model)) return cache.get(model);
      const own = typed.get(model);
      const catalogPrice = auto(model);
      let found: Match | undefined;
      if (own && !own.useDefault && !pendingReview(own)) found = { price: own, source: "manual" };
      else if (catalogPrice) found = { price: catalogPrice, source: "auto" };
      else if (own?.useDefault) found = { price: own, source: "builtin" };
      cache.set(model, found);
      return found;
    };
  }
  /** Report rows by period, platform, project and model with an estimated cost. */
  usageReport(params = new URLSearchParams(), folders = this.projectFolders()) {
    const from = params.get("from") ?? "", to = params.get("to") ?? "9999";
    const period = (["day", "week", "month"] as const).find((p) => p === params.get("period")) ?? "day";
    const only = params.get("platform") || null;
    const offsetAt = localOffset(params.get("tz"));
    const prices = this.getSetting<ModelPrice[]>("priceTable", defaultPrices);
    const priceOf = this.priceLookup(prices);
    const groups = new Map<string, ReportRow & { cost: number | null; priceSource: "manual" | "auto" | "builtin" | null }>();
    // A project is its folder when known (the same folder has a different id in
    // each tool), else its id. Folders that share a name stay separate.
    const projectKey = (id: string) => {
      const folder = folders.get(id);
      return folder ? "folder:" + (process.platform === "win32" ? folder.toLowerCase() : folder) : id;
    };
    const labels = new Map<string, Set<string>>(),
      folderOf = new Map<string, string>();
    for (const r of this.reportPoints(from, to, only)) {
      const pkey = projectKey(r.project_id);
      labels.set(r.project, (labels.get(r.project) ?? new Set<string>()).add(pkey));
      if (folders.has(r.project_id)) folderOf.set(pkey, folders.get(r.project_id)!);
      const row = { period: periodOf(localDay(r.at, offsetAt), period), platform: r.platform, projectKey: pkey, project: r.project, model: r.model };
      const key = JSON.stringify(row);
      const found = priceOf(r.model);
      const sum = groups.get(key) ?? { ...row, ...emptyReportUsage(), cost: found ? 0 : null, priceSource: found?.source ?? null };
      const usage = addReportPoint(sum, r);
      let price = found?.price;
      if (price?.above && r.kind !== "usage_response") {
        // Only an unmixed delta matching the last response in every counter can
        // be billed as that single request. Older or ambiguous deltas use base rates.
        const last: Usage | null = r.lastUsage ? JSON.parse(r.lastUsage) : null;
        if (!last || last.input !== usage.input || last.cached !== usage.cached ||
            last.output !== usage.output || last.reasoning !== usage.reasoning)
          price = { ...price, above: undefined };
      }
      const cost = estimateCost(usage, price);
      if (sum.cost !== null) sum.cost = cost === null ? null : sum.cost + cost;
      groups.set(key, sum);
    }
    const displayNames = new Map<string, string>();
    for (const [label, keys] of labels) {
      if (keys.size < 2) continue;
      const parents = new Map<string, string[]>();
      for (const key of keys) {
        const folder = folderOf.get(key);
        if (!folder) {
          displayNames.set(key, `${label}（${key}）`);
          continue;
        }
        const dir = path.dirname(folder);
        const root = path.parse(dir).root;
        parents.set(key, [root, ...dir.slice(root.length).split(path.sep).filter(Boolean)]);
      }
      for (const [key, parts] of parents) {
        let depth = 1;
        const suffix = (segments: string[]) => path.join(...segments.slice(-depth));
        while (depth < parts.length && [...parents].some(([other, segments]) =>
          other !== key && path.relative(suffix(parts), suffix(segments)) === "")) depth++;
        displayNames.set(key, `${label}（${suffix(parts)}）`);
      }
    }
    return {
      period,
      rows: [...groups.values()]
        .map((r) => ({
          ...r,
          project: displayNames.get(r.projectKey) ?? r.project,
        }))
        .sort((a, b) => b.period.localeCompare(a.period) || b.total - a.total),
      prices,
      /** Automatic prices for the models in this report that have no typed price. */
      autoPrices: [...new Set([...groups.values()].map((r) => r.model).concat(prices.filter((p) => p.useDefault).map((p) => p.model)))]
        .flatMap((model) => {
          const match = priceOf(model);
          return match?.source === "auto" ? [{ ...match.price, model }] : [];
        }),
      catalog: this.priceCatalogStatus(),
      haikuPriceNeedsReview: prices.some((p) => isLegacyHaikuRate(p) && !p.confirmedLegacyRate),
      usageUncertain: !!this.db.prepare(
        "SELECT 1 FROM usage_uncertainty WHERE occurred_at>=? AND occurred_at<=? AND (? IS NULL OR provider=?) LIMIT 1",
      ).get(from, to, only, only),
    };
  }
  overview(tz: string | null = systemZone(), now = Date.now()) {
    const rows = this.db.prepare("SELECT * FROM sessions").all() as any[];
    const usage = zeroUsage(),
      states: Record<string, number> = {};
    const context = this.rowContext();
    const sessions = rows.map((r) => this.session(r, context));
    for (const r of rows) {
      const u = JSON.parse(r.usage);
      for (const k of Object.keys(usage) as (keyof Usage)[]) usage[k] += u[k];
    }
    for (const s of sessions) states[s.state] = (states[s.state] ?? 0) + 1;
    const bounds = localDayBounds(tz, now);
    const day = bounds.from;
    const active = sessions.filter(
      (s) =>
        ["running", "waiting_user", "waiting_approval"].includes(s.state) ||
        (s.state === "unknown" && ["waiting_user", "waiting_approval"].includes(s.lastState)) ||
        (s.state === "failed" && s.updatedAt >= day),
    );
    const selected = new Set(active.map((s) => s.id)),
      byId = new Map(sessions.map((s) => [s.id, s]));
    for (const s of active) {
      let parent = s.parentId,
        seen = new Set<string>();
      while (parent && !seen.has(parent)) {
        seen.add(parent);
        const p = byId.get(parent);
        if (!p) break;
        selected.add(parent);
        parent = p.parentId;
      }
    }
    const activity = {
      items: sessions.filter((s) => selected.has(s.id)).slice(0, 1000),
      mainCount: active.filter((s) => s.relation !== "spawn").length,
      childCount: active.filter((s) => s.relation === "spawn").length,
      waitingCount: active.filter(
        (s) => ["waiting_user", "waiting_approval"].includes(s.state === "unknown" ? s.lastState : s.state),
      ).length,
      failedCount: active.filter((s) => s.state === "failed").length,
      unknownCount: sessions.filter((s) => s.state === "unknown").length,
      total: active.length,
      truncated: selected.size > 1000,
    };
    const today = this.usage(
      new URLSearchParams({ from: bounds.from, to: bounds.to, ...(tz ? { tz } : {}) }),
    );
    const { cacheKnownInput: _input, cacheKnownRead: _read, ...todayUsage } = today.days[0] ?? emptyReportUsage();
    return {
      activity,
      todayUsage,
      todayPlatforms: today.platforms,
      todayUsageUncertain: today.usageUncertain,
      recentCompleted: sessions
        .filter((s) => s.state === "completed")
        .sort(
          (a, b) =>
            b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id),
        )
        .slice(0, 5),
      usageUncertain: rows.some((r) => r.uncertain === 1),
      sessions: rows.length,
      events: (this.db.prepare("SELECT count(*) n FROM events").get() as any).n,
      usage,
      states,
      activeEvidence: {
        confirmed: sessions.filter((s) => s.state === "running" && s.evidence === "confirmed").length,
        inferred: sessions.filter((s) => s.state === "running" && s.evidence === "inferred").length,
        unknown: states.unknown ?? 0,
      },
      quotas: this.quotas(),
      sources: this.sources(),
      limitations: [
        "历史日志证明事件发生，不保证完整旁观桌面实时状态。静默显示未知，不判定完成。",
        "用量趋势按响应事件 UTC 日期统计；不等同官方账号账单。",
        "fork 边界不明的用量不计入汇总；尚无可靠每任务额度归因。",
        "中心同步仅含经授权元数据，不含完整对话。",
      ],
    };
  }
  deleteSession(id: string) {
    this.transaction(() => {
      this.db
        .prepare("INSERT OR REPLACE INTO tombstones VALUES(?,?)")
        .run(id, new Date().toISOString());
      this.db
        .prepare(
          "DELETE FROM outbox WHERE event_id IN (SELECT id FROM events WHERE session_id=?) OR event_id IN (SELECT id FROM usage_points WHERE session_id=?)",
        )
        .run(id, id);
      this.db.prepare("DELETE FROM usage_points WHERE session_id=?").run(id);
      this.db.prepare("DELETE FROM usage_uncertainty WHERE session_id=?").run(id);
      this.db.prepare("DELETE FROM events WHERE session_id=?").run(id);
      this.db.prepare("DELETE FROM sessions WHERE id=?").run(id);
      this.db.prepare("DELETE FROM annotations WHERE session_id=?").run(id);
      this.db
        .prepare("DELETE FROM pending_projection WHERE session_id=?")
        .run(id);
      this.audit("delete-monitor-session", id);
    });
  }
  createBinding(v: any) {
    if (
      !v.accountId ||
      !v.sourceId ||
      !v.from ||
      !v.to ||
      !Number.isFinite(Date.parse(v.from)) ||
      !Number.isFinite(Date.parse(v.to)) ||
      Date.parse(v.from) >= Date.parse(v.to)
    )
      throw Error("需要有效账号、来源与不重叠的时间范围");
    const account = this.db
      .prepare("SELECT provider FROM accounts WHERE id=?")
      .get(v.accountId) as { provider: string } | undefined;
    const source = this.db
      .prepare("SELECT json_extract(json,'$.kind') kind FROM sources WHERE id=?")
      .get(v.sourceId) as { kind: string | null } | undefined;
    if (
      account &&
      source &&
      account.provider !==
      (source.kind === "claude-code" ? "claude-code" : "codex")
    )
      throw Error("账号与来源属于不同平台，不能关联");
    if (
      this.db
        .prepare(
          "SELECT 1 FROM resolved_bindings WHERE source_id=? AND revoked=0 AND from_at<? AND to_at>?",
        )
        .get(
          v.sourceId,
          new Date(v.to).toISOString(),
          new Date(v.from).toISOString(),
        )
    )
      throw Error("绑定时间范围重叠");
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO bindings VALUES(?,?,?,?,?,?,0)")
      .run(
        id,
        v.accountId,
        v.sourceId,
        new Date(v.from).toISOString(),
        new Date(v.to).toISOString(),
        "manual",
      );
    this.audit("bind-account", id);
    return id;
  }
  accounts() {
    return {
      // Unbound probe IDs are observations, not user-created account identities.
      accounts: this.db
        .prepare(
          "SELECT id,label,provider FROM accounts WHERE evidence!='account_rpc_unbound'",
        )
        .all(),
      bindings: (this.db.prepare("SELECT * FROM resolved_bindings").all() as any[]).map(
        (b) => ({
          id: b.id,
          accountId: b.account_id,
          sourceId: b.source_id,
          from: b.from_at,
          to: b.to_at,
          evidence: b.evidence,
          revoked: !!b.revoked,
        }),
      ),
      devices: [{ id: this.getSetting("deviceId", "unknown"), label: "本机" }],
      environments: [
        {
          id: this.getSetting("environmentId", "unknown"),
          kind: process.platform === "win32" ? "windows-native" : "native",
          label: process.platform,
        },
      ],
    };
  }
  /** Caller must pause collection/sync. No raw events or sync identity/queues are reset. */
  async recomputeDerived(options: { backup?: boolean; force?: boolean } = {}) {
    const version = derivedProjectionVersion;
    if (
      !options.force &&
      this.getSetting("derivedProjectionVersion", 0) >= version
    )
      return {
        skipped: true,
        sessions: 0,
        backup: null as string | null,
        version,
      };
    const saved = options.backup === false ? null : await this.backup();
    const repair = this.getSetting<{
      version: number;
      priorRebuilding: boolean;
    } | null>("derivedProjectionRepair", null);
    const priorRebuilding =
      repair && repair.version <= version
        ? repair.priorRebuilding
        : this.getSetting("indexRebuilding", false);
    this.transaction(() => {
      this.setSetting("derivedProjectionRepair", { version, priorRebuilding });
      this.setSetting("indexRebuilding", true);
      this.db.exec(
        "INSERT OR IGNORE INTO pending_projection SELECT DISTINCT session_id FROM events WHERE session_id NOT IN (SELECT session_id FROM tombstones)",
      );
    });
    const count = (
      this.db.prepare("SELECT count(*) n FROM pending_projection").get() as any
    ).n as number;
    // A failure leaves the durable queue and upload pause in place for a safe retry.
    this.projectDirty();
    this.transaction(() => {
      this.setSetting("derivedProjectionVersion", version);
      this.setSetting("indexRebuilding", priorRebuilding);
      this.db
        .prepare("DELETE FROM settings WHERE key='derivedProjectionRepair'")
        .run();
      this.audit(`recompute-derived-v${version}`, String(count));
    });
    return { skipped: false, sessions: count, backup: saved, version };
  }
  resetIndex() {
    this.transaction(() => {
      this.db.exec(
        "INSERT INTO annotations SELECT id,notes,pinned FROM sessions WHERE true ON CONFLICT(session_id) DO UPDATE SET notes=excluded.notes,pinned=excluded.pinned; DELETE FROM events;DELETE FROM usage_points;DELETE FROM usage_uncertainty;DELETE FROM sessions;DELETE FROM cursors;DELETE FROM pending_projection;DELETE FROM outbox WHERE acked=0;",
      );
      this.dirty.clear();
      this.audit("rebuild-index", "preserved-annotations-bindings-tombstones");
    });
  }
  async backup() {
    const dir = path.join(this.dir, "backups");
    mkdirSync(dir, { recursive: true });
    const name = "monitor-" + Date.now() + ".sqlite";
    await backup(this.db, path.join(dir, name));
    this.audit("backup", name);
    return name;
  }
  diskBytes() {
    return ["", "-wal", "-shm"].reduce(
      (n, s) =>
        n + (existsSync(this.file + s) ? statSync(this.file + s).size : 0),
      0,
    );
  }
  close() {
    this.db.close();
  }
}
