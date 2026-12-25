// HTTP surface of 「模型测试」, kept apart so server/index.ts only hands requests over.
import { costPerPercent, estimateRun, reasoningSignal, type Estimate, type QuotaPoint } from "../core/model-test-usage.js";
import { perDimension } from "../core/model-test.js";
import type { Usage } from "../core/model.js";
import type { Store } from "../core/store.js";
import { estimateCost } from "../core/usage-report.js";
import type { McpManager } from "./mcp-manager.js";
import { codexAsk, codexModels, type CodexModel } from "./model-test-codex.js";
import { runCode } from "./model-test-sandbox.js";
import { ModelTests } from "./model-test.js";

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

export class ModelTestRoutes {
  private tests: ModelTests;
  private models: () => Promise<CodexModel[]> = kept(() => codexModels());
  constructor(dataDir: string, private store: Store, mcp: McpManager, tests?: ModelTests) {
    const servers = async () => (await mcp.scan()).servers.filter((s) => s.client === "codex").map((s) => s.name);
    this.tests = tests ?? new ModelTests(dataDir, codexAsk(servers), runCode());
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
  private estimate(model: string, effort: string, parts: number): Estimate {
    return estimateRun(parts, perDimension, this.tests.measured(model, effort), this.costOf(model), this.perPercent());
  }
  /** Undefined for an address that is not part of this tool. */
  async get(route: string, params: URLSearchParams): Promise<unknown> {
    switch (route) {
      case "": return this.tests.list();
      case "/run": return this.tests.detail(params.get("id"));
      case "/prompt": return { prompt: this.tests.prompt(params.get("id"), params.get("part")) };
      case "/models": return { models: await this.models() };
      case "/estimate": return this.estimate(params.get("model") ?? "", params.get("effort") ?? "", Math.min(6, Math.max(0, Number(params.get("parts")) || 0)));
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
      case "/start": return this.tests.create(input);
      case "/retry": return this.tests.retry(input?.id);
      case "/answer": return this.tests.paste(input?.id, input?.part, input?.text);
      case "/checks": return this.tests.setChecks(input?.id, input?.checks);
      case "/stop": await this.tests.stop(input?.id); return { ok: true };
      case "/delete": await this.tests.remove(input?.id); return { ok: true };
    }
  }
  stop() { return this.tests.stop(); }
}
