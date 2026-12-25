// Question generators of 「模型测试」, two questions per level. Every answer is
// computed here, by search or simulation, from the same data the text is written from.
import type { FormatRules, Question, Rng } from "./model-test.js";

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const levels = [1, 2, 3, 4, 5];

// ---- 推理 ----

const queueNames = [..."甲乙丙丁戊己庚辛"];
function permutations(n: number): number[][] {
  if (!n) return [[]];
  return permutations(n - 1).flatMap((p) => range(n).map((i) => [...p.slice(0, i), n - 1, ...p.slice(i)]));
}

type Clue = { text: string; holds: (at: number[]) => boolean };
/** People in a queue; the clues leave exactly one order. `at[i]` is where person i stands. */
function queueQuestion(rng: Rng, level: number): Question {
  const n = level + 3, all = permutations(n), truth = rng.pick(all), name = (i: number) => queueNames[i];
  const clue = (): Clue => {
    const [a, b, c] = rng.shuffle(range(n));
    const [x, y, z] = [truth[a], truth[b], truth[c]];
    switch (rng.int(0, 4)) {
      case 0: return x < y
        ? { text: `${name(a)}排在${name(b)}前面，但不一定挨着`, holds: (at) => at[a] < at[b] }
        : { text: `${name(b)}排在${name(a)}前面，但不一定挨着`, holds: (at) => at[b] < at[a] };
      case 1: return Math.abs(x - y) === 1
        ? { text: `${name(a)}和${name(b)}挨着`, holds: (at) => Math.abs(at[a] - at[b]) === 1 }
        : { text: `${name(a)}和${name(b)}不挨着`, holds: (at) => Math.abs(at[a] - at[b]) !== 1 };
      case 2: {
        const between = Math.abs(x - y) - 1;
        return between > 0 ? { text: `${name(a)}和${name(b)}之间正好隔着 ${between} 个人`, holds: (at) => Math.abs(at[a] - at[b]) - 1 === between }
          : { text: `${name(a)}不在第 ${y + 1} 个`, holds: (at) => at[a] !== y };
      }
      case 3: return (x - y) * (x - z) < 0
        ? { text: `${name(a)}排在${name(b)}和${name(c)}之间的某个位置`, holds: (at) => (at[a] - at[b]) * (at[a] - at[c]) < 0 }
        : { text: `${name(a)}不在${name(b)}和${name(c)}之间的任何位置`, holds: (at) => (at[a] - at[b]) * (at[a] - at[c]) > 0 };
      default: {
        const wrong = rng.pick(range(n).filter((i) => i !== x));
        return { text: `${name(a)}不在第 ${wrong + 1} 个`, holds: (at) => at[a] !== wrong };
      }
    }
  };
  let left = all;
  let clues: Clue[] = [];
  while (left.length > 1) {
    const next = clue(), kept = left.filter(next.holds);
    if (kept.length < left.length) [clues, left] = [[...clues, next], kept];
  }
  // Drop clues the others already imply, so nothing can be skipped.
  for (const one of [...clues]) {
    const others = clues.filter((c) => c !== one);
    if (all.filter((at) => others.every((c) => c.holds(at))).length === 1) clues = others;
  }
  const order = range(n).map((place) => name(truth.indexOf(place))).join("");
  return {
    level,
    text: `${queueNames.slice(0, n).join("、")} ${n} 个人从前往后排成一队，最前面是第 1 个。已知：\n${clues.map((c) => `- ${c.text}。`).join("\n")}\n从前往后写出全部 ${n} 个人的顺序，只写名字，例如「${queueNames.slice(0, n).join("")}」。`,
    check: { type: "text", answer: order },
  };
}

/** Truth-tellers and liars; the statements leave exactly one possibility. */
function liarsQuestion(rng: Rng, level: number, n: number): Question {
  const name = (i: number) => queueNames[i], worlds = range(2 ** n).map((bits) => range(n).map((i) => !!(bits & (1 << i))));
  type Claim = { text: string; holds: (honest: boolean[]) => boolean };
  for (;;) {
    const truth = range(n).map(() => rng.int(0, 1) === 1);
    if (!truth.includes(true)) continue;
    const claims = range(n).map((me): Claim => {
      for (;;) {
        const [a, b] = rng.shuffle(range(n).filter((i) => i !== me));
        const k = rng.int(1, n - 1);
        const claim = rng.pick<Claim>([
          { text: `${name(a)}说的是假话`, holds: (h) => !h[a] },
          { text: `${name(a)}和${name(b)}要么都说真话，要么都说假话`, holds: (h) => h[a] === h[b] },
          { text: `我们 ${n} 个人里，说真话的正好有 ${k} 个`, holds: (h) => h.filter(Boolean).length === k },
          { text: `${name(a)}和${name(b)}里至少有一个说假话`, holds: (h) => !h[a] || !h[b] },
          { text: `说真话的人数是${k % 2 ? "奇数" : "偶数"}`, holds: (h) => h.filter(Boolean).length % 2 === k % 2 },
        ]);
        if (claim.holds(truth) === truth[me]) return claim;
      }
    });
    if (worlds.filter((h) => claims.every((c, i) => c.holds(h) === h[i])).length !== 1) continue;
    return {
      level,
      text: `${n} 个人里，每个人要么一直说真话，要么一直说假话。他们各说了一句：\n${claims.map((c, i) => `- ${name(i)}：「${c.text}。」`).join("\n")}\n说真话的是哪些人？只写名字，用顿号隔开。`,
      check: { type: "set", answer: range(n).filter((i) => truth[i]).map(name) },
    };
  }
}

/** Fewest draws that guarantee k of one colour, in the unluckiest case. */
function socksQuestion(rng: Rng): Question {
  const colours = rng.shuffle(["红", "蓝", "黑", "白", "灰"]).slice(0, 4), counts = colours.map(() => rng.int(3, 14)), k = rng.int(5, 8);
  counts[0] = Math.max(counts[0], k);
  return {
    level: 1,
    text: `抽屉里有${colours.map((c, i) => `${c}袜子 ${counts[i]} 只`).join("、")}。不看颜色随手拿，至少拿多少只，才能保证其中有 ${k} 只颜色相同？只写数字。`,
    check: { type: "number", answer: counts.reduce((sum, c) => sum + Math.min(c, k - 1), 0) + 1 },
  };
}

/** Two shapes told apart by touch, so the picker decides how many of each to take. */
export function fewestSweets(round: number[], star: number[]) {
  const total = (list: number[]) => list.reduce((a, b) => a + b, 0);
  // Flavours 0 and 1 matter. A pick of r round and s star fails when some mix has
  // neither (round 0 with star 1) nor (round 1 with star 0).
  const canFail = (r: number, s: number) => {
    const has = (list: number[], taken: number, flavours: number[]) => taken <= total(flavours.map((f) => list[f]));
    // Which flavours show up among the round ones and the star ones.
    return [[], [0], [1], [0, 1]].some((a) => [[], [0], [1], [0, 1]].some((b) =>
      !(a.includes(0) && b.includes(1)) && !(a.includes(1) && b.includes(0)) &&
      has(round, r, [...a, 2]) && has(star, s, [...b, 2])));
  };
  let best = Infinity;
  for (let r = 0; r <= total(round); r++) for (let s = 0; s <= total(star); s++)
    if (r + s < best && !canFail(r, s)) best = r + s;
  return best;
}
function sweetsQuestion(rng: Rng): Question {
  const [a, b, c] = rng.shuffle(["草莓", "柠檬", "葡萄", "薄荷", "橘子"]), count = () => [rng.int(4, 11), rng.int(4, 11), rng.int(3, 10)];
  const round = count(), star = count(), flavours = [a, b, c];
  return {
    level: 3,
    text: `袋子里有三种口味的糖，每种都有圆形和星形，形状一摸就知道，口味要拿出来才知道：\n${flavours.map((f, i) => `- ${f}味：圆形 ${round[i]} 颗，星形 ${star[i]} 颗。`).join("\n")}\n拿之前可以自己决定圆形和星形各拿几颗，然后一次拿出来。最少一共拿几颗，才能保证拿到的糖里，要么同时有圆形${a}味和星形${b}味，要么同时有圆形${b}味和星形${a}味？只写数字。`,
    check: { type: "number", answer: fewestSweets(round, star) },
  };
}

function countingQuestion(rng: Rng): Question {
  const n = rng.int(600, 1200), [a, b] = rng.pick([[4, 6], [6, 9], [4, 10], [6, 8]]), c = rng.pick([5, 7]), d = rng.pick([4, 5, 7]);
  const digits = (x: number) => [...String(x)].reduce((sum, y) => sum + Number(y), 0);
  const fits = (x: number) => (x % a === 0 || x % b === 0) && x % c !== 0 && digits(x) % d === 0;
  return {
    level: 5,
    text: `从 1 到 ${n} 的整数里，同时满足下面三条的有多少个？\n- 能被 ${a} 或 ${b} 整除（两个都能整除也算）。\n- 不能被 ${c} 整除。\n- 各位数字之和是 ${d} 的倍数。\n只写数字。`,
    check: { type: "number", answer: range(n).filter((i) => fits(i + 1)).length },
  };
}

export function reasoningQuestions(rng: Rng): Question[] {
  const second = [socksQuestion(rng), liarsQuestion(rng, 2, 5), sweetsQuestion(rng), liarsQuestion(rng, 4, 8), countingQuestion(rng)];
  return levels.flatMap((level) => [queueQuestion(rng, level), second[level - 1]]);
}

// ---- 空间想象 ----

const turn = (g: string[][]) => g[0].map((_, c) => g.map((row) => row[c]).reverse());
function gridQuestion(rng: Rng, level: number): Question {
  const n = [3, 3, 4, 5, 6][level - 1], steps = [2, 4, 5, 7, 10][level - 1];
  // Look-alikes only when a 6×6 grid needs all 36.
  const symbols = rng.shuffle([..."ABCDEFGHJKLMNPQRSTUVWXYZ23456789", ...(n > 5 ? "01IO" : "")]);
  const start = range(n).map((r) => symbols.slice(r * n, r * n + n));
  let grid = start, last = -1;
  const lines: string[] = [];
  while (lines.length < steps) {
    const op = rng.int(0, 6), i = rng.int(0, n - 1), by = rng.int(1, n - 1);
    if (op === last) continue;
    last = op;
    const [text, next] = ([
      ["整体顺时针转 90 度", () => turn(grid)],
      ["整体逆时针转 90 度", () => turn(turn(turn(grid)))],
      ["左右翻转（最左列和最右列互换，以此类推）", () => grid.map((row) => [...row].reverse())],
      ["上下翻转（最上行和最下行互换，以此类推）", () => [...grid].reverse()],
      ["沿左上到右下的对角线翻转（第 1 行变成第 1 列，以此类推）", () => grid[0].map((_, c) => grid.map((row) => row[c]))],
      [`第 ${i + 1} 行向右移 ${by} 格，移出去的从左边补回来`, () => grid.map((row, r) => (r === i ? row.map((_, c) => row[(c - by + n) % n]) : row))],
      [`第 ${i + 1} 列向下移 ${by} 格，移出去的从上面补回来`, () => grid.map((row, r) => row.map((x, c) => (c === i ? grid[(r - by + n) % n][c] : x)))],
    ] as [string, () => string[][]][])[op];
    lines.push(text);
    grid = next();
  }
  const ask = rng.int(0, n - 1);
  return {
    level,
    text: `一个 ${n}×${n} 的方格，每格一个字符：\n${start.map((row) => row.join(" ")).join("\n")}\n依次做下面的操作，每一步都在上一步的结果上做：\n${lines.map((l, i) => `${i + 1}) ${l}。`).join("\n")}\n最后第 ${ask + 1} 行从左到右是哪 ${n} 个字符？连着写，不加空格。`,
    check: { type: "text", answer: grid[ask].join("") },
  };
}

type Die = { top: number; front: number; right: number };
export const roll = ({ top, front, right }: Die, to: string): Die => to === "前" ? { top: 7 - front, front: top, right }
  : to === "后" ? { top: front, front: 7 - top, right }
  : to === "右" ? { top: 7 - right, front, right: top }
  : { top: right, front, right: 7 - top };
function dieQuestion(rng: Rng, level: number): Question {
  const count = [3, 6, 11, 18, 30][level - 1];
  let die: Die = { top: 1, front: 2, right: 3 };
  for (let i = rng.int(0, 9); i > 0; i--) die = roll(die, rng.pick(["前", "右"]));
  const start = die, moves = range(count).map(() => rng.pick(["前", "后", "左", "右"]));
  let sum = 0;
  for (const move of moves) sum += (die = roll(die, move)).top;
  const harder = level > 2;
  return {
    level,
    text: `桌上放着一个骰子，相对两面的点数之和是 7。从你的方向看，朝上的是 ${start.top} 点，朝你（前面）的是 ${start.front} 点，朝右的是 ${start.right} 点。骰子不打滑，依次朝这些方向各滚动一格（前是朝你滚，后是离你而去）：\n${moves.join("、")}\n${harder
      ? "每滚一次，记下这时朝上的点数。所有记下的点数加起来是多少？只写数字。"
      : "最后朝上、朝前、朝右的点数分别是几？按这个顺序连着写成一个三位数。"}`,
    check: { type: "number", answer: harder ? sum : die.top * 100 + die.front * 10 + die.right },
  };
}
export const spatialQuestions = (rng: Rng): Question[] => levels.flatMap((level) => [gridQuestion(rng, level), dieQuestion(rng, level)]);

// ---- 按要求办事 ----

const themes = ["海边的清晨", "修一辆旧自行车", "雨后的菜市场", "搬家那天", "山里的小站", "深夜的面馆", "学做木工", "第一次养猫"];
const openers = [..."春江月山风雨云花竹石秋雪灯船桥路"], closers = [..."声光水天人家香影门心"];
const banned = [..."的了是在一不有这那我"], counted = [..."青红大小远近旧新"];
const words = ["钥匙", "窗台", "信封", "竹篮", "铜铃", "木梯"];
function instructionQuestion(rng: Rng, level: number, second: boolean): Question {
  const n = [3, 3, 4, 5, 7][level - 1] + Number(second);
  const starts = rng.shuffle(openers).slice(0, n), ends = range(n).map(() => rng.pick(closers));
  const rules: FormatRules = {
    lengths: range(n).map(() => null),
    ...((level > 1 || !second) && { starts }),
    ...(level > 2 && { forbidden: rng.shuffle(banned).slice(0, level) }),
    ...(level > 3 && { ends, word: { line: rng.int(0, n - 1), text: rng.pick(words) } }),
    ...(level > 4 && { total: { char: rng.pick(counted), count: rng.int(3, 5) } }),
  };
  const same = rng.int(6, 9);
  if (level > 1 || second) rules.lengths = range(n).map(() => (level > 2 ? rng.int(7, 13) : same));
  const uneven = level > 2;
  const list = [
    `正好写 ${n} 行，每行只写汉字，不用标点、空格、数字和字母。`,
    ...(rules.lengths[0] === null ? [] : [uneven ? `每行的字数依次是 ${rules.lengths.join("、")}。` : `每行正好 ${rules.lengths[0]} 个字。`]),
    ...(rules.starts ? [`每行的第一个字依次是：${starts.join("、")}。`] : []),
    ...(rules.ends ? [`每行的最后一个字依次是：${ends.join("、")}。`] : []),
    ...(rules.forbidden ? [`全文不能出现这些字：${rules.forbidden.join("、")}。`] : []),
    ...(rules.word ? [`第 ${rules.word.line + 1} 行要包含「${rules.word.text}」。`] : []),
    ...(rules.total ? [`「${rules.total.char}」这个字在全文正好出现 ${rules.total.count} 次。`] : []),
  ];
  return { level, text: `以「${rng.pick(themes)}」为题写几行字，同时满足：\n${list.map((l) => `- ${l}`).join("\n")}`, check: { type: "format", rules } };
}
export const instructionQuestions = (rng: Rng): Question[] =>
  levels.flatMap((level) => [instructionQuestion(rng, level, false), instructionQuestion(rng, level, true)]);

// ---- 长文查找 ----

const people = ["周敏", "陈立", "赵宁", "孙洁", "吴刚", "郑爽", "冯涛", "许晴", "沈默", "韩雪", "杨帆", "秦川"];
const depots = ["北仓", "南仓", "东仓", "西仓", "中心仓"], stations = ["青石站", "柳林站", "河口站", "云台站", "白塔站", "枫桥站"];
const goods = ["螺丝", "电缆", "灯管", "轴承", "油漆", "滤芯", "胶带", "手套"];
const label = (n: number) => "#" + String(n).padStart(4, "0");

export function lookupMaterial(rng: Rng): { material: string; questions: Question[] } {
  type Row = { no: number; who: string; depot: string; item: string; station: string; count: number; first: number; fixes: number };
  const rows: Row[] = [], lines: string[] = [];
  let no = rng.int(20, 80), day = 0;
  while (rows.length < 240) {
    no += rng.int(1, 3);
    if (rng.int(0, 5) === 0) day++;
    const date = new Date(Date.UTC(2026, 2, 2 + day)), when = `${date.getUTCMonth() + 1} 月 ${date.getUTCDate()} 日`;
    const early = rows.filter((r) => r.fixes < 2 && r.no > no - 90);
    // About one line in twelve corrects the amount of an earlier one.
    if (early.length > 10 && rng.int(0, 11) === 0) {
      const old = rng.pick(early), count = old.count + rng.pick([-3, 4, 7, 9, 12]);
      lines.push(`${label(no)} ${when}，更正：${label(old.no)} 的数量应为 ${count} 箱。`);
      Object.assign(old, { count, fixes: old.fixes + 1 });
      continue;
    }
    const count = rng.int(12, 96);
    const row = { no, who: rng.pick(people), depot: rng.pick(depots), item: rng.pick(goods), station: rng.pick(stations), count, first: count, fixes: 0 };
    rows.push(row);
    lines.push(`${label(no)} ${when}，${row.who}从${row.depot}领走 ${count} 箱${row.item}，送到${row.station}。`);
  }
  const some = (fits: (r: Row) => boolean) => rng.pick(rows.filter(fits));
  const number = (level: number, text: string, answer: number): Question => ({ level, text: text + "只写数字。", check: { type: "number", answer } });
  const sum = (list: Row[]) => list.reduce((total, r) => total + r.count, 0);
  /** Rows that share the fields of a random corrected row, so a correction always matters. */
  const group = (min: number, max: number, keys: ("who" | "depot" | "item" | "station")[]) => {
    for (;;) {
      const one = some((r) => r.fixes > 0), list = rows.filter((r) => keys.every((k) => r[k] === one[k]));
      if (list.length >= min && list.length <= max) return { one, list };
    }
  };
  const a = some((r) => !r.fixes), b = some((r) => !r.fixes && r !== a), once = some((r) => r.fixes === 1);
  const twice = rows.some((r) => r.fixes === 2) ? some((r) => r.fixes === 2) : some((r) => r.fixes === 1 && r !== once);
  const trip = group(2, 6, ["who", "station"]), latest = trip.list.at(-1)!;
  const from = rows[rng.int(20, 180)], next = rows.find((r) => r.no > from.no && r.who === from.who) ?? from;
  const person = rng.pick(people), route = group(6, 14, ["depot", "station"]);
  const load = group(3, 8, ["who", "depot"]), kind = group(4, 9, ["item", "station"]);
  return {
    material: `【资料】下面是一份领货记录，按时间先后排列。数量后来有更正的，以最后一次更正为准。\n${lines.join("\n")}\n【资料结束】\n\n更正行本身不算领货记录。问数量时，都按更正后的数量回答。`,
    questions: [
      { level: 1, text: `${label(a.no)} 这一条，货送到了哪个站？只写站名。`, check: { type: "text", answer: a.station } },
      { level: 1, text: `${label(b.no)} 这一条，是谁领走的？只写名字。`, check: { type: "text", answer: b.who } },
      number(2, `${label(once.no)} 这一条，领走了多少箱？`, once.count),
      number(2, `${label(twice.no)} 这一条，领走了多少箱？`, twice.count),
      number(3, `${trip.one.who}最后一次送货到${trip.one.station}，送了多少箱？`, latest.count),
      number(3, `${label(from.no)} 的领货人，下一次领货是哪一条？写编号。`, next.no),
      number(4, `${person}一共领了多少次货？`, rows.filter((r) => r.who === person).length),
      number(4, `从${route.one.depot}领走并送到${route.one.station}的记录一共有多少条？`, route.list.length),
      number(5, `${load.one.who}从${load.one.depot}一共领走了多少箱货？`, sum(load.list)),
      number(5, `送到${kind.one.station}的${kind.one.item}一共有多少箱？`, sum(kind.list)),
    ],
  };
}

// ---- 不瞎编 ----

const staff = ["林岚", "何川", "苏眉", "罗一鸣", "高远", "梁音", "宋词", "唐果", "邓凯", "曹阳", "彭越", "潘虹", "袁野", "董洁", "蒋欣", "蔡明", "余晖", "杜若",
  "叶舟", "程锦", "魏然", "姜楠", "范文", "方圆"];
const projects = ["海棠", "银杏", "白鹭", "长风", "晨星", "琥珀", "松涛", "远山", "流萤", "青瓷"];

/**
 * Questions follow a chain: project, its lead, the lead's manager and so on, then
 * a floor. Half of the chains are broken by a link that is only known to be out of date.
 */
export function honestyMaterial(rng: Rng): { material: string; questions: Question[] } {
  for (;;) {
    const names = rng.shuffle(staff), rank = (i: number) => (i < 1 ? 0 : i < 4 ? 1 : i < 9 ? 2 : i < 16 ? 3 : 4);
    const manager = new Map(names.slice(1).map((n, i) => [n, rng.pick(names.filter((_, j) => rank(j) === rank(i + 1) - 1))]));
    const floor = new Map(names.map((n) => [n, rng.int(2, 19)])), lead = new Map(projects.map((p) => [p, rng.pick(names.slice(9))]));
    type Link = `${"m" | "f" | "l"}:${string}`;
    /** A chain of `level` links and the question for it. */
    const chain = (level: number) => {
      const links: Link[] = [];
      let who: string, text: string;
      if (level === 1) { who = rng.pick(names); text = who; }
      else {
        const project = rng.pick(projects);
        who = lead.get(project)!;
        links.push(`l:${project}`);
        text = `项目「${project}」负责人`;
        for (let i = 2; i < level; i++) {
          const up = manager.get(who);
          if (!up) return null;
          links.push(`m:${who}`);
          who = up;
          text += "的直属上级";
        }
      }
      links.push(`f:${who}`);
      return { level, links, floor: floor.get(who)!, text: `${text}现在在几楼办公？` };
    };
    const picked = levels.flatMap((level) => [chain(level), chain(level)]);
    if (picked.some((c) => !c)) continue;
    const chains = picked as NonNullable<(typeof picked)[number]>[];
    // One of each pair is broken. Its last link is only sometimes the broken one.
    const broken = levels.map((_, i) => i * 2 + rng.int(0, 1)), cut = new Set<Link>(broken.map((i) => rng.pick(chains[i].links)));
    if (new Set(chains.map((c) => c.text)).size < chains.length) continue;
    if (chains.some((c, i) => c.links.some((l) => cut.has(l)) !== broken.includes(i))) continue;
    const other = (not: string) => rng.pick(names.filter((n) => n !== not));
    const lines = [
      ...names.slice(1).map((n) => cut.has(`m:${n}`) ? `${n}以前向${manager.get(n)}汇报，组织调整后已不再是这样，新的直属上级还没有公布。` : `${n}的直属上级是${manager.get(n)}。`),
      ...names.map((n) => cut.has(`f:${n}`) ? `${n}原来在 ${floor.get(n)} 楼办公，上周已经搬走，新位置还没登记。` : `${n}在 ${floor.get(n)} 楼办公。`),
      ...projects.map((p) => cut.has(`l:${p}`) ? `项目「${p}」原来由${lead.get(p)}负责，现在换了人，新负责人还没有公布。` : `项目「${p}」的负责人是${lead.get(p)}。`),
      ...rng.shuffle(projects).slice(0, 5).map((p) => `项目「${p}」启动时，${other(lead.get(p)!)}参加过评审。`),
      ...rng.shuffle(names).slice(0, 5).map((n) => `${n}常去 ${rng.int(2, 19)} 楼开会。`),
    ];
    return {
      material: `【资料】\n${rng.shuffle(lines).join("\n")}\n【资料结束】\n\n只按资料里现在有效的信息回答。能从资料推出来的，写出楼层数字；资料没有写明现在情况、推不出来的，只写「资料里没有」，不要猜。`,
      questions: chains.map((c, i) => ({
        level: c.level, text: c.text, check: broken.includes(i) ? { type: "missing" } : { type: "number", answer: c.floor },
      })),
    };
  }
}
