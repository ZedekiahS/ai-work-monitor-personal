import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { axes, type RankedModel, type Score } from "../core/leaderboard";
import { reviewAll, checkupAnswers, type Answer, type Checkup } from "../core/model-checkup";
import type { CheckupDetail, CheckupSummary } from "../server/model-checkup";
import type { CheckupList, LeaderboardView } from "../server/model-test-routes";
import { ModelTestPage } from "./src/model-test";
import numberAnswers from "../tests/fixtures/number-answers.json" with { type: "json" };

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const text = (node: ReactTestInstance | string): string => typeof node === "string" ? node : node.children.map(text).join("");
const checkup = (id: string, change: (answer: Answer, index: number) => void): Checkup => ({
  id, createdAt: `2026-12-2${id}T01:00:00Z`, finishedAt: `2026-12-2${id}T01:03:00Z`, model: "gpt-b", effort: "high",
  answers: checkupAnswers(true).map((a, i) => { const answer: Answer = { ...a, state: "done", text: a.kind === "candy" ? "21" : "" }; change(answer, i); return answer; }),
});
const listOf = (...runs: Checkup[]): CheckupList => ({
  requests: 8, waitMinutes: 5,
  runs: runs.map((run): CheckupSummary => ({ ...run, active: run.answers.some((a) => a.state === "running"), review: reviewAll(runs).get(run.id)! })),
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
const models = { models: [{ id: "gpt-a", name: "GPT A", isDefault: false, efforts: ["low"], defaultEffort: "low" }, { id: "gpt-b", name: "GPT B", isDefault: true, efforts: ["low", "high"], defaultEffort: "high" }] };
const estimate = { output: [8_000, 24_000], percent: [0.04, 1.6], measured: false, left: { percent: 4, resetsAt: "2099-01-01T00:00:00Z" } };

test("未确认账号的本机估算显示依据，区分剩余额度和预计用量", async (t) => {
  const { calls, page, click } = await open(t, url => {
    if (url === "/api/model-test") return listOf();
    if (url.endsWith("/models")) return models;
    if (url.includes("/estimate")) return { ...estimate, percent: [0.106, 0.163], localEstimate: true };
  });
  await click("看预计用量");
  assert.match(page(), /0\.1% 到 0\.2%/);
  assert.match(page(), /账号未确认.*本机.*可计价.*粗估/);
  assert.match(page(), /还剩 4%/);
  assert.ok(!calls.some(c => c.url.endsWith("/start")));
});

test("体检先给预计用量和剩余额度，确认后才开始；结果逐条列出线索，没完成的能补测", async (t) => {
  let runs: Checkup[] = [];
  const started = checkup("5", (a, i) => { if (i === 7) { a.state = "failed"; a.error = "额度用完了"; } if (i < 5) a.rerouted = { from: "gpt-b", to: "gpt-c", reason: "HighRiskCyberActivity" }; });
  const { calls, page, button, click, root } = await open(t, (url) => {
    if (url === "/api/model-test") return listOf(...runs);
    if (url.endsWith("/models")) return models;
    if (url.includes("/estimate")) return estimate;
    if (url.endsWith("/start")) { runs = [started]; return listOf(started).runs[0]; }
  });
  await click("看预计用量");
  assert.match(page(), /预计输出 8000 到 2\.4 万 Token，约占每周额度的 不到 0\.1% 到 2%.*还剩 4%/);
  assert.ok(!calls.some((c) => c.url.endsWith("/start")));
  await click("确认开始");
  assert.deepEqual(calls.find((c) => c.url.endsWith("/start"))!.body, { model: "gpt-b", effort: "high", drawing: false });
  assert.match(page(), /Codex 提示这次换成了 gpt-c/);
  assert.equal(root.findAllByProps({ className: "findings" })[0].findAllByType("tr").length, 6);
  assert.match(page(), /官方换模型提示指向别的模型收到 5 次/);
  assert.match(page(), /额度用完了/);
  await click("补测没完成的");
  assert.deepEqual(calls.find((c) => c.url.endsWith("/retry"))!.body, { id: "5" });
  // The same choice again still asks before it uses quota.
  await click("再测一次");
  assert.match(page(), /预计输出/);
  assert.equal(calls.filter((c) => c.url.endsWith("/start")).length, 1);
  assert.ok(button("确认开始"));
});

test("切换记录看不同的体检；鹈鹕只当图片显示，补测后会换成新的", async (t) => {
  const newer = checkup("6", (a, i) => { if (i === 0) a.state = "stopped"; });
  const numbers = [...numberAnswers["gpt-6.2-astra"]];
  const older = checkup("4", (a) => {
    if (a.kind === "candy") a.text = "29";
    if (a.kind === "numbers") a.text = numbers.shift()!.join(",");
  });
  let svg = "<svg onload='alert(1)'></svg>";
  const { page, root, click } = await open(t, (url) => {
    if (url === "/api/model-test") return listOf(newer, older);
    if (url.endsWith("/models")) return models;
    if (url.includes("/run?")) { const run = url.endsWith("6") ? newer : older; return { ...run, answers: run.answers.map((a) => (a.kind === "drawing" ? { ...a, svg } : a)) } satisfies CheckupDetail; }
  });
  const title = () => text(root.findByProps({ className: "checkup-result" }).findByType("h3"));
  assert.equal(title(), "没测完，还下不了结论");
  assert.match(page(), /本次分别有 4 次和 0 组/);
  await act(async () => root.findByProps({ className: "checkup-detail" }).props.onToggle({ currentTarget: { open: true } }));
  const image = () => root.findByType("img").props.src;
  assert.equal(image(), "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg));
  assert.equal(root.findAllByType("svg").some((s) => s.props.onload), false);
  svg = "<svg id='new'></svg>";
  await click("补测没完成的");
  assert.equal(image(), "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg));
  await act(async () => { root.findAllByType("button").find((b) => text(b).trim() === "查看")!.props.onClick(); });
  assert.match(title(), /有疑点/);
  assert.match(page(), /5 次答对 0 次（正确答案 21），答错的写了 29/);
});

const ranked = (name: string, rating: number, missing?: string): RankedModel => ({
  name, by: "demo", text: "Max", web: "High",
  scores: Object.fromEntries(axes.filter((a) => a.id !== missing).map((a): [string, Score] => [a.id, [rating, rating - 10, rating + 10, 100, 7]])),
});
const board: LeaderboardView = {
  axes, used: ["Beta"], dates: { text: "2026-12-24", web: "2026-12-23" },
  best: Object.fromEntries(axes.map((a) => [a.id, { name: "Alpha", rating: 1500 }])) as LeaderboardView["best"],
  models: [ranked("Alpha", 1500), ranked("Beta", 1400, "web"), ranked("Gamma", 1395)],
};
test("六维图：先放最近常用的模型，图下写明来源和日期，换下一个模型时其他的颜色不变", async (t) => {
  let fail = true;
  const { calls, page, root, click } = await open(t, (url, body) => {
    if (url === "/api/model-test") return listOf();
    if (url.endsWith("/models")) return models;
    if (url.endsWith("/leaderboard")) return !body ? board : fail ? Error("没有更新成功") : { ...board, dates: { text: "2027-01-02", web: "2027-01-01" } };
  });
  await click("六维图");
  const picks = () => root.findAllByType("select").filter((s) => text(s).includes("不放")), names = () => picks().map((s) => s.props.value);
  const dots = (slot: number) => root.findAll((n) => n.props.className === `radar-series series-${slot}`).flatMap((g) => g.findAllByProps({ className: "radar-dot" })).length;
  assert.deepEqual(names(), ["Beta", "Alpha", ""]);
  assert.deepEqual([dots(0), dots(1), dots(2)], [5, 6, 0]);
  assert.match(page(), /榜单里没有/);
  assert.match(page(), /50%第 7 名，明显更高/);
  assert.match(page(), /数据来源：Arena 公开榜单，做网页一项是 2026-12-23 的榜，其余是 2026-12-24 的榜，按 CC BY 4\.0 使用/);
  await act(async () => picks()[2].props.onChange({ target: { value: "Gamma" } }));
  assert.match(page(), /第 7 名，差不多/);
  await act(async () => picks()[0].props.onChange({ target: { value: "" } }));
  assert.deepEqual([dots(0), dots(1), dots(2)], [0, 6, 6]);
  await click("更新成绩");
  assert.match(page(), /没有更新成功/);
  fail = false;
  await click("更新成绩");
  assert.match(page(), /已更新/);
  assert.match(page(), /其余是 2027-01-02 的榜/);
  assert.deepEqual(names(), ["", "Alpha", "Gamma"]);
  assert.equal(calls.filter((c) => c.url.endsWith("/leaderboard") && c.body).length, 2);
});

test("页面上的外部链接，桌面端都允许在浏览器里打开", async (t) => {
  const { readFile } = await import("node:fs/promises");
  const [, allowed] = (await readFile(new URL("../desktop/main.cjs", import.meta.url), "utf8")).match(/\/(\^https:.+?\/)\/\.test/)!;
  const { root, click } = await open(t, (url) => (url.endsWith("/leaderboard") ? board : url.endsWith("/models") ? models : listOf()));
  const links = () => root.findAllByType("a").map((a) => a.props.href);
  await click("六维图");
  const found = links();
  await click("去哪测");
  found.push(...links());
  assert.ok(found.length >= 11);
  for (const link of found) assert.match(link, new RegExp(allowed));
});
