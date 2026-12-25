// The latest and the recent observations of every quota window.
//
// Codex logs its quota with nearly every response, so the table soon holds tens
// of thousands of rows, of which a handful are shown. Rows are only ever added:
// each call reads the ones that came since the last call and keeps the rest.
import type { DatabaseSync } from "node:sqlite";
import { lookbackMinutes } from "./quota-forecast.js";
import type { Quota } from "./model.js";

type Observation = Quota & { displaySourceId?: string | null };
type Binding = { source_id: string; account_id: string; from_at: string; to_at: string };
type Row = { row: number; id: string; account_id: string | null; pool: string; window: string; observed_at: string; json: string };
export interface QuotaWindow {
  /** Observations of one account, or of one source while its account is unknown. */
  group: string;
  pool: string;
  window: string;
  /** The account a person assigned to the source at the time of the latest observation. */
  assigned: string | null;
  latest: Observation;
  count: number;
  /** Oldest first, as far back as the forecast looks. */
  recent: Observation[];
}

function groupOf(account: string | null, quota: Observation) {
  if (account && !/^unknown:/i.test(account)) return "account:" + account;
  if (quota.displaySourceId) return "observation:" + quota.displaySourceId;
  if (/^quota-probe:/i.test(quota.sourceId ?? "")) return "observation:legacy-local-quota-probe";
  return "observation:" + (quota.sourceId ?? "unknown");
}
const byTime = (a: Observation, b: Observation) => (a.observedAt < b.observedAt ? -1 : a.observedAt > b.observedAt ? 1 : 0);

export class QuotaHistory {
  private db: DatabaseSync | null = null;
  private assignments = "";
  private last: { row: number; id: string | null } = { row: 0, id: null };
  private windows = new Map<string, QuotaWindow>();

  /** Start over, after rows may have been replaced. */
  clear() {
    this.last = { row: 0, id: null };
    this.windows.clear();
  }
  read(db: DatabaseSync, now = Date.now()): QuotaWindow[] {
    const bindings = db
      .prepare("SELECT source_id,account_id,from_at,to_at FROM resolved_bindings WHERE revoked=0 AND evidence='manual' ORDER BY from_at DESC")
      .all() as unknown as Binding[];
    const assignments = JSON.stringify(bindings);
    const known = db.prepare("SELECT id FROM quotas WHERE rowid=?").get(this.last.row) as { id: string } | undefined;
    if (db !== this.db || assignments !== this.assignments || (known?.id ?? null) !== this.last.id) this.clear();
    this.db = db;
    this.assignments = assignments;
    const since = new Date(now - (lookbackMinutes + 1) * 60_000).toISOString();
    const rows = db.prepare("SELECT rowid row,* FROM quotas WHERE rowid>? ORDER BY rowid").all(this.last.row) as unknown as Row[];
    const changed = new Set<QuotaWindow>();
    for (const r of rows) {
      const quota = JSON.parse(r.json) as Observation;
      const assigned =
        bindings.find((b) => b.source_id === quota.sourceId && b.from_at <= r.observed_at && b.to_at > r.observed_at)?.account_id ?? null;
      const group = groupOf(assigned ?? r.account_id, quota);
      const key = JSON.stringify([group, r.pool, r.window]);
      let window = this.windows.get(key);
      if (!window) this.windows.set(key, (window = { group, pool: r.pool, window: r.window, assigned, latest: quota, count: 0, recent: [] }));
      window.count++;
      const { latest } = window;
      if (r.observed_at > latest.observedAt || (r.observed_at === latest.observedAt && r.id > latest.id)) {
        window.latest = quota;
        window.assigned = assigned;
      }
      if (r.observed_at >= since) {
        window.recent.push(quota);
        changed.add(window);
      }
      this.last = { row: r.row, id: r.id };
    }
    for (const window of changed) window.recent.sort(byTime);
    for (const window of this.windows.values()) {
      const old = window.recent.findIndex((q) => q.observedAt >= since);
      if (old) window.recent.splice(0, old < 0 ? window.recent.length : old);
    }
    return [...this.windows.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, window]) => window);
  }
}
