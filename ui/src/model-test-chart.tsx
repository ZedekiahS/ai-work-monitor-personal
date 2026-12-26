import { useState } from "react";
import { chance, clearlyApart, type AxisId, type RankedModel } from "../../core/leaderboard";
import type { LeaderboardView } from "../../server/model-test-routes";
import { mutate, useResource } from "./api";
import { Button, Empty, ErrorBox, Panel } from "./components";

/** Each model keeps its place, and with it its colour, when another one is taken away. */
export const slots = 3;
const size = { width: 420, height: 330 }, centre = { x: 210, y: 168 }, radius = 112;
/** The best model of a dimension stands at 50%, the rim of the chart. */
const rim = 50;
const point = (index: number, count: number, share: number) => {
  const angle = index / count * 2 * Math.PI - Math.PI / 2;
  return { x: centre.x + Math.cos(angle) * radius * share, y: centre.y + Math.sin(angle) * radius * share };
};
const path = (points: { x: number; y: number }[]) => points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
const shown = (value: number) => value < 1 ? "不到 1%" : `${Math.round(value)}%`;
type Series = { slot: number; model: RankedModel };
const valueOf = (board: LeaderboardView, model: RankedModel, axis: AxisId) => {
  const score = model.scores[axis];
  return score && chance(score[0], board.best[axis].rating);
};

function Radar({ board, series }: { board: LeaderboardView; series: Series[] }) {
  const { axes } = board, n = axes.length;
  return <svg className="radar" viewBox={`0 0 ${size.width} ${size.height}`} role="img"
    aria-label={`${series.map((s) => s.model.name).join("、")} 在 ${n} 个方面的预计胜率，具体数值见旁边的表格`}>
    {[0.25, 0.5, 0.75, 1].map((share) => <polygon key={share} className="radar-ring" points={path(axes.map((_, i) => point(i, n, share)))}/>)}
    {axes.map((axis, i) => {
      const end = point(i, n, 1), label = point(i, n, 1.13), side = Math.abs(label.x - centre.x) < 4 ? "middle" : label.x > centre.x ? "start" : "end";
      return <g key={axis.id}>
        <line className="radar-ring" x1={centre.x} y1={centre.y} x2={end.x} y2={end.y}/>
        <text className="radar-label" x={label.x} y={label.y} textAnchor={side} dominantBaseline="middle">{axis.title}</text>
      </g>;
    })}
    {[25, 50].map((level) => <text key={level} className="radar-scale" x={centre.x + 4} y={centre.y - radius * level / rim + 11}>{level}%</text>)}
    {series.map(({ slot, model }) => {
      const known = axes.flatMap((axis, i) => {
        const value = valueOf(board, model, axis.id);
        return value === undefined ? [] : [{ ...point(i, n, value / rim), value, title: axis.title }];
      });
      return <g key={slot} className={`radar-series series-${slot}`}>
        <polygon points={path(known)}/>
        {known.map((p) => <g key={p.title}>
          <circle className="radar-dot" cx={p.x} cy={p.y} r="4"/>
          <circle className="radar-hit" cx={p.x} cy={p.y} r="13"><title>{`${model.name}\n${p.title}：${shown(p.value)}`}</title></circle>
        </g>)}
      </g>;
    })}
  </svg>;
}

function ScoreTable({ board, series }: { board: LeaderboardView; series: Series[] }) {
  const [first] = series;
  return <div className="table-wrap"><table>
    <thead><tr><th/>{series.map(({ slot, model }) => <th key={slot} scope="col"><span className={`series-key series-${slot}`}><i/>{model.name}</span></th>)}</tr></thead>
    <tbody>{board.axes.map((axis) => <tr key={axis.id}><th scope="row">{axis.title}</th>{series.map(({ slot, model }) => {
      const score = model.scores[axis.id], other = first.model.scores[axis.id];
      if (!score) return <td key={slot} className="muted">榜单里没有</td>;
      const compared = slot === first.slot || !other ? "" : !clearlyApart(score, other) ? "，差不多" : score[0] > other[0] ? "，明显更高" : "，明显更低";
      return <td key={slot} title={`评分 ${score[0]}（${score[1]} 到 ${score[2]}），${score[3]} 票`}>
        <strong>{shown(valueOf(board, model, axis.id)!)}</strong><small className="muted">第 {score[4]} 名{compared}</small></td>;
    })}</tr>)}
      <tr><th scope="row">参加投票的档位</th>{series.map(({ slot, model }) => <td key={slot}><small>
        {model.scores.web && <>网页 {model.web || "默认"}<br/></>}文字 {model.text || "默认"}</small></td>)}</tr>
    </tbody>
  </table></div>;
}

/** The two models used most lately, then the leaders of the list. */
const firstPicks = (board: LeaderboardView) => [...new Set([...board.used.slice(0, 2), ...board.models.map((m) => m.name)])].slice(0, 2);

export function ScorePanel() {
  const { data, error, refresh } = useResource<LeaderboardView>("/api/model-test/leaderboard");
  const [newer, setNewer] = useState<LeaderboardView | null>(null), [chosen, setChosen] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false), [note, setNote] = useState(""), [failed, setFailed] = useState("");
  const board = newer ?? data;
  if (!board) return error ? <ErrorBox message={error} onRetry={refresh}/> : <p role="status">正在读取…</p>;
  const picks = chosen ?? firstPicks(board), byName = [...board.models].sort((a, b) => a.name.localeCompare(b.name, "en"));
  const series = Array.from({ length: slots }, (_, slot) => ({ slot, model: board.models.find((m) => m.name === picks[slot]) })).filter((s): s is Series => !!s.model);
  async function update() {
    setBusy(true);
    setFailed("");
    setNote("");
    try {
      const latest = await mutate<LeaderboardView>("/api/model-test/leaderboard", {}), same = latest.dates.text === board!.dates.text && latest.dates.web === board!.dates.web;
      setNewer(latest);
      setNote(same ? "已经是最新的" : "已更新");
    } catch (e) { setFailed((e as Error).message); }
    setBusy(false);
  }
  return <Panel title="Arena 盲测偏好" subtitle="外圈 50% 表示与该项榜首持平。偏好率不代表正确率。"
    action={<div className="actions">{note && <small role="status" className="muted">{note}</small>}<Button icon="refresh" disabled={busy} onClick={update}>{busy ? "正在更新…" : "更新成绩"}</Button></div>}>
    {failed && <ErrorBox message={failed}/>}
    <div className="score-picks">{Array.from({ length: slots }, (_, slot) => <label key={slot} className={`field series-${slot}`}><span className="series-key"><i/>模型 {slot + 1}</span>
      <select value={series.find((s) => s.slot === slot)?.model.name ?? ""} onChange={(e) => setChosen(Array.from({ length: slots }, (_, i) => (i === slot ? e.target.value : picks[i] ?? "")))}>
        <option value="">不放</option>
        {byName.map((m) => <option key={m.name} disabled={picks.includes(m.name) && picks[slot] !== m.name}>{m.name}</option>)}
      </select></label>)}</div>
    {series.length ? <figure className="score-chart">
      <Radar board={board} series={series}/>
      <ScoreTable board={board} series={series}/>
      <figcaption>
        <details className="inline-details"><summary>数据来源与计算方式</summary>
          <p>百分比为与单项榜首对比时的预计得票率。同一模型取总分最高的档位。使用公开数据，不消耗额度。</p>
          <p>数据来源：<a href="https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset" target="_blank" rel="noreferrer">Arena 公开榜单</a>，做网页一项是 {board.dates.web} 的榜，其余是 {board.dates.text} 的榜，按 <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a> 使用，百分比由本工具按评分换算。</p>
        </details>
      </figcaption>
    </figure> : <Empty title="请选择 1 至 3 个模型"/>}
  </Panel>;
}
