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
}
export const defaultAlertSettings: AlertSettings = {
  quota: true,
  forecast: true,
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
  return {
    quota: flag("quota"),
    forecast: flag("forecast"),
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
const sameAccount = (a: FiredAlert, q: QuotaAlertInput, confirmedAccounts: number) => {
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
const samePeriod = (a: FiredAlert, q: QuotaAlertInput, provider: string, confirmedAccounts: number) =>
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
