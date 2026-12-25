import type { ModelTests, RunSummary } from "../../server/model-test";
import { date } from "./api";

export type TestList = ReturnType<ModelTests["list"]>;
/** One shape on the chart: a single run, or all rounds of one model taken together. */
export type Series = { key: string; label: string; runs: RunSummary[] };

const productNames: Record<RunSummary["product"], string> = { codex: "Codex", claude: "Claude", chatgpt: "ChatGPT", other: "其他 AI" };
export const modelLabel = (run: Pick<RunSummary, "model" | "effort" | "product">) =>
  `${run.model}${run.effort ? ` · ${run.effort}` : ""}（${productNames[run.product]}）`;
export const shortDate = (value: string) => date(value, true).replace(/:\d{2}$/, "");
export const groupKey = (run: RunSummary) => JSON.stringify([run.product, run.model.toLowerCase(), run.effort.toLowerCase()]);
export const scoredParts = (run: RunSummary) => run.parts.filter((p) => p.total);

/** Right answers and questions of one dimension, or of all of them. */
export function tally(series: Series, dimension?: string) {
  const parts = series.runs.flatMap(scoredParts).filter((p) => !dimension || p.id === dimension);
  const total = parts.reduce((sum, p) => sum + p.total!, 0);
  return total ? { total, score: Math.round(parts.reduce((sum, p) => sum + p.right!, 0) / total * 100) } : null;
}
const complete = (list: TestList, series: Series) => list.dimensions.every((d) => tally(series, d.id));

/** What the gap to the first series says, in words. */
export function comparison(list: TestList, first: Series, other: Series, dimension?: string) {
  const a = tally(first, dimension), b = tally(other, dimension);
  if (!a || !b) return null;
  // Totals over different dimensions say nothing about each other.
  if (!dimension && !(complete(list, first) && complete(list, other))) return null;
  const rounds = (questions: number) => Math.min(5, Math.max(1, Math.floor(questions / list.perDimension / (dimension ? 1 : list.dimensions.length)))) - 1;
  const needed = Math.ceil(list.gaps[rounds(a.total)][rounds(b.total)][dimension ? 0 : 1]), by = b.score - a.score;
  return { by, needed, clear: Math.abs(by) >= needed };
}

const size = { width: 420, height: 330 }, centre = { x: 210, y: 168 }, radius = 112;
function point(index: number, count: number, share: number) {
  const angle = index / count * 2 * Math.PI - Math.PI / 2;
  return { x: centre.x + Math.cos(angle) * radius * share, y: centre.y + Math.sin(angle) * radius * share };
}
const path = (points: { x: number; y: number }[]) => points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

function Radar({ list, series }: { list: TestList; series: Series[] }) {
  const n = list.dimensions.length;
  return <svg className="radar" viewBox={`0 0 ${size.width} ${size.height}`} role="img"
    aria-label={`${n} 个维度的得分图，具体分数见旁边的表格`}>
    {[20, 40, 60, 80, 100].map((level) =>
      <polygon key={level} className="radar-ring" points={path(list.dimensions.map((_, i) => point(i, n, level / 100)))}/>)}
    {list.dimensions.map((d, i) => {
      const end = point(i, n, 1), label = point(i, n, 1.13), side = Math.abs(label.x - centre.x) < 4 ? "middle" : label.x > centre.x ? "start" : "end";
      return <g key={d.id}>
        <line className="radar-ring" x1={centre.x} y1={centre.y} x2={end.x} y2={end.y}/>
        <text className="radar-label" x={label.x} y={label.y} textAnchor={side} dominantBaseline="middle">{d.title}</text>
      </g>;
    })}
    {[50, 100].map((level) => <text key={level} className="radar-scale" x={centre.x + 4} y={centre.y - radius * level / 100 + 11}>{level}</text>)}
    {series.map((s, at) => {
      const known = list.dimensions.flatMap((d, i) => {
        const score = tally(s, d.id)?.score;
        return score === undefined ? [] : [{ ...point(i, n, score / 100), score, title: d.title }];
      });
      return <g key={s.key} className={`radar-series series-${at}`}>
        {known.length > 1 && <polygon points={path(known)}/>}
        {known.map((p) => <g key={p.title}>
          <circle className="radar-dot" cx={p.x} cy={p.y} r="4"/>
          <circle className="radar-hit" cx={p.x} cy={p.y} r="13"><title>{`${s.label}\n${p.title}：${p.score} 分`}</title></circle>
        </g>)}
      </g>;
    })}
  </svg>;
}

function Difference({ result }: { result: ReturnType<typeof comparison> }) {
  if (!result) return null;
  const { by, clear, needed } = result;
  return <small className={clear ? "amber" : "muted"} title={`要差 ${needed} 分以上才算明显`}>
    {clear ? `明显${by > 0 ? "更高" : "更低"}` : "看不出差别"}（{by > 0 ? "+" : ""}{by}）</small>;
}

export function ScoreChart({ list, series }: { list: TestList; series: Series[] }) {
  const [first, ...others] = series;
  // The smallest gaps that mean something, for the first pair that can be compared.
  const needed = (dimension?: string) => others.flatMap((s) => comparison(list, first, s, dimension)?.needed ?? [])[0];
  const one = needed(list.dimensions[0].id), all = needed();
  const row = (title: string, dimension?: string) => <tr key={title}>
    <th scope="row">{title}</th>
    {series.map((s, i) => {
      const value = dimension || complete(list, s) ? tally(s, dimension) : null;
      return <td key={s.key}><strong>{value ? value.score : "—"}</strong>
        {i > 0 && value && <Difference result={comparison(list, first, s, dimension)}/>}</td>;
    })}
  </tr>;
  return <div className="score-chart">
    <Radar list={list} series={series}/>
    <div className="table-wrap"><table>
      <thead><tr><th/>{series.map((s, i) => <th key={s.key} scope="col"><span className={`series-key series-${i}`}><i/>{s.label}</span></th>)}</tr></thead>
      <tbody>{list.dimensions.map((d) => row(d.title, d.id))}{row("总分")}</tbody>
    </table>
      <p className="muted">每个维度满分 100，六项都测完才有总分。{others.length > 0
        ? `差别都是和第一组比。分数差得不多时多半是运气${one ? `，单个维度要差 ${one} 分以上才算明显` : ""}${all ? `，总分要差 ${all} 分以上` : ""}。多跑几轮会更准。`
        : "在下面的记录里再勾一次测试，就能叠在一起比，最多 3 组。"}</p>
    </div>
  </div>;
}
