import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../core/store.js";
import {
  ClaudeQuotaImporter,
  claudeQuotaSnapshots,
} from "../collector/claude-quota.js";

const org = "7d75a43b-1036-4368-91c9-c90ffd7152da";

test("过期后读取 Claude 用量面板，区分已用和剩余，不写进账号历史，文件恢复后优先采用文件", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awm-claude-meter-"));
  const store = new Store(path.join(dir, "data"));
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, "plan-usage-history.json");
  const write = (t: number) => fs.writeFileSync(file, JSON.stringify({ version: 2, samples: [{ t, org, u: { fh: 0, sd: 52 } }] }));
  write(Date.now() - 21 * 3600_000);
  let reads = 0, sample: unknown = { fh: 59, sd: 31, fable: 48 };
  const importer = new ClaudeQuotaImporter(store, () => {}, () => [dir], async () => { reads++; return sample; });
  const current = () => store.quotas().filter(q => q.freshness === "fresh").map(q => [q.window, q.remainingPercent]).sort();
  await importer.refresh();
  assert.deepEqual(current(), [["10080", 69], ["300", 41]]);
  assert.equal(store.pets().find(p => p.id === "claude")?.quota?.remaining, 41);
  assert.equal(store.usage().quotaHistory.length, 2);
  assert.ok(store.quotas().filter(q => q.freshness === "fresh").every(q => !q.accountId));
  sample = { fh: 100, sd: -1 };
  await importer.refresh();
  assert.deepEqual(current(), [["300", 0]]);
  sample = { fh: "59", sd: 120, fable: 22 };
  await importer.refresh();
  assert.deepEqual(current(), []);
  sample = { fh: 59, sd: 31 };
  await importer.refresh();
  write(Date.now());
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  await importer.refresh();
  assert.equal(reads, 4);
  assert.deepEqual(current(), [["10080", 48], ["300", 100]]);
  assert.ok(store.quotas().every(q => q.accountId));
});

test("面板读取只运行一次，停采后不接收迟到的额度", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awm-meter-stop-"));
  const store = new Store(dir);
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  let reads = 0;
  const sample = Promise.withResolvers<unknown>();
  const importer = new ClaudeQuotaImporter(store, () => {}, () => [], () => { reads++; return sample.promise; });
  const a = importer.refresh(), b = importer.refresh();
  importer.stop();
  sample.resolve({ fh: 10, sd: 20 });
  await Promise.all([a, b]);
  assert.equal(reads, 1);
  assert.equal(store.quotas().length, 0);
});

test("点刷新后有时间展开面板，后续读取失败不沿用旧百分比，停止采集取消补读", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awm-meter-retry-"));
  const store = new Store(dir);
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  let reads = 0;
  const importer = new ClaudeQuotaImporter(store, () => {}, () => [], async () => {
    reads++;
    if (reads === 3) throw Error("window closed");
    return reads === 2 ? { fh: 60, sd: 31 } : { fh: 60 };
  });
  t.after(() => importer.stop());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await importer.refresh();
  assert.equal(importer.followUp(), true);
  t.mock.timers.tick(12000);
  await importer.refresh();
  assert.equal(store.quotas().find(q => q.window === "10080")?.remainingPercent, 69);
  assert.equal(importer.followUp(), false);
  await importer.refresh();
  assert.equal(store.quotas().length, 0);
  await importer.refresh();
  assert.equal(importer.followUp(), true);
  importer.stop();
  t.mock.timers.tick(12000);
  assert.equal(reads, 4);
});

test("Claude desktop samples become 5-hour and 7-day remaining quotas", () => {
  const quotas = claudeQuotaSnapshots(
    JSON.stringify({
      version: 2,
      samples: [
        { t: 1_796_338_537_615, org, u: { fh: 12, sd: 33 } },
        { t: 1_796_338_600_000, org, u: { fh: "bad" } },
        { t: "bad", org, u: { fh: 1, sd: 1 } },
      ],
    }),
  );
  assert.deepEqual(
    quotas.map((q) => [q.pool, q.window, q.remainingPercent, q.resetsAt]),
    [
      ["claude-code", "300", 88, null],
      ["claude-code", "10080", 67, null],
    ],
  );
  assert.equal(quotas[0].accountId, quotas[1].accountId);
  assert.ok(!quotas[0].accountId!.includes(org));
});

test("importer reads the history once per change and keeps samples fresh for 30 minutes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awm-claude-quota-"));
  const app = path.join(dir, "app");
  fs.mkdirSync(app);
  const store = new Store(path.join(dir, "data"));
  try {
    const now = Date.now();
    const write = (samples: unknown[]) =>
      fs.writeFileSync(
        path.join(app, "plan-usage-history.json"),
        JSON.stringify({ version: 2, samples }),
      );
    write([{ t: now - 10 * 60_000, org, u: { fh: 40, sd: 6 } }]);
    let changed = 0;
    const importer = new ClaudeQuotaImporter(store, () => changed++, () => [
      app,
      path.join(dir, "missing"),
    ]);
    importer.tick();
    importer.tick();
    assert.equal(changed, 1);
    const current = store.quotas().filter((q) => q.pool === "claude-code");
    assert.equal(current.length, 2);
    assert.ok(current.every((q) => q.freshness === "fresh"));
    assert.equal(
      current.find((q) => q.window === "300")?.remainingPercent,
      60,
    );
    // A rewrite with the same samples adds nothing new.
    write([{ t: now - 10 * 60_000, org, u: { fh: 40, sd: 6 } }]);
    fs.utimesSync(path.join(app, "plan-usage-history.json"), new Date(), new Date(now + 5000));
    importer.tick();
    assert.equal(changed, 1);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
