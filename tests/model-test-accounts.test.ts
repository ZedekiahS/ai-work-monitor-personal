import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Store } from "../core/store.js";
import { McpManager } from "../server/mcp-manager.js";
import { ModelTestRoutes, type QuotaLeft } from "../server/model-test-routes.js";
import { costPerPercent, type Estimate } from "../core/model-test-usage.js";
import { quotaIdentity } from "../collector/quota-identity.js";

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
  const usage = (accountId: string, cost: number, sourceId: string, accountEvidence?: string, seconds = -600, model = "demo") => {
    const time = at(seconds), id = sourceId + seconds;
    store.insert({
      id, upstreamId: id, provider: "codex", deviceId: "d", environmentId: "e", sourceId,
      sessionId: sourceId, turnId: "t", agentId: sourceId, accountId, projectId: "p", kind: "usage_response",
      occurredAt: time, observedAt: time, receivedAt: time, sequence: 1, schemaVersion: 1, evidence: "confirmed",
      data: { model, usage: { output: cost * 1000 }, accountEvidence },
    });
    store.projectDirty();
  };
  const estimate = async () => {
    const result = await routes.get("/estimate", new URLSearchParams({ model: "demo" })) as Estimate & { left: QuotaLeft | null };
    return { percent: result.percent, left: result.left?.percent ?? null };
  };
  return { store, at, quota, usage, estimate, routes };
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

function localSetup(t: TestContext, guard: string | null = "one-login") {
  const { store, at, usage, routes } = setup(t);
  const displaySourceId = "quota-probe:desktop";
  const { sourceId, accountId } = quotaIdentity(store, displaySourceId, null, guard);
  const add = (s: number, left: number, log?: string, offset = 0) => {
    const row = {
      id: (log ?? sourceId) + s, sourceId: log ?? sourceId, accountId: log ? "unknown:source:" + log : accountId,
      ...(!log && { displaySourceId }), identityEvidence: "unconfirmed" as const, window: "10080", pool: "codex",
      freshness: "fresh", observedAt: at(s), remainingPercent: left, resetsAt: at(86_400 + offset),
    };
    store.addQuota(row);
  };
  add(-300, 88); // No continuous observations between this and the current stretch.
  add(-140, 80);
  add(-75, 78);
  add(-10, 76);
  store.setSetting("quotaRefresh", { sourceId, accountId, lastSuccessAt: at(-10), failures: 0 });
  const logs = () => {
    add(-135, 80, "log", 2);
    add(-15, 76, "log");
  };
  usage("creator", 4, "log", "session_creator_only", -50);
  const estimate = async (model = "demo") =>
    await routes.get("/estimate", new URLSearchParams({ model })) as Estimate & { left: QuotaLeft | null };
  return { store, sourceId, displaySourceId, at, usage, add, logs, estimate };
}

test("未确认账号只用本次连续登录、同周同源的本机读数粗估，不更改账号归属", async (t) => {
  const { store, logs, usage, add, estimate } = localSetup(t);
  logs();
  // A response from a concurrent task can trail the probe by two points.
  add(-65, 80, "log");
  usage("another", 100, "other-log", "session_creator_only", -200);
  usage("creator", 0.2, "log", "session_creator_only", -100, "no-price");
  const result = await estimate();
  assert.deepEqual(result.percent, [8, 24]);
  assert.equal(result.localEstimate, true);
  assert.equal(result.left?.percent, 76);
  assert.equal((await estimate("no-price")).percent, null);
  assert.equal(store.db.prepare("SELECT count(*) n FROM bindings").get()?.n, 0);
  usage("creator", 20, "log", "session_creator_only", -95, "no-price");
  assert.equal((await estimate()).percent, null);
});

test("本机粗估要求有防切换标记、日志涵盖本段额度变化，切换登录后停止估算", async (t) => {
  const missing = localSetup(t, null);
  missing.logs();
  assert.equal((await missing.estimate()).percent, null);
  const { store, displaySourceId, add, logs, estimate } = localSetup(t);
  assert.equal((await estimate()).percent, null, "缺少同步日志");
  add(-70, 78, "log");
  add(-40, 76, "log");
  assert.equal((await estimate()).percent, null, "只覆盖了后半段");
  logs();
  assert.equal((await estimate()).localEstimate, true);
  quotaIdentity(store, displaySourceId, null, "changed");
  assert.equal((await estimate()).percent, null);
});

test("手动归属、采样中断、多个来源或冲突数据都不使用本机粗估", async (t) => {
  for (const conflict of ["binding", "probeBinding", "source", "balance", "reset", "gap", "payer", "creator"]) {
    const { store, sourceId, at, usage, add, logs, estimate } = localSetup(t);
    logs();
    if (conflict === "binding" || conflict === "probeBinding") store.createBinding({
      accountId: "creator", sourceId: conflict === "binding" ? "log" : sourceId, from: at(-130), to: at(-120),
    });
    if (conflict === "source") add(-100, 79, "second");
    if (conflict === "balance") add(-100, 15, "log");
    if (conflict === "reset") add(-100, 79, "log", 7200);
    if (conflict === "gap") store.db.prepare("DELETE FROM quotas WHERE observed_at=?").run(at(-75));
    if (conflict === "payer") usage("creator", 25, "log", "confirmed", -20);
    if (conflict === "creator") usage("other", 25, "log", "session_creator_only", -20);
    assert.equal((await estimate()).percent, null, conflict);
  }
});
