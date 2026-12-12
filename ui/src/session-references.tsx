import { ProjectOptions, type ProjectDirectory } from "./project-list";
import { useState } from "react";
import type { sessionReferenceConfig } from "../../server/session-reference-config";
import { mutate, useResource } from "./api";
import { Button, CopyButton, ErrorBox, Panel } from "./components";
import { desktopBridge } from "./desktop";

const message = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。";

function ReferenceSetup({ folder }: { folder: string }) {
  const [config, setConfig] = useState<ReturnType<typeof sessionReferenceConfig> | null>(null);
  const [client, setClient] = useState<"codex" | "claude">("codex");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function load() {
    setBusy(true);
    setError("");
    try { setConfig(await mutate<ReturnType<typeof sessionReferenceConfig>>("/api/session-references/config", { folder })); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  if (!config) return <>
    <Button type="button" disabled={!folder || busy} onClick={load}>{busy ? "正在读取配置…" : "配置只读会话引用"}</Button>
    {error && <ErrorBox message={error}/>}
  </>;
  return <section className="reference-config" aria-label="客户端配置">
    <h3>客户端配置</h3>
    <p>在 <code>{config.project}</code> 的客户端配置中加入以下服务。连接后，可以在对话中按关键词查找另一边的会话，并引用选定消息。引用的文字会交给当前 AI。</p>
    <label className="field">客户端
      <select value={client} onChange={e => setClient(e.target.value === "claude" ? "claude" : "codex")}>
        <option value="codex">Codex</option><option value="claude">Claude Code</option>
      </select>
    </label>
    <p>{client === "codex" ? <>将服务表添加到项目的 <code>.codex/config.toml</code>。在 Codex 中信任此项目，重新加载 MCP 后可用 <code>/mcp</code> 检查连接。</>
      : <>保存为项目的 <code>.mcp.json</code>。已有配置时，将 <code>aiwm_sessions</code> 合并到已有的 <code>mcpServers</code>，并在 Claude Code 中确认启用。</>}</p>
    <textarea aria-label="会话引用配置" readOnly rows={5} spellCheck={false} value={config[client]}/>
    <CopyButton value={config[client]} label="复制连接配置"/>
  </section>;
}

export function SessionReferencesPage() {
  const projects = useResource<ProjectDirectory>("/api/instructions/projects");
  const [folder, setFolder] = useState("");
  const [error, setError] = useState("");
  const picker = desktopBridge()?.pickDirectory;
  async function browse() {
    setError("");
    try {
      const selected = await picker?.();
      if (selected) setFolder(selected);
    } catch (e) { setError(message(e)); }
  }
  return <>
    <header className="page-heading"><div>
      <h1>只读会话引用</h1>
      <p>让 Codex 和 Claude Code 查找并引用本项目的历史消息。</p>
    </div></header>
    <Panel title="选择项目">
      <div className="reference-config">
        <label className="field">项目文件夹
          <input list="reference-projects" value={folder} placeholder="输入项目的完整路径"
            onChange={e => setFolder(e.target.value)}/>
        </label>
        <datalist id="reference-projects"><ProjectOptions directory={projects.data}/></datalist>
        {picker && <Button onClick={browse}>选择文件夹</Button>}
        {error && <ErrorBox message={error}/>}
        <ReferenceSetup key={folder} folder={folder.trim()}/>
      </div>
    </Panel>
  </>;
}
