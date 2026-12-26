// HTTP surface of 「模型测试」, kept apart so server/index.ts only hands requests over.
import { axes, namesOnBoard, type Leaderboard } from "../core/leaderboard.js";
import { checkupRequests, waitMinutes } from "../core/model-checkup.js";
import { costPerPercent, estimateRun, localProbeSpan, matchingLocalSource, reasoningSignal, type Estimate, type QuotaPoint } from "../core/model-test-usage.js";
import type { Quota, Usage } from "../core/model.js";
import type { Store } from "../core/store.js";
import { estimateCost } from "../core/usage-report.js";
import { LeaderboardFile } from "./leaderboard.js";
import type { McpManager } from "./mcp-manager.js";
import { ModelCheckups, type CheckupSummary } from "./model-checkup.js";
import { codexAsk, codexModels, type CodexModel } from "./model-test-codex.js";

const dayMs = 24 * 3_600_000, lookBackDays = 30, weekMinutes = "10080";
const creatorOnly = (evidence: string) => ["session_creator_only", "database_creator_account_id", "session_header"].includes(evidence);
const keepFor = 10 * 60_000;
/** Holds on to a slow answer for a few minutes. A failure is asked again. */
function kept<T>(load: () => T) {
  let last: { at: number; value: T } | undefined;
  return () => {
    if (!last || Date.now() - last.at > keepFor) last = { at: Date.now(), value: load() };
    const { value } = last;
    if (value instanceof Promise) value.catch(() => { last = undefined; });
    return value;
  };
}

export type QuotaLeft = { percent: number; resetsAt: string };
export type LeaderboardView = Leaderboard & { axes: typeof axes; used: string[] };
export type CheckupList = { requests: number; waitMinutes: number; runs: CheckupSummary[] };

export class ModelTestRoutes {
  private checkups: ModelCheckups;
  private board: LeaderboardFile;
  private models: () => Promise<CodexModel[]> = kept(() => codexModels());
  constructor(dataDir: string, private store: Store, mcp: McpManager) {
    const servers = async () => (await mcp.scan()).servers.filter((s) => s.client === "codex").map((s) => s.name);
    this.checkups = new ModelCheckups(dataDir, codexAsk(servers));
    this.board = new LeaderboardFile(dataDir);
  }
  private since = () => new Date(Date.now() - lookBackDays * dayMs).toISOString();
  private costOf = (model: string) => {
    const price = this.store.priceLookup()(model)?.price;
    return (usage: Usage) => estimateCost(usage, price && { ...price, above: undefined });
  };
  private currentWeek() {
    // The latest log entry might be another account's, even after a login switch.
    const probe = this.store.getSetting<{ accountId?: string; sourceId?: string; lastSuccessAt?: string; failures?: number }>("quotaRefresh", {});
    if (!probe.sourceId || !probe.accountId || probe.failures || this.store.getSetting<string[]>("inactiveQuotaSources", []).includes(probe.sourceId)) return;
    return this.store.quotas().find((q) => q.pool === "codex" && q.window === weekMinutes && (q.provider ?? "codex") === "codex"
      && q.sourceId === probe.sourceId && q.observedAt === probe.lastSuccessAt && q.freshness === "fresh"
      && (q.accountId === probe.accountId || q.identityEvidence === "manual"));
  }
  // Re-evaluate when the user asks for an estimate. Both login and manual
  // assignments can change between confirmations, even within a minute.
  private perPercent(accountId: string) {
    const since = this.since();
    const bindings = this.store.db.prepare(`SELECT source_id source,account_id account,from_at start,to_at end FROM resolved_bindings
      WHERE revoked=0 AND evidence='manual' AND to_at>? ORDER BY from_at DESC`)
      .all(since) as { source: string; account: string; start: string; end: string }[];
    const assigned = (source: string, at: string) =>
      bindings.find((b) => b.source === source && b.start <= at && b.end > at)?.account;
    const history = this.store.db.prepare(`SELECT account_id accountId, json_extract(json,'$.sourceId') source, json_extract(json,'$.remainingPercent') remainingPercent,
      json_extract(json,'$.resetsAt') resetsAt, observed_at observedAt FROM quotas
      WHERE pool='codex' AND window=? AND observed_at>=? AND coalesce(json_extract(json,'$.provider'),'codex')='codex'`)
      .all(weekMinutes, since) as (QuotaPoint & { source: string })[];
    const quota = history.map((q) => ({ ...q, accountId: assigned(q.source, q.observedAt) ?? q.accountId })).filter((q) => q.accountId === accountId);
    if (quota.length < 2) return null;
    const points = this.store.db.prepare(`SELECT account_id accountId, occurred_at at, model, usage,
      json_extract(event_json,'$.sourceId') source, json_extract(event_json,'$.data.accountEvidence') evidence
      FROM usage_points WHERE occurred_at>=? AND json_extract(event_json,'$.provider')='codex'`)
      .all(since) as { accountId: string | null; at: string; model: string; usage: string; source: string; evidence: string }[];
    const costs = new Map<string, (usage: Usage) => number | null>();
    return costPerPercent(quota, points.flatMap((point) => {
      // Match SyncClient.wire: a session's creator does not prove who paid for this response.
      const billed = (creatorOnly(point.evidence) ? null : point.accountId) ?? assigned(point.source, point.at);
      if (billed !== accountId) return [];
      if (!costs.has(point.model)) costs.set(point.model, this.costOf(point.model));
      const cost = costs.get(point.model)!(JSON.parse(point.usage));
      return cost === null ? [] : [{ at: point.at, cost }];
    }));
  }
  // Never turn a login guard or a matching reset time into an account binding.
  // Use only the overlap of this probe run and one corroborating local log.
  private localRate(current: Quota & { displaySourceId?: string }): [number, number] | null {
    if (!current.accountId?.startsWith("unknown:codex:") || !current.displaySourceId) return null;
    const login = this.store.getSetting<{ sourceId?: string; accountId?: string; fingerprint?: string }>(
      "quotaIdentity:" + current.displaySourceId, {});
    if (login.sourceId !== current.sourceId || login.accountId !== current.accountId || !login.fingerprint?.startsWith("local-login:")) return null;
    const db = this.store.db, end = current.observedAt;
    const older = db.prepare(`SELECT json FROM quotas WHERE account_id=? AND pool='codex' AND window=?
      AND observed_at>=? AND observed_at<? ORDER BY observed_at DESC`)
      .all(current.accountId, weekMinutes, new Date(Date.parse(end) - 7 * dayMs).toISOString(), end);
    const span = localProbeSpan(current, older.map((q) => JSON.parse(String(q.json))));
    if (!span) return null;
    const start = span.probes[0].observedAt;
    const logs = db.prepare(`SELECT json FROM quotas WHERE account_id IS NOT ? AND pool='codex' AND window=?
      AND observed_at BETWEEN ? AND ? ORDER BY observed_at`).all(current.accountId, weekMinutes, start, end);
    const source = matchingLocalSource(span.probes, logs.map((q) => JSON.parse(String(q.json))));
    if (!source || db.prepare(`SELECT 1 FROM resolved_bindings WHERE revoked=0 AND source_id IN (?,?)
      AND from_at<=? AND to_at>? LIMIT 1`).get(current.sourceId, source, end, start)) return null;

    const prices = this.store.priceLookup(), creators = new Set<string>();
    let tokens = 0, priced = 0, cost = 0;
    const points = db.prepare(`SELECT account_id, model, usage, json_extract(event_json,'$.sourceId') source,
      json_extract(event_json,'$.data.accountEvidence') evidence FROM usage_points
      WHERE occurred_at>? AND occurred_at<=? AND json_extract(event_json,'$.provider')='codex'`);
    for (const p of points.iterate(start, end)) {
      if (p.source !== source || (p.account_id && !creatorOnly(String(p.evidence)))) return null;
      if (p.account_id) creators.add(String(p.account_id));
      if (creators.size > 1) return null;
      const usage: Usage = JSON.parse(String(p.usage)), price = prices(String(p.model))?.price;
      const amount = estimateCost(usage, price && { ...price, above: undefined });
      tokens += usage.total;
      if (amount !== null) { priced += usage.total; cost += amount; }
    }
    // Avoid calibrating on a small priced subset of the local workload.
    if (cost <= 0 || priced < 0.9 * tokens) return null;
    return [cost / span.drop, cost / span.drop];
  }
  private estimate(model: string, effort: string, drawing: boolean): Estimate & { left: QuotaLeft | null } {
    const current = this.currentWeek();
    const local = current && this.localRate(current);
    const rate = current?.accountId && !current.accountId.startsWith("unknown:") ? this.perPercent(current.accountId) : local ?? null;
    // A drawing is a much longer answer than the others.
    const estimate = estimateRun(checkupRequests + (drawing ? 3 : 0), this.checkups.measured(model, effort), this.costOf(model), rate);
    return {
      ...estimate,
      ...(local && estimate.percent && { localEstimate: true }),
      left: current?.resetsAt && typeof current.remainingPercent === "number"
        ? { percent: current.remainingPercent, resetsAt: current.resetsAt } : null,
    };
  }
  private withUsed(board: Leaderboard): LeaderboardView {
    const used = this.store.db.prepare("SELECT model FROM usage_points WHERE occurred_at>=? GROUP BY model ORDER BY count(*) DESC").all(this.since()) as { model: string }[];
    /** Models of the last 30 days that are on the list, the most used first. */
    return { axes, ...board, used: namesOnBoard(board, used.map((u) => String(u.model))) };
  }
  /** Undefined for an address that is not part of this tool. */
  async get(route: string, params: URLSearchParams): Promise<unknown> {
    switch (route) {
      case "": return { requests: checkupRequests, waitMinutes, runs: this.checkups.list() } satisfies CheckupList;
      case "/run": return this.checkups.detail(params.get("id"));
      case "/leaderboard": return this.withUsed(this.board.read());
      case "/models": return { models: await this.models() };
      case "/estimate": return this.estimate(params.get("model") ?? "", params.get("effort") ?? "", params.get("drawing") === "1");
      case "/signal": return {
        days: lookBackDays,
        rows: reasoningSignal(this.store.reportPoints(this.since(), "9999", "codex")
          // A checkpoint can add several responses together, so read its latest one instead.
          .flatMap((p) => {
            const usage = p.kind === "usage_response" ? p.usage : p.lastUsage;
            return usage ? [{ model: p.model, reasoning: Number(JSON.parse(usage).reasoning) || 0 }] : [];
          })),
      };
    }
  }
  async post(route: string, input: any): Promise<unknown> {
    switch (route) {
      case "/start": return this.checkups.create(input);
      case "/retry": return this.checkups.retry(input?.id);
      case "/stop": await this.checkups.stop(input?.id); return { ok: true };
      case "/delete": await this.checkups.remove(input?.id); return { ok: true };
      case "/leaderboard": return this.withUsed(await this.board.refresh());
    }
  }
  stop() { return this.checkups.stop(); }
}
