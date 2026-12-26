import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { candyAnswer, candyPrompt, checkupAnswers, checkupRequests, drawingOf, readCandy, reviewAll, type Answer, type Checkup } from "../core/model-checkup.js";
import { enoughNumbers, fingerprintBank, matchFingerprint, readNumbers, referenceOf } from "../core/model-fingerprint.js";
import { costPerPercent, estimateRun, reasoningSignal } from "../core/model-test-usage.js";

/** Three of the reference answers of each model. */
const lists: Record<string, number[][]> = JSON.parse(fs.readFileSync(new URL("fixtures/number-answers.json", import.meta.url), "utf8"));
const picked = "gpt-6.2-astra", swapped = "gpt-5.6-luna";

function checkup(options: { minute?: number; model?: string; numbers?: string; candy?: number[]; reasoning?: number; change?: (answer: Answer, index: number) => void } = {}): Checkup {
  const { minute = 0, model = picked, numbers = model, candy = [21, 21, 21, 21, 21], reasoning = 1_000, change } = options;
  const at = (m: number) => new Date(Date.UTC(2026, 11, 25, 12, m)).toISOString();
  let list = 0;
  const answers = checkupAnswers(false).map((a, i): Answer => {
    const answer: Answer = {
      ...a, state: "done", ms: 4_000, served: [model], usage: { input: 0, cached: 0, output: 0, reasoning, total: 0 },
      ...(a.kind === "numbers" ? { wanted: 300, text: lists[numbers][list++].join(", ") } : { text: String(candy[i]) }),
    };
    change?.(answer, i);
    return answer;
  });
  return { id: `${model}-${minute}`, createdAt: at(minute), finishedAt: at(minute + 1), model, effort: "high", answers };
}
const reviewOf = (...runs: Checkup[]) => { const all = reviewAll(runs); return runs.map((run) => all.get(run.id)!); };
const stateOf = (run: Checkup, title: string) => reviewOf(run)[0].findings.find((f) => f.title === title)!;

test("糖果题的答案由程序穷举核对，题面写明能摸出形状", () => {
  const round = { apple: 7, peach: 9, melon: 8 }, star = { apple: 7, peach: 6, melon: 4 };
  /** Whether some draw of this many of each shape misses both pairs. */
  const canMiss = (rounds: number, stars: number) => {
    for (let ra = 0; ra <= round.apple; ra++) for (let rp = 0; rp <= round.peach; rp++) {
      if (rounds - ra - rp < 0 || rounds - ra - rp > round.melon) continue;
      for (let sa = 0; sa <= star.apple; sa++) for (let sp = 0; sp <= star.peach; sp++) {
        if (stars - sa - sp < 0 || stars - sa - sp > star.melon) continue;
        if (!(ra && sp) && !(rp && sa)) return true;
      }
    }
    return false;
  };
  let least = Infinity;
  for (let r = 0; r <= 24; r++) for (let s = 0; s <= 17; s++) if (r + s < least && !canMiss(r, s)) least = r + s;
  assert.equal(least, candyAnswer);
  for (const [name, row] of [["圆形", round], ["五角星形", star]] as const) assert.ok(candyPrompt.includes(`| ${name} | ${row.apple} | ${row.peach} | ${row.melon} |`));
  assert.match(candyPrompt, /能摸出是圆形还是五角星形/);
  assert.deepEqual(["21", "**21**", "想了想\n答案：21 颗", "２１", "不知道"].map(readCandy), [21, 21, 21, 21, null]);
});

test("一次体检 8 个请求，数字题每次要的个数在参考数据的范围里", () => {
  const answers = checkupAnswers(false);
  assert.equal(answers.length, checkupRequests);
  assert.deepEqual(answers.map((a) => a.kind), [...Array(5).fill("candy"), ...Array(3).fill("numbers")]);
  const numbers = answers.filter((a) => a.kind === "numbers");
  assert.equal(new Set(numbers.map((a) => a.prompt.slice(0, 12))).size, 3);
  for (const a of numbers) assert.ok(a.wanted! >= 292 && a.wanted! <= 332 && a.prompt.includes(` ${a.wanted} `));
  assert.equal(checkupAnswers(true).at(-1)!.kind, "drawing");
});

test("数字指纹：认得出是谁写的，混进来的文字和超出范围的数不算", () => {
  for (const id of [picked, swapped]) {
    const [top] = matchFingerprint(lists[id]);
    assert.equal(top.id, id);
    assert.ok(top.share > 0.9);
  }
  assert.ok(Math.abs(matchFingerprint(lists[picked]).reduce((sum, m) => sum + m.share, 0) - 1) < 1e-9);
  assert.deepEqual(readNumbers("共 300 个数：\n12, 7 355\n0, 356, 9。以上是 4 个"), [12, 7, 355, 9]);
  assert.deepEqual(readNumbers("1 2 3 4", 3), [1, 2, 3]);
  assert.deepEqual([100, 300].map(enoughNumbers), [80, 165]);
  assert.deepEqual([referenceOf("gpt-6.1-sol"), referenceOf(picked), referenceOf("gpt-9")], ["gpt-6-astra", picked, null]);
  const { models, mean, scale, centroids, nuisance, sharpness } = fingerprintBank;
  assert.equal(centroids.length, models.length);
  for (const row of [mean, scale, ...centroids, ...nuisance]) assert.equal(row.length, 355);
  assert.equal(sharpness.length, 3);
});

test("一切正常时说没看到异常；第一次没有思考量可比，隔开再测就有了", () => {
  const [first, second] = reviewOf(checkup(), checkup({ minute: 10 }));
  assert.deepEqual([first.level, first.title], ["clear", "没看到异常"]);
  assert.deepEqual(first.findings.map((f) => [f.title, f.state]), [["官方换模型提示", "ok"], ["返回的模型名", "ok"], ["数字指纹", "ok"], ["糖果题", "ok"], ["思考量", "unknown"]]);
  assert.match(second.advice, /隔开测了两次/);
  assert.equal(second.findings[4].state, "ok");
  // Started right after the first one ended: not a second look.
  assert.doesNotMatch(reviewOf(checkup(), checkup({ minute: 3 }))[1].advice, /隔开测了两次/);
});

test("官方提示换了模型时直接说换成了谁", () => {
  const [review] = reviewOf(checkup({ change: (a, i) => { if (i === 2) a.rerouted = { from: picked, to: swapped, reason: "HighRiskCyberActivity" }; } }));
  assert.deepEqual([review.level, review.title], ["other", `Codex 提示这次换成了 ${swapped}`]);
  assert.match(review.findings[0].text, /收到 1 次.*高风险/);
});

test("只有一项不对说有疑点，连着两次会指出，多项不对才说指向别的模型", () => {
  const odd = { numbers: swapped };
  const [once, soon, later] = reviewOf(checkup(odd), checkup({ ...odd, minute: 2 }), checkup({ ...odd, minute: 20 }));
  assert.deepEqual([once, soon, later].map((r) => r.title), ["有疑点，再测一次看看", "有疑点，再测一次看看", "连续两次有疑点"]);
  assert.match(once.findings[2].text, /更像 gpt-5\.6-luna.*像 gpt-6\.2-astra 的可能性不到 1%/);
  assert.equal(reviewOf(checkup({ ...odd, candy: [29, 24, 21, 29, 30] }))[0].title, "多项证据指向别的模型");
  assert.equal(reviewOf(checkup({ ...odd, change: (a) => { a.served = [swapped]; } }))[0].level, "other");
  // Wrong answers and short thinking alone never name another model.
  const weak = reviewOf(checkup(), checkup({ minute: 10, candy: [29, 29, 29, 29, 29], reasoning: 400 }))[1];
  assert.deepEqual([weak.level, weak.findings[3].state, weak.findings[4].state], ["watch", "watch", "watch"]);
  assert.match(weak.findings[4].text, /约思考 400 Token.*约 1000 Token/);
});

test("返回的模型名只差版本日期不算换模型，读不到也不算", () => {
  const served = (...names: string[]) => stateOf(checkup({ change: (a) => { a.served = names; } }), "返回的模型名").state;
  assert.deepEqual([served(`${picked}-2026-11-17`), served(`${picked}-mini`), served(swapped), served()], ["ok", "other", "other", "unknown"]);
});

test("回答不够、用了工具或参考里没有的模型，都不下结论", () => {
  const stopped = checkup({ change: (a, i) => { if (i > 2) { a.state = "stopped"; delete a.text; } } });
  assert.equal(reviewOf(stopped)[0].title, "没测完，还下不了结论");
  assert.match(stateOf(stopped, "数字指纹").text, /能用的回答有 0 次/);
  const cheated = checkup({ change: (a) => { a.usedTools = true; } });
  assert.deepEqual([stateOf(cheated, "糖果题").state, stateOf(cheated, "数字指纹").state], ["unknown", "unknown"]);
  assert.match(stateOf(checkup({ model: "gpt-9", numbers: picked }), "数字指纹").text, /还没有 gpt-9/);
  assert.equal(stateOf(checkup({ reasoning: 516 }), "思考量").state, "watch");
});

test("按有效答案计数，工具回答和过短的数字串不能凑够样本或建立基线", () => {
  const excluded = checkup({ change: (a) => { a.usedTools = true; } });
  assert.equal(reviewOf(excluded)[0].level, "unfinished");
  const short = checkup({ change: (a) => { if (a.kind === "numbers") a.text = "1,2,3"; } });
  const [first, second] = reviewOf(short, checkup({ minute: 10, reasoning: 200 }));
  assert.equal(first.level, "unfinished");
  assert.equal(second.findings[4].state, "unknown");
  assert.equal(second.level, "clear");
  assert.doesNotMatch(second.advice, /隔开测了两次/);
  const minimum = checkup({ change: (a, i) => { if (i === 0 || i === 5) a.usedTools = true; } });
  assert.equal(reviewOf(minimum)[0].level, "clear");
  minimum.answers[1].usedTools = true;
  assert.equal(reviewOf(minimum)[0].level, "unfinished");
});

test("中断后的一次错答不能触发疑点或影响下次对比，已收到的正式换模型提示单独保留", () => {
  const partial = checkup({ change: (a, i) => {
    if (!i) a.text = "12";
    else { a.state = "stopped"; delete a.text; }
  } });
  const [first, second] = reviewOf(partial, checkup({ minute: 10, numbers: swapped }));
  assert.deepEqual([first.level, first.again], ["unfinished", false]);
  assert.equal(second.title, "有疑点，再测一次看看");
  partial.answers[0].served = [swapped];
  assert.equal(reviewOf(partial)[0].level, "unfinished");
  partial.answers[0].rerouted = { from: picked, to: swapped, reason: "" };
  assert.equal(reviewOf(partial)[0].level, "other");
});

test("选做画图的返回模型和换模型提示均不影响五项线索、总评和后续对比", () => {
  const run = checkup(), later = checkup({ minute: 10 });
  const expected = reviewOf(run, later);
  const drawing: Answer = { ...checkupAnswers(true).at(-1)!, state: "done", text: "<svg></svg>", served: [swapped] };
  run.answers.push(drawing);
  assert.deepEqual(reviewOf(run, later), expected);
  drawing.rerouted = { from: picked, to: swapped, reason: "" };
  assert.deepEqual(reviewOf(run, later), expected);
  drawing.state = "failed";
  assert.deepEqual(reviewOf(run, later), expected);
});

test("被排除的工具回答不能通过返回模型名或官方提示影响总评", () => {
  const run = checkup();
  const ignored = run.answers[0];
  ignored.usedTools = true;
  ignored.served = [swapped];
  ignored.rerouted = { from: picked, to: swapped, reason: "" };
  assert.deepEqual(reviewOf(run), reviewOf({ ...run, answers: run.answers.slice(1) }));
});

test("鹈鹕只取 SVG，超大或不完整的不要", () => {
  assert.equal(drawingOf("好的\n```svg\n<svg viewBox='0 0 1 1'></svg>\n```"), "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox='0 0 1 1'></svg>");
  assert.equal(drawingOf("<svg viewBox='0 0 1 1'>"), null);
  assert.equal(drawingOf(`<svg>${"x".repeat(500_000)}</svg>`), null);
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
  assert.deepEqual(estimateRun(8, [], cost, [2, 4]), { output: [8_000, 24_000], percent: [0.2, 1.2], measured: false });
  const earlier = [{ input: 0, cached: 0, output: 1_000, reasoning: 0, total: 0 }];
  assert.deepEqual(estimateRun(8, earlier, cost, null), { output: [5_600, 11_200], percent: null, measured: true });
  assert.equal(estimateRun(8, [], () => null, [2, 4]).percent, null);
});
