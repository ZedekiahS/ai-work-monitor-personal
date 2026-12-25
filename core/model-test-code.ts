// 「写代码」 questions of 「模型测试」. Each has a reference solution here; the hidden
// cases are random inputs with the reference's results as the expected ones.
import type { Question, Rng } from "./model-test.js";

const times = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
type Task = { text: string; solve: (...args: any[]) => unknown; cases: unknown[][] };

function sumTask(rng: Rng): Task {
  const a = rng.pick([3, 4, 6]), b = rng.pick([5, 7]), nums = () => times(rng.int(4, 12), () => rng.int(-60, 60));
  return {
    text: `solve(nums)：nums 是整数数组。把其中能被 ${a} 整除、但不能被 ${b} 整除的数取绝对值后相加，返回这个和。没有符合的数时返回 0。`,
    solve: (list: number[]) => list.filter((x) => x % a === 0 && x % b !== 0).reduce((sum, x) => sum + Math.abs(x), 0),
    cases: [[[]], [[0, a, -a, a * b, -a * b]], ...times(8, () => [nums()])],
  };
}

function runsTask(rng: Rng): Task {
  const k = rng.int(3, 4), text = () => times(rng.int(3, 8), () => rng.pick([..."abcxyz"]).repeat(rng.int(1, 6))).join("");
  return {
    text: `solve(s)：s 只含小写字母。把连续相同、且长度不少于 ${k} 的一段字母换成「字母加长度」，短于 ${k} 的保持原样，返回新字符串。例如「${"a".repeat(k)}bb」变成「a${k}bb」。`,
    solve: (s: string) => s.replace(/(.)\1*/g, (run, c) => (run.length >= k ? c + run.length : run)),
    cases: [[""], ["z".repeat(12)], ...times(8, () => [text()])],
  };
}

function durationTask(rng: Rng): Task {
  const [w, d, h] = [rng.int(5, 9), rng.int(6, 12), rng.int(20, 50)], size: Record<string, number> = { w: w * d * h, d: d * h, h, m: 1 };
  const solve = (s: string) => {
    const m = /^(?:(\d+)w)?(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?$/.exec(s);
    return !s || !m ? -1 : [..."wdhm"].reduce((sum, unit, i) => sum + Number(m[i + 1] ?? 0) * size[unit], 0);
  };
  const good = () => { let s = ""; for (const u of "wdhm") if (rng.int(0, 2)) s += rng.int(0, 30) + u; return s || "1m"; };
  return {
    text: `solve(s)：把时长换成分钟数。这里 1w = ${w}d，1d = ${d}h，1h = ${h}m，m 是分钟。s 由若干「非负整数加单位」连写而成，如「2d15m」。单位必须按 w、d、h、m 的先后出现，每个最多一次，可以缺少。空字符串或不符合格式时返回 -1。`,
    solve,
    cases: [[""], ["5"], ["m"], ["1h1h"], ["3m2h"], ["2d 3h"], ["-1m"], ["007w"], ...times(7, () => [good()])],
  };
}

function wordsTask(rng: Rng): Task {
  const k = rng.int(3, 4), pool = ["fig", "kiwi", "plum", "pear", "lime", "date", "melon", "apple", "yam", "nut"];
  const solve = (list: string[]) => {
    const count = new Map<string, number>();
    for (const word of list) count.set(word, (count.get(word) ?? 0) + 1);
    return [...count].sort(([a, x], [b, y]) => y - x || a.length - b.length || (a < b ? 1 : -1)).slice(0, k).map(([word]) => word);
  };
  return {
    text: `solve(words)：words 是由小写单词组成的数组。返回出现次数最多的 ${k} 个单词。次数相同时短的在前，长度也相同时按字母顺序倒着排（z 在 a 前面）。不足 ${k} 个时有几个返回几个。`,
    solve, cases: [[[]], [["yam", "nut", "fig"]], ...times(8, () => [times(rng.int(4, 22), () => rng.pick(pool))])],
  };
}

function intervalTask(rng: Rng): Task {
  const gap = rng.int(2, 4), least = rng.int(5, 8);
  const solve = (list: number[][]) => {
    const out: number[][] = [];
    for (const [from, to] of list.map(([a, b]) => (a <= b ? [a, b] : [b, a])).sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
      const last = out.at(-1);
      if (last && from - last[1] <= gap) last[1] = Math.max(last[1], to);
      else out.push([from, to]);
    }
    return out.filter(([a, b]) => b - a >= least);
  };
  const one = () => { const a = rng.int(-40, 60), b = a + rng.int(0, 12); return rng.int(0, 4) ? [a, b] : [b, a]; };
  return {
    text: `solve(list)：list 里每一项是 [a, b] 两个整数，代表一段区间，a 可能大于 b，这时要先交换。如果后一段的起点减前一段的终点不超过 ${gap}（包括重叠），就合并成一段。全部合并完以后，去掉「终点减起点」小于 ${least} 的，按起点从小到大返回剩下的 [起点, 终点]。`,
    solve, cases: [[[]], [[[0, 1], [1 + gap, 9 + gap]]], [[[0, 9], [10 + gap, 30]]], [[[0, 50], [3, 4]]], ...times(8, () => [times(rng.int(3, 10), one)])],
  };
}

function expressionTask(rng: Rng): Task {
  const mod = rng.pick([9973, 7919]);
  const solve = (s: string) => {
    let i = 0;
    const atom = (): number => {
      if (s[i] === "(") { i++; const v = product(); i++; return v; }
      const from = i;
      while (/\d/.test(s[i] ?? "")) i++;
      return Number(s.slice(from, i)) % mod;
    };
    // Addition binds tighter than multiplication here, on purpose.
    const sum = () => { let v = atom(); while (s[i] === "+" || s[i] === "-") v = s[i++] === "+" ? (v + atom()) % mod : (v - atom() + mod) % mod; return v; };
    const product = () => { let v = sum(); while (s[i] === "*") { i++; v = (v * sum()) % mod; } return v; };
    return product();
  };
  const make = (depth: number): string => depth && rng.int(0, 3) ? `(${times(rng.int(2, 3), () => make(depth - 1)).join(rng.pick(["+", "-", "*"]))})` : String(rng.int(0, 99));
  return {
    text: `solve(s)：计算算式。s 只含非负整数、+、-、*、小括号，没有空格，保证合法。注意优先级和平时相反：+ 和 - 先算，* 后算，同级从左到右，括号照常最先算。结果对 ${mod} 取余，返回 0 到 ${mod - 1} 的整数，差为负数时也要换算到这个范围。例如「2*3+4」是 14。`,
    solve, cases: [["7"], ["2*3+4"], ["1-2"], ["10-2-3*2-1"], ["((3))*(1-5)"], ...times(8, () => [times(rng.int(3, 6), () => make(3)).reduce((a, b) => a + rng.pick(["+", "-", "*"]) + b)])],
  };
}

function cacheTask(rng: Rng): Task {
  const size = rng.int(2, 3), life = rng.int(8, 14);
  type Op = [string, string, number, number?];
  const solve = (ops: Op[]) => {
    // Kept from the least to the most recently used.
    const items = new Map<string, { value: number; end: number }>(), out: number[] = [];
    for (const [kind, key, now, value] of ops) {
      for (const [k, item] of items) if (item.end <= now) items.delete(k);
      const found = items.get(key);
      items.delete(key);
      if (kind === "get") {
        out.push(found ? found.value : -1);
        if (found) items.set(key, found);
        continue;
      }
      if (!found && items.size >= size) items.delete(items.keys().next().value!);
      items.set(key, { value: value!, end: now + life });
    }
    return out;
  };
  const ops = () => {
    let now = 0;
    return times(rng.int(10, 24), (): Op => {
      now += rng.int(0, 5);
      const key = rng.pick([..."abcd"]);
      return rng.int(0, 1) ? ["get", key, now] : ["set", key, now, rng.int(1, 99)];
    });
  };
  return {
    text: `solve(ops)：模拟一个最多放 ${size} 条的缓存。ops 按时间先后排列，每项是 ["set", 键, 时刻, 值] 或 ["get", 键, 时刻]。规则：\n- 一条数据从 set 的时刻起有效 ${life}，到「时刻 + ${life}」那一刻就已失效并被移除。再次 set 同一个键会更新值并重新计时，get 不会重新计时。\n- set 和取到值的 get 都算用过这个键。\n- set 新键时，先移除失效的，如果还是满的，就移除最久没用过的一条。\n依次返回每个 get 的结果组成的数组，取不到是 -1。`,
    solve, cases: [[[]], [[["set", "a", 0, 1], ["get", "a", life - 1], ["get", "a", life]]], ...times(9, () => [ops()])],
  };
}

function mazeTask(rng: Rng): Task {
  const walls = rng.int(1, 2), extra = rng.int(3, 5);
  const solve = (grid: string[]) => {
    const h = grid.length, w = grid[0].length, best = new Map<number, number>();
    const queue: [number, number, number, number][] = [[0, 0, 0, 0]];
    while (queue.length) {
      queue.sort((a, b) => b[0] - a[0]);
      const [cost, r, c, broken] = queue.pop()!, key = (r * w + c) * (walls + 1) + broken;
      if (best.has(key)) continue;
      best.set(key, cost);
      if (r === h - 1 && c === w - 1) return cost;
      for (const [y, x] of [[r + 1, c], [r - 1, c], [r, c + 1], [r, c - 1]]) {
        if (y < 0 || x < 0 || y >= h || x >= w) continue;
        const wall = grid[y][x] === "#";
        // Two walls in a row cannot be broken.
        if (wall && (broken === walls || grid[r][c] === "#")) continue;
        queue.push([cost + 1 + (wall ? extra : 0), y, x, broken + Number(wall)]);
      }
    }
    return -1;
  };
  const maze = () => {
    const h = rng.int(3, 6), w = rng.int(3, 7);
    return times(h, (r) => times(w, (c) => (r + c === 0 || r + c === h + w - 2 || rng.int(0, 9) > 3 ? "." : "#")).join(""));
  };
  return {
    text: `solve(grid)：grid 是等长字符串组成的数组，「.」是空地，「#」是墙。从左上角走到右下角（这两格一定是空地），每步走到上下左右相邻的一格，花费 1。可以走进墙里，但那一步要多花 ${extra}，全程最多走进 ${walls} 格墙，而且不能从一格墙直接走进另一格墙。返回最小总花费，走不到返回 -1。`,
    solve, cases: [[["."]], [["..", ".."]], [[".#.", "##.", "..."]], [[".##.", "####", ".##."]], ...times(10, () => [maze()])],
  };
}

function editTask(rng: Rng): Task {
  const [add, del, swap] = [rng.int(2, 4), rng.int(2, 4), rng.int(1, 3)], change = rng.int(3, 5);
  const solve = (a: string, b: string) => {
    const d = times(a.length + 1, () => Array<number>(b.length + 1).fill(Infinity));
    for (let i = 0; i <= a.length; i++) for (let j = 0; j <= b.length; j++) {
      if (!i && !j) { d[i][j] = 0; continue; }
      if (i) d[i][j] = Math.min(d[i][j], d[i - 1][j] + del);
      if (j) d[i][j] = Math.min(d[i][j], d[i][j - 1] + add);
      if (i && j) d[i][j] = Math.min(d[i][j], d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : change));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + swap);
    }
    return d[a.length][b.length];
  };
  const text = () => times(rng.int(2, 10), () => rng.pick([..."abcd"])).join("");
  return {
    text: `solve(a, b)：把字符串 a 改成 b 的最小总花费。插入一个字符花 ${add}，删除一个花 ${del}，替换一个花 ${change}，交换相邻两个字符花 ${swap}。每个原字符最多参与一次操作，也就是交换过的字符不能再改、不能再换，两个字符之间也不能再插入。`,
    solve, cases: [["", ""], ["", "abc"], ["ab", "ba"], ["abc", "cab"], ["abcd", "badc"], ...times(9, () => [text(), text()])],
  };
}

function countTask(rng: Rng): Task {
  const base = rng.int(5, 8), step = rng.int(1, 2), mod = 1_000_003;
  const solve = (n: number, zeros: number) => {
    // ways[z][d]: sequences so far with z zeros that end in digit d.
    let ways = times(zeros + 2, () => Array<number>(base).fill(0));
    for (let d = 0; d < base; d++) ways[d ? 0 : 1][d] = 1;
    for (let i = 1; i < n; i++) {
      const next = times(zeros + 2, () => Array<number>(base).fill(0));
      for (let z = 0; z <= zeros; z++) for (let d = 0; d < base; d++) for (let e = Math.max(0, d - step); e <= Math.min(base - 1, d + step); e++) {
        const at = z + Number(e === 0);
        next[at][e] = (next[at][e] + ways[z][d]) % mod;
      }
      ways = next;
    }
    return ways[zeros].reduce((sum, x) => (sum + x) % mod, 0);
  };
  return {
    text: `solve(n, z)：由 0 到 ${base - 1} 的数字组成长度为 n 的序列，要求相邻两个数字最多相差 ${step}（可以相同），并且 0 正好出现 z 次。返回这样的序列有多少个，结果对 ${mod} 取余。1 ≤ n ≤ 200，0 ≤ z ≤ 20。`,
    solve, cases: [[1, 0], [1, 1], [1, 2], [2, 1], [3, 3], ...times(6, () => [rng.int(4, 200), rng.int(0, 20)])],
  };
}

export function codingQuestions(rng: Rng): Question[] {
  return [sumTask, runsTask, durationTask, wordsTask, intervalTask, expressionTask, cacheTask, mazeTask, editTask, countTask].map((make, i) => {
    const { text, solve, cases } = make(rng);
    return {
      level: Math.floor(i / 2) + 1, text,
      // Copied before solving, so no solution can hand its inputs to the next one.
      check: { type: "code", cases: cases.map((args) => ({ args, expected: solve(...structuredClone(args)) })) },
    };
  });
}
