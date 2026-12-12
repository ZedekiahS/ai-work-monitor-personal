import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { UsageReportView } from "./src/usage-report";
import { UsagePage } from "./src/pages";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

function content(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(content).join("");
}

test("the report and downloaded CSV use the same project labels and cross-platform totals", async (t) => {
  const first = "app（team-a/shared）", second = "app（team-b/shared）";
  const row = (projectKey: string, project: string, platform: string, total: number) => ({
    period: "2026-11-26", projectKey, project, platform, model: "test",
    input: total, cached: 0, cacheKnownRead: 0, cacheKnownInput: total, output: 0, reasoning: 0, total, cost: null,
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
      const headers = view.root.findByProps({ className: "report-table" }).findAllByType("th").map(content);
      assert.equal(content(cells[headers.indexOf("合计 Token")]), total);
    }
    view.root.findAllByType("button").find(b => b.children.includes("当前表格（CSV）"))!.props.onClick();
    assert.equal(link.download, "ai-usage-report-day-project.csv");
    assert.equal(link.click.mock.callCount(), 1);
    const csv = await (await fetchBlob(link.href)).text();
    assert.deepEqual(csv.split("\r\n").slice(1).map(line => {
      const cells = line.slice(1, -1).split('","');
      return [cells[1], cells[6]];
    }), [[first, "12"], [second, "3"]]);
  } finally { await act(async () => view.unmount()); }
});

test("缓存读取占比按可核对的输入加权，报表的项目和模型筛选也限定导出范围", async t => {
  const data = [
    { platform: "codex", projectKey: "a", project: "app（a）", model: "m1", input: 10, cacheKnownInput: 10, cacheKnownRead: 9 },
    { platform: "claude-code", projectKey: "a", project: "app（a）", model: "m2", input: 90, cacheKnownInput: 90, cacheKnownRead: 0 },
    { platform: "codex", projectKey: "b", project: "app（b）", model: "m1", input: 250, cacheKnownInput: 0, cacheKnownRead: 0 },
  ].map(row => ({ ...row, period: "2026-11-26", cached: row.cacheKnownRead, output: 1, reasoning: 0, total: row.input + 1, cost: null }));
  const fetchBlob = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json({
    rows: url.includes("platform=claude-code") ? [data[1]] : data, prices: [], usageUncertain: true,
  }));
  const link = { href: "", download: "", click() {} };
  Object.assign(globalThis, { document: { createElement: () => link } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  let view!: ReactTestRenderer;
  const render = (query = "") => <UsageReportView query={new URLSearchParams(query)} revision={0}/>;
  await act(async () => { view = create(render()); });
  t.after(() => act(async () => view.unmount()));
  const summary = () => content(view.root.findByProps({ className: "chart-total" }));
  const select = (label: string, value: string) => act(async () => {
    view.root.findByProps({ "aria-label": label }).props.onChange({ target: { value } });
  });
  assert.match(summary(), /输入 Token 缓存读取占比 9%9 \/ 100 · 部分输入可核对/);
  const unknown = view.root.findByProps({ title: "app（b）" }).parent!;
  assert.match(content(unknown), /—无可核对输入/);
  await select("报表项目筛选", "a");
  await select("报表模型筛选", "m2");
  assert.match(summary(), /输入 Token 缓存读取占比 0%0 \/ 90/);
  assert.doesNotMatch(summary(), /部分输入可核对/);
  view.root.findAllByType("button").find(b => b.children.includes("当前表格（CSV）"))!.props.onClick();
  const csv = await (await fetchBlob(link.href)).text();
  const [columns, values] = csv.trim().split("\r\n").map(line => line.slice(1, -1).split('","'));
  const exported = Object.fromEntries(columns.map((k, i) => [k, values[i]]));
  assert.equal(exported["输入 Token 缓存读取占比"], "0%");
  assert.equal(exported["可核对缓存读取Token"], "0");
  assert.equal(exported["可核对输入Token"], "90");
  assert.equal(exported["筛选模型"], "m2");
  assert.equal(exported["缓存记录覆盖"], "全部输入可核对");
  await select("报表项目筛选", "b");
  assert.match(summary(), /—无可核对输入/);
  await act(async () => view.update(render("platform=claude-code")));
  assert.equal(view.root.findByProps({ "aria-label": "报表项目筛选" }).props.value, "");
  assert.match(summary(), /0%0 \/ 90/);
});

test("每日明细区分零输入、缺失缓存计数和已确认的零读取", async t => {
  const days = [[0, 0], [20, 0], [30, 30]].map(([input, known], i) => ({
    date: `2026-11-2${i}`, input, cached: 0, cacheKnownRead: 0, cacheKnownInput: known, output: 1, total: input + 1, reasoning: 0,
  }));
  t.mock.method(globalThis, "fetch", async () => Response.json({ days, models: [], projects: [], quotas: [] }));
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<UsagePage revision={0} accounts={null}/>); });
  t.after(() => act(async () => view.unmount()));
  const table = view.root.findByProps({ className: "chart-details" });
  const ratios = table.findAllByProps({ className: "cache-share" }).map(content);
  assert.deepEqual(ratios, ["—无输入", "—无可核对输入", "0%0 / 30"]);
  assert.match(content(view.root.findByProps({ className: "chart-total" })), /0%0 \/ 30 · 部分输入可核对/);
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

test("价格表显示别名的自动价格，保存后只有实际手填的价格变成覆盖值", async t => {
  const model = "openai/gpt-5.5";
  const sonnet = { model: "claude-sonnet-5-5", input: 2, cachedInput: 0.1, output: 10, useDefault: true };
  const opus = { model: "claude-opus-5-5", input: 4, cachedInput: 0.2, output: 20, useDefault: true };
  const autoPrices = [{ model, input: 5, cachedInput: 0.5, output: 30 }, { ...sonnet, useDefault: undefined, input: 8 }];
  const rows = [{ model, period: "2026-12-01", project: "p", platform: "codex", input: 2000, cached: 0,
    output: 0, total: 2000, reasoning: 0, cacheKnownInput: 2000, cacheKnownRead: 0, cost: 0.01 }];
  let prices = [sonnet, opus];
  t.mock.method(globalThis, "fetch", async (_url: string, opts?: RequestInit) => {
    if (opts?.body) prices = JSON.parse(String(opts.body)).prices;
    return Response.json({ rows, prices, autoPrices });
  });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<UsageReportView query={new URLSearchParams()} revision={0}/>); });
  t.after(() => act(async () => view.unmount()));
  const field = (name: string) => view.root.findByProps({ "aria-label": name }).props;
  assert.equal(field(model + " 输入单价").placeholder, "自动 5");
  assert.equal(field(sonnet.model + " 输入单价").placeholder, "自动 8");
  assert.equal(field(opus.model + " 输入单价").placeholder, "内置 4");
  for (const [label, value] of [["输入单价", "2"], ["输出单价", "10"]]) {
    await act(async () => field(sonnet.model + " " + label).onChange({ target: { value } }));
  }
  await act(async () => view.root.findAllByType("button").find(b => b.children.includes("保存价格表"))!.props.onClick());
  assert.deepEqual(prices, [{ model: sonnet.model, input: 2, cachedInput: null, output: 10 }, opus]);
});

test("明细导出按周期、工具、项目和模型逐行输出 CSV 和 JSON", async t => {
  const row = (platform: string, projectKey: string, project: string, model: string, total: number, cost: number | null) => ({
    period: "2026-11-26", platform, projectKey, project, model,
    input: total, cached: 0, cacheKnownInput: 0, cacheKnownRead: 0, output: 0, reasoning: 0, total, cost,
  });
  const rows = [
    row("codex", "folder:/work/app", "app", "gpt-x", 10, null),
    row("codex", "folder:/work/app", "app", "gpt-y", 4, 0.5),
    row("claude-code", "p2", "other", "claude-opus-5-5", 6, 1.25),
  ];
  const fetchBlob = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async () => Response.json({ rows, prices: [], usageUncertain: false }));
  const link = { href: "", download: "", click() {} };
  Object.assign(globalThis, { document: { createElement: () => link } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<UsageReportView query={new URLSearchParams({ platform: "codex" })} revision={0} />); });
  try {
    const click = (label: string) => view.root.findAllByType("button").find(b => b.children.includes(label))!.props.onClick();
    click("明细（CSV）");
    assert.equal(link.download, "ai-usage-detail-day.csv");
    const lines = (await (await fetchBlob(link.href)).text()).split("\r\n");
    assert.equal(lines.length, 4);
    assert.match(lines[0], /"模型"/);
    assert.match(lines[1], /"\/work\/app","gpt-x","10"/);
    click("明细（JSON）");
    assert.equal(link.download, "ai-usage-detail-day.json");
    const json = JSON.parse(await (await fetchBlob(link.href)).text());
    assert.equal(json.platform, "codex");
    assert.deepEqual(json.rows.map((r: any) => [r.model, r.total, r.estimatedCostUsd, r.projectFolder]), [
      ["gpt-x", 10, null, "/work/app"], ["gpt-y", 4, 0.5, "/work/app"], ["claude-opus-5-5", 6, 1.25, null],
    ]);
  } finally { await act(async () => view.unmount()); }
});

test("用量不完整时，导出的 CSV 和 JSON 都注明是最低用量", async t => {
  const rows = [{ period: "2026-11-26", platform: "codex", projectKey: "a", project: "app", model: "m",
    input: 10, cached: 0, cacheKnownInput: 0, cacheKnownRead: 0, output: 0, reasoning: 0, total: 10, cost: null }];
  let uncertain = true;
  const fetchBlob = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async () => Response.json({ rows, prices: [], usageUncertain: uncertain }));
  const link = { href: "", download: "", click() {} };
  Object.assign(globalThis, { document: { createElement: () => link } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<UsageReportView query={new URLSearchParams()} revision={0} />); });
  t.after(() => act(async () => view.unmount()));
  const exported = async (label: string) => {
    view.root.findAllByType("button").find(b => b.children.includes(label))!.props.onClick();
    return (await fetchBlob(link.href)).text();
  };
  for (const label of ["当前表格（CSV）", "明细（CSV）"]) {
    const [columns, values] = (await exported(label)).trim().split("\r\n").map(line => line.slice(1, -1).split('","'));
    assert.match(values[columns.indexOf("用量说明")], /最低用量/, label);
  }
  const json = JSON.parse(await exported("明细（JSON）"));
  assert.equal(json.usageUncertain, true);
  assert.match(json.note, /最低用量/);
  uncertain = false;
  await act(async () => view.update(<UsageReportView query={new URLSearchParams()} revision={1} />));
  assert.doesNotMatch(await exported("明细（CSV）"), /用量说明/);
  assert.equal(JSON.parse(await exported("明细（JSON）")).usageUncertain, false);
});
