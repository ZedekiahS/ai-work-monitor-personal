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
