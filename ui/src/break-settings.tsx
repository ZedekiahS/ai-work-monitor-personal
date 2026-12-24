import { useEffect, useState } from "react";
import { ApiError, mutate, type BreakSettings, type Settings } from "./api";
import { Button, FormField, Panel } from "./components";

const defaults: BreakSettings = { enabled: false, workMinutes: 50, restMinutes: 5 };
type Draft = { enabled: boolean; work: string; rest: string };
const draftOf = (value: BreakSettings): Draft => ({
  enabled: value.enabled,
  work: String(value.workMinutes),
  rest: String(value.restMinutes),
});

/** Rest reminders. Saved on their own, separate from the other notifications. */
export function BreakSettingsPanel({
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
  const saved = settings.breakReminder ?? defaults;
  // The settings this edit started from; also the expected value on save.
  const [baseline, setBaseline] = useState(saved);
  const [draft, setDraft] = useState(() => draftOf(saved));
  const dirty = JSON.stringify(draftOf(baseline)) !== JSON.stringify(draft);
  useEffect(() => {
    // Pick up changes made elsewhere while nothing is being edited.
    if (dirty) return;
    setBaseline(saved);
    setDraft(draftOf(saved));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !dirty) return;
    const breakReminder: BreakSettings = {
      enabled: draft.enabled,
      workMinutes: Number(draft.work),
      restMinutes: Number(draft.rest),
    };
    setBusy("/api/settings/break");
    try {
      await mutate("/api/settings", { breakReminder, expected: { breakReminder: baseline } });
      setBaseline(breakReminder);
      setDraft(draftOf(breakReminder));
      notify("休息提醒已保存");
    } catch (error) {
      notify(
        error instanceof ApiError && error.status === 409
          ? "设置已在其他窗口更改，请刷新页面核对后再保存。"
          : (error as Error).message,
        true,
      );
    } finally {
      onSaved();
      setBusy("");
    }
  };
  const status = settings.breakStatus;
  return (
    <Panel
      title="休息提醒"
      subtitle="按你实际动键盘和鼠标的时间计时，连续用太久就发系统通知。AI 自己在跑、你不在电脑前时不计时。免打扰时段内不提醒。"
    >
      <form onSubmit={save} className="settings-form break-settings">
        <label className="check">
          <input
            type="checkbox"
            checked={draft.enabled}
            disabled={busy}
            onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
          />
          启用休息提醒
        </label>
        {draft.enabled && (
          <div className="two-fields">
            <FormField label="连续使用多久提醒（分钟）" hint="没有休息的话，每再用满这么久会再提醒一次。">
              <input
                type="number"
                min={10}
                max={240}
                step={1}
                required
                disabled={busy}
                value={draft.work}
                onChange={(e) => setDraft({ ...draft, work: e.target.value })}
              />
            </FormField>
            <FormField label="离开多久算休息过（分钟）" hint="这么久没动键盘鼠标就重新计时，看视频不动也算离开。">
              <input
                type="number"
                min={1}
                max={60}
                step={1}
                required
                disabled={busy}
                value={draft.rest}
                onChange={(e) => setDraft({ ...draft, rest: e.target.value })}
              />
            </FormField>
          </div>
        )}
        {baseline.enabled && status && (
          <p className="muted" role="status">
            {!status.available
              ? "暂时读不到键盘鼠标的活动时间，需要从桌面版 Monitor 运行才会提醒。"
              : status.activeMinutes === null
                ? "当前没有在计时。"
                : `目前已连续使用约 ${status.activeMinutes} 分钟。`}
          </p>
        )}
        <p className="muted">只读取距离上次操作过了多久，不读取按键内容，也不保存或同步使用记录。</p>
        <Button type="submit" variant="primary" disabled={busy || !dirty}>
          保存休息提醒
        </Button>
      </form>
    </Panel>
  );
}
