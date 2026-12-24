// Rest reminders, based on when the keyboard or mouse was last used. AI tools
// running on their own never count, because they produce no input.
import type { Alert } from "./quota-alerts.js";

export interface BreakSettings {
  /** Off by default. */
  enabled: boolean;
  /** Remind after this much continuous use, and again after each further one. */
  workMinutes: number;
  /** No input for this long counts as a rest and starts the count again. */
  restMinutes: number;
}
export const defaultBreakSettings: BreakSettings = { enabled: false, workMinutes: 50, restMinutes: 5 };

export function validBreakSettings(value: unknown, old = defaultBreakSettings): BreakSettings {
  const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  if (v.enabled !== undefined && typeof v.enabled !== "boolean") throw Error("休息提醒开关必须为布尔值");
  const minutes = (key: "workMinutes" | "restMinutes", label: string, min: number, max: number) => {
    if (v[key] === undefined) return old[key];
    const n = v[key];
    if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max)
      throw Error(`${label}需为 ${min}–${max} 的整数分钟`);
    return n;
  };
  return {
    enabled: (v.enabled as boolean | undefined) ?? old.enabled,
    workMinutes: minutes("workMinutes", "连续使用时长", 10, 240),
    restMinutes: minutes("restMinutes", "离开时长", 1, 60),
  };
}

/** One stretch of use without a rest. Kept in memory only. */
export interface UseStretch {
  startedAt: number;
  lastInputAt: number;
  /** Length of the stretch when it was last announced; 0 before that. */
  remindedMs: number;
}

const minute = 60_000;

/**
 * Updates the stretch from one reading of the system idle time. Pure: the
 * caller passes and keeps `stretch`. With `hold` (quiet hours) the count goes
 * on but nothing is announced or marked as announced.
 */
export function breakReminder(
  stretch: UseStretch | null,
  idleSeconds: number,
  settings: BreakSettings,
  now = Date.now(),
  hold = false,
): { alert: Alert | null; stretch: UseStretch | null } {
  if (!settings.enabled) return { alert: null, stretch: null };
  const rest = settings.restMinutes * minute;
  const lastInputAt = now - idleSeconds * 1000;
  if (now - lastInputAt >= rest) return { alert: null, stretch: null };
  // The gap also covers sleep, when no readings arrive. A clock set back restarts too.
  if (!stretch || lastInputAt - stretch.lastInputAt >= rest || lastInputAt < stretch.lastInputAt - minute)
    return { alert: null, stretch: { startedAt: lastInputAt, lastInputAt, remindedMs: 0 } };
  const next = { ...stretch, lastInputAt: Math.max(lastInputAt, stretch.lastInputAt) };
  const used = next.lastInputAt - next.startedAt;
  // Someone who just stepped away is not reminded to step away.
  if (hold || idleSeconds >= 60 || used - next.remindedMs < settings.workMinutes * minute)
    return { alert: null, stretch: next };
  next.remindedMs = used;
  return {
    alert: {
      id: `break:${next.startedAt}:${next.lastInputAt}`,
      title: "该休息一下了",
      body: `已连续使用电脑 ${Math.floor(used / minute)} 分钟，起来活动一下。离开 ${settings.restMinutes} 分钟后重新计时。`,
    },
    stretch: next,
  };
}
