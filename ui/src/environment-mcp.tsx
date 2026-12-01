import { useEffect, useRef, useState } from "react";
import type { inspectEnvironmentMcp } from "../../server/migration-mcp";
import { mutate } from "./api";
import { Button, ErrorBox, FormField, Panel } from "./components";
import { desktopBridge } from "./desktop";

type Report = Awaited<ReturnType<typeof inspectEnvironmentMcp>>;

function McpResults({ services, warnings }: Report) {
  const clients = [...new Set(services.map(service => service.client))];
  return <>
    <p role="status" className="muted">{services.length ? `共读取 ${services.length} 条服务配置` : "已读取的配置中没有找到 MCP 服务。"}</p>
    {warnings.length > 0 && <ul aria-label="读取配置时的提示">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
    {clients.map(client => <section key={client} aria-label={client}>
      <h3>{client}</h3>
      {services.filter(service => service.client === client).map(service =>
        <div className="source-row" key={JSON.stringify([service.scope, service.configFile, service.name])}>
          <div>
            <strong>{service.name}</strong>
            <p>{service.scope === "project" ? "项目级" : "用户级"} · {service.transport === "unknown" ? "传输方式未知" : service.transport}</p>
            <p>配置文件 <code>{service.configFile}</code></p>
            {service.missingPaths > 0 && <>
              <p>本机有 {service.missingPaths} 个路径缺失或无法访问</p>
              {service.missingPathNames.length > 0 && <ul aria-label="缺失的本机路径">{service.missingPathNames.map(name => <li key={name}><code>{name}</code></li>)}</ul>}
              {service.missingPaths > service.missingPathNames.length && <p>另有 {service.missingPaths - service.missingPathNames.length} 个缺失路径未列出</p>}
            </>}
            {service.uncheckedPaths > 0 && <p>已跳过 {service.uncheckedPaths} 个网络或设备路径，请在客户端核对。</p>}
          </div>
        </div>)}
    </section>)}
  </>;
}

export function EnvironmentMcp() {
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);
  const picker = desktopBridge()?.pickDirectory;
  useEffect(() => () => { revision.current++; }, []);

  function reset() {
    revision.current++;
    setReport(null);
    setBusy(false);
    setError("");
  }
  function changeFolder(next: string) {
    reset();
    setFolder(next);
  }
  async function browse() {
    const current = revision.current;
    try {
      const picked = await picker?.();
      if (current === revision.current && picked && picked !== folder) changeFolder(picked);
    } catch (e) {
      if (current === revision.current) setError(e instanceof Error ? e.message : "选择项目文件夹失败。");
    }
  }
  async function scan() {
    const current = ++revision.current;
    setReport(null);
    setBusy(true);
    setError("");
    try {
      const result = await mutate<Report>("/api/environment/mcp-check", { folder: folder.trim() || null });
      if (current === revision.current) setReport(result);
    } catch (e) {
      if (current === revision.current) setError(e instanceof Error ? e.message : "读取 MCP 配置失败，请重试。");
    } finally {
      if (current === revision.current) setBusy(false);
    }
  }
  return <Panel title="MCP 服务配置" className="environment-mcp"
    subtitle="查看 Codex、Claude Code 和 Kimi Code 的服务声明与配置文件。连接和授权状态请在对应客户端核实。"
    action={<Button aria-expanded={open} aria-controls="environment-mcp-body" onClick={() => {
      setOpen(!open);
      if (open) reset(); else void scan();
    }}>{open ? "收起配置" : "查看配置"}</Button>}>
    <div id="environment-mcp-body" hidden={!open}>
      {open && <div className="settings-form">
        <FormField label="项目文件夹（选填）" hint="留空只读取用户级配置。">
          <input value={folder} placeholder="项目文件夹的完整路径" onChange={event => changeFolder(event.target.value)}/>
        </FormField>
        <div className="actions">
          {picker && <Button onClick={browse}>选择文件夹</Button>}
          <Button onClick={scan} disabled={busy}>{busy ? "正在读取…" : "扫描 MCP 配置"}</Button>
        </div>
        {error && <ErrorBox message={error}/>}
        {report && <McpResults {...report}/>}
      </div>}
    </div>
  </Panel>;
}
