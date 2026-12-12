// Period rows for the usage report and the local price table used for the
// estimated cost. Token semantics follow usage_points: each point is the
// reconciled per-response delta (cumulative checkpoints already differenced),
// input includes cached reads (and Claude cache writes), output includes
// reasoning. Cross-checked against ccusage (MIT, ryoppippi) for Claude rows.
import type { Usage } from "./model.js";

export type Period = "day" | "week" | "month";
/** Higher rates for a response whose prompt (input incl. cached) exceeds `aboveTokens`. */
export interface PriceTier {
  aboveTokens: number;
  input: number;
  cachedInput: number | null;
  output: number;
}
export interface ModelPrice {
  model: string;
  /** An untouched built-in row remains a fallback when the user saves other prices. */
  useDefault?: true;
  /** Only on automatic prices; rows typed by the user are one flat rate. */
  above?: PriceTier;
  /** USD per million tokens. */
  input: number;
  cachedInput: number | null;
  confirmedLegacyRate?: true;
  output: number;
}
export interface ReportUsage extends Usage {
  /** Input and cached reads from the same points with usable cache evidence. */
  cacheKnownInput: number;
  cacheKnownRead: number;
}
export interface ReportRow extends ReportUsage {
  period: string;
  platform: string;
  /** Folder of the project when known, else its id. */
  projectKey: string;
  project: string;
  model: string;
}

/** Start of the UTC period that contains a YYYY-MM-DD day. Weeks start Monday. */
export function periodOf(day: string, period: Period) {
  if (period === "day") return day;
  if (period === "month") return day.slice(0, 7);
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

// Published first-party Claude API rates as of 2026-11; edit locally as needed.
// Haiku 5.5 is left out: its price rises past 100K-token prompts and its
// cache-read rate also depends on that tier. A flat row cannot express both.
export const defaultPrices: ModelPrice[] = [
  { model: "claude-opus-5-5", input: 4, cachedInput: 0.2, output: 20, useDefault: true },
  { model: "claude-sonnet-5-5", input: 2, cachedInput: 0.1, output: 10, useDefault: true },
];

// Saved tables from earlier releases included this prefilled row even when
// the user only edited another model. Other custom rates remain usable.
export function isLegacyHaikuRate(p: ModelPrice) {
  return p.model === "claude-haiku-5-5" && p.input === 0.1 && p.output === 0.5 && p.cachedInput === null;
}

export function validPrices(value: unknown): ModelPrice[] {
  if (!Array.isArray(value) || value.length > 200)
    throw Error("价格表需要是不超过 200 行的列表");
  const price = (v: unknown, label: string) => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 10000)
      throw Error(`${label}需要是 0–10000 之间的数字`);
    return v;
  };
  const seen = new Set<string>();
  return value.map((row: any) => {
    const model = typeof row?.model === "string" ? row.model.trim() : "";
    if (!model || model.length > 120) throw Error("模型名需要 1–120 字符");
    if (seen.has(model)) throw Error(`模型 ${model} 重复`);
    seen.add(model);
    if (row.useDefault === true) {
      const fallback = defaultPrices.find((p) => p.model === model);
      if (!fallback) throw Error(`模型 ${model} 没有内置价格`);
      return fallback;
    }
    return {
      model,
      input: price(row.input, "输入单价"),
      cachedInput:
        row.cachedInput === null || row.cachedInput === undefined
          ? null
          : price(row.cachedInput, "缓存读取单价"),
      output: price(row.output, "输出单价"),
      ...(isLegacyHaikuRate({ ...row, model }) && row.confirmedLegacyRate === true ? { confirmedLegacyRate: true as const } : {}),
    };
  });
}

/** A typed price that must not be used yet (the old prefilled Haiku row). */
export const pendingReview = (price: ModelPrice) => isLegacyHaikuRate(price) && !price.confirmedLegacyRate;

/** Estimated USD, or null when the model has no price. Not a bill. */
export function estimateCost(u: Usage, price: ModelPrice | undefined) {
  if (!price || pendingReview(price)) return null;
  // A tier is per response, so it applies only to a single response's usage.
  const rate = price.above && u.input > price.above.aboveTokens ? price.above : price;
  const cached = rate.cachedInput ?? rate.input;
  return (
    ((u.input - u.cached) * rate.input +
      u.cached * cached +
      u.output * rate.output) /
    1_000_000
  );
}
