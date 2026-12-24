// Quota and budget alerts, independent of where a quota comes from. Any source
// that stores a Quota (Codex app-server probe, Codex CLI or desktop session
// logs, and later Claude) is checked the same way; only `provider` differs.
import type { QuotaForecast } from "./quota-forecast.js";

export interface AlertSettings {
  /** Low, exhausted and forecast quota alerts. On by default. */
  quota: boolean;
  /** Alert once per period when the burn rate would run out before reset. */
  forecast: boolean;
  /** Estimated USD per local day / calendar month; null means off. */
  dailyBudgetUsd: number | null;
  monthlyBudgetUsd: number | null;
  /**
   * Alert when a quota window resets: "used" after any period that was used,
   * "low" only after one that fell to the low-quota line, "off" never.
   */
  reset: ResetMode;
  /**
   * Alert once when a weekly quota resets within a day and at least this
   * percentage is still unused; null means off.
   */
  wastePercent: number | null;
}
export type ResetMode = "off" | "low" | "used";
export const defaultAlertSettings: AlertSettings = {
  quota: true,
  forecast: true,
  reset: "used",
  wastePercent: 30,
  dailyBudgetUsd: null,
  monthlyBudgetUsd: null,
};

export function validAlertSettings(value: unknown, old = defaultAlertSettings): AlertSettings {
  const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const flag = (key: "quota" | "forecast") => {
    if (v[key] === undefined) return old[key];
    if (typeof v[key] !== "boolean") throw Error("提醒开关必须为布尔值");
    return v[key] as boolean;
  };
  const budget = (key: "dailyBudgetUsd" | "monthlyBudgetUsd") => {
    if (v[key] === undefined) return old[key];
    if (v[key] === null || v[key] === "" || v[key] === 0) return null;
    const n = Number(v[key]);
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000) throw Error("预算需为 0–1000000 美元");
    return Math.round(n * 100) / 100;
  };
  let reset = old.reset ?? defaultAlertSettings.reset;
  if (v.reset !== undefined) {
    if (v.reset !== "off" && v.reset !== "low" && v.reset !== "used") throw Error("重置提醒需为 off、low 或 used");
    reset = v.reset;
  }
  let wastePercent = old.wastePercent === undefined ? defaultAlertSettings.wastePercent : old.wastePercent;
  if (v.wastePercent !== undefined) {
    const n = v.wastePercent === null || v.wastePercent === "" ? null : Number(v.wastePercent);
    if (n !== null && (!Number.isInteger(n) || n < 1 || n > 99)) throw Error("周额度浪费提醒需为 1–99 的整数");
    wastePercent = n;
  }
  return {
    quota: flag("quota"),
    forecast: flag("forecast"),
    reset,
    wastePercent,
    dailyBudgetUsd: budget("dailyBudgetUsd"),
    monthlyBudgetUsd: budget("monthlyBudgetUsd"),
  };
}

/** Older rows carry no provider; Claude desktop rows use the "claude-code" pool. */
export const quotaProvider = (q: { provider?: string; pool?: string }) =>
  q.provider || (q.pool === "claude-code" ? "claude-code" : "codex");

export const providerLabel = (provider: string | undefined) =>
  !provider || provider === "codex" ? "Codex" : provider === "claude-code" || provider === "claude" ? "Claude" : provider;

export function windowLabel(value: string | number) {
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes <= 0) return "额度";
  if (minutes % 1440 === 0) return `${minutes / 1440} 天窗口`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时窗口`;
  return `${minutes} 分钟窗口`;
}

function clock(iso: string, now: number) {
  const d = new Date(iso),
    hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const days = Math.round((day(d) - day(new Date(now))) / 86_400_000);
  return days === 0 ? hm : days === 1 ? `明天 ${hm}` : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

export interface QuotaAlertInput {
  provider?: string;
  accountId: string | null;
  pool: string;
  window: string;
  remainingPercent: number | null;
  resetsAt: string | null;
  observedAt: string;
  forecast?: QuotaForecast;
}
/** One fired alert, kept until its quota period has reset. */
export interface FiredAlert {
  provider: string;
  /** Confirmed account, or null when the observation could not name one. */
  accountId?: string | null;
  pool: string;
  window: string;
  resetsAt: string | null;
  level: "forecast" | "low" | "exhausted";
  at: string;
}
export interface Alert {
  id: string;
  title: string;
  body: string;
}

const minute = 60_000;
// The same reset can be reported a few seconds apart by the probe and by logs.
const confirmed = (id: string | null | undefined) => (id && !id.startsWith("unknown:") ? id : null);
// Known accounts never silence each other. An unconfirmed observation (e.g. a
// session log) is usually the probed account, so it and that account's alerts
// silence each other; but when several confirmed accounts share the window, an
// unconfirmed alert cannot stand in for any one of them.
const sameAccount = (a: { accountId?: string | null }, q: QuotaAlertInput, confirmedAccounts: number) => {
  const x = confirmed(a.accountId),
    y = confirmed(q.accountId);
  if (x && y) return x === y;
  if (!x && y) return confirmedAccounts <= 1;
  return true;
};
const sameWindow = (
  a: { provider?: string; pool: string; window: string; resetsAt: string | null },
  q: QuotaAlertInput,
  provider: string,
) =>
  quotaProvider(a) === provider &&
  a.pool === q.pool &&
  a.window === q.window &&
  (a.resetsAt === q.resetsAt ||
    (!!a.resetsAt && !!q.resetsAt && Math.abs(Date.parse(a.resetsAt) - Date.parse(q.resetsAt)) < 10 * minute) ||
    (!a.resetsAt && !q.resetsAt));
const samePeriod = (a: Omit<FiredAlert, "level" | "at">, q: QuotaAlertInput, provider: string, confirmedAccounts: number) =>
  sameWindow(a, q, provider) && sameAccount(a, q, confirmedAccounts);

/**
 * Decides which alerts one current quota observation raises. Pure: the caller
 * passes and keeps `fired`. Only the most severe new level is announced; the
 * caller skips the call during quiet hours so nothing is lost then.
 */
export function quotaAlerts(
  quotas: QuotaAlertInput[],
  settings: { quota: boolean; forecast: boolean; threshold: number },
  fired: FiredAlert[],
  now = Date.now(),
): { alerts: Alert[]; fired: FiredAlert[] } {
  // Forget periods that have reset; undated ones clear on a rise, or after 7 days.
  let kept = fired.filter((a) =>
    a.resetsAt ? Date.parse(a.resetsAt) > now : now - Date.parse(a.at) < 7 * 1440 * minute,
  );
  const alerts: Alert[] = [];
  if (!settings.quota) return { alerts, fired: kept };
  for (const q of quotas) {
    if (q.remainingPercent === null || !Number.isFinite(q.remainingPercent)) continue;
    // Some sources (Claude desktop) only sample every few minutes.
    if (now - Date.parse(q.observedAt) > 30 * minute) continue;
    if (q.resetsAt && Date.parse(q.resetsAt) <= now) continue;
    const provider = quotaProvider(q);
    const confirmedAccounts = new Set(
      quotas.filter((o) => confirmed(o.accountId) && sameWindow(o, q, provider)).map((o) => o.accountId),
    ).size;
    // Only a real 0% is exhausted; 0.4% is still "low", shown as under 1%.
    const exhausted = q.remainingPercent <= 0;
    const left = Math.max(0, Math.round(q.remainingPercent));
    const shown = !exhausted && left < 1 ? "不到 1" : String(left);
    // Without a reset time a clear rise above the line is the reset.
    if (!q.resetsAt && left > settings.threshold + 5)
      kept = kept.filter((a) => !samePeriod(a, q, provider, confirmedAccounts));
    const done = new Set(kept.filter((a) => samePeriod(a, q, provider, confirmedAccounts)).map((a) => a.level));
    const name = `${windowLabel(q.window)}${q.pool && q.pool !== "codex" && q.pool !== provider ? `（${q.pool}）` : ""}`;
    const reset = q.resetsAt ? `，${clock(q.resetsAt, now)} 重置` : "";
    let level: FiredAlert["level"] | null = null,
      title = "",
      body = "";
    if (exhausted && !done.has("exhausted")) {
      level = "exhausted";
      title = `${providerLabel(provider)} 额度已用完`;
      body = `${name}剩余 0%${reset}。`;
    } else if (!exhausted && left <= settings.threshold && !done.has("low") && !done.has("exhausted")) {
      level = "low";
      title = `${providerLabel(provider)} 额度剩余 ${shown}%`;
      body = `${name}已低于提醒线 ${settings.threshold}%${reset}。`;
    } else if (
      settings.forecast &&
      left > settings.threshold &&
      q.forecast?.status === "exhausts" &&
      q.forecast.exhaustsAt &&
      q.forecast.basisMinutes > 0 &&
      done.size === 0
    ) {
      level = "forecast";
      title = `${providerLabel(provider)} 额度可能提前用完`;
      body = `${name}剩余 ${shown}%，按最近用量预计 ${clock(q.forecast.exhaustsAt, now)} 用完${reset}（估算）。`;
    }
    if (!level) continue;
    const entry: FiredAlert = { provider, accountId: confirmed(q.accountId), pool: q.pool, window: q.window, resetsAt: q.resetsAt, level, at: new Date(now).toISOString() };
    alerts.push({
      id: `quota-alert:${provider}:${confirmed(q.accountId) ?? "unconfirmed"}:${q.pool}:${q.window}:${q.resetsAt ?? entry.at}:${level}`,
      title,
      body,
    });
    kept = [...kept, entry];
  }
  return { alerts, fired: kept };
}

/** The last state seen of one quota window from one source. */
export interface SeenQuota {
  key: string;
  provider: string;
  accountId: string | null;
  pool: string;
  window: string;
  resetsAt: string | null;
  remaining: number;
  /** Lowest remaining seen in this period, for the "low" mode. */
  lowest: number;
  observedAt: string;
}
export interface FiredReset {
  provider: string;
  accountId: string | null;
  pool: string;
  window: string;
  resetsAt: string | null;
  at: string;
}
export interface ResetState {
  seen: SeenQuota[];
  fired: FiredReset[];
}
export const emptyResetState: ResetState = { seen: [], fired: [] };

const hour = 60 * minute;
// A reset noticed later than this (e.g. the platform was closed) is not news.
const resetNewsFor = 12 * hour;
const near = (a: string | null, b: string | null) =>
  a === b || (!!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) < 10 * minute);

/**
 * Alerts when a quota window resets on schedule. Sources that give a reset
 * time (Codex) are announced when that time passes, from the timer, without
 * waiting for new data. Sources without one (Claude desktop) are announced
 * when a later reading shows the window back near full, so they lag behind
 * the real reset. Unscheduled early resets are not detected here. Pure: the
 * caller passes and keeps `state`.
 */
export function resetAlerts(
  quotas: (QuotaAlertInput & { sourceId?: string })[],
  settings: { reset: ResetMode; threshold: number },
  state: ResetState,
  now = Date.now(),
): { alerts: Alert[]; state: ResetState } {
  const seen = new Map((state.seen ?? []).map((s) => [s.key, s]));
  let fired = (state.fired ?? []).filter((f) => now - Date.parse(f.at) < 8 * 1440 * minute);
  const qualifies = (lowest: number) =>
    settings.reset === "used" ? lowest < 99.5 : settings.reset === "low" ? lowest <= settings.threshold : false;
  const alerts: Alert[] = [];
  const name = (s: { pool: string; window: string }, provider: string) =>
    `${windowLabel(s.window)}${s.pool && s.pool !== "codex" && s.pool !== provider ? `（${s.pool}）` : ""}`;
  const ended: SeenQuota[] = [];
  for (const q of quotas) {
    if (q.remainingPercent === null || !Number.isFinite(q.remainingPercent)) continue;
    const provider = quotaProvider(q);
    const account = confirmed(q.accountId);
    const key = `${provider}|${account ?? `source:${q.sourceId ?? "unknown"}`}|${q.pool}|${q.window}`;
    const prev = seen.get(key);
    if (prev && Date.parse(q.observedAt) < Date.parse(prev.observedAt)) continue;
    const remaining = Math.max(0, Math.min(100, q.remainingPercent));
    let lowest = remaining;
    if (prev && q.resetsAt) {
      // A new reset time means the previous period ended (announced below).
      if (prev.resetsAt && !near(prev.resetsAt, q.resetsAt)) ended.push(prev);
      else if (prev.resetsAt) lowest = Math.min(prev.lowest, remaining);
    } else if (prev && !q.resetsAt && !prev.resetsAt) {
      const left = Math.round(remaining);
      // A clear rise to near full is the reset; it starts a new period either way.
      if (left >= 95 && left - prev.remaining >= 10) {
        if (qualifies(prev.lowest))
          alerts.push({
            id: `quota-reset:${provider}:${account ?? "unconfirmed"}:${q.pool}:${q.window}:${q.observedAt}`,
            title: `${providerLabel(provider)} 额度已恢复`,
            body: `${name(q, provider)}已恢复到 ${left}%（${clock(q.observedAt, now)} 读到；该来源不提供重置时间，提醒可能晚于实际重置）。`,
          });
      } else lowest = Math.min(prev.lowest, remaining);
    }
    seen.set(key, {
      key,
      provider,
      accountId: account,
      pool: q.pool,
      window: q.window,
      resetsAt: q.resetsAt,
      remaining,
      lowest,
      observedAt: q.observedAt,
    });
  }
  for (const s of seen.values()) if (s.resetsAt && Date.parse(s.resetsAt) <= now) ended.push(s);
  // Confirmed accounts first, so a session log of the same account adds nothing.
  ended.sort((a, b) => Number(!a.accountId) - Number(!b.accountId));
  for (const s of ended) {
    const at = Date.parse(s.resetsAt!);
    if (at > now || now - at > resetNewsFor || Date.parse(s.observedAt) >= at) continue;
    const sameReset = (o: { provider: string; pool: string; window: string; resetsAt: string | null }) =>
      o.provider === s.provider && o.pool === s.pool && o.window === s.window && near(o.resetsAt, s.resetsAt);
    const accounts = new Set([...seen.values(), ...ended].filter((o) => o.accountId && sameReset(o)).map((o) => o.accountId)).size;
    // An unconfirmed announcement stands in for a known account only when there is one.
    const dup = fired.some(
      (f) =>
        sameReset(f) &&
        (f.accountId && s.accountId ? f.accountId === s.accountId : !f.accountId && s.accountId ? accounts <= 1 : true),
    );
    // An unconfirmed reading leaves the reset to the confirmed account's own.
    const owned = !s.accountId && accounts > 0;
    if (dup || owned) continue;
    // Consumed even when not announced, so a later settings change does not replay it.
    fired = [
      ...fired,
      { provider: s.provider, accountId: s.accountId, pool: s.pool, window: s.window, resetsAt: s.resetsAt, at: new Date(now).toISOString() },
    ];
    if (!qualifies(s.lowest)) continue;
    const left = Math.round(s.remaining);
    const late = now - at > 5 * minute ? `已在 ${clock(s.resetsAt!, now)} 重置` : "已重置";
    alerts.push({
      id: `quota-reset:${s.provider}:${s.accountId ?? "unconfirmed"}:${s.pool}:${s.window}:${s.resetsAt}`,
      title: `${providerLabel(s.provider)} 额度已重置`,
      body: `${name(s, s.provider)}${late}，可以继续使用。重置前剩余 ${left}%${s.lowest < s.remaining ? `（最低 ${Math.round(s.lowest)}%）` : ""}。`,
    });
  }
  // Ended periods stay long enough to be announced late; undated ones for 30 days.
  const kept = [...seen.values()].filter((s) =>
    s.resetsAt ? now - Date.parse(s.resetsAt) <= resetNewsFor : now - Date.parse(s.observedAt) < 30 * 1440 * minute,
  );
  return { alerts: settings.reset === "off" ? [] : alerts, state: { seen: kept, fired } };
}

// Only the weekly window; short ones refill too often to be worth using up.
const weeklyWindow = 7 * 1440;
// Early enough to still use some of it; below an hour there is no point left.
const wasteLead = 24 * hour;
const wasteMinimum = hour;

/**
 * Alerts once per period when a weekly quota resets within a day with much of
 * it unused. Needs a reset time, so sources without one (Claude desktop) are
 * skipped. Unlike the low alert it accepts an old reading of the current
 * period: not using the tool is exactly when session logs stop reporting. Pure:
 * the caller passes and keeps `fired`.
 */
export function wasteAlerts(
  quotas: QuotaAlertInput[],
  settings: { wastePercent: number | null; threshold: number },
  fired: FiredReset[],
  now = Date.now(),
): { alerts: Alert[]; fired: FiredReset[] } {
  let kept = fired.filter((f) => !!f.resetsAt && Date.parse(f.resetsAt) > now);
  const alerts: Alert[] = [];
  if (settings.wastePercent === null) return { alerts, fired: kept };
  const readings = quotas.filter((q) => q.remainingPercent !== null && Number.isFinite(q.remainingPercent));
  for (const q of readings) {
    if (!q.resetsAt || Number(q.window) !== weeklyWindow) continue;
    const ahead = Date.parse(q.resetsAt) - now;
    if (!(ahead >= wasteMinimum && ahead <= wasteLead)) continue;
    const provider = quotaProvider(q);
    const account = confirmed(q.accountId);
    // An unconfirmed reading (e.g. an old session log) gives way to a known
    // account's reading that is newer or covers the same period.
    if (
      !account &&
      readings.some(
        (o) =>
          confirmed(o.accountId) &&
          quotaProvider(o) === provider &&
          o.pool === q.pool &&
          o.window === q.window &&
          (near(o.resetsAt, q.resetsAt) || Date.parse(o.observedAt) >= Date.parse(q.observedAt)),
      )
    )
      continue;
    const period = readings.filter((o) => sameWindow(o, q, provider));
    const accounts = new Set(period.filter((o) => confirmed(o.accountId)).map((o) => o.accountId)).size;
    // Remaining only falls within a period, so the lowest reading is the latest.
    const merged = period.filter((o) => o === q || (!confirmed(o.accountId) && accounts <= 1));
    const last = merged.reduce((a, b) => (b.remainingPercent! < a.remainingPercent! ? b : a), q);
    const left = Math.min(100, Math.floor(last.remainingPercent!));
    if (left < settings.wastePercent || left <= settings.threshold) continue;
    // On course to run out before the reset: nothing goes to waste.
    if (merged.some((o) => o.forecast?.status === "exhausts")) continue;
    if (kept.some((f) => samePeriod(f, q, provider, accounts))) continue;
    kept = [
      ...kept,
      { provider, accountId: account, pool: q.pool, window: q.window, resetsAt: q.resetsAt, at: new Date(now).toISOString() },
    ];
    const pool = q.pool && q.pool !== "codex" && q.pool !== provider ? `（${q.pool}）` : "";
    const old = now - Date.parse(last.observedAt) > 30 * minute ? `剩余量为 ${clock(last.observedAt, now)} 的读数。` : "";
    alerts.push({
      id: `quota-waste:${provider}:${account ?? "unconfirmed"}:${q.pool}:${q.window}:${q.resetsAt}`,
      title: `${providerLabel(provider)} 周额度还剩 ${left}% 没用`,
      body: `${windowLabel(q.window)}${pool}将重置：${clock(q.resetsAt, now)}（约 ${Math.round(ahead / hour)} 小时后）。没用完的不会累积到下一周期。${old}`,
    });
  }
  return { alerts, fired: kept };
}

/** Budget alerts at 80% and 100% of each configured budget, once per period. */
export function budgetAlerts(
  spent: { day: string; dayUsd: number; month: string; monthUsd: number },
  settings: Pick<AlertSettings, "dailyBudgetUsd" | "monthlyBudgetUsd">,
  fired: string[],
): { alerts: Alert[]; fired: string[] } {
  const alerts: Alert[] = [];
  const keep = fired.filter((k) => k.includes(":" + spent.day + ":") || k.includes(":" + spent.month + ":"));
  const check = (kind: "day" | "month", period: string, used: number, budget: number | null) => {
    if (!budget) return;
    const share = used / budget;
    const level = share >= 1 ? 100 : share >= 0.8 ? 80 : 0;
    if (!level) return;
    const key = `budget:${kind}:${period}:${level}`;
    if (keep.includes(key) || (level === 80 && keep.includes(`budget:${kind}:${period}:100`))) return;
    const label = kind === "day" ? "今日" : "本月";
    alerts.push({
      id: key,
      title: level === 100 ? `${label}估算费用已超预算` : `${label}估算费用已到预算 80%`,
      body: `${label}约 $${used.toFixed(2)}，预算 $${budget.toFixed(2)}（按价格表估算，不是账单）。`,
    });
    keep.push(key);
  };
  check("day", spent.day, spent.dayUsd, settings.dailyBudgetUsd);
  check("month", spent.month, spent.monthUsd, settings.monthlyBudgetUsd);
  return { alerts, fired: keep };
}
