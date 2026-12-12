// Automatic model prices from LiteLLM's public price list
// (BerriAI/litellm model_prices_and_context_window.json, MIT). The list is
// downloaded at most once a day and cached in settings; prices the user
// typed into the local price table always win over it.
import type { ModelPrice, PriceTier } from "./usage-report.js";

export interface PriceCatalog {
  /** Where the list came from (URL). */
  source: string;
  fetchedAt: string;
  prices: ModelPrice[];
}
export interface PriceCatalogStatus {
  enabled: boolean;
  source: string | null;
  fetchedAt: string | null;
  count: number;
  lastAttemptAt: string | null;
  lastError: string | null;
}

/** GitHub first; jsDelivr serves the same file where GitHub raw is unreachable. */
export const catalogUrls = [
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",
  "https://cdn.jsdelivr.net/gh/BerriAI/litellm@main/model_prices_and_context_window.json",
];
/** Providers whose bare model names match what Codex and Claude Code log. */
const providers = new Set(["openai", "anthropic", "deepseek", "gemini", "moonshot", "xai", "mistral", "volcengine"]);
export const catalogMaxAgeMs = 24 * 60 * 60 * 1000;

const perMillion = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v * 1e6 * 1e6) / 1e6 : null;

/** Standard (not batch, flex or priority) chat rates, USD per million tokens. */
export function parseCatalog(raw: unknown): ModelPrice[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("价格列表格式不对");
  const out: ModelPrice[] = [];
  for (const [model, v] of Object.entries(raw as Record<string, any>)) {
    if (model.includes("/") || model.length > 120 || !v || typeof v !== "object") continue;
    if (!providers.has(v.litellm_provider) || !["chat", "responses"].includes(v.mode)) continue;
    const input = perMillion(v.input_cost_per_token), output = perMillion(v.output_cost_per_token);
    if (input === null || output === null) continue;
    const price: ModelPrice = { model, input, cachedInput: perMillion(v.cache_read_input_token_cost), output };
    // One long-prompt tier, as LiteLLM names it: input_cost_per_token_above_<N>k_tokens.
    const tierKey = Object.keys(v).find((k) => /^input_cost_per_token_above_\d+k_tokens$/.test(k));
    if (tierKey) {
      const suffix = tierKey.slice("input_cost_per_token".length);
      const tier: PriceTier = {
        aboveTokens: Number(suffix.match(/\d+/)![0]) * 1000,
        input: perMillion(v[tierKey]) ?? input,
        cachedInput: perMillion(v["cache_read_input_token_cost" + suffix]) ?? price.cachedInput,
        output: perMillion(v["output_cost_per_token" + suffix]) ?? output,
      };
      price.above = tier;
    }
    out.push(price);
  }
  if (!out.length) throw Error("价格列表里没有可用的模型");
  return out.sort((a, b) => a.model.localeCompare(b.model));
}

/**
 * The catalog price for a logged model name: exact first, then without a
 * provider prefix or a trailing release date (gpt-5.5-2026-04-23, claude-x-20260101).
 */
export function catalogLookup(prices: ModelPrice[]) {
  const byModel = new Map(prices.map((p) => [p.model.toLowerCase(), p]));
  return (model: string): ModelPrice | undefined => {
    const name = model.trim().toLowerCase();
    if (!name) return undefined;
    const bare = name.replace(/^[a-z0-9_-]+\//, "");
    return byModel.get(name) ?? byModel.get(bare) ??
      byModel.get(bare.replace(/-(\d{4}-\d{2}-\d{2}|\d{8})$/, ""));
  };
}

export async function fetchCatalog(
  fetcher: typeof fetch = fetch,
  urls = catalogUrls,
): Promise<PriceCatalog> {
  const errors: string[] = [];
  for (const url of urls) {
    try {
      const res = await fetcher(url, { signal: AbortSignal.timeout(30_000), headers: { accept: "application/json" } });
      if (!res.ok) throw Error(`HTTP ${res.status}`);
      return { source: url, fetchedAt: new Date().toISOString(), prices: parseCatalog(await res.json()) };
    } catch (error) {
      errors.push(`${new URL(url).host}: ${(error as Error).message}`);
    }
  }
  throw Error("价格列表下载失败（" + errors.join("；") + "）");
}
