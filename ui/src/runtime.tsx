import { useEffect, useState } from "react";
import type { RuntimeInfo } from "../../core/runtime-info";
import { date, useResource } from "./api";
import { Button, ErrorBox, Loading, Panel } from "./components";
import { desktopBridge, type RuntimeControls, type RuntimeRow } from "./desktop";

const stateLabels: Record<RuntimeRow["state"], string> = {
  starting: "启动中", running: "运行中", stopping: "停止中", stopped: "已停止", failed: "运行失败",
};

function InstanceDetails({ info }: { info: RuntimeInfo | RuntimeRow }) {
  return <dl className="runtime-details">
    <div className="runtime-root"><dt>程序目录</dt><dd><code>{info.root}</code></dd></div>
    <div><dt>监听端口</dt><dd><code>{info.port ?? "—"}</code></dd></div>
    <div><dt>启动时间</dt><dd>{info.startedAt ? date(info.startedAt) : "—"}</dd></div>
    <div><dt>构建提交</dt><dd><code>{info.buildCommit ?? "未记录"}</code>
      {info.buildDirty && <span className="runtime-dirty">构建时含未提交改动</span>}</dd></div>
    {info.kind === "installed" && !info.buildCommit && info.commit &&
      <div className="runtime-checkout"><dt>安装包记录的提交</dt><dd><code>{info.commit}</code></dd></div>}
    {info.kind === "source" && <div className="runtime-checkout"><dt>启动时工作区</dt>
      <dd>{info.branch && <span>{info.branch} </span>}<code>{info.commit ?? "提交未记录"}</code></dd>
    </div>}
  </dl>;
}

function Instance({ info, state = "running", children }: {
  info: RuntimeInfo | RuntimeRow; state?: RuntimeRow["state"]; children?: React.ReactNode;
}) {
  return <article className="runtime-instance">
    <header className="runtime-instance-heading">
      <h3>{info.kind === "installed" ? "安装版" : "源码版"} <code>{info.version}</code></h3>
      <span className={`runtime-state state-${state}`}>{stateLabels[state]}</span>
    </header>
    <InstanceDetails info={info}/>
    {children}
  </article>;
}

type Action = "start" | "open" | "restart" | "stop";

function ManagedInstances({ controls, revision }: { controls: RuntimeControls; revision: number }) {
  const [rows, setRows] = useState<RuntimeRow[] | null>(null);
  const [listError, setListError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState<{ action: Action; id?: string } | null>(null);
  const [updated, setUpdated] = useState(0);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await controls.runtimeList();
        if (active) { setRows(result); setListError(""); }
      } catch (e) {
        if (active) { setRows(null); setListError(e instanceof Error ? e.message : "读取实例失败"); }
      } finally {
        if (active) timer = setTimeout(poll, 3000);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [controls, revision, updated]);

  async function run(action: Action, operation: () => Promise<void>, id?: string) {
    if (busy) return;
    setBusy({ action, id });
    setActionError("");
    try { await operation(); }
    catch (e) { setActionError(e instanceof Error ? e.message : "实例操作失败"); }
    finally {
      setBusy(null);
      setUpdated(v => v + 1);
    }
  }

  return <Panel title="预览实例" className="runtime-panel" subtitle="选择本工具箱的安装目录或已构建的源码目录。每个预览实例使用独立的数据目录。"
    action={<Button variant="primary" icon="plus" disabled={!!busy} onClick={() => run("start", () => controls.runtimeStart())}>
      {busy?.action === "start" ? "正在启动…" : "启动实例"}
    </Button>}>
    {actionError && <ErrorBox message={actionError}/>}
    {listError ? <ErrorBox message={listError} onRetry={() => setUpdated(v => v + 1)}/> :
      rows === null ? <Loading/> : rows.length === 0 ? <p className="muted">尚未启动预览实例。</p> :
      rows.map(row => {
        const running = row.state === "running";
        const transitioning = row.state === "starting" || row.state === "stopping";
        const active = busy && busy.id === row.id ? busy.action : null;
        return <Instance key={row.id} info={row} state={row.state}>
          {row.error && <p className="runtime-error">{row.error}</p>}
          <div className="actions">
            {running && <Button icon="arrow" disabled={!!busy} onClick={() => run("open", () => controls.runtimeOpen(row.id), row.id)}>
              {active === "open" ? "正在打开…" : "打开"}
            </Button>}
            <Button icon={running ? "refresh" : "play"} disabled={!!busy || transitioning}
              onClick={() => run("restart", () => controls.runtimeRestart(row.id), row.id)}>
              {active === "restart" ? "正在启动…" : running ? "重启" : "再次启动"}
            </Button>
            {running && <Button disabled={!!busy} onClick={() => run("stop", () => controls.runtimeStop(row.id), row.id)}>
              {active === "stop" ? "正在停止…" : "停止"}
            </Button>}
          </div>
        </Instance>;
      })}
  </Panel>;
}

export function RuntimePage() {
  const [revision, setRevision] = useState(0);
  const current = useResource<RuntimeInfo>("/api/runtime/self", revision);
  const desktop = desktopBridge();
  return <div className="runtime-page">
    <header className="page-heading">
      <h1>本地运行台</h1>
      <Button icon="refresh" onClick={() => setRevision(v => v + 1)}>刷新</Button>
    </header>
    <Panel title="当前实例" className="runtime-panel">
      {current.error ? <ErrorBox message={current.error} onRetry={current.refresh}/> : current.data ?
        <Instance info={current.data}><a className="button" href="#overview">打开总览</a></Instance> : <Loading/>}
    </Panel>
    {desktop?.runtimeList ? <ManagedInstances controls={desktop} revision={revision}/> :
      <Panel title="预览实例" className="runtime-panel"><p className="muted">请在工具箱桌面主窗口启动和管理预览实例。</p></Panel>}
  </div>;
}
