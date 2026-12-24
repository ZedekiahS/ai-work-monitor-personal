import { useEffect, useState } from "react";
import { ApiError, mutate, type AlertSettings, type Settings } from "./api";
import { Button, FormField, Panel } from "./components";

type Draft = {
  quota: boolean;
  forecast: boolean;
  reset: "off" | "low" | "used";
  waste: string;
  threshold: string;
  daily: string;
  monthly: string;
};
const draftOf = (s: Settings): Draft => ({
  quota: s.alerts?.quota ?? true,
  forecast: s.alerts?.forecast ?? true,
  reset: s.alerts?.reset ?? "used",
  waste: s.alerts?.wastePercent === null ? "" : String(s.alerts?.wastePercent ?? 30),
  threshold: String(s.notifications?.quotaThreshold ?? 15),
  daily: s.alerts?.dailyBudgetUsd ? String(s.alerts.dailyBudgetUsd) : "",
  monthly: s.alerts?.monthlyBudgetUsd ? String(s.alerts.monthlyBudgetUsd) : "",
});
const budget = (value: string) => (value.trim() === "" ? null : Number(value));

/** Quota and budget alerts. Saved on their own, separate from task notifications. */
export function AlertSettingsPanel({
  settings,
  busy,
  setBusy,
  notify,
  onSaved,
}: {
  settings: Settings;
  busy: boolean;
  setBusy: (value: string) => void;
  notify: (text: string, error?: boolean) => void;
  onSaved: () => void;
}) {
  // The settings this edit started from; also the expected values on save.
  const [baseline, setBaseline] = useState(settings);
  const [draft, setDraft] = useState(() => draftOf(settings));
  const dirty = JSON.stringify(draftOf(baseline)) !== JSON.stringify(draft);
  useEffect(() => {
    // Pick up changes made elsewhere while nothing is being edited.
    if (dirty) return;
    setBaseline(settings);
    setDraft(draftOf(settings));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !dirty) return;
    const threshold = Number(draft.threshold);
    if (!Number.isInteger(threshold) || threshold < 1 || threshold > 99) {
      notify("提醒线需为 1–99 的整数", true);
      return;
    }
    const waste = budget(draft.waste);
    if (waste !== null && (!Number.isInteger(waste) || waste < 1 || waste > 99)) {
      notify("周额度浪费提醒需为 1–99 的整数", true);
      return;
    }
    const alerts: AlertSettings = {
      quota: draft.quota,
      forecast: draft.forecast,
      reset: draft.reset,
      wastePercent: waste,
      dailyBudgetUsd: budget(draft.daily),
      monthlyBudgetUsd: budget(draft.monthly),
    };
    setBusy("/api/settings/alerts");
    try {
      await mutate("/api/settings", {
        alerts,
        notifications: { ...baseline.notifications, quotaThreshold: threshold },
        expected: { alerts: baseline.alerts, notifications: baseline.notifications },
      });
      setBaseline({
        ...baseline,
        alerts,
        notifications: { ...baseline.notifications, quotaThreshold: threshold },
      });
      notify("提醒设置已保存");
      onSaved();
    } catch (error) {
      notify(
        error instanceof ApiError && error.status === 409
          ? "设置已在其他窗口更改，请刷新页面核对后再保存。"
          : (error as Error).message,
        true,
      );
      onSaved();
    } finally {
      setBusy("");
    }
  };
  return (
    <Panel
      title="额度与预算提醒"
      subtitle="Codex（命令行和桌面版）与 Claude 的账号额度变少和重置时发系统通知，每个额度周期每档只提醒一次。免打扰时段内不提醒。"
    >
      <form onSubmit={save} className="settings-form alert-settings">
        <label className="check">
          <input
            type="checkbox"
            checked={draft.quota}
            disabled={busy}
            onChange={(e) => setDraft({ ...draft, quota: e.target.checked })}
          />
          启用额度提醒
        </label>
        {draft.quota && (
          <>
            <FormField label="低额度提醒线（剩余 %）" hint="低于此值提醒一次，用完时再提醒一次。">
              <input
                type="number"
                min={1}
                max={99}
                required
                disabled={busy}
                value={draft.threshold}
                onChange={(e) => setDraft({ ...draft, threshold: e.target.value })}
              />
            </FormField>
            <label className="check">
              <input
                type="checkbox"
                checked={draft.forecast}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, forecast: e.target.checked })}
              />
              按最近用量预计会在重置前用完时提前提醒（估算，需要来源提供重置时间）
            </label>
          </>
        )}
        <FormField
          label="额度重置提醒"
          hint="Codex 到原定重置时间就提醒；Claude 不提供重置时间，要等读到额度回升才提醒，会晚一些。Codex 不定期的提前重置暂不提醒。"
        >
          <select
            value={draft.reset}
            disabled={busy}
            onChange={(e) => setDraft({ ...draft, reset: e.target.value as Draft["reset"] })}
          >
            <option value="used">用过就提醒（每次重置）</option>
            <option value="low">只在低于提醒线后提醒</option>
            <option value="off">不提醒</option>
          </select>
        </FormField>
        <FormField
          label="周额度浪费提醒（剩余 %，留空不提醒）"
          hint="周额度在 24 小时内重置、剩余不少于此值时提醒一次。目前只支持 Codex，Claude 不提供重置时间。"
        >
          <input
            type="number"
            min={1}
            max={99}
            disabled={busy}
            value={draft.waste}
            onChange={(e) => setDraft({ ...draft, waste: e.target.value })}
          />
        </FormField>
        <div className="two-fields">
          <FormField label="每日预算（美元，留空不提醒）">
            <input
              type="number"
              min={0}
              step={0.01}
              disabled={busy}
              value={draft.daily}
              onChange={(e) => setDraft({ ...draft, daily: e.target.value })}
            />
          </FormField>
          <FormField label="每月预算（美元，留空不提醒）">
            <input
              type="number"
              min={0}
              step={0.01}
              disabled={busy}
              value={draft.monthly}
              onChange={(e) => setDraft({ ...draft, monthly: e.target.value })}
            />
          </FormField>
        </div>
        <p className="muted">预算按用量报告的价格表估算，到 80% 和 100% 时各提醒一次，不是实际账单。</p>
        <Button type="submit" variant="primary" disabled={busy || !dirty}>
          保存提醒设置
        </Button>
      </form>
    </Panel>
  );
}
