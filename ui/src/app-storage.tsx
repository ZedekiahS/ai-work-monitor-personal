import { useEffect, useState } from "react";
import { Button, ConfirmDialog, Panel } from "./components";
import { desktopBridge, type AppStorageSummary } from "./desktop";
import { fileSize } from "./space-cleanup";

export function AppStorage() {
  const storage = desktopBridge()?.storage;
  const [summary, setSummary] = useState<AppStorageSummary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);

  async function run(action: "summary" | "open" | "clearCache") {
    if (!storage) return;
    setBusy(true);
    setError("");
    try {
      setSummary(await storage(action));
    } catch {
      setError(action === "open" ? "无法打开数据目录或刷新用量。" :
        action === "clearCache" ? "缓存清理或用量更新失败，请刷新核对。" : "无法读取存储用量，请重试。");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { void run("summary"); }, [storage]);
  if (!storage) return null;

  const total = summary?.items.reduce((size, item) => size + item.bytes, summary.cacheBytes);
  return <Panel title="应用存储" subtitle={total === undefined ? busy ? "正在统计…" : undefined :
    "应用数据和网页缓存共 " + fileSize(total)} action={<div className="actions">
      <Button icon="folder" disabled={busy} onClick={() => run("open")}>打开数据目录</Button>
      <Button icon="refresh" disabled={busy} onClick={() => run("summary")}>刷新</Button>
    </div>}>
    {error && <p className="panel-note amber" role="alert">{error}</p>}
    {summary && <>
      {summary.items.map(item => <div className="app-pref-row" key={item.label}>
        <div>{item.label}{item.note && <p className="subline">{item.note}</p>}</div>
        <strong>{fileSize(item.bytes)}</strong>
      </div>)}
      <div className="app-pref-row">
        <div>网页缓存 <Button disabled={busy || !summary.cacheBytes} onClick={() => setConfirm(true)}>清理缓存</Button></div>
        <strong>{fileSize(summary.cacheBytes)}</strong>
      </div>
      {confirm && <ConfirmDialog title="清理网页缓存？" confirm="确认清理"
        description={"仅清理本应用的网页缓存（" + fileSize(summary.cacheBytes) + "）。保留登录状态、设置、监控记录、备份和隔离文件。"}
        onConfirm={() => void run("clearCache")} onClose={() => setConfirm(false)} />}
    </>}
  </Panel>;
}
