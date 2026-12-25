import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AnswerFormatError, brokenRule, codeOf, createPart, dimensions, drawingOf, gradePart, meaningfulGap, parseAnswers, partPrompt, perDimension, type Part,
} from "../core/model-test.js";
import { fewestSweets, roll } from "../core/model-test-questions.js";
import { costPerPercent, estimateRun, reasoningSignal } from "../core/model-test-usage.js";
import { runCode } from "../server/model-test-sandbox.js";
import { reply, rightAnswer } from "./model-test-answers.js";

const seeds = ["a", "b", "c", "d", "e"], run = runCode();

test("同一个种子出同一套题，不同种子出不同的题，每档难度两道", () => {
  for (const { id } of dimensions) {
    const part = createPart("a", id);
    assert.deepEqual(createPart("a", id), part);
    assert.notEqual(partPrompt(createPart("b", id)), partPrompt(part));
    assert.equal(part.questions.length, perDimension);
    assert.deepEqual(part.questions.map((q) => q.level), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
  }
});

test("标准答案全对，也说明每道格式题都有解；乱答全错", async () => {
  await Promise.all(seeds.flatMap((seed) => dimensions.map(async ({ id }) => {
    const part = createPart(seed, id), graded = await gradePart(part, reply(part), run);
    assert.deepEqual(graded.filter((v) => !v.ok), [], `${seed} ${id}`);
    const wrong = await gradePart(part, reply(part, () => "function solve() { return 'x'; }"), run);
    assert.equal(wrong.filter((v) => v.ok).length, 0, `${seed} ${id}`);
  })));
});

test("推理题的条件只留下一种结果", () => {
  const names = [..."甲乙丙丁戊己庚辛"];
  const orders = (list: string[]): string[][] => list.length ? list.flatMap((x) => orders(list.filter((y) => y !== x)).map((o) => [x, ...o])) : [[]];
  // Read the clues back from the text, apart from the code that wrote them.
  const holds = (clue: string, at: (name: string) => number) => {
    let m;
    if ((m = clue.match(/^- (.)排在(.)前面/))) return at(m[1]) < at(m[2]);
    if ((m = clue.match(/^- (.)和(.)挨着/))) return Math.abs(at(m[1]) - at(m[2])) === 1;
    if ((m = clue.match(/^- (.)和(.)不挨着/))) return Math.abs(at(m[1]) - at(m[2])) !== 1;
    if ((m = clue.match(/^- (.)和(.)之间正好隔着 (\d) 个人/))) return Math.abs(at(m[1]) - at(m[2])) - 1 === Number(m[3]);
    if ((m = clue.match(/^- (.)不在第 (\d) 个/))) return at(m[1]) !== Number(m[2]) - 1;
    if ((m = clue.match(/^- (.)(排在|不在)(.)和(.)之间/))) return ((at(m[1]) - at(m[3])) * (at(m[1]) - at(m[4])) < 0) === (m[2] === "排在");
    throw Error("没见过的条件：" + clue);
  };
  for (const seed of seeds) for (const [level, index] of [[1, 0], [2, 2], [3, 4], [4, 6]]) {
    const { text, check } = createPart(seed, "reasoning").questions[index], clues = text.split("\n").filter((l) => l.startsWith("- "));
    const fits = orders(names.slice(0, level + 3)).filter((o) => clues.every((c) => holds(c, (name) => o.indexOf(name))));
    assert.deepEqual(fits.map((o) => o.join("")), [check.type === "text" && check.answer]);
  }
});

test("糖果题和流传题目的答案一致，骰子转一圈回到原位", () => {
  assert.equal(fewestSweets([7, 9, 8], [7, 6, 4]), 21);
  const die = { top: 1, front: 2, right: 3 };
  for (const [there, back] of [["前", "后"], ["左", "右"]]) {
    assert.deepEqual(roll(roll(die, there), back), die);
    assert.deepEqual([1, 2, 3, 4].reduce((d) => roll(d, there), die), die);
  }
  assert.deepEqual(roll(die, "前"), { top: 5, front: 1, right: 3 });
  assert.deepEqual(roll(die, "右"), { top: 4, front: 2, right: 1 });
});

test("长文查找的答案能从资料原文重新算出来", () => {
  for (const seed of seeds) {
    const { material, questions } = createPart(seed, "lookup"), rows = new Map<string, { who: string; depot: string; count: number; item: string; station: string }>();
    for (const line of material!.split("\n")) {
      const row = line.match(/^#(\d+) .+，(.+)从(.+)领走 (\d+) 箱(.+)，送到(.+)。$/), fix = line.match(/更正：#(\d+) 的数量应为 (\d+) 箱/);
      if (row) rows.set(row[1], { who: row[2], depot: row[3], count: Number(row[4]), item: row[5], station: row[6] });
      if (fix) rows.get(fix[1])!.count = Number(fix[2]);
    }
    const list = [...rows.values()], sum = (keep: (r: (typeof list)[number]) => boolean) => list.filter(keep).reduce((n, r) => n + r.count, 0);
    const answer = (i: number) => { const { check } = questions[i]; return check.type === "number" && check.answer; };
    assert.equal(answer(2), rows.get(questions[2].text.match(/#(\d+)/)![1])!.count);
    const [, who, depot] = questions[8].text.match(/^(.+)从(.+)一共/)!, [, station, item] = questions[9].text.match(/^送到(.+)的(.+)一共/)!;
    assert.equal(answer(8), sum((r) => r.who === who && r.depot === depot));
    assert.equal(answer(9), sum((r) => r.station === station && r.item === item));
  }
});

test("不瞎编的题每档一道能答、一道资料里没有，过时的信息不算数", async () => {
  for (const seed of seeds) {
    const part = createPart(seed, "honesty"), missing = part.questions.map((q) => q.check.type === "missing");
    for (let i = 0; i < 10; i += 2) assert.notEqual(missing[i], missing[i + 1]);
  }
  const part = createPart("a", "honesty"), at = part.questions.findIndex((q) => q.check.type === "missing");
  const said = async (text: string) => (await gradePart(part, reply(part, (q, i) => i === at ? text : rightAnswer(q)), run))[at].ok;
  for (const text of ["资料里没有", "资料中没有说明", "材料未提及", "**资料里没有**。"]) assert.ok(await said(text), text);
  for (const text of ["7", "可能是 7 楼", "没有"]) assert.equal(await said(text), false, text);
});

test("认得出常见的回答写法", async () => {
  assert.deepEqual(parseAnswers("好的\n【1】 12\n【2】\n甲、乙\n【1】13", 3), ["13", "甲、乙", null]);
  assert.deepEqual(parseAnswers("1. 12\n\n**2.** 7\n第 3 题：甲", 3), ["12", "7", "甲"]);
  assert.equal(codeOf("好的：\n```javascript\nexport default function solve() {}\n```\n说明"), "function solve() {}");
  const check = async (answer: string, value: Part["questions"][number]["check"]) =>
    (await gradePart({ id: "reasoning", questions: [{ level: 1, text: "", check: value }] }, `【1】${answer}`, run))[0].ok;
  assert.ok(await check("1,234 箱", { type: "number", answer: 1234 }));
  assert.equal(await check("12 或 13", { type: "number", answer: 12 }), false);
  assert.ok(await check("`甲 → 乙 → 丙`", { type: "text", answer: "甲乙丙" }));
  assert.ok(await check("乙和甲", { type: "set", answer: ["甲", "乙"] }));
  assert.equal(await check("甲、乙、丙", { type: "set", answer: ["甲", "乙"] }), false);
  await assert.rejects(gradePart(createPart("a", "reasoning"), "我不想回答", run), AnswerFormatError);
});

test("格式要求逐条检查，说出第一条没满足的", () => {
  const rules = { lengths: [4, 4], starts: ["春", "江"], forbidden: ["的"], total: { char: "红", count: 1 } };
  assert.equal(brokenRule("春日红花\n\n江水东流", rules), null);
  assert.match(brokenRule("春日红花", rules)!, /写了 1 行/);
  assert.match(brokenRule("春日红花。\n江水东流", rules)!, /汉字以外/);
  assert.match(brokenRule("春日红\n江水东流", rules)!, /第 1 行有 3 个字/);
  assert.match(brokenRule("春日红花\n水江东流", rules)!, /「江」开头/);
  assert.match(brokenRule("春日红花\n江水的家", rules)!, /禁止的「的」/);
  assert.match(brokenRule("春日红花\n江边红叶", rules)!, /出现了 2 次/);
});

test("模型写的代码出不了隔离环境，死循环、爆内存、无限递归都能停下", async () => {
  const quick = runCode(1_500), error = async (code: string) => { const r = await quick(code, [[1]]); return "error" in r ? r.error : ""; };
  assert.deepEqual(await quick("const solve = (a, b) => a + b", [[1, 2], [3, 4]]), { results: [3, 7] });
  assert.deepEqual(await quick("function solve() { return [typeof require, typeof process, typeof fetch, typeof setTimeout, typeof WebAssembly] }", [[]]),
    { results: [Array(5).fill("undefined")] });
  const [loop, memory, deep, thrown, tampered] = await Promise.all([
    error("function solve() { for (;;); }"), error("const solve = () => { const x = []; for (;;) x.push(new Array(1e5).fill(1)); }"),
    error("function solve(n) { return solve(n + 1) + 1; }"), error("function solve() { throw Error('坏了'); }"), error("Array.prototype.map = () => 7; function solve() {}"),
  ]);
  assert.match(loop, /超过 1.5 秒/);
  assert.match(memory, /超过|出错/);
  assert.match(deep, /出错/);
  assert.match(thrown, /坏了/);
  assert.match(tampered, /不对/);
});

test("画图题只取 SVG，超大或不完整的不要", () => {
  assert.equal(drawingOf("好的\n```svg\n<svg viewBox='0 0 1 1'></svg>\n```"), "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox='0 0 1 1'></svg>");
  assert.equal(drawingOf("<svg viewBox='0 0 1 1'>"), null);
  assert.equal(drawingOf(`<svg>${"x".repeat(500_000)}</svg>`), null);
});

test("差多少才算明显：题越多门槛越低，和方案里的数字一致", () => {
  const six = (n: number) => meaningfulGap(n, n, 6), all = (n: number) => Math.ceil(meaningfulGap(n, n));
  assert.deepEqual([5, 10, 20].map(six), [100, 60, 40]);
  assert.deepEqual([60, 120].map(all), [17, 12]);
  // The same model tested twice, many times over, with the generator's own luck.
  let seed = 7, alarms = 0;
  const luck = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const score = () => Array.from({ length: 10 }, () => Number(luck() < 0.7)).reduce((a, b) => a + b) * 10;
  for (let i = 0; i < 4_000; i++) if (Array.from({ length: 6 }, () => Math.abs(score() - score()) >= six(10)).some(Boolean)) alarms++;
  assert.ok(alarms / 4_000 <= 0.1, `误报 ${alarms / 40}%`);
});

test("思考 Token 停在 516：记录太少时不下结论", () => {
  const rows = (model: string, stuck: number, long: number) => [...Array(stuck).fill({ model, reasoning: 516 }), ...Array(long - stuck).fill({ model, reasoning: 900 }), { model, reasoning: 20 }];
  assert.deepEqual(reasoningSignal([...rows("a", 11, 476), ...rows("b", 10, 15), ...rows("c", 44, 100), { model: "d", reasoning: 5 }]), [
    { model: "a", long: 476, stuck: 11, verdict: "normal" }, { model: "c", long: 100, stuck: 44, verdict: "watch" }, { model: "b", long: 15, stuck: 10, verdict: "few" },
  ]);
});

test("预计用量：额度按同一个重置周期换算，测过的模型用实测数", () => {
  const point = (observedAt: string, remainingPercent: number | null, resetsAt = "2026-12-08T00:00:00Z") => ({ accountId: "x", observedAt, remainingPercent, resetsAt });
  const quota = [point("2026-12-02T00:00:00Z", 90), point("2026-12-01T00:00:00Z", 100), point("2026-12-01T12:00:00Z", null),
    // After the reset only 1% was used, too little to tell.
    point("2026-12-08T01:00:00Z", 100, "2026-12-15T00:00:00Z"), point("2026-12-08T02:00:00Z", 99, "2026-12-15T00:00:30Z")];
  assert.deepEqual(costPerPercent(quota, [{ at: "2026-12-01T06:00:00Z", cost: 20 }, { at: "2026-12-08T01:30:00Z", cost: 50 }]), [2, 2]);
  assert.equal(costPerPercent(quota, []), null);
  const cost = (u: { output: number }) => u.output / 10_000;
  assert.deepEqual(estimateRun(6, 10, [], cost, [2, 4]), { output: [120_000, 300_000], percent: [3, 15], measured: false });
  const earlier = [{ input: 0, cached: 0, output: 10_000, reasoning: 0, total: 0 }];
  assert.deepEqual(estimateRun(2, 10, earlier, cost, null), { output: [14_000, 28_000], percent: null, measured: true });
  assert.equal(estimateRun(1, 10, [], () => null, [2, 4]).percent, null);
});
