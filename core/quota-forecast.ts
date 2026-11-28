// Burn-rate estimate for one quota window, from this program's own observations
// of the official remaining percentage. Idea after Claude-Code-Usage-Monitor
// (MIT, Maciek-roboblog): project the recent rate to the reset time. The source
// never supplies this forecast, so it is always labelled an estimate, and every
// case without enough evidence is "unknown" instead of a made-up rate.
export interface QuotaObservation {
  remainingPercent: number | null;
  resetsAt: string | null;
  observedAt: string;
}
export type QuotaForecast =
  | {
      status: "exhausts" | "enough";
      /** Percentage points per hour over the basis interval. */
      perHour: number;
      basisMinutes: number;
      exhaustsAt: string | null;
    }
  | { status: "unknown"; reason: string };

const minute = 60_000;
/** Callers must pass at least this much history for a stable result. */
export const lookbackMinutes = 24 * 60;
const sameReset = (a: string | null, b: string | null) =>
  a === b ||
  (!!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) < 5 * minute);

/**
 * `history` holds observations of one account, pool and window, any order.
 * The latest one must be current; only observations from the same reset
 * period and after the last clear rise of the remaining value are used.
 */
export function quotaForecast(
  history: QuotaObservation[],
  window: string,
  now = Date.now(),
): QuotaForecast {
  const points = history
    .filter(
      (q) =>
        typeof q.remainingPercent === "number" &&
        Number.isFinite(Date.parse(q.observedAt)),
    )
    .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const last = points.at(-1);
  if (!last) return { status: "unknown", reason: "没有额度记录" };
  const resetsAt = last.resetsAt ? Date.parse(last.resetsAt) : NaN;
  if (!Number.isFinite(resetsAt))
    return { status: "unknown", reason: "来源没有重置时间" };
  if (resetsAt <= now) return { status: "unknown", reason: "窗口已到重置时间" };
  if (now - Date.parse(last.observedAt) > 10 * minute)
    return { status: "unknown", reason: "额度记录已过期" };
  const left = last.remainingPercent!;
  if (left <= 0)
    return {
      status: "exhausts",
      perHour: 0,
      basisMinutes: 0,
      exhaustsAt: last.observedAt,
    };
  const windowMinutes = Number(window);
  // Long windows move slowly in whole percents; look back further for them.
  const basis = Number.isFinite(windowMinutes)
    ? Math.min(360, Math.max(30, windowMinutes * 0.05))
    : 60;
  const minSpan = Math.max(10, basis / 3);
  const ago = (q: QuotaObservation) =>
    (Date.parse(last.observedAt) - Date.parse(q.observedAt)) / minute;
  let start = points.length - 1;
  while (start > 0) {
    const prev = points[start - 1];
    if (
      !sameReset(prev.resetsAt, last.resetsAt) ||
      // Interleaved logs can step back by a point; a larger rise is a new allowance.
      points[start].remainingPercent! - prev.remainingPercent! > 2 ||
      ago(prev) > lookbackMinutes ||
      // Past the basis, take one older anchor only while the span is too short,
      // e.g. after the program was closed for a while.
      (ago(prev) > basis && ago(points[start]) >= minSpan)
    )
      break;
    start--;
  }
  const first = points[start];
  const spanMinutes = ago(first);
  if (spanMinutes < minSpan)
    return { status: "unknown", reason: "记录还不够，稍后可估算" };
  const perHour =
    ((first.remainingPercent! - left) / spanMinutes) * 60;
  const basisMinutes = Math.round(spanMinutes);
  if (perHour <= 0)
    return { status: "enough", perHour: 0, basisMinutes, exhaustsAt: null };
  const exhaustsAt = Date.parse(last.observedAt) + (left / perHour) * 60 * minute;
  return exhaustsAt < resetsAt
    ? {
        status: "exhausts",
        perHour,
        basisMinutes,
        exhaustsAt: new Date(exhaustsAt).toISOString(),
      }
    : { status: "enough", perHour, basisMinutes, exhaustsAt: null };
}
