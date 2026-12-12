import { useState } from "react";
import { compact, number } from "./api";
import { Panel } from "./components";

const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const dayMs = 86_400_000;

/** 0 for no usage, else 1–4 by share of the busiest cell. */
export function heatLevel(value: number, max: number) {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((value / max) * 4)));
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Local calendar date (YYYY-MM-DD) of a moment on this computer. */
export function localDate(now = Date.now()) {
  const d = new Date(now);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** First local date of "the last n days", today included: n dates in all. */
export function recentStart(days: number, now = Date.now()) {
  const d = new Date(now);
  return localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - (days - 1)).getTime());
}

/** UTC bounds of local dates (YYYY-MM-DD): from local midnight to the end of `to`. */
export function localRange(from: string, to?: string) {
  return {
    from: new Date(from + "T00:00:00").toISOString(),
    // 24:00 is midnight on the next calendar date, even if the last hour repeats.
    ...(to ? { to: new Date(Date.parse(to + "T24:00:00") - 1).toISOString() } : {}),
  };
}

/** This computer's time zone, as the usage API takes it. */
export const browserZone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || String(-new Date().getTimezoneOffset());

/** Monday-first week columns covering from..to (calendar dates); null cells fall outside the range. */
export function dayColumns(from: string, to: string) {
  const start = Date.parse(from + "T00:00:00Z"), end = Date.parse(to + "T00:00:00Z");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];
  const first = start - ((new Date(start).getUTCDay() + 6) % 7) * dayMs;
  const columns: (string | null)[][] = [];
  for (let week = first; week <= end; week += 7 * dayMs) {
    columns.push(Array.from({ length: 7 }, (_, i) => {
      const t = week + i * dayMs;
      return t < start || t > end ? null : new Date(t).toISOString().slice(0, 10);
    }));
  }
  return columns;
}

function Legend() {
  return (
    <div className="heat-legend" aria-hidden="true">
      少 {[0, 1, 2, 3, 4].map(l => <i key={l} className={`heat-cell level-${l}`} />)} 多
    </div>
  );
}

/** Activity heatmap: one cell per local day, or weekday x local hour. */
export function UsageHeatmap({
  days,
  hours,
  from,
  to,
}: {
  days: { date: string; total: number }[];
  hours?: number[][];
  from: string;
  to: string;
}) {
  const [mode, setMode] = useState<"day" | "hour">("day");
  const byDay = new Map(days.map(d => [d.date, d.total]));
  const columns = dayColumns(from, to);
  const dayMax = Math.max(0, ...days.map(d => d.total));
  const peakDay = dayMax > 0 && days.find(d => d.total === dayMax);
  const hourMax = Math.max(0, ...(hours ?? []).flat());
  const busiest = hours && hourMax > 0
    ? hours.flatMap((row, w) => row.map((v, h) => ({ v, w, h }))).sort((a, b) => b.v - a.v)[0]
    : null;
  return (
    <Panel
      title="活动热力图"
      subtitle={mode === "day"
        ? "每格一天，颜色越亮用量越多。"
        : "按星期和本机时间的小时汇总所选时间内的用量。"}
      action={
        <div className="segmented" aria-label="热力图视图">
          <button className={mode === "day" ? "active" : ""} onClick={() => setMode("day")}>按日</button>
          <button className={mode === "hour" ? "active" : ""} onClick={() => setMode("hour")}>星期 × 小时</button>
        </div>
      }
    >
      {mode === "day" ? (
        <div className="heatmap-scroll">
          <div className="heatmap heatmap-days" role="img" aria-label="按日用量热力图，完整数值见每日用量明细">
            <div className="heat-labels">
              {weekdays.map((w, i) => <span key={w}>{i % 2 === 0 ? w : ""}</span>)}
            </div>
            {columns.map((col, i) => (
              <div className="heat-column" key={i}>
                {col.map((date, j) => {
                  if (!date) return <i key={j} className="heat-cell outside" />;
                  const v = byDay.get(date) ?? 0;
                  return (
                    <i key={j} className={`heat-cell level-${heatLevel(v, dayMax)}`}
                      title={`${date} 周${weekdays[j]}：${v ? number(v) + " Token" : "没有记录"}`} />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      ) : !hours ? (
        <p className="panel-note muted">当前服务版本没有按小时的数据，重启平台后再看。</p>
      ) : (
        <div className="heatmap-scroll">
          <div className="heatmap heatmap-hours" role="img" aria-label="星期乘小时用量热力图">
            <span />
            {Array.from({ length: 24 }, (_, h) => <span key={h} className="heat-hour">{h % 3 === 0 ? h : ""}</span>)}
            {hours.map((row, w) => [
              <span key={`w${w}`} className="heat-weekday">周{weekdays[w]}</span>,
              ...row.map((v, h) => (
                <i key={`${w}-${h}`} className={`heat-cell level-${heatLevel(v, hourMax)}`}
                  title={`周${weekdays[w]} ${h}:00–${h + 1}:00：${v ? number(v) + " Token" : "没有记录"}`} />
              )),
            ])}
          </div>
        </div>
      )}
      <div className="heat-footer">
        <span className="muted small">
          {mode === "hour" && busiest && `周${weekdays[busiest.w]} ${busiest.h}:00–${busiest.h + 1}:00 用量最高，${compact(busiest.v)} Token`}
          {mode === "day" && peakDay && `${peakDay.date} 用量最高，${compact(dayMax)} Token`}
        </span>
        <Legend />
      </div>
    </Panel>
  );
}
