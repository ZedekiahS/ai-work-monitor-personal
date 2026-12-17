import { ProjectOptions, type ProjectDirectory } from "./project-list";
import { useEffect, useRef, useState } from "react";
import { migrationLimits, type MigrationBundle, type MigrationItem, type MigrationMcp, type MigrationScope } from "../../core/environment-migration";
import type { MigrationPreviewItem } from "../../server/migration-restore";
import { download, mutate, useResource } from "./api";
import { Button, ErrorBox, Panel } from "./components";
import { desktopBridge } from "./desktop";
import { Difference } from "./project-instructions";

type Scan = { items: MigrationItem[]; mcp: MigrationMcp[]; warnings: string[] };
type PreviewFile = MigrationPreviewItem["files"][number];
type McpCheck = MigrationMcp & { targetState: "missing" | "matched" | "different" | "unknown"; missingPaths: number; missingPathNames?: string[] };
type Preview = { token: string; items: MigrationPreviewItem[]; mcp: McpCheck[]; warnings: string[] };
type Action = "scan" | "export" | "preview" | "apply";
const states = { new: "新增", changed: "需覆盖", same: "备份文件一致", blocked: "无法恢复" };
const mcpStates = { missing: "需重新配置", matched: "本机已配置同名同类型服务", different: "本机配置有差异", unknown: "目标状态待核对" };
const clients: Record<string, string> = { codex: "Codex", "claude-code": "Claude Code", "kimi-code": "Kimi Code", "deepseek-harness": "DeepSeek Harness" };
const clientName = (id: string) => clients[id] ?? id;
const scopeName = (scope: MigrationScope) => scope === "user" ? "用户级" : "项目级";
const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id];

function FileDifference({ file }: { file: PreviewFile }) {
  const [open, setOpen] = useState(false);
  return <details className="migration-diff" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{states[file.state]} · <code>{file.path}</code></summary>
    {open && <>
      {file.summary && <p className="muted">{file.summary}</p>}
      {file.state !== "same" && (file.before !== undefined || file.after !== undefined) &&
        <Difference before={file.before ?? ""} after={file.after ?? ""} left="本机内容" right="备份内容"/>}
    </>}
  </details>;
}

function Warnings({ messages }: { messages: string[] }) {
  return messages.length ? <ul className="migration-warnings">{messages.map((text, index) => <li key={index}>{text}</li>)}</ul> : null;
}

function McpChecklist({ entries }: { entries: McpCheck[] }) {
  if (!entries.length) return null;
  return <section className="migration-group"><h3>MCP 迁移清单</h3>
    <p className="muted">在对应客户端完成下列核对。恢复文件后仍可查看此清单。</p>
    <ul className="migration-rows">{entries.map(m => <li key={m.id} className="migration-mcp-check">
      <div><strong>{m.name}</strong><small>{clientName(m.client)} · {scopeName(m.scope)} · {m.transport}</small></div>
      <div><span>{mcpStates[m.targetState]}</span>
        {m.missingPaths > 0 && <>
          <small className="migration-alert">本机有 {m.missingPaths} 个路径不存在</small>
          {!!m.missingPathNames?.length && <>
            <ul className="migration-paths" aria-label="本机缺失的路径">{m.missingPathNames.map(path =>
              <li key={path}><code>{path}</code></li>)}</ul>
            {m.missingPathNames.length < m.missingPaths && <small>另有 {m.missingPaths - m.missingPathNames.length} 个缺失路径未列出</small>}
          </>}
        </>}
        {m.checkPaths && <small>核对启动命令和本机路径</small>}
        {m.requiresAuth && <small>检查登录状态，按需重新授权或填写凭据</small>}
      </div>
    </li>)}</ul>
  </section>;
}

export function EnvironmentMigrationPage() {
  const projects = useResource<ProjectDirectory>("/api/instructions/projects");
  const [mode, setMode] = useState<"backup" | "restore">("backup");
  const [folder, setFolder] = useState(""), [file, setFile] = useState<File | null>(null);
  const [scan, setScan] = useState<Scan | null>(null), [preview, setPreview] = useState<Preview | null>(null);
  const [ids, setIds] = useState<string[]>([]), [mcpIds, setMcpIds] = useState<string[]>([]);
  const [overwrite, setOverwrite] = useState(false), [applied, setApplied] = useState(false);
  const [busy, setBusy] = useState<Action | null>(null), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const version = useRef(0);
  useEffect(() => () => { version.current++; }, []);
  const backup = mode === "backup";
  const locked = busy === "apply" || busy === "export";
  const target = folder.trim() || null;
  const changing = preview?.items.filter(item => ids.includes(item.id) && item.status === "changed").length ?? 0;
  const picker = desktopBridge()?.pickDirectory;

  function reset() {
    version.current++;
    setBusy(null); setError(""); setNotice(""); setScan(null); setPreview(null);
    setIds([]); setMcpIds([]); setOverwrite(false); setApplied(false);
  }
  function switchMode(next: typeof mode) {
    if (next === mode || locked) return;
    reset(); setFolder(""); setFile(null); setMode(next);
  }
  function chooseFolder(value: string) {
    if (value !== folder) { reset(); setFolder(value); }
  }
  async function browse() {
    const current = version.current;
    try {
      const chosen = await picker?.();
      if (chosen && current === version.current) chooseFolder(chosen);
    } catch (e) {
      if (current === version.current) setError(e instanceof Error ? e.message : "选择文件夹失败。");
    }
  }
  async function run<T>(action: Action, operation: () => Promise<T>, done: (data: T) => void) {
    const current = ++version.current;
    setBusy(action); setError(""); setNotice("");
    try {
      const result = await operation();
      if (version.current === current) done(result);
    } catch (e) {
      if (version.current === current) {
        setError(e instanceof Error ? e.message : "操作失败，请重试。");
        if (action === "apply") { setPreview(null); setIds([]); setOverwrite(false); }
      }
    } finally {
      if (version.current === current) setBusy(null);
    }
  }
  function inspect() {
    reset();
    if (backup) return run("scan", () => mutate<Scan>("/api/migration/scan", { folder: target }), setScan);
    if (!file) return;
    return run("preview", async () => {
      const current = version.current;
      if (file.size > migrationLimits.requestBytes) throw Error("备份文件超过 24 MiB，请选择较小的备份。");
      let bundle: unknown;
      const contents = await file.text();
      if (version.current !== current) throw Error("预览来源已更改。");
      try { bundle = JSON.parse(contents.replace(/^\uFEFF/, "")); }
      catch { throw Error("无法读取备份 JSON。请重新选择本工具导出的文件。"); }
      return mutate<Preview>("/api/migration/preview", { folder: target, bundle });
    }, setPreview);
  }
  function exportBundle() {
    return run("export", () => mutate<{ bundle: MigrationBundle; filename: string }>("/api/migration/export",
      { folder: target, ids, mcpIds }), result => {
      download(result.filename, JSON.stringify(result.bundle));
      setNotice("已生成备份文件 " + result.filename);
    });
  }
  function restore() {
    if (!preview || !ids.length || applied || (changing > 0 && !overwrite)) return;
    return run("apply", () => mutate<{ restored: number; unchanged: number }>("/api/migration/apply",
      { token: preview.token, ids, overwrite: changing > 0 && overwrite }), result => {
      setNotice(`恢复完成，已恢复 ${result.restored} 项，${result.unchanged} 项内容相同。`);
      setApplied(true); setIds([]); setOverwrite(false);
    });
  }
  function select(id: string) {
    setIds(previous => toggle(previous, id)); setOverwrite(false); setNotice("");
  }
  return <div className="migration-page">
    <header className="page-heading"><h1>环境备份与迁移</h1>
      <div className="segmented" role="group" aria-label="迁移操作">
        <button className={backup ? "active" : ""} aria-pressed={backup} disabled={locked} onClick={() => switchMode("backup")}>导出备份</button>
        <button className={!backup ? "active" : ""} aria-pressed={!backup} disabled={locked} onClick={() => switchMode("restore")}>从备份恢复</button>
      </div>
    </header>
    <Panel className="migration-panel" title={backup ? "备份来源" : "恢复到本机"}>
      <div className="migration-inputs">
        {!backup && <label className="migration-field">备份文件
          <input type="file" accept="application/json,.json" disabled={locked} onChange={e => {
            reset(); setFile(e.currentTarget.files?.[0] ?? null);
          }}/>
        </label>}
        <label className="migration-field">{backup ? "来源项目文件夹（选填）" : "目标项目文件夹（选填）"}
          <input value={folder} list="migration-projects" disabled={locked} aria-describedby="migration-folder-help"
            placeholder="项目文件夹的完整路径" onChange={e => chooseFolder(e.target.value)}/>
        </label>
        {picker && <Button onClick={browse} disabled={locked}>选择文件夹</Button>}
      </div>
      <datalist id="migration-projects"><ProjectOptions directory={projects.data}/></datalist>
      <p id="migration-folder-help" className="muted">留空只处理用户级配置。选择项目后，也会{backup ? "扫描该项目的配置" : "把项目级文件映射到该目录"}。</p>
      <div><Button variant={scan || preview ? "" : "primary"} disabled={!!busy || (!backup && !file)} onClick={inspect}>
        {backup ? (busy === "scan" ? "正在扫描…" : "扫描可备份项目") : (busy === "preview" ? "正在比较…" : "预览恢复差异")}
      </Button></div>
    </Panel>
    {error && <ErrorBox message={error}/>}
    {scan && <Panel title="选择备份内容" className="migration-panel">
      <Warnings messages={scan.warnings}/>
      {!scan.items.length && !scan.mcp.length && <p>此范围内没有可备份的指令、Skills 或 MCP 服务。</p>}
      {(["instruction", "skill"] as const).map(kind => {
        const rows = scan.items.filter(item => item.kind === kind);
        if (!rows.length) return null;
        const all = rows.every(row => ids.includes(row.id));
        return <section key={kind} className="migration-group"><div className="migration-group-heading">
          <h3>{kind === "skill" ? "Skills" : "指令文件"} <small>{rows.length}</small></h3>
          {rows.length > 1 && <button className="text-button" disabled={locked} onClick={() => {
            const group = new Set(rows.map(row => row.id));
            setIds(previous => all ? previous.filter(id => !group.has(id)) : [...new Set([...previous, ...group])]);
            setNotice("");
          }}>{all ? "取消全选" : "全选"}{kind === "skill" ? " Skills" : "指令"}</button>}
        </div>
          {kind === "skill" && <p className="muted">备份会跳过 .git 和 node_modules。换机后可按 Skill 的依赖清单重新安装。</p>}
          <ul className="migration-rows">{rows.map(item => <li key={item.id}><label className="migration-choice">
            <input type="checkbox" checked={ids.includes(item.id)} disabled={locked} onChange={() => select(item.id)}/>
            <span><strong>{item.name}</strong><small>{scopeName(item.scope)} · {item.agents.map(clientName).join(" / ")} · {item.root}</small></span>
            <small className="migration-meta">{item.fileCount} 个文件 · {Math.ceil(item.bytes / 1024)} KiB</small>
          </label></li>)}</ul>
        </section>;
      })}
      {!!scan.mcp.length && <section className="migration-group"><h3>MCP 服务清单 <small>{scan.mcp.length}</small></h3>
        <p className="muted">记录服务名、连接类型及待核对事项。启动参数和凭据由你在目标机器配置。</p>
        <ul className="migration-rows">{scan.mcp.map(m => <li key={m.id}><label className="migration-choice">
          <input type="checkbox" checked={mcpIds.includes(m.id)} disabled={locked} onChange={() => { setMcpIds(previous => toggle(previous, m.id)); setNotice(""); }}/>
          <span><strong>{m.name}</strong><small>{clientName(m.client)} · {scopeName(m.scope)}</small></span><small className="migration-meta">{m.transport}</small>
        </label></li>)}</ul>
      </section>}
      {(scan.items.length > 0 || scan.mcp.length > 0) && <div className="migration-footer">
        <p className="muted">备份是明文 JSON。工具会检查文本中常见的凭据格式，请核对所选内容后妥善保存。</p>
        <Button variant="primary" icon="download" disabled={!!busy || ids.length + mcpIds.length === 0} onClick={exportBundle}>
          {busy === "export" ? "正在导出…" : `导出所选项（${ids.length + mcpIds.length}）`}
        </Button></div>}
    </Panel>}
    {preview && <Panel className="migration-panel" title={applied ? "本次恢复" : "核对恢复内容"}>
      {applied && <p className="migration-notice" role="status">{notice}</p>}
      <Warnings messages={preview.warnings}/>
      {!applied && preview.items.some(item => item.kind === "skill") &&
        <p className="muted">按备份包内的文件比较和恢复。目标 Skill 中仅本机存在的文件会保留。</p>}
      {!applied && !!preview.items.length && <ul className="migration-rows">{preview.items.map(item => <li key={item.id}>
        <label className="migration-choice">
          <input type="checkbox" disabled={locked || item.status === "blocked" || item.status === "same"}
            checked={ids.includes(item.id)} onChange={() => select(item.id)}/>
          <span><strong>{item.name}</strong><small>{scopeName(item.scope)} · {item.kind === "skill" ? "Skill" : "指令文件"}</small>
            <code>{item.destination ?? item.root}</code></span><small className="migration-meta">{states[item.status]}</small>
        </label>
        {item.reason && <p className="migration-alert">{item.reason}</p>}
        {item.files.length > 0 && <details className="migration-files"><summary>核对文件（{item.files.length}）</summary>
          {item.files.map(f => <FileDifference file={f} key={f.path}/>)}
        </details>}
      </li>)}</ul>}
      {!applied && preview.items.some(item => item.status === "new" || item.status === "changed") && <div className="migration-footer">
        {changing > 0 && <label className="migration-overwrite"><input type="checkbox" checked={overwrite} disabled={locked}
          onChange={e => setOverwrite(e.target.checked)}/>确认覆盖所选 {changing} 项中内容不同的本机文件</label>}
        <Button variant={changing ? "danger" : "primary"} disabled={!!busy || !ids.length || (changing > 0 && !overwrite)} onClick={restore}>
          {busy === "apply" ? "正在恢复…" : `恢复所选项（${ids.length}）`}
        </Button></div>}
      <McpChecklist entries={preview.mcp}/>
      {!preview.items.length && !preview.mcp.length && <p className="muted">备份为空，没有可恢复的项目。</p>}
    </Panel>}
    {notice && !applied && <p className="migration-notice" role="status">{notice}</p>}
  </div>;
}
