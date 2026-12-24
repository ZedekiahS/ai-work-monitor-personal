import { useEffect, useState } from "react";
import type { UpdateStatus } from "../../core/update-check";
import { api, date, mutate } from "./api";
import { Button, Icon, Panel } from "./components";

// The banner and the settings panel show one status, whichever of them changed it.
const statusChanges = new EventTarget();
async function change(path: string, body?: unknown) {
  const status = await mutate<UpdateStatus>(path, body);
  statusChanges.dispatchEvent(new CustomEvent("change", { detail: status }));
  return status;
}
function useUpdateStatus() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>, closed = false, changes = 0;
    const changed = (event: Event) => {
      changes++;
      setStatus((event as CustomEvent<UpdateStatus>).detail);
    };
    const load = async () => {
      let next: UpdateStatus | undefined;
      const before = changes;
      try {
        next = await api<UpdateStatus>("/api/update");
      } catch { /* The rest of the page reports a lost connection. */ }
      if (closed) return;
      // Ignore a reply that a later change has overtaken.
      if (next && before === changes) setStatus(next);
      if (next && !next.supported) return;
      // The first check is still running just after the app opens.
      const pending = !next || (next.enabled && !next.checkedAt && !next.error);
      timer = setTimeout(load, pending ? 3000 : 5 * 60 * 1000);
    };
    statusChanges.addEventListener("change", changed);
    void load();
    return () => {
      closed = true;
      clearTimeout(timer);
      statusChanges.removeEventListener("change", changed);
    };
  }, []);
  return status;
}
function DownloadLinks({ status }: { status: UpdateStatus }) {
  const { downloadUrl, pageUrl } = status.latest!;
  return (
    <>
      <a className="button primary" href={downloadUrl} target="_blank" rel="noreferrer">
        <Icon name="download" size={16} /> 下载新版
      </a>
      {downloadUrl !== pageUrl && (
        <a className="button" href={pageUrl} target="_blank" rel="noreferrer">更新内容</a>
      )}
    </>
  );
}

/** Shown on every page while a newer version is out. */
export function UpdateBanner() {
  const status = useUpdateStatus();
  const [later, setLater] = useState("");
  const [error, setError] = useState("");
  if (!status?.available || !status.enabled || status.skipped || later === status.latest!.version) return null;
  const { version } = status.latest!;
  return (
    <section className="update-banner" aria-label="版本更新">
      <span role="status">
        <strong>有新版本 v{version}</strong>
        {error || `当前是 v${status.current}。下载并安装后即可升级，监控记录会保留。`}
      </span>
      <div className="actions">
        <DownloadLinks status={status} />
        <Button onClick={() => change("/api/update/skip", { version }).catch((e) => setError((e as Error).message))}>
          跳过此版本
        </Button>
        <button className="icon-button" aria-label="稍后再说" title="稍后再说，下次打开时提醒" onClick={() => setLater(version)}>
          <Icon name="close" size={16} />
        </button>
      </div>
    </section>
  );
}

export function UpdateSettingsPanel({ notify }: { notify: (text: string, error?: boolean) => void }) {
  const status = useUpdateStatus();
  const [busy, setBusy] = useState(false);
  if (!status) return null;
  const run = async (path: string, body?: unknown) => {
    setBusy(true);
    try {
      return await change(path, body);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const result = !status.supported
    ? "当前从源码运行，不检查更新。"
    : status.error
      ? `上次检查没有成功：${status.error}`
      : status.available
        ? `有新版本 v${status.latest!.version}${status.skipped ? "（已跳过，不再提示）" : ""}`
        : status.checkedAt
          ? `已是最新版本，${date(status.checkedAt, true)} 检查`
          : "尚未检查";
  return (
    <Panel
      title="版本更新"
      subtitle="打开软件时和之后每 6 小时向 GitHub 查询一次最新版本。只提示，不会自动下载或安装。"
    >
      <div className="settings-form">
        <p role="status">当前版本 v{status.current}。{result}</p>
        {status.supported && (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={status.enabled}
                disabled={busy}
                onChange={(e) => void run("/api/update/auto", { enabled: e.target.checked })}
              />
              自动检查新版本
            </label>
            <div className="actions">
              {status.available && <DownloadLinks status={status} />}
              <Button icon="refresh" disabled={busy} onClick={() => void run("/api/update/check")}>
                {busy ? "正在检查…" : "立即检查"}
              </Button>
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}
