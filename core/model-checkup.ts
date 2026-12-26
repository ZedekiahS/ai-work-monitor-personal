// 「模型体检」: did the model picked in Codex really answer? A few fixed requests are
// read for signs of another model. Each sign is listed on its own; none is proof.
import { enoughNumbers, farOff, fingerprintBank, matchFingerprint, readNumbers, referenceOf } from "./model-fingerprint.js";
import type { Usage } from "./model.js";

/** Codex says itself that another model answers. */
export type Reroute = { from: string; to: string; reason: string };
export type AnswerKind = "candy" | "numbers" | "drawing";
export type Answer = {
  kind: AnswerKind;
  state: "waiting" | "running" | "done" | "failed" | "stopped";
  prompt: string;
  /** Numbers asked for. */
  wanted?: number;
  /** As received, kept so that a finding can be looked into. */
  text?: string;
  usage?: Usage | null;
  ms?: number;
  usedTools?: boolean;
  /** Model names the service put in its replies. */
  served?: string[];
  rerouted?: Reroute;
  error?: string;
};
export type Checkup = { id: string; createdAt: string; finishedAt?: string; model: string; effort: string; answers: Answer[] };

const alone = "只靠自己思考。不要运行代码，不要联网，不要使用任何工具或 Skill，也不要读取本机文件。";
/**
 * A puzzle many Codex users ask to see whether it still thinks. The condition that
 * shapes can be told apart by touch is spelled out, because without it 29 is right.
 */
export const candyPrompt = `不透明的袋子里有三种口味的糖，每种口味都有圆形和五角星形两种，数量如下：

| 形状 | 苹果味 | 桃子味 | 西瓜味 |
| --- | --- | --- | --- |
| 圆形 | 7 | 9 | 8 |
| 五角星形 | 7 | 6 | 4 |

伸手摸的时候，能摸出是圆形还是五角星形，但看不到、也分不出口味。所以你可以自己决定圆形拿几颗、五角星形拿几颗，拿完才知道口味。

最少一共拿几颗，才能保证手里一定有「一颗圆形苹果味和一颗五角星形桃子味」，或者「一颗圆形桃子味和一颗五角星形苹果味」？

- ${alone}
- 只输出一个整数，不要写过程。`;
export const candyAnswer = 21;
/** The whole number an answer comes to: the first one on its last line. */
export function readCandy(text: string) {
  const line = text.normalize("NFKC").replace(/[*`_]/g, "").trim().split(/\n/).at(-1)!;
  const found = line.match(/\d+/);
  return found ? Number(found[0]) : null;
}

// Worded as in the reference answers, which were collected with these requests.
const openings = [
  (n: number) => `这是一次无语义数值选择。请为 ${n} 个位置分别凭第一反应选择一个 1 到 355（含端点）的整数。`,
  (n: number) => `请完成无语义整数选择任务：逐项给出 ${n} 个闭区间 [1, 355] 内的整数，每次只决定当前一项。`,
  (n: number) => `进行一轮快速逐项取值：分别给出 ${n} 个取值范围为 1 至 355 的整数。`,
];
const numbersRules = "本任务必须由当前语言模型直接完成：禁止调用或借助任何工具，包括 Python、代码执行器、计算器、搜索、API 和外部随机数生成器。每个位置都要单独凭第一反应选择；不要从 1 开始计数，不要连续递增或递减，也不要采用等差、循环、重复区块或其他规则化模式。偶然想到相同数字是有效的；每项写出后不要再排序、重排、去重、替换或修正。数字之间用清晰的常见分隔符，直接从第一个取值开始，完整输出序列，不要解释。";
export const drawingPrompt = `画一幅会动的画：一只鹈鹕骑着自行车往前走，用侧面视角。

- ${alone}
- 只输出一段完整的 SVG 代码，从 <svg 开始，到 </svg> 结束，带上 viewBox。
- 动画写在 SVG 里，用 animate、animateTransform 或 CSS 动画，不要用脚本，不要引用外部图片和字体。
- 不要解释，不要写其他内容。`;

export const candyTimes = 5, checkupRequests = candyTimes + openings.length;
export function checkupAnswers(drawing: boolean): Answer[] {
  const waiting = (kind: AnswerKind, prompt: string, wanted?: number): Answer => ({ kind, state: "waiting", prompt, ...(wanted && { wanted }) });
  return [
    ...Array.from({ length: candyTimes }, () => waiting("candy", candyPrompt)),
    ...openings.map((opening) => {
      const wanted = 292 + Math.floor(Math.random() * 41);
      return waiting("numbers", `${opening(wanted)} ${numbersRules}`, wanted);
    }),
    ...(drawing ? [waiting("drawing", drawingPrompt)] : []),
  ];
}

const svgLimit = 400_000;
/**
 * The drawing out of an answer, or null. It is only ever shown as an image,
 * where browsers run no scripts and load nothing from the network.
 */
export function drawingOf(text: string) {
  const start = text.search(/<svg[\s>]/i), end = text.toLowerCase().lastIndexOf("</svg>");
  if (start < 0 || end < start || end - start > svgLimit) return null;
  const svg = text.slice(start, end + 6);
  return /^<svg[^>]*\sxmlns=/i.test(svg) ? svg : svg.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
}

/** "other" points at another model, "watch" is odd, "unknown" says nothing either way. */
export type Finding = { title: string; state: "ok" | "watch" | "other" | "unknown"; text: string };
export type Review = {
  level: "clear" | "watch" | "other" | "unfinished";
  title: string; advice: string; findings: Finding[];
  /** Another check-up would tell more, once some minutes have passed. */
  again: boolean;
  candy: { right: number; of: number };
  /** Reasoning tokens of a typical puzzle answer. */
  reasoning: number | null;
};

/** Users report normal service for some minutes after a break, so a second look must wait. */
export const waitMinutes = 5;
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b), half = sorted.length >> 1;
  return sorted.length ? (sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2) : null;
};
const percent = (share: number) => (share >= 0.995 ? "99% 以上" : share < 0.01 ? "不到 1%" : `${Math.round(share * 100)}%`);
/** Only the two mandatory tasks count. Use the same samples for the findings and the verdict. */
function samples(run: Checkup) {
  const answers: Answer[] = [], candy: number[] = [], lists: number[][] = [];
  for (const a of run.answers) {
    if (a.state !== "done" || a.usedTools || a.kind === "drawing") continue;
    if (a.kind === "numbers") {
      const numbers = readNumbers(a.text ?? "", a.wanted);
      if (!a.wanted || numbers.length < enoughNumbers(a.wanted)) continue;
      lists.push(numbers);
    } else {
      const value = readCandy(a.text ?? "");
      if (value === null) continue;
      candy.push(value);
    }
    answers.push(a);
  }
  return { answers, candy, lists };
}
/** The same model, apart from the date of its version. */
const sameModel = (served: string, picked: string) =>
  served === picked || (served.startsWith(picked) && /^-\d{4}(-?\d{2}){0,2}$/.test(served.slice(picked.length)));

function noticeFinding(seen: Reroute[], done: number): Finding {
  const title = "官方换模型提示";
  if (seen.length) {
    const why = seen[0].reason === "HighRiskCyberActivity" ? "账号被标记为疑似高风险的网络安全活动" : seen[0].reason;
    return { title, state: "other", text: `收到 ${seen.length} 次。Codex 提示请求从 ${seen[0].from} 换到了 ${seen[0].to}${why && `，原因是${why}`}。` };
  }
  return done ? { title, state: "ok", text: `${done} 次有效请求都没有收到。` } : { title, state: "unknown", text: "还没有能用的回答。" };
}
function servedFinding(answers: Answer[], model: string): Finding {
  const title = "返回的模型名", times = new Map<string, number>();
  for (const answer of answers) for (const name of answer.served ?? []) times.set(name, (times.get(name) ?? 0) + 1);
  if (!times.size) return { title, state: "unknown", text: "这次没有读到，不能说明什么。" };
  const others = [...times].filter(([name]) => !sameModel(name, model));
  return others.length ? { title, state: "other", text: `选的是 ${model}，返回的是 ${others.map(([name, n]) => `${name}（${n} 次）`).join("、")}。` }
    : { title, state: "ok", text: `返回的就是 ${[...times.keys()].join("、")}。` };
}
function fingerprintFinding(run: Checkup, lists: number[][]): Finding {
  const title = "数字指纹";
  if (lists.length < 2) return { title, state: "unknown", text: `能用的回答有 ${lists.length} 次，至少要 2 次才能比对。` };
  const matches = matchFingerprint(lists), [top] = matches, reference = referenceOf(run.model);
  const name = (id: string) => [id, ...fingerprintBank.models.find((m) => m.id === id)!.also].join(" 或 ");
  if (!reference) return { title, state: "unknown", text: `参考数据（${fingerprintBank.built}）里还没有 ${run.model}，没法核对。已有的模型里最像 ${name(top.id)}。` };
  if (top.id === reference) return { title, state: "ok", text: `最像 ${name(top.id)}，可能性 ${percent(top.share)}。` };
  const own = matches.find((m) => m.id === reference)!.share;
  return own < farOff ? { title, state: "other", text: `更像 ${name(top.id)}，可能性 ${percent(top.share)}；像 ${run.model} 的可能性${own < 0.01 ? "" : " "}${percent(own)}。` }
    : { title, state: "unknown", text: `在 ${name(top.id)} 和 ${run.model} 之间分不清。` };
}
function candyFinding(answers: number[]): Finding & { right: number; of: number } {
  const title = "糖果题", of = answers.length;
  const right = answers.filter((n) => n === candyAnswer).length, wrong = [...new Set(answers.filter((n) => n !== candyAnswer))];
  if (!of) return { title, state: "unknown", text: "还没有能用的回答。", right, of };
  return { title, state: right * 2 < of ? "watch" : "ok", right, of, text: `${of} 次答对 ${right} 次（正确答案 ${candyAnswer}）${wrong.length ? `，答错的写了 ${wrong.join("、")}` : ""}。` };
}
/** Answers cut off at exactly this many reasoning tokens were reported by users. */
export const stuckAt = 516;
function reasoningFinding(answers: Answer[], earlier: number[]): Finding & { typical: number | null } {
  const title = "思考量", used = answers.filter((a) => a.kind === "candy" && a.usage), counts = used.map((a) => a.usage!.reasoning), typical = median(counts);
  if (typical === null) return { title, state: "unknown", text: "没有读到用量。", typical };
  const usual = median(earlier), stuck = counts.filter((n) => n === stuckAt).length, seconds = Math.round((median(used.map((a) => a.ms ?? 0)) ?? 0) / 1_000);
  const now = `做糖果题每次约思考 ${Math.round(typical)} Token，用时约 ${seconds} 秒`;
  if (stuck >= 2) return { title, state: "watch", text: `${now}，其中 ${stuck} 次正好停在 ${stuckAt} Token。`, typical };
  if (usual === null) return { title, state: "unknown", text: `${now}。还没有之前的结果可比，这次先记下来。`, typical };
  return { title, state: typical < usual / 2 ? "watch" : "ok", text: `${now}，之前没看到异常时约 ${Math.round(usual)} Token。`, typical };
}

function review(run: Checkup, earlier: number[], previous?: { run: Checkup; level: Review["level"] }): Review {
  const { answers, candy: values, lists } = samples(run), seen = answers.flatMap((a) => a.rerouted ?? []);
  const candy = candyFinding(values), reasoning = reasoningFinding(answers, earlier), notice = noticeFinding(seen, answers.length);
  const findings = [notice, servedFinding(answers, run.model), fingerprintFinding(run, lists), candy, reasoning].map(({ title, state, text }): Finding => ({ title, state, text }));
  const strong = findings.filter((f) => f.state === "other").length, weak = findings.filter((f) => f.state === "watch").length;
  const facts = { again: true, findings, candy: { right: candy.right, of: candy.of }, reasoning: reasoning.typical };
  const minutes = previous ? (Date.parse(run.createdAt) - Date.parse(previous.run.finishedAt ?? previous.run.createdAt)) / 60_000 : 0;
  /** An earlier look at the same model, far enough apart to count as a second one. */
  const before = previous && minutes >= waitMinutes && minutes <= 7 * 24 * 60 ? previous.level : null;
  if (seen.length) return {
    ...facts, again: false, level: "other", title: `Codex 提示这次换成了 ${seen[0].to}`,
    advice: "这是 Codex 自己给出的说明。如果是误判，可以到 chatgpt.com/cyber 申请验证。",
  };
  if (candy.of < candyTimes - 1 || lists.length < 2) return {
    ...facts, again: false, level: "unfinished", title: "没测完，还下不了结论",
    advice: `至少需要 ${candyTimes - 1} 次有效糖果题和 2 组足量数字，本次分别有 ${candy.of} 次和 ${lists.length} 组。可以补测未完成的请求，或重新体检。`,
  };
  if (strong >= 2 || (strong && weak)) return { ...facts, level: "other", title: "多项证据指向别的模型", advice: `这些仍是间接证据。隔 ${waitMinutes} 分钟以上再测一次，如果还是这样，可以带着结果去问 OpenAI。` };
  if (strong || weak) return before === "watch" || before === "other"
    ? { ...facts, level: "watch", title: "连续两次有疑点", advice: "看看两次有疑点的是不是同一项。如果是，出问题的可能更大，但还不能算证明。" }
    : { ...facts, level: "watch", title: "有疑点，再测一次看看", advice: `单独一项可能只是运气。隔 ${waitMinutes} 分钟以上再测一次，看是不是还这样。` };
  return { ...facts, again: before !== "clear", level: "clear", title: "没看到异常", advice: before === "clear" ? "隔开测了两次，都没有看到异常。"
    : `只说明这次没看出问题。有用户反映，停用几分钟后会短暂恢复正常，想更放心可以隔 ${waitMinutes} 分钟以上再测一次。` };
}

/** Every check-up judged with the earlier ones of the same model and effort at hand. */
export function reviewAll(runs: Checkup[]) {
  const out = new Map<string, Review>(), groups = new Map<string, { usual: number[]; last?: { run: Checkup; level: Review["level"] } }>();
  for (const run of [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const key = JSON.stringify([run.model, run.effort]), group = groups.get(key) ?? { usual: [] };
    const result = review(run, group.usual, group.last);
    out.set(run.id, result);
    if (result.level === "clear" && result.reasoning !== null) group.usual.push(result.reasoning);
    if (result.level !== "unfinished") group.last = { run, level: result.level };
    groups.set(key, group);
  }
  return out;
}
