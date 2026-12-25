// HTTP surface of 「模型测试」, kept apart so server/index.ts only hands requests over.
import { axes, namesOnBoard, type Leaderboard } from "../core/leaderboard.js";
import { checkupRequests, waitMinutes } from "../core/model-checkup.js";
import { costPerPercent, estimateRun, reasoningSignal, type Estimate, type QuotaPoint } from "../core/model-test-usage.js";
import type { Usage } from "../core/model.js";
import type { Store } from "../core/store.js";
import { estimateCost } from "../core/usage-report.js";
import { LeaderboardFile } from "./leaderboard.js";
import type { McpManager } from "./mcp-manager.js";
import { ModelCheckups, type CheckupSummary } from "./model-checkup.js";
import { codexAsk, codexModels, type CodexModel } from "./model-test-codex.js";

const dayMs = 24 * 3_600_000, lookBackDays = 30, weekMinutes = "10080";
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
  private perPercent = kept(() => {
    const quota = this.store.db.prepare(`SELECT account_id accountId, json_extract(json,'$.remainingPercent') remainingPercent,
      json_extract(json,'$.resetsAt') resetsAt, observed_at observedAt FROM quotas
      WHERE pool='codex' AND window=? AND observed_at>=? AND coalesce(json_extract(json,'$.provider'),'codex')='codex'`)
      .all(weekMinutes, this.since()) as QuotaPoint[];
    if (!quota.length) return null;
    const costs = new Map<string, (usage: Usage) => number | null>();
    return costPerPercent(quota, this.store.reportPoints(this.since(), "9999", "codex").flatMap((point) => {
      if (!costs.has(point.model)) costs.set(point.model, this.costOf(point.model));
      const cost = costs.get(point.model)!(JSON.parse(point.usage));
      return cost === null ? [] : [{ at: point.at, cost }];
    }));
  });
  private estimate(model: string, effort: string, drawing: boolean): Estimate & { left: QuotaLeft | null } {
    const left = this.store.db.prepare(`SELECT json_extract(json,'$.remainingPercent') percent, json_extract(json,'$.resetsAt') resetsAt FROM quotas
      WHERE pool='codex' AND window=? AND coalesce(json_extract(json,'$.provider'),'codex')='codex' ORDER BY observed_at DESC LIMIT 1`).get(weekMinutes) as QuotaLeft | undefined;
    return {
      // A drawing is a much longer answer than the others.
      ...estimateRun(checkupRequests + (drawing ? 3 : 0), this.checkups.measured(model, effort), this.costOf(model), this.perPercent()),
      // A figure from before the reset says nothing about now.
      left: left && typeof left.percent === "number" && Date.parse(left.resetsAt ?? "") > Date.now() ? left : null,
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
