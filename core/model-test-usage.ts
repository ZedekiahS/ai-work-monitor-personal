// What 「模型测试」 reads from usage already recorded: how much weekly quota a run
// may take, and whether reasoning keeps stopping at one exact length.
import { stuckAt } from "./model-checkup.js";
import type { Usage } from "./model.js";

export type SignalRow = {
  model: string;
  /** Responses that reasoned for at least `stuckAt` tokens. */
  long: number;
  /** Of those, the ones that stopped at exactly `stuckAt`. */
  stuck: number;
  verdict: "few" | "watch" | "normal";
};
export const signalNeeds = 50;
export function reasoningSignal(points: Iterable<{ model: string; reasoning: number }>): SignalRow[] {
  const rows = new Map<string, { long: number; stuck: number }>();
  for (const { model, reasoning } of points) {
    if (reasoning < stuckAt) continue;
    const row = rows.get(model) ?? { long: 0, stuck: 0 };
    row.long++;
    if (reasoning === stuckAt) row.stuck++;
    rows.set(model, row);
  }
  return [...rows].map(([model, { long, stuck }]) => ({
    model, long, stuck, verdict: (long < signalNeeds ? "few" : stuck / long >= 0.2 ? "watch" : "normal") as SignalRow["verdict"],
  })).sort((a, b) => b.long - a.long);
}

export type QuotaPoint = { accountId: string | null; remainingPercent: number | null; resetsAt: string | null; observedAt: string };
/**
 * Both inputs must belong to one billing account. A rate across different
 * accounts is meaningless even if their weekly windows reset together.
 */
export function costPerPercent(quota: QuotaPoint[], costs: { at: string; cost: number }[]): [number, number] | null {
  const accountId = quota[0]?.accountId;
  if (!accountId || accountId.startsWith("unknown:") || quota.some((q) => q.accountId !== accountId)) return null;
  const stretches = new Map<string, { from: QuotaPoint; to: QuotaPoint }>();
  for (const q of [...quota].sort((a, b) => a.observedAt.localeCompare(b.observedAt))) {
    if (typeof q.remainingPercent !== "number" || !q.resetsAt) continue;
    // The same reset time can differ by seconds between reports.
    const key = `${q.accountId}:${Math.round(Date.parse(q.resetsAt) / 3_600_000)}`, known = stretches.get(key);
    if (known) known.to = q;
    else stretches.set(key, { from: q, to: q });
  }
  const values: number[] = [];
  for (const { from, to } of stretches.values()) {
    const used = from.remainingPercent! - to.remainingPercent!;
    // Whole percents only, so a short stretch says little.
    if (used < 3) continue;
    const cost = costs.reduce((sum, c) => (c.at > from.observedAt && c.at <= to.observedAt ? sum + c.cost : sum), 0);
    if (cost > 0) values.push(cost / used);
  }
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  // Use on other devices makes some stretches look cheap, so leave out the edges.
  const at = (share: number) => values[Math.round((values.length - 1) * share)];
  return [at(0.25), at(0.75)];
}

/** Output tokens of one request when this model has not been measured yet. */
const guessedPerRequest = [1_000, 3_000] as const;
/** Codex's own instructions come with every request. */
const inputPerRequest = 14_000;
export type Estimate = {
  output: [number, number];
  /** Share of the weekly quota, or null when it cannot be worked out. */
  percent: [number, number] | null;
  /** True when earlier check-ups of the same model and effort give the figure. */
  measured: boolean;
};
export function estimateRun(
  requests: number, earlier: Usage[], costOf: (usage: Usage) => number | null, perPercent: [number, number] | null,
): Estimate {
  const mean = earlier.reduce((sum, u) => sum + u.output, 0) / earlier.length;
  const each = earlier.length ? [mean * 0.7, mean * 1.4] : guessedPerRequest;
  const input = inputPerRequest * requests, output: [number, number] = [Math.round(each[0] * requests), Math.round(each[1] * requests)];
  const cost = output.map((o) => costOf({ input, cached: 0, output: o, reasoning: 0, total: input + o }));
  return {
    output,
    percent: perPercent && cost[0] !== null && cost[1] !== null ? [cost[0] / perPercent[1], cost[1] / perPercent[0]] : null,
    measured: earlier.length > 0,
  };
}
