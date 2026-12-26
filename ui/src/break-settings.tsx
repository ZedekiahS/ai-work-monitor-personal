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
      subtitle="按键鼠活动计时，离开电脑时暂停。"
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
            <FormField label="提醒间隔（分钟）" hint="连续使用期间重复提醒。">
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
            <FormField label="休息时长（分钟）" hint="键鼠闲置满此时长后重新计时，看视频不操作也算闲置。">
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
        <p className="muted">仅读取闲置时长，不读按键内容，不保存或同步使用记录。</p>
        <Button type="submit" variant="primary" disabled={busy || !dirty}>
          保存休息提醒
        </Button>
      </form>
    </Panel>
  );
}
