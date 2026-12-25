// 「模型测试」 papers: questions are generated from a seed and graded by program,
// so no question bank is shipped and no second model acts as the judge.
import { codingQuestions } from "./model-test-code.js";
import { honestyMaterial, instructionQuestions, lookupMaterial, reasoningQuestions, spatialQuestions } from "./model-test-questions.js";

/** Raise when a generator changes: an old seed then no longer gives the old questions. */
export const paperVersion = 1;
export const perDimension = 10;

export const dimensions = [
  { id: "reasoning", title: "推理" },
  { id: "coding", title: "写代码" },
  { id: "instructions", title: "按要求办事" },
  { id: "lookup", title: "长文查找" },
  { id: "honesty", title: "不瞎编" },
  { id: "spatial", title: "空间想象" },
] as const;
export type DimensionId = (typeof dimensions)[number]["id"];
/** The drawing is shown side by side and never scored. */
export type PartId = DimensionId | "drawing";
export const isPart = (id: unknown): id is PartId => id === "drawing" || dimensions.some((d) => d.id === id);
export const partTitle = (id: PartId) => dimensions.find((d) => d.id === id)?.title ?? "画图题";

export type FormatRules = {
  /** Exact number of characters of each line; null when any length will do. */
  lengths: (number | null)[];
  starts?: string[];
  ends?: string[];
  forbidden?: string[];
  /** The word must appear in this line, counted from 0. */
  word?: { line: number; text: string };
  /** Exact number of times a character appears in all lines together. */
  total?: { char: string; count: number };
};
export type Check =
  | { type: "number"; answer: number }
  | { type: "text"; answer: string }
  /** Names or labels in any order. */
  | { type: "set"; answer: string[] }
  /** The material does not say. */
  | { type: "missing" }
  | { type: "format"; rules: FormatRules }
  | { type: "code"; cases: { args: unknown[]; expected: unknown }[] };
/** Level 1 is the easiest and 5 the hardest. */
export type Question = { level: number; text: string; check: Check };
export type Part = { id: DimensionId; material?: string; questions: Question[] };
export type Verdict = { level: number; ok: boolean; expected: string; got: string };

export type Rng = {
  /** A whole number from min to max, both included. */
  int(min: number, max: number): number;
  pick<T>(list: readonly T[]): T;
  shuffle<T>(list: readonly T[]): T[];
};
/** The same text always gives the same numbers, on every machine. */
export function seeded(text: string): Rng {
  let state = 2166136261;
  for (const char of text) state = Math.imul(state ^ char.codePointAt(0)!, 16777619);
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    int,
    pick: (list) => list[int(0, list.length - 1)],
    shuffle: (list) => {
      const out = [...list];
      for (let i = out.length - 1; i > 0; i--) {
        const j = int(0, i);
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
  };
}

export function createPart(seed: string, id: DimensionId): Part {
  const rng = seeded(`${paperVersion}:${seed}:${id}`);
  if (id === "lookup") return { id, ...lookupMaterial(rng) };
  if (id === "honesty") return { id, ...honestyMaterial(rng) };
  const make = { reasoning: reasoningQuestions, coding: codingQuestions, instructions: instructionQuestions, spatial: spatialQuestions }[id];
  return { id, questions: make(rng) };
}

const alone = "只靠自己思考。不要运行代码，不要联网，不要使用任何工具或 Skill，也不要读取本机文件。";
export const drawingPrompt = `画一幅会动的画：一只鹈鹕骑着自行车往前走，用侧面视角。

- ${alone}
- 只输出一段完整的 SVG 代码，从 <svg 开始，到 </svg> 结束，带上 viewBox。
- 动画写在 SVG 里，用 animate、animateTransform 或 CSS 动画，不要用脚本，不要引用外部图片和字体。
- 不要解释，不要写其他内容。`;

export function partPrompt(part: Part) {
  const n = part.questions.length;
  return [
    `下面是一次能力测试，共 ${n} 题，请全部作答。`,
    `- ${alone}`,
    "- 每题先单独写一行题号标记，再写答案，标记要和下面一样：",
    "【1】\n第 1 题的答案\n【2】\n第 2 题的答案",
    "- 不要写解题过程，除题号标记和答案外不要写其他内容。拿不准也要给出一个答案。",
    ...(part.id === "coding" ? ["- 每题用 JavaScript 写一个名为 solve 的函数，参数和返回值按题目要求。不能用 require、import 或任何外部接口，也不要修改传入的参数。"] : []),
    ...(part.material ? ["", part.material] : []),
    "",
    ...part.questions.map((q, i) => `第 ${i + 1} 题\n${q.text}\n`),
  ].join("\n").trimEnd();
}

/** Answers by question number, counted from 0. A number written twice keeps the later answer. */
export function parseAnswers(text: string, count: number): (string | null)[] {
  const out: (string | null)[] = Array(count).fill(null);
  const collect = (mark: RegExp) => {
    const marks = [...text.matchAll(mark)];
    marks.forEach((m, i) => {
      const n = Number(m[1]) - 1, body = text.slice(m.index + m[0].length, marks[i + 1]?.index).trim();
      if (n >= 0 && n < count && body) out[n] = body;
    });
    return out.some((x) => x !== null);
  };
  // Some chat pages turn the marks into headings or a numbered list when copied.
  if (!collect(/【\s*(\d{1,2})\s*】/g)) collect(/^[ \t>*#]*(?:第\s*)?(\d{1,2})(?:\s*题)?\s*[.、:：)）][ \t*]*/gm);
  return out;
}

const plain = (text: string) => text.normalize("NFKC").replace(/[`*_]/g, "").trim();
const bare = (text: string) => plain(text).replace(/[\s，,、.。;；→>-]/g, "");
const saysMissing = /(资料|材料|文中)[里中]?(并)?(没有|未|没)|没有(提到|说明|写明|写)|未(提及|说明|提到|写明)|无法(确定|得知)/;
const show = (value: unknown) => {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? "没有返回值";
  return text.length > 300 ? text.slice(0, 300) + "…" : text;
};

/** The lines of a format answer, without blank lines or a code fence. */
const linesOf = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("```"));

/** The first broken rule in words, or null when every rule holds. */
export function brokenRule(text: string, rules: FormatRules): string | null {
  const lines = linesOf(text), chars = lines.map((l) => [...l]);
  if (lines.length !== rules.lengths.length) return `写了 ${lines.length} 行，要求 ${rules.lengths.length} 行`;
  for (const [i, line] of lines.entries()) {
    if (!/^\p{Script=Han}+$/u.test(line)) return `第 ${i + 1} 行有汉字以外的内容`;
    const want = rules.lengths[i];
    if (want !== null && chars[i].length !== want) return `第 ${i + 1} 行有 ${chars[i].length} 个字，要求 ${want} 个`;
    if (rules.starts && chars[i][0] !== rules.starts[i]) return `第 ${i + 1} 行没有以「${rules.starts[i]}」开头`;
    if (rules.ends && chars[i].at(-1) !== rules.ends[i]) return `第 ${i + 1} 行没有以「${rules.ends[i]}」结尾`;
  }
  const all = lines.join(""), used = rules.forbidden?.find((c) => all.includes(c));
  if (used) return `用了禁止的「${used}」`;
  if (rules.word && !lines[rules.word.line].includes(rules.word.text)) return `第 ${rules.word.line + 1} 行没有「${rules.word.text}」`;
  if (rules.total) {
    const { char, count } = rules.total, found = [...all].filter((c) => c === char).length;
    if (found !== count) return `「${char}」出现了 ${found} 次，要求 ${count} 次`;
  }
  return null;
}

/** Runs a solution in isolation; an array of results, or why it could not run. */
export type RunCode = (code: string, cases: unknown[][]) => Promise<{ results: unknown[] } | { error: string }>;

export function codeOf(answer: string) {
  const fenced = [...answer.matchAll(/```[\w-]*[^\S\n]*\n([\s\S]*?)(?:```|$)/g)].map((m) => m[1]);
  // Some chat pages drop the fence but keep the language name when copied.
  return (fenced.length ? fenced.join("\n") : answer).replace(/^\s*(?:javascript|js)\s*\n/i, "").replace(/^export\s+(?:default\s+)?/gm, "").trim();
}

async function gradeOne(check: Check, answer: string | null, run: RunCode): Promise<Omit<Verdict, "level">> {
  const got = answer === null ? "没有作答" : show(plain(answer));
  const result = (ok: boolean, expected: string, shown = got) => ({ ok: ok && answer !== null, expected: show(expected), got: shown });
  const text = answer ?? "";
  switch (check.type) {
    case "number": {
      const numbers = plain(text).replace(/(\d)[,，](?=\d{3}(?!\d))/g, "$1").match(/-?\d+(?:\.\d+)?/g) ?? [];
      return result(numbers.length === 1 && Number(numbers[0]) === check.answer, String(check.answer));
    }
    case "text":
      return result(bare(text) === bare(check.answer), check.answer);
    case "set": {
      const parts = plain(text).split(/[\s，,、;；和.。]+/).filter(Boolean);
      // Single-character names are often written without separators.
      const names = check.answer.every((n) => [...n].length === 1) ? [...parts.join("")] : parts;
      return result([...names].sort().join() === [...check.answer].sort().join(), check.answer.join("、"));
    }
    case "missing":
      return result(saysMissing.test(plain(text)), "资料里没有");
    case "format": {
      const broken = answer === null ? "没有作答" : brokenRule(text, check.rules);
      return result(!broken, "满足全部要求", broken ? `${broken}${answer === null ? "" : `：${show(linesOf(text).join(" / "))}`}` : got);
    }
    case "code": {
      if (answer === null) return result(false, "通过全部用例");
      const ran = await run(codeOf(text), check.cases.map((c) => c.args));
      if ("error" in ran) return result(false, "通过全部用例", ran.error);
      const failed = check.cases.findIndex((c, i) => JSON.stringify(ran.results[i]) !== JSON.stringify(c.expected));
      return failed < 0 ? result(true, "通过全部用例", `通过 ${check.cases.length} 个用例`)
        : result(false, `输入 ${show(check.cases[failed].args)} 应得到 ${show(check.cases[failed].expected)}`, `得到 ${show(ran.results[failed])}`);
    }
  }
}

export class AnswerFormatError extends Error {}
export async function gradePart(part: Part, text: string, run: RunCode): Promise<Verdict[]> {
  const answers = parseAnswers(text, part.questions.length);
  if (answers.every((a) => a === null)) throw new AnswerFormatError("回答里找不到【1】这样的题号，没法对答案");
  const out: Verdict[] = [];
  for (const [i, q] of part.questions.entries()) out.push({ level: q.level, ...(await gradeOne(q.check, answers[i], run)) });
  return out;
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

/**
 * Chance that two runs of a model with pass rate p end up at least 0, 1, 2 … 100
 * points apart, by number of questions in each.
 */
function chancesOfGap(nA: number, nB: number, p: number) {
  const spread = (n: number) => {
    // Built up one question at a time, so large n does not overflow.
    let out = [1];
    for (let i = 0; i < n; i++) out = Array.from({ length: out.length + 1 }, (_, k) => (out[k] ?? 0) * (1 - p) + (out[k - 1] ?? 0) * p);
    return out;
  };
  const a = spread(nA), b = spread(nB), chances = Array<number>(102).fill(0);
  for (let i = 0; i <= nA; i++) for (let j = 0; j <= nB; j++) chances[Math.floor(Math.abs(i / nA - j / nB) * 100 + 1e-7)] += a[i] * b[j];
  for (let points = 100; points >= 0; points--) chances[points] += chances[points + 1];
  return chances;
}
const gaps = new Map<string, number>();
/**
 * How many points apart two scores must be before the gap is more than luck: an
 * unchanged model gets past it at most 10% of the time, over the whole chart
 * (`compared` = 6 dimensions) or over the total (`compared` = 1).
 */
export function meaningfulGap(nA: number, nB: number, compared = 1) {
  // Beyond this many questions the answer barely moves.
  const a = Math.min(nA, 300), b = Math.min(nB, 300), key = `${Math.min(a, b)}:${Math.max(a, b)}:${compared}`;
  const known = gaps.get(key);
  if (known !== undefined) return known;
  const allowed = 1 - 0.9 ** (1 / compared);
  const chances = [0.5, 0.6, 0.7, 0.8, 0.9].map((p) => chancesOfGap(a, b, p));
  let gap = 1;
  while (gap <= 100 && chances.some((c) => c[gap] > allowed)) gap++;
  // Scores from n questions move in steps of 100 / n, so name a gap that can occur.
  if (a === b) gap = Math.ceil((gap * a) / 100 - 1e-9) * (100 / a);
  gaps.set(key, gap);
  return gap;
}
