import { ProjectOptions, type ProjectDirectory } from "./project-list";
import { useEffect, useRef, useState } from "react";
import type { McpClient, McpFile, McpInventory, McpServer } from "../../server/mcp-manager";
import { date, mutate, useResource } from "./api";
import { Button, ConfirmDialog, Empty, ErrorBox, Loading } from "./components";
import { desktopBridge } from "./desktop";

const clientNames: Record<McpClient, string> = { codex: "Codex", "claude-code": "Claude Code", "claude-desktop": "Claude 桌面版" };
const scopeNames = { user: "用户级", project: "项目级", local: "本机项目级" } as const;
const transportNames = { stdio: "本地命令", http: "HTTP", sse: "SSE", unknown: "未知类型" } as const;
const effect: Record<McpClient, string> = {
  codex: "Codex 新开的会话生效。",
  "claude-code": "只对当前项目生效。Claude Code 新会话生效，已打开的会话可用 /mcp 重连。",
  "claude-desktop": "完全退出并重新打开 Claude 桌面版后生效。",
};
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。";
const fileLabel = (file: McpFile) => `${clientNames[file.client]} · ${file.scope === "project" ? "项目级" : "用户级"}`;

function FolderPicker({ onPick, onError, disabled }: {
  onPick: (path: string) => void; onError: (message: string) => void; disabled?: boolean;
}) {
  const pick = desktopBridge()?.pickDirectory;
  if (!pick) return null;
  return <Button type="button" disabled={disabled} onClick={async () => {
    try { const path = await pick(); if (path) onPick(path); }
    catch (e) { onError(errorText(e)); }
  }}>选择文件夹</Button>;
}

function Status({ server }: { server: McpServer }) {
  const text = server.enabled === null ? "按项目" : server.enabled ? "已启用" : "已停用";
  return <span className={`mcp-status ${server.enabled === null ? "" : server.enabled ? "on" : "off"}`}>{text}</span>;
}

function Pairs({ title, items }: { title: string; items: McpServer["env"] }) {
  if (!items.length) return null;
  return <div className="mcp-pairs"><h3>{title}</h3><dl>{items.map(item => <div key={item.key}>
    <dt>{item.key}</dt><dd className={item.secret ? "secret" : ""}>{item.value}</dd></div>)}</dl></div>;
}

function Detail({ server, folder, busy, onToggle }: {
  server: McpServer; folder: string | null; busy: boolean; onToggle: (server: McpServer, enabled: boolean) => void;
}) {
  const [raw, setRaw] = useState<Record<string, unknown> | null>(null), [error, setError] = useState("");
  const [revealing, setRevealing] = useState(false);
  async function reveal() {
    setRevealing(true); setError("");
    try { setRaw((await mutate<{ config: Record<string, unknown> }>("/api/mcp/reveal", { folder: folder ?? undefined, id: server.id })).config); }
    catch (e) { setError(errorText(e)); }
    finally { setRevealing(false); }
  }
  return <section className="skills-panel mcp-detail" aria-label="MCP 服务详情">
    <div className="skills-section-heading"><h2>{server.name}</h2><Status server={server}/></div>
    <p className="muted">{clientNames[server.client]} · {scopeNames[server.scope]} · {transportNames[server.transport]}</p>
    <div className="skills-paths"><div><strong>配置文件</strong><code>{server.file}</code></div>
      {server.command && <div><strong>命令</strong><code>{[server.command, ...server.args].join(" ")}</code></div>}
      {server.url && <div><strong>地址</strong><code>{server.url}</code></div>}
    </div>
    <Pairs title="环境变量" items={server.env}/>
    <Pairs title="请求头" items={server.headers}/>
    {server.note && <p className="skills-warning">{server.note}</p>}
    <div className="actions">
      {server.canToggle && server.enabled !== null && <Button variant={server.enabled ? "" : "primary"} disabled={busy}
        onClick={() => onToggle(server, !server.enabled)}>{server.enabled ? "停用" : "启用"}</Button>}
      {raw ? <Button onClick={() => setRaw(null)}>隐藏完整配置</Button> :
        <Button disabled={revealing} onClick={reveal}>{server.secrets ? "显示完整配置（含密钥）" : "显示完整配置"}</Button>}
    </div>
    {server.canToggle && <p className="muted">{effect[server.client]}</p>}
    {error && <ErrorBox message={error}/>}
    {raw ? <pre className="skills-code" aria-label="完整配置">{JSON.stringify(raw, null, 2)}</pre> :
      <details><summary>{server.secrets ? `配置（已隐藏 ${server.secrets} 处密钥）` : "配置"}</summary>
        <pre className="skills-code">{JSON.stringify(server.masked, null, 2)}</pre></details>}
  </section>;
}

function Files({ files, busy, onRestore }: { files: McpFile[]; busy: boolean; onRestore: (file: McpFile, id: string) => void }) {
  const [confirm, setConfirm] = useState<{ file: McpFile; id: string } | null>(null);
  return <details className="skills-panel skills-roots" open={files.some(f => f.issue) || undefined}>
    <summary>配置文件与备份</summary>
    <p>每次修改前都会把原文件备份到本平台的数据目录，每个文件保留最近 20 份。恢复备份也会先备份当前内容。</p>
    <ul>{files.map(file => <li key={file.path}>
      {fileLabel(file)} · {file.issue ? <span className="skills-warning">{file.issue}</span> : file.exists ? "已读取" : "未找到"}
      <code>{file.path}</code>
      {file.backups.length > 0 && <div className="mcp-backups">{file.backups.slice(0, 5).map(b =>
        <Button key={b.id} disabled={busy || !file.exists} onClick={() => setConfirm({ file, id: b.id })}>
          恢复 {date(b.createdAt)}</Button>)}</div>}
    </li>)}</ul>
    {confirm && <ConfirmDialog title="恢复这份备份？"
      description={`${confirm.file.path} 会恢复为 ${date(new Date(Number(confirm.id.slice(0, 13))).toISOString())} 的内容，当前内容会先备份。`}
      confirm="恢复" onConfirm={() => onRestore(confirm.file, confirm.id)} onClose={() => setConfirm(null)}/>}
  </details>;
}

export function McpPage() {
  const projects = useResource<ProjectDirectory>("/api/instructions/projects");
  const [folderInput, setFolderInput] = useState(""), [inventory, setInventory] = useState<McpInventory | null>(null);
  const [error, setError] = useState(""), [loading, setLoading] = useState(true), [notice, setNotice] = useState("");
  const [client, setClient] = useState(""), [status, setStatus] = useState(""), [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(""), [busy, setBusy] = useState(false);
  const request = useRef(0);
  async function scan(folder: string, successNotice = "") {
    const id = ++request.current;
    setFolderInput(folder); setLoading(true); setError(""); setNotice(successNotice);
    try {
      const next = await mutate<McpInventory>("/api/mcp/scan", { folder: folder || undefined });
      if (id === request.current) { setInventory(next); setFolderInput(next.folder ?? ""); }
    } catch (e) { if (id === request.current) { setError(errorText(e)); setInventory(null); } }
    finally { if (id === request.current) setLoading(false); }
  }
  useEffect(() => { void scan(""); return () => { request.current++; }; }, []);
  async function toggle(server: McpServer, enabled: boolean) {
    if (busy || !inventory) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await mutate("/api/mcp/toggle", { folder: inventory.folder ?? undefined, id: server.id, revision: server.revision, enabled });
      await scan(inventory.folder ?? "", `已${enabled ? "启用" : "停用"} ${server.name}。${effect[server.client]}`);
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function restore(file: McpFile, backupId: string) {
    if (busy || !inventory) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const next = await mutate<McpInventory>("/api/mcp/restore", { folder: inventory.folder ?? undefined, file: file.path, revision: file.revision, backupId });
      setInventory(next); setNotice(`已恢复 ${file.path}。`);
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  const value = query.trim().toLowerCase();
  const shown = inventory?.servers.filter(s => (!client || s.client === client) &&
    (!status || (status === "on" ? s.enabled === true : s.enabled === false)) &&
    [s.name, s.command ?? "", s.url ?? "", s.file].some(text => text.toLowerCase().includes(value))) ?? [];
  const selected = shown.find(s => s.id === selectedId) ?? shown[0];
  const blocked = loading || busy;
  const disabledCount = inventory?.servers.filter(s => s.enabled === false).length ?? 0;
  return <div className="skills-page mcp-page">
    <header className="page-heading"><div><h1>MCP 管理</h1>
      <p className="muted">集中查看 Codex、Claude Code 和 Claude 桌面版配置的 MCP 服务，并按需启用或停用。密钥默认隐藏。</p></div></header>
    <section className="skills-panel skills-context" aria-label="项目范围">
      <form onSubmit={e => { e.preventDefault(); if (!blocked) void scan(folderInput.trim()); }}>
        <label className="skills-field">项目文件夹
          <input list="mcp-known-projects" value={folderInput} disabled={blocked} placeholder="输入或选择项目完整路径"
            onChange={e => setFolderInput(e.target.value)}/>
        </label>
        <datalist id="mcp-known-projects"><ProjectOptions directory={projects.data}/></datalist>
        <FolderPicker disabled={blocked} onPick={folder => void scan(folder)} onError={setError}/>
        <Button type="submit" disabled={blocked || !folderInput.trim()}>打开项目</Button>
        {inventory?.folder && <Button disabled={blocked} type="button" onClick={() => scan("")}>仅看用户级</Button>}
      </form>
      {inventory && <p className="muted">{inventory.folder ? `当前项目 · ${inventory.folder}` :
        "当前仅查看用户级配置。打开项目后可查看项目级 MCP，并开关 Claude Code 的服务（Claude Code 按项目开关）。"}</p>}
    </section>
    {error && <ErrorBox message={error} onRetry={() => scan(inventory?.folder ?? folderInput.trim())}/>}
    {notice && <p role="status" className="skills-notice">{notice}</p>}
    {loading && !inventory && <Loading/>}
    {inventory && <>
      <div className="skills-columns">
        <section className="skills-panel skills-inventory" aria-label="MCP 服务列表">
          <div className="skills-section-heading"><h2>MCP 服务 <span>{shown.length}{disabledCount ? ` · ${disabledCount} 个已停用` : ""}</span></h2>
            <Button disabled={blocked} icon="refresh" onClick={() => scan(inventory.folder ?? "")}>刷新</Button></div>
          <div className="mcp-filters">
            <label className="skills-field">客户端<select value={client} onChange={e => setClient(e.target.value)}>
              <option value="">全部客户端</option>
              {Object.entries(clientNames).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
            <label className="skills-field">状态<select value={status} onChange={e => setStatus(e.target.value)}>
              <option value="">全部</option><option value="on">启用中</option><option value="off">已停用</option>
            </select></label>
            <label className="skills-field">搜索<input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="名称、命令或地址"/></label>
          </div>
          {shown.length ? <ul className="skills-list">{shown.map(server => <li key={server.id} className="mcp-row">
            <button aria-current={selected?.id === server.id ? "true" : undefined} onClick={() => setSelectedId(server.id)}>
              <strong>{server.name} <Status server={server}/></strong>
              <span>{clientNames[server.client]} · {scopeNames[server.scope]} · {transportNames[server.transport]}</span>
              <code>{server.url ?? server.command ?? ""}</code>
            </button>
            {server.canToggle && server.enabled !== null && <input type="checkbox" role="switch" className="mcp-switch"
              aria-label={`${server.enabled ? "停用" : "启用"} ${server.name}`} checked={server.enabled} disabled={blocked}
              onChange={() => void toggle(server, !server.enabled)}/>}
          </li>)}</ul> :
            <Empty icon="search" title={client || status || query ? "没有匹配的 MCP 服务" : "没有找到 MCP 服务"}
              description={client || status || query ? "调整筛选条件后重试。" : "下方列出了本次读取的配置文件。"}/>}
        </section>
        {selected && <Detail key={selected.id + selected.revision} server={selected} folder={inventory.folder} busy={blocked} onToggle={toggle}/>}
      </div>
      <Files files={inventory.files} busy={blocked} onRestore={restore}/>
    </>}
  </div>;
}
