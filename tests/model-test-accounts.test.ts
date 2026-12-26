import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Store } from "../core/store.js";
import { McpManager } from "../server/mcp-manager.js";
import { ModelTestRoutes, type QuotaLeft } from "../server/model-test-routes.js";
import { costPerPercent, type Estimate } from "../core/model-test-usage.js";

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-checkup-accounts-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const routes = new ModelTestRoutes(dir, store, new McpManager(dir, { home: dir, env: {} }));
  store.setSetting("priceTable", [{ model: "demo", input: 0, cachedInput: 0, output: 1000 }]);
  const now = Date.now(), at = (seconds: number) => new Date(now + seconds * 1000).toISOString(), resetsAt = at(86_400);
  const quota = (accountId: string, end: number, remaining: number) => {
    const sourceId = "probe-" + accountId;
    for (const seconds of [-3600, end]) store.addQuota({
      id: accountId + seconds, accountId, sourceId, window: "10080", pool: "codex", freshness: "fresh",
      observedAt: at(seconds), remainingPercent: seconds === end ? remaining : remaining + 10, resetsAt,
    });
    return { sourceId, accountId, lastSuccessAt: at(end), failures: 0 };
  };
  const usage = (accountId: string, cost: number, sourceId: string, accountEvidence?: string) => {
    const time = at(-600);
    store.insert({
      id: sourceId, upstreamId: sourceId, provider: "codex", deviceId: "d", environmentId: "e", sourceId,
      sessionId: sourceId, turnId: "t", agentId: sourceId, accountId, projectId: "p", kind: "usage_response",
      occurredAt: time, observedAt: time, receivedAt: time, sequence: 1, schemaVersion: 1, evidence: "confirmed",
      data: { model: "demo", usage: { output: cost * 1000 }, accountEvidence },
    });
    store.projectDirty();
  };
  const estimate = async () => {
    const result = await routes.get("/estimate", new URLSearchParams({ model: "demo" })) as Estimate & { left: QuotaLeft | null };
    return { percent: result.percent, left: result.left?.percent ?? null };
  };
  return { store, at, quota, usage, estimate };
}

test("周额度换算拒绝混合账号或身份不明的历史记录", () => {
  const quota = (accountId: string) => [0, 1].map((day) => ({
    accountId, observedAt: `2026-12-0${day + 1}T00:00:00Z`, remainingPercent: 100 - day * 10, resetsAt: "2026-12-08T00:00:00Z",
  }));
  const costs = [{ at: "2026-12-01T06:00:00Z", cost: 100 }];
  assert.equal(costPerPercent([...quota("a"), ...quota("b")], costs), null);
  assert.equal(costPerPercent(quota("unknown:source:x"), costs), null);
});

test("体检估算按当前探针隔离两个同时消耗周额度的账号，切换立即生效", async (t) => {
  const { store, quota, usage, estimate } = setup(t);
  const a = quota("a", -30, 80), b = quota("b", -10, 20);
  usage("a", 10, "a");
  usage("b", 90, "b");
  // Each account spent 10% in the same hour. The check-up itself costs $8–24.
  store.setSetting("quotaRefresh", a);
  assert.deepEqual(await estimate(), { percent: [8, 24], left: 80 });
  store.setSetting("quotaRefresh", b);
  assert.deepEqual(await estimate(), { percent: [8 / 9, 24 / 9], left: 20 });
});

test("体检估算不冒用其他账号、已失效的探针或失败前的余额", async (t) => {
  const { store, quota, usage, estimate } = setup(t);
  const a = quota("a", -10, 80), stale = quota("b", -300, 40);
  usage("a", 10, "a");
  for (const probe of [{}, stale, { ...a, failures: 1 }, { ...a, sourceId: "another" }]) {
    store.setSetting("quotaRefresh", probe);
    assert.deepEqual(await estimate(), { percent: null, left: null });
  }
  store.setSetting("quotaRefresh", a);
  store.setSetting("inactiveQuotaSources", [a.sourceId]);
  assert.deepEqual(await estimate(), { percent: null, left: null });
});

test("会话创建者不代表付费账号，额度和用量按发生时有效的手动绑定归属", async (t) => {
  const { store, at, quota, usage, estimate } = setup(t);
  const active = quota("unknown:codex:local", -10, 70);
  store.setSetting("quotaRefresh", active);
  usage("a", 50, "creator", "session_creator_only");
  usage("b", 10, "log", "database_creator_account_id");
  usage("a", 30, "legacy", "session_header");
  // A fresh reading can be shown directly even when it cannot be joined to usage.
  assert.deepEqual(await estimate(), { percent: null, left: 70 });
  store.createBinding({ accountId: "a", sourceId: active.sourceId, from: at(-3600), to: at(60) });
  assert.deepEqual(await estimate(), { percent: null, left: 70 });
  store.createBinding({ accountId: "a", sourceId: "creator", from: at(-700), to: at(-600) });
  const mapping = store.createBinding({ accountId: "a", sourceId: "log", from: at(-600), to: at(-500) });
  assert.deepEqual(await estimate(), { percent: [8, 24], left: 70 });
  store.db.prepare("UPDATE bindings SET revoked=1 WHERE id=?").run(mapping);
  assert.deepEqual(await estimate(), { percent: null, left: 70 });
});
