import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { UsageReportView } from "./src/usage-report";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

test("the report and downloaded CSV use the same project labels and cross-platform totals", async (t) => {
  const first = "app（team-a/shared）", second = "app（team-b/shared）";
  const row = (projectKey: string, project: string, platform: string, total: number) => ({
    period: "2026-11-26", projectKey, project, platform, model: "test",
    input: total, cached: 0, output: 0, reasoning: 0, total, cost: null,
  });
  const rows = [row("a", first, "codex", 7), row("a", first, "claude-code", 5), row("b", second, "codex", 3)];
  const fetchBlob = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async () => Response.json({ rows, prices: [], usageUncertain: false }));
  const link = { href: "", download: "", click: t.mock.fn() };
  Object.assign(globalThis, { document: { createElement: () => link } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<UsageReportView query={new URLSearchParams()} revision={0} />); });
  try {
    for (const [label, total] of [[first, "12"], [second, "3"]] as const) {
      const cells = view.root.findByProps({ title: label }).parent!.findAllByType("td");
      assert.equal(cells[5].children.join(""), total);
    }
    view.root.findAllByType("button").find(b => b.children.includes("导出 CSV"))!.props.onClick();
    assert.equal(link.download, "ai-usage-report-day-project.csv");
    assert.equal(link.click.mock.callCount(), 1);
    const csv = await (await fetchBlob(link.href)).text();
    assert.deepEqual(csv.split("\r\n").slice(1).map(line => {
      const cells = line.slice(1, -1).split('","');
      return [cells[1], cells[6]];
    }), [[first, "12"], [second, "3"]]);
  } finally { await act(async () => view.unmount()); }
});

test("editing another price does not confirm the old Haiku rate; the checkbox explicitly opts in", async (t) => {
  const haiku = { model: "claude-haiku-5-5", input: 0.1, cachedInput: null, output: 0.5 };
  const other = { model: "custom", input: 1, cachedInput: null, output: 2 };
  type Saved = typeof haiku & { confirmedLegacyRate?: true };
  let prices: Saved[] = [haiku, other], saves = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, opts?: RequestInit) => {
    if (opts?.body) {
      saves++;
      prices = JSON.parse(String(opts.body)).prices;
      return Response.json({ ok: true });
    }
    return Response.json({ rows: [], prices, haikuPriceNeedsReview: !prices[0].confirmedLegacyRate });
  });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<UsageReportView query={new URLSearchParams()} revision={0} />); });
  try {
    const save = () => view.root.findAllByType("button").find(b => b.children.includes("保存价格表"))!.props.onClick();
    const box = () => view.root.findByProps({ type: "checkbox" });
    await act(async () => view.root.findByProps({ "aria-label": "custom 输入单价" }).props.onChange({ target: { value: "3" } }));
    await act(async () => { await save(); });
    assert.equal(saves, 1);
    assert.equal(prices[1].input, 3);
    assert.equal(prices[0].confirmedLegacyRate, undefined);
    assert.equal(box().props.checked, false);
    assert.ok(JSON.stringify(view.toJSON()).includes("旧版 Haiku 5.5 单价待复核"));
    await act(async () => box().props.onChange({ target: { checked: true } }));
    await act(async () => { await save(); });
    assert.equal(saves, 2);
    assert.equal(prices[0].confirmedLegacyRate, true);
    assert.ok(!JSON.stringify(view.toJSON()).includes("旧版 Haiku 5.5 单价待复核"));
  } finally { await act(async () => view.unmount()); }
});
