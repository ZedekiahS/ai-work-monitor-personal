import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalogLookup, fetchCatalog, parseCatalog } from "../core/price-catalog.js";
import { estimateCost, validPrices } from "../core/usage-report.js";
import { Store } from "../core/store.js";
import { PriceUpdater } from "../collector/price-updater.js";
import { parseLine } from "../collector/codex.js";

// Shapes copied from LiteLLM's model_prices_and_context_window.json.
const sample = {
  sample_spec: { input_cost_per_token: 0, output_cost_per_token: 0, mode: "one of: chat, embedding", litellm_provider: "one of https://docs.litellm.ai/docs/providers" },
  "gpt-5.5": {
    litellm_provider: "openai", mode: "chat",
    input_cost_per_token: 5e-6, cache_read_input_token_cost: 5e-7, output_cost_per_token: 3e-5,
    input_cost_per_token_above_272k_tokens: 1e-5, cache_read_input_token_cost_above_272k_tokens: 1e-6,
    output_cost_per_token_above_272k_tokens: 4.5e-5, input_cost_per_token_batches: 2.5e-6,
  },
  "claude-haiku-5-5": {
    litellm_provider: "anthropic", mode: "chat",
    input_cost_per_token: 1e-7, cache_read_input_token_cost: 1e-8, output_cost_per_token: 5e-7,
    input_cost_per_token_above_100k_tokens: 5e-7, output_cost_per_token_above_100k_tokens: 2.5e-6,
    cache_read_input_token_cost_above_100k_tokens: 5e-8, input_cost_per_token_above_100k_tokens_batches: 2.5e-7,
  },
  "openai/gpt-5.5": { litellm_provider: "openai", mode: "chat", input_cost_per_token: 1, output_cost_per_token: 1 },
  "amazon.nova": { litellm_provider: "bedrock_converse", mode: "chat", input_cost_per_token: 1, output_cost_per_token: 1 },
  "text-embedding-3": { litellm_provider: "openai", mode: "embedding", input_cost_per_token: 1e-7, output_cost_per_token: 0 },
};

test("the LiteLLM list becomes per-million standard rates with one long-prompt tier", () => {
  const prices = parseCatalog(sample);
  assert.deepEqual(prices.map((p) => p.model), ["claude-haiku-5-5", "gpt-5.5"]);
  const gpt = prices.find((p) => p.model === "gpt-5.5")!;
  assert.deepEqual(gpt, {
    model: "gpt-5.5", input: 5, cachedInput: 0.5, output: 30,
    above: { aboveTokens: 272_000, input: 10, cachedInput: 1, output: 45 },
  });
  assert.throws(() => parseCatalog([]), /格式/);
  assert.throws(() => parseCatalog({}), /没有可用/);
});

test("names match exactly, then without a provider prefix or a release date", () => {
  const find = catalogLookup(parseCatalog(sample));
  assert.equal(find("gpt-5.5")?.input, 5);
  assert.equal(find("GPT-5.5")?.input, 5);
  assert.equal(find("openai/gpt-5.5")?.input, 5);
  assert.equal(find("gpt-5.5-2026-04-23")?.input, 5);
  assert.equal(find("claude-haiku-5-5-20261001")?.input, 0.1);
  assert.equal(find("gpt-5.5-codex"), undefined);
  assert.equal(find(""), undefined);
});

test("a tier applies to a response whose prompt crosses it", () => {
  const haiku = parseCatalog(sample).find((p) => p.model === "claude-haiku-5-5")!;
  const u = (input: number) => ({ input, cached: 0, output: 1_000_000, reasoning: 0, total: input + 1_000_000 });
  assert.equal(estimateCost(u(100_000), haiku), 0.01 + 0.5);
  assert.equal(estimateCost(u(200_000), haiku), 0.1 + 2.5);
  // Typed prices never carry a tier.
  assert.equal(validPrices([{ ...haiku }])[0].above, undefined);
});

test("a known single-response checkpoint uses the tier in reports and daily budget alerts", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-checkpoint-price-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const model = "openai/gpt-5.5", now = new Date(2026, 11, 1, 12);
  const ctx = { deviceId: "d", environmentId: "e", sourceId: "src", sessionId: "s", model,
    projectId: "p", accountId: null, turnId: null, cutoff: null, forked: false, hasResponseUsage: false };
  const count = (input: number, output = 0) => ({ input_tokens: input, output_tokens: output, cached_input_tokens: 0 });
  let seq = 0;
  function record(type: string, payload: object) {
    const e = parseLine(JSON.stringify({ type, payload, timestamp: now.toISOString() }), ctx, ++seq);
    assert.ok(e);
    store.insert(e);
  }
  record("session_meta", { id: "s", cwd: dir });
  record("turn_context", { turn_id: "t", model });
  record("event_msg", { type: "token_count", info: { total_token_usage: count(300000), last_token_usage: count(300000) } });
  store.projectDirty();
  store.setSetting("priceCatalog", { prices: parseCatalog(sample) });
  store.setSetting("alerts", { quota: false, dailyBudgetUsd: 2.5 });
  const report = store.usageReport();
  assert.equal(report.rows[0].cost, 3);
  assert.equal(report.autoPrices.find(p => p.model === model)?.input, 5);
  assert.match(store.checkAlerts(now.getTime())[0].body, /\$3\.00/);
  assert.deepEqual(store.checkAlerts(now.getTime()), []);

  // Same input alone is insufficient: the delta includes an earlier response's output.
  record("event_msg", { type: "token_count", info: { total_token_usage: count(600000, 100), last_token_usage: count(300000, 5) } });
  store.projectDirty();
  assert.ok(Math.abs(store.usageReport().rows[0].cost! - 4.503) < 1e-9);
  // A mixed residual could accidentally equal the last response in every counter.
  store.db.prepare("UPDATE usage_points SET event_json=json_set(event_json,'$.data.usageBasis','mixed_coverage_lower_bound')").run();
  assert.ok(Math.abs(store.usageReport().rows[0].cost! - 3.003) < 1e-9);
});

test("a catalog update replaces built-in rates but preserves explicit rates, even at the old default", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-price-source-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const model = "claude-sonnet-5-5";
  const lookup = () => store.priceLookup()(model);
  assert.equal(lookup()?.source, "builtin");
  const defaults = store.usageReport().prices;
  store.setSetting("priceCatalog", { prices: [{ model, input: 8, cachedInput: 1, output: 16 }] });
  assert.equal(lookup()?.price.input, 8);
  store.setSetting("priceTable", validPrices([...defaults, { model: "custom", input: 1, output: 2 }]));
  assert.equal(lookup()?.source, "auto");
  store.setSetting("autoPrices", false);
  assert.equal(lookup()?.price.input, 2);
  assert.equal(lookup()?.source, "builtin");
  store.setSetting("autoPrices", true);
  store.setSetting("priceTable", [{ model, input: 2, cachedInput: 0.1, output: 10 }]);
  assert.equal(lookup()?.source, "manual");
  assert.equal(lookup()?.price.input, 2);
});

test("download falls back to the mirror and reports both failures", async () => {
  const seen: string[] = [];
  const ok = async (url: any) => {
    seen.push(String(url));
    if (seen.length === 1) return new Response("no", { status: 503 });
    return Response.json(sample);
  };
  const catalog = await fetchCatalog(ok as typeof fetch, ["https://a.example/x.json", "https://b.example/x.json"]);
  assert.equal(catalog.source, "https://b.example/x.json");
  assert.equal(catalog.prices.length, 2);
  const fail = async () => { throw Error("offline"); };
  await assert.rejects(fetchCatalog(fail as typeof fetch, ["https://a.example/x.json", "https://b.example/x.json"]),
    /a\.example: offline；b\.example: offline/);
});

test("report: typed prices win, other models use automatic prices, tiers per response", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-auto-price-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const at = "2026-12-01T04:00:00.000Z";
  store.db.prepare("INSERT INTO sessions(id,title,project,project_id,model,source_id,started_at,updated_at,state,evidence,usage) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run("s", "t", "p", "p", "gpt-5.5", "src", at, at, "completed", "confirmed", "{}");
  const point = store.db.prepare("INSERT INTO usage_points VALUES(?,?,?,?,?,?,?,?)");
  const add = (id: string, model: string, input: number, kind = "usage_response") => point.run(id, "s", at, model, "p", null,
    JSON.stringify({ input, cached: 0, output: 0, reasoning: 0, total: input }), JSON.stringify({ provider: "codex", kind }));
  add("a", "gpt-5.5", 100_000); // 0.5
  add("b", "gpt-5.5", 300_000); // above 272k: 3
  add("c", "mystery", 1_000);
  // A checkpoint delta may sum several prompts, so no tier: 300K at the base rate is 1.5.
  add("d", "gpt-5.5", 300_000, "usage_snapshot");
  const cost = () => Object.fromEntries(store.usageReport().rows.map((r: any) => [r.model, [r.cost, r.priceSource]]));
  assert.deepEqual(cost(), { "gpt-5.5": [null, null], mystery: [null, null] });

  let calls = 0;
  const updater = new PriceUpdater(store, () => calls++, (async () => Response.json(sample)) as typeof fetch);
  assert.equal(updater.stale(), true);
  await updater.refresh();
  assert.equal(calls, 1);
  assert.equal(updater.stale(), false);
  assert.deepEqual(cost(), { "gpt-5.5": [5, "auto"], mystery: [null, null] });
  assert.deepEqual(store.usageReport().autoPrices.map((p) => p.model), ["gpt-5.5"]);
  assert.equal(store.usageReport().catalog.count, 2);

  store.setSetting("priceTable", validPrices([{ model: "gpt-5.5", input: 1, cachedInput: null, output: 1 }]));
  assert.deepEqual(cost()["gpt-5.5"], [0.7, "manual"]);

  store.setSetting("priceTable", []);
  store.setSetting("autoPrices", false);
  assert.deepEqual(cost()["gpt-5.5"], [null, null]);
  assert.equal(updater.stale(), false);

  // A failed download keeps the cached list and waits before trying again.
  store.setSetting("autoPrices", true);
  store.setSetting("priceCatalog", { ...store.getSetting<any>("priceCatalog", null), fetchedAt: "2026-01-01T00:00:00.000Z" });
  const broken = new PriceUpdater(store, () => {}, (async () => { throw Error("offline"); }) as typeof fetch);
  assert.equal(broken.stale(), true);
  await assert.rejects(broken.refresh(), /offline/);
  assert.equal(store.priceCatalogStatus().count, 2);
  assert.match(store.priceCatalogStatus().lastError!, /offline/);
  assert.equal(broken.stale(), false);
  assert.deepEqual(cost()["gpt-5.5"], [5, "auto"]);
});
