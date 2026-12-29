import { useEffect, useState, useSyncExternalStore } from "react";
import type { UpdateStatus } from "../../core/update-check";
import { api, date, mutate } from "./api";
import { Button, Icon, Panel } from "./components";
import { desktopBridge, type DesktopUpdate } from "./desktop";
import { fileSize } from "./space-cleanup";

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
// One IPC poll for the whole window, including while navigating to settings.
type Install = DesktopUpdate | { phase: "confirming" | "cancelling"; version?: string };
const listeners = new Set<() => void>();
let installation: Install | undefined, timer: ReturnType<typeof setTimeout>, request = 0;
function publish(state: Install) {
  installation = state;
  listeners.forEach(listener => listener());
}
async function update(action: "status" | "start" | "cancel", version?: string) {
  const invoke = desktopBridge()?.update;
  if (!invoke) return;
  if (action === "start" && installation?.phase !== "idle" && installation?.phase !== "failed") return;
  if (action === "cancel" && installation?.phase !== "downloading") return;
  clearTimeout(timer);
  const id = ++request;
  if (action === "start") publish({ phase: "confirming", version });
  if (action === "cancel") publish({ phase: "cancelling", version: installation?.version });
  let next: DesktopUpdate;
  try {
    next = await invoke(action, version);
  } catch {
    next = { phase: "failed", version, error: "无法连接更新程序，请重新检查。" };
  }
  if (request !== id) return; // Ignore an earlier poll that arrived after cancellation.
  publish(next);
  if (next.phase !== "idle" && next.phase !== "failed")
    timer = setTimeout(() => void update("status"), 500);
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) void update("status");
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      request++;
      clearTimeout(timer);
      installation = undefined;
    }
  };
}
function useInstallation() {
  return useSyncExternalStore(subscribe, () => installation);
}
function InstallProgress({ state }: { state: Install }) {
  const version = state.version ? " v" + state.version : "";
  if (state.phase === "downloading") {
    const received = state.received ?? 0;
    const ratio = state.total ? Math.min(1, received / state.total) : undefined;
    return <span className="update-progress">
      正在下载{version}
      <progress aria-label="下载进度" value={ratio} max={1} />
      {ratio === undefined ? fileSize(received) : Math.floor(ratio * 100) + "%"}
    </span>;
  }
  if (state.phase === "verifying") return <>正在校验{version} 安装包…</>;
  if (state.phase === "installing") return <>正在安装{version}，即将自动重启…</>;
  return <>{state.phase === "confirming" ? "等待确认更新…" : "正在取消下载…"}</>;
}
function DownloadLinks({ status, install }: { status: UpdateStatus; install?: Install }) {
  const { downloadUrl, pageUrl, version } = status.latest!;
  const canInstall = install && downloadUrl !== pageUrl;
  return (
    <>
      {canInstall && <Button icon="download" variant="primary" onClick={() => update("start", version)}>
        {install.phase === "failed" && (!install.version || install.version === version) ? "重试更新" : "立即更新"}
      </Button>}
      <a className={canInstall ? "button" : "button primary"} href={downloadUrl} target="_blank" rel="noreferrer">
        {canInstall ? "手动下载" : <><Icon name="download" size={16} /> 下载新版</>}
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
  const install = useInstallation();
  const [later, setLater] = useState("");
  const [dismissed, dismiss] = useState<Install>();
  const [error, setError] = useState("");
  if (install && install.phase !== "idle" && install.phase !== "failed")
    return <section className="update-banner" aria-label="版本更新">
      <span role="status"><InstallProgress state={install} /></span>
      {install.phase === "downloading" && <Button onClick={() => update("cancel")}>取消下载</Button>}
    </section>;
  const failure = install?.phase === "failed" && install !== dismissed;
  const latest = status?.available ? status.latest : null;
  if (!failure && (!latest || !status?.enabled || status.skipped || later === latest.version)) return null;
  const version = latest?.version;
  const hint = install && latest?.downloadUrl !== latest?.pageUrl
    ? "更新后自动重启，请先保存工作。" : "下载并安装后即可升级，监控记录会保留。";
  return (
    <section className="update-banner" aria-label="版本更新">
      {failure ? <span role="alert"><strong>更新失败</strong>{install.error}</span> : <span role="status">
        <strong>有新版本 v{version}</strong>
        {error || `当前是 v${status?.current}。${hint}`}
      </span>}
      <div className="actions">
        {status?.available ? <DownloadLinks status={status} install={install} />
          : <a className="button" href="#app-settings?section=updates">版本更新</a>}
        {!failure && <Button onClick={() => change("/api/update/skip", { version }).catch((e) => setError((e as Error).message))}>
          跳过此版本
        </Button>}
        <button className="icon-button" aria-label="稍后再说" title="稍后再说，下次打开时提醒" onClick={() => {
          dismiss(install);
          if (version) setLater(version);
        }}>
          <Icon name="close" size={16} />
        </button>
      </div>
    </section>
  );
}

export function UpdateSettingsPanel({ notify }: { notify: (text: string, error?: boolean) => void }) {
  const status = useUpdateStatus();
  const install = useInstallation();
  const active = install && install.phase !== "idle" && install.phase !== "failed";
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
      subtitle={status.supported ? "自动检查开启后，启动时和之后每 6 小时检查一次。" : undefined}
    >
      <div className="settings-form">
        <p role="status">当前版本 v{status.current}。{active ? <InstallProgress state={install} /> : result}</p>
        {!active && install && status.available && status.latest?.downloadUrl !== status.latest?.pageUrl &&
          <p className="muted">更新后自动重启，请先保存工作。</p>}
        {install?.phase === "failed" && <p className="amber" role="alert">更新失败 · {install.error}</p>}
        {status.supported && (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={status.enabled}
                disabled={busy || active}
                onChange={(e) => void run("/api/update/auto", { enabled: e.target.checked })}
              />
              自动检查新版本
            </label>
            <div className="actions">
              {install?.phase === "downloading" && <Button onClick={() => update("cancel")}>取消下载</Button>}
              {!active && status.available && <DownloadLinks status={status} install={install} />}
              <Button icon="refresh" disabled={busy || active} onClick={() => void run("/api/update/check")}>
                {busy ? "正在检查…" : "立即检查"}
              </Button>
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}
