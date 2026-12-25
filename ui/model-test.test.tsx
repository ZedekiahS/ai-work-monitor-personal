import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { dimensions, meaningfulGap } from "../core/model-test";
import type { RunDetail, RunSummary } from "../server/model-test";
import { ModelTestPage } from "./src/model-test";
import { comparison, tally, type TestList } from "./src/model-test-chart";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const text = (node: ReactTestInstance | string): string => typeof node === "string" ? node : node.children.map(text).join("");
const run = (id: string, model: string, scores: number[], extra: Partial<RunSummary> = {}): RunSummary => ({
  id, createdAt: `2026-12-2${id}T01:00:00Z`, seed: id, version: 1, product: "codex", model, effort: "high", active: false,
  parts: scores.map((right, i) => ({ id: dimensions[i].id, state: "done", right, total: 10 })), ...extra,
});
const listOf = (runs: RunSummary[]): TestList => ({
  dimensions, perDimension: 10, paperVersion: 1, runs,
  gaps: [1, 2, 3, 4, 5].map((a) => [1, 2, 3, 4, 5].map((b) => [meaningfulGap(a * 10, b * 10, 6), meaningfulGap(a * 60, b * 60)] as const)),
});

async function open(t: TestContext, respond: (url: string, body: any) => unknown) {
  Object.assign(globalThis, { document: { hidden: false }, window: { setInterval: () => 1, clearInterval() {} } });
  const calls: { url: string; body: any }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const body = options.body && JSON.parse(String(options.body));
    calls.push({ url, body });
    const value = respond(url, body);
    return value instanceof Error ? Response.json({ error: value.message }, { status: 400 }) : Response.json(value ?? {});
  });
  let app!: ReactTestRenderer;
  t.after(async () => {
    await act(async () => app.unmount());
    for (const key of ["window", "document"]) Reflect.deleteProperty(globalThis, key);
  });
  await act(async () => { app = create(<ModelTestPage/>); });
  const button = (name: string) => app.root.findAllByType("button").find((b) => text(b).trim() === name);
  return { calls, page: () => text(app.root), root: app.root, button, click: (name: string) => act(async () => { await button(name)!.props.onClick(); }) };
}

test("叠图对比：小差距说看不出，够大才说明显，没测完不比总分", () => {
  const low = run("1", "a", [2, 6, 6, 6, 6, 6]), high = run("2", "b", [8, 8, 8, 8, 8, 8]), part = run("3", "c", [9]), list = listOf([low, high, part]);
  const series = (r: RunSummary) => ({ key: r.id, label: r.model, runs: [r] });
  assert.deepEqual(comparison(list, series(low), series(high), "reasoning"), { by: 60, needed: 60, clear: true });
  assert.deepEqual(comparison(list, series(low), series(high), "coding"), { by: 20, needed: 60, clear: false });
  assert.deepEqual(comparison(list, series(low), series(high)), { by: 27, needed: 17, clear: true });
  assert.equal(comparison(list, series(low), series(part)), null);
  assert.deepEqual(tally({ key: "", label: "", runs: [low, high] }, "reasoning"), { score: 50, total: 20 });
});

test("有记录时画出最近一次，再勾一组就叠图；同一模型多次可以合计，最多 3 组", async (t) => {
  const runs = [run("4", "gpt-a", [8, 8, 8, 8, 8, 8]), run("3", "gpt-a", [2, 6, 6, 6, 6, 6]), run("2", "gpt-b", [8, 9, 10, 9, 8, 7]), run("1", "gpt-c", [5])];
  const { page, root } = await open(t, () => listOf(runs));
  const shapes = () => root.findAllByProps({ className: "radar-dot" }).length;
  assert.equal(shapes(), 6);
  assert.match(page(), /再勾一次测试/);
  const boxes = () => root.findAllByType("input").filter((i) => /放进图里$/.test(i.props["aria-label"]));
  assert.deepEqual(boxes().map((b) => b.props.checked), [false, true, false, false, false]);
  await act(async () => boxes()[0].props.onChange());
  await act(async () => boxes()[3].props.onChange());
  assert.equal(shapes(), 18);
  assert.match(page(), /gpt-a · high（Codex） 2 次合计/);
  assert.deepEqual(boxes().map((b) => b.props.disabled), [false, false, true, false, true]);
  assert.match(page(), /单个维度要差 \d+ 分以上才算明显，总分要差 \d+ 分以上/);
  assert.match(page(), /只测了 1 项/);
});

test("Codex 先给预计用量，确认后才开始；失败的一项说明原因并可重跑", async (t) => {
  let runs: RunSummary[] = [];
  const started = run("5", "gpt-b", [9], { parts: [{ id: "reasoning", state: "done", right: 9, total: 10 }, { id: "coding", state: "failed", error: "额度用完了" }] });
  const detail: RunDetail = { ...started, parts: [{ id: "reasoning", state: "done", verdicts: [{ level: 1, ok: false, expected: "甲乙", got: "乙甲" }] }, { id: "coding", state: "failed", error: "额度用完了" }] };
  const { calls, page, root, button, click } = await open(t, (url) => {
    if (url === "/api/model-test") return listOf(runs);
    if (url.endsWith("/models")) return { models: [{ id: "gpt-a", name: "GPT A", isDefault: false, efforts: ["low"], defaultEffort: "low" }, { id: "gpt-b", name: "GPT B", isDefault: true, efforts: ["low", "high"], defaultEffort: "high" }] };
    if (url.includes("/estimate")) return { output: [120_000, 300_000], percent: [0.04, 4.6], measured: false };
    if (url.endsWith("/start")) { runs = [started]; return started; }
    if (url.includes("/run?")) return detail;
  });
  await click("看预计用量");
  assert.match(page(), /预计输出 12 万 到 30 万 Token，约占每周额度的 不到 0\.1% 到 5%/);
  assert.ok(!calls.some((c) => c.url.endsWith("/start")));
  await click("确认开始");
  assert.deepEqual(calls.find((c) => c.url.endsWith("/start"))!.body, { product: "codex", model: "gpt-b", effort: "high", parts: dimensions.map((d) => d.id) });
  assert.match(page(), /额度用完了/);
  assert.equal(root.findAllByType("tr").filter((r) => /错甲乙乙甲/.test(text(r))).length, 1);
  assert.ok(button("重跑没完成的"));
  await click("重跑没完成的");
  assert.deepEqual(calls.find((c) => c.url.endsWith("/retry"))!.body, { id: "5" });
});

test("粘贴模式：打分出错时保留已贴的内容；画图题只当图片显示", async (t) => {
  const pasted = run("6", "Claude Opus", [], { product: "claude", effort: "", parts: [{ id: "drawing", state: "done" }] });
  const detail: RunDetail = { ...pasted, parts: [{ id: "drawing", state: "done", svg: "<svg onload='alert(1)'></svg>" }] };
  const { calls, page, root, click } = await open(t, (url) => url === "/api/model-test" ? listOf([pasted]) : url.includes("/run?") ? detail : url.endsWith("/answer") ? Error("回答里没有完整的 SVG") : {});
  await click("查看");
  const box = () => root.findByType("textarea");
  await act(async () => box().props.onChange({ target: { value: "不会" } }));
  await click("保存");
  assert.deepEqual(calls.at(-1)!.body, { id: "6", part: "drawing", text: "不会" });
  assert.match(page(), /没有完整的 SVG/);
  assert.equal(box().props.value, "不会");
  await act(async () => root.findAllByType("input").find((i) => /放进图里$/.test(i.props["aria-label"]))!.props.onChange());
  assert.equal(root.findByType("img").props.src, "data:image/svg+xml;charset=utf-8," + encodeURIComponent("<svg onload='alert(1)'></svg>"));
  assert.equal(root.findAllByType("svg").some((s) => s.props.onload), false);
});

test("去哪测的链接，桌面端都允许在浏览器里打开", async (t) => {
  const { readFile } = await import("node:fs/promises");
  const [, allowed] = (await readFile(new URL("../desktop/main.cjs", import.meta.url), "utf8")).match(/\/(\^https:.+?\/)\/\.test/)!;
  const { root, click } = await open(t, () => listOf([]));
  await click("去哪测");
  const links = root.findAllByType("a").map((a) => a.props.href);
  assert.ok(links.length >= 7);
  for (const link of links) assert.match(link, new RegExp(allowed));
});
