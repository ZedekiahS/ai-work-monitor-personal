// The 六维图: public blind-vote ratings from Arena (CC BY 4.0), turned into the chance
// of being preferred over the best model of each dimension.
export const leaderboardSource = "https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset";
const fileOf = (subset: string) => `${leaderboardSource}/resolve/main/${subset}/latest-00000-of-00001.parquet`;
/** Text ratings with the effect of length and layout taken out, and Code Arena. */
export const leaderboardFiles = { text: fileOf("text_style_control"), web: fileOf("webdev") };

export const axes = [
  { id: "web", title: "做网页", category: "overall" },
  { id: "coding", title: "编程问答", category: "coding" },
  { id: "hard", title: "难题", category: "hard_prompts" },
  { id: "instructions", title: "按要求办事", category: "instruction_following" },
  { id: "writing", title: "写作", category: "creative_writing" },
  { id: "chinese", title: "中文提问", category: "chinese" },
] as const;
export type AxisId = (typeof axes)[number]["id"];
/** Rating, low and high end of its 95% interval, votes, and place on the list. */
export type Score = [rating: number, low: number, high: number, votes: number, rank: number];
export type RankedModel = {
  name: string; by: string;
  /** The setting that was voted on, such as "Max"; the two lists can differ. */
  text: string; web: string;
  scores: Partial<Record<AxisId, Score>>;
};
export type Leaderboard = {
  /** Day each list was published. */
  dates: { text: string; web: string };
  best: Record<AxisId, { name: string; rating: number }>;
  models: RankedModel[];
};
export type LeaderboardRow = Record<string, unknown>;

/** Expected share of votes against the best model of a dimension; equal is 50. */
export const chance = (rating: number, best: number) => 100 / (1 + 10 ** ((best - rating) / 400));
/** A difference counts only when the two intervals do not touch. */
export const clearlyApart = (a: Score, b: Score) => a[1] > b[2] || b[1] > a[2];

/** Models with too few dimensions make no shape, and nobody scrolls through hundreds. */
const axesNeeded = 5, modelsKept = 150;
const day = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value ?? "")).slice(0, 10);
type Row = { name: string; setting: string; by: string; category: string; score: Score };
function read(rows: LeaderboardRow[]) {
  const date = rows.reduce((latest, r) => { const d = day(r.leaderboard_publish_date); return d > latest ? d : latest; }, "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error("榜单数据里没有日期");
  const out = rows.flatMap((r): Row[] => {
    // Lists that stopped being updated stay in the file with their old date.
    if (day(r.leaderboard_publish_date) !== date || typeof r.model_name !== "string") return [];
    const [, name, setting = ""] = r.model_name.match(/^(.*?)\s*(?:\(([^()]*)\))?$/)!;
    const [rating, low, high, votes, rank] = [r.rating, r.rating_lower, r.rating_upper, r.vote_count, r.rank].map(Number);
    return name && [rating, low, high, votes, rank].every(Number.isFinite)
      ? [{ name, setting, by: String(r.organization ?? ""), category: String(r.category), score: [Math.round(rating * 10) / 10, Math.round(low), Math.round(high), votes, rank] }] : [];
  });
  return { date, rows: out };
}
/** One setting per model: the one rated highest overall. */
function bestSettings(rows: Row[]) {
  const best = new Map<string, Row>();
  for (const row of rows) if (row.category === "overall" && !(best.get(row.name)?.score[0]! >= row.score[0])) best.set(row.name, row);
  return best;
}

export function buildLeaderboard(textRows: LeaderboardRow[], webRows: LeaderboardRow[]): Leaderboard {
  const text = read(textRows), web = read(webRows), textBest = bestSettings(text.rows), webBest = bestSettings(web.rows);
  const best = {} as Leaderboard["best"], models = new Map<string, RankedModel>();
  for (const [name, row] of [...textBest, ...webBest])
    models.set(name, { name, by: row.by, text: textBest.get(name)?.setting ?? "", web: webBest.get(name)?.setting ?? "", scores: {} });
  for (const axis of axes) {
    const [rows, settings] = axis.id === "web" ? [web.rows, webBest] : [text.rows, textBest];
    for (const row of rows) {
      if (row.category !== axis.category) continue;
      if (!(best[axis.id]?.rating >= row.score[0])) best[axis.id] = { name: row.name, rating: row.score[0] };
      if (settings.get(row.name)?.setting === row.setting) models.get(row.name)!.scores[axis.id] = row.score;
    }
    if (!best[axis.id]) throw Error(`榜单数据里没有「${axis.title}」`);
  }
  const average = (m: RankedModel) => {
    const known = axes.flatMap((a) => (m.scores[a.id] ? [chance(m.scores[a.id]![0], best[a.id].rating)] : []));
    return known.reduce((a, b) => a + b, 0) / known.length;
  };
  const kept = [...models.values()].filter((m) => Object.keys(m.scores).length >= axesNeeded).sort((a, b) => average(b) - average(a)).slice(0, modelsKept);
  if (kept.length < 20) throw Error("榜单数据里的模型太少");
  return { dates: { text: text.date, web: web.date }, best, models: kept };
}

const plain = (name: string) => name.toLowerCase().replace(/\[.*?\]/g, "").replace(/-\d{8}$/, "").replace(/[^a-z0-9]/g, "");
/** Finds names as written in session logs, "claude-opus-5-6", on the list. */
export function namesOnBoard(board: Leaderboard, logged: string[]) {
  const known = new Map(board.models.map((m) => [plain(m.name), m.name]));
  return [...new Set(logged.flatMap((name) => known.get(plain(name)) ?? []))];
}
