import { ProjectOptions, type ProjectDirectory } from "./project-list";
import { useEffect, useRef, useState } from "react";
import type { SkillCollection, SkillEntry, SkillPreview, SkillRoot } from "../../server/skill-inventory";
import type { SkillImportChange, SkillImportPreview } from "../../server/skill-import";
import { mutate, useResource } from "./api";
import { Button, Empty, ErrorBox, Icon, Loading } from "./components";
import { desktopBridge } from "./desktop";
import { Difference } from "./project-instructions";

type Inventory = SkillCollection & { clients: { id: string; label: string }[] };
type AgentNames = (ids: string[]) => string;
const codexResults = {
  enabled: "Codex 已确认在此项目启用",
  disabled: "Codex 已列出，在此项目停用",
  unlisted: "Codex 未在此项目清单中列出",
};
type CodexResults = Record<string, keyof typeof codexResults>;
const scopeName = (scope: SkillRoot["scope"]) => scope === "project" ? "项目级" : "用户级";
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。";
const changes = { added: "新增", modified: "修改", removed: "移除", unchanged: "相同" };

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

function SkillFiles({ skill, folder, names, codex, checking, verify, verifyError }: {
  skill: SkillEntry; folder: string | null; names: AgentNames; codex?: keyof typeof codexResults;
  checking: boolean; verify: () => void; verifyError: string;
}) {
  const [file, setFile] = useState("SKILL.md"), [files, setFiles] = useState<string[]>([]);
  const [preview, setPreview] = useState<SkillPreview | null>(null), [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const agents = [...new Set(skill.locations.flatMap(location => location.agents))];
  useEffect(() => {
    let active = true;
    setPreview(null); setError("");
    mutate<SkillPreview>("/api/skills/preview", { folder: folder ?? undefined, id: skill.id, file })
      .then(result => { if (active) { setPreview(result); setFiles(result.files); } })
      .catch(e => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  }, [skill.id, folder, file, attempt]);
  return <section className="skills-panel skills-preview" aria-label="Skill 文件预览">
    <h2>{skill.name}</h2>
    <div className="skills-paths">
      <p className="skills-discovery" role="status">{codex ? codexResults[codex] :
        "已在目录发现 · 客户端加载情况未验证"}{codex && agents.length > 1 && "。其他客户端仅确认目录发现。"}</p>
      {folder && agents.includes("codex") && <div className="actions">
        <Button disabled={checking} onClick={verify}>{checking ? "正在核对…" : "用 Codex 核对"}</Button>
      </div>}
      {verifyError && agents.includes("codex") && <ErrorBox message={verifyError}/>}
      {skill.locations.map(loc => <div key={loc.scope + loc.path}>
        <strong>{scopeName(loc.scope)} · {names(loc.agents)}</strong><code>{loc.path}</code>
      </div>)}
      {!skill.locations.some(loc => loc.path === skill.path) && <div><strong>实际路径</strong><code>{skill.path}</code></div>}
    </div>
    {!!files.length && <label className="skills-field">预览文件
      <select value={file} onChange={e => setFile(e.target.value)}>
        {files.map(path => <option key={path} value={path}>{path}</option>)}
      </select></label>}
    {error ? <ErrorBox message={error} onRetry={() => setAttempt(v => v + 1)}/> : !preview ? <Loading/> : <>
      {preview.issue && <p className="skills-warning">{preview.issue}</p>}
      {preview.text !== null && <pre className="skills-code" aria-label={preview.file}>{preview.text}</pre>}
    </>}
  </section>;
}

function ImportChange({ change }: { change: SkillImportChange }) {
  const [expanded, setExpanded] = useState(false);
  return <details className="skills-change" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary><strong>{changes[change.status]}</strong> · {change.path}</summary>
    {expanded && <>
      {change.summary && <p>{change.summary}</p>}
      {(change.before !== undefined || change.after !== undefined) && <Difference
        before={change.before ?? ""} after={change.after ?? ""} left="目标现有内容" right="来源内容"/>}
    </>}
  </details>;
}

function ImportSkill({ folder, targets, names, cancel, onImported, busy, setBusy }: {
  folder: string; targets: SkillRoot[]; names: AgentNames; cancel: () => void;
  onImported: (destination: string) => void; busy: boolean; setBusy: (value: boolean) => void;
}) {
  const [source, setSource] = useState(""), [root, setRoot] = useState("");
  const [preview, setPreview] = useState<SkillImportPreview | null>(null), [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [preview]);
  function selectSource(value: string) { setSource(value); setPreview(null); setError(""); }
  async function compare() {
    if (busy || !source.trim() || !root) return;
    setBusy(true); setError(""); setPreview(null);
    try { setPreview(await mutate<SkillImportPreview>("/api/skills/import/preview", { sourceFolder: source.trim(), folder, root })); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function apply() {
    if (busy || !preview) return;
    setBusy(true); setError("");
    try {
      const result = await mutate<{ destination: string }>("/api/skills/import/apply", { token: preview.token, overwrite: preview.exists });
      onImported(result.destination);
    } catch (e) { setError(errorText(e)); setPreview(null); }
    finally { setBusy(false); }
  }
  const differing = preview?.changes.filter(change => change.status !== "unchanged") ?? [];
  return <section aria-label="导入本地 Skill" className="skills-panel skills-import">
    <div className="skills-section-heading"><h2>导入本地 Skill</h2>
      <Button disabled={busy} onClick={cancel}>取消导入</Button></div>
    <form onSubmit={e => { e.preventDefault(); void compare(); }}>
      <label className="skills-field">来源文件夹
        <input value={source} onChange={e => selectSource(e.target.value)} disabled={busy} placeholder="包含 SKILL.md 的文件夹完整路径"/>
      </label>
      <FolderPicker onPick={selectSource} onError={setError} disabled={busy}/>
      <label className="skills-field">导入到
        <select value={root} disabled={busy} onChange={e => { setRoot(e.target.value); setPreview(null); setError(""); }}>
          <option value="">选择项目内的目标目录</option>
          {targets.map(target => <option key={target.path} value={target.path}>{names(target.agents)} · {target.path}</option>)}
        </select>
      </label>
      <Button type="submit" disabled={busy || !source.trim() || !root}>预览导入</Button>
    </form>
    {error && <ErrorBox message={error}/>}
    {preview && <div className="skills-import-review">
      <h3 ref={heading} tabIndex={-1}>{preview.exists ? "核对现有 Skill" : "核对新 Skill"} · {preview.name}</h3>
      <code>{preview.destination}</code>
      {preview.exists && differing.length > 0 && <p className="skills-warning">目标已有同名目录。确认覆盖后，目标内容会替换为来源版本。</p>}
      <p>{differing.length ? `${differing.length} 项变更` : "两份内容一致，无需写入。"} · {preview.changes.length - differing.length} 项相同</p>
      {differing.map(change => <ImportChange key={change.path} change={change}/>)}
      {differing.length > 0 && <Button variant={preview.exists ? "danger" : "primary"} disabled={busy} onClick={apply}>
        {preview.exists ? "确认覆盖并导入" : "确认导入"}</Button>}
    </div>}
    {busy && <p role="status">{preview ? "正在写入项目目录…" : "正在比较文件…"}</p>}
  </section>;
}

export function SkillsPage() {
  const projects = useResource<ProjectDirectory>("/api/instructions/projects");
  const [folderInput, setFolderInput] = useState(""), [collection, setCollection] = useState<Inventory | null>(null);
  const [error, setError] = useState(""), [loading, setLoading] = useState(true), [notice, setNotice] = useState("");
  const [client, setClient] = useState(""), [query, setQuery] = useState(""), [selectedId, setSelectedId] = useState("");
  const [importing, setImporting] = useState(false), [importBusy, setImportBusy] = useState(false);
  const [verified, setVerified] = useState<CodexResults>({}), [checking, setChecking] = useState(false);
  const [verifyError, setVerifyError] = useState("");
  const scanRequest = useRef(0);
  async function scan(folder: string, successNotice = "") {
    const request = ++scanRequest.current;
    setVerified({}); setChecking(false); setVerifyError("");
    setFolderInput(folder); setCollection(null); setLoading(true); setError(""); setNotice(successNotice); setImporting(false);
    try {
      const next = await mutate<Inventory>("/api/skills/scan", { folder: folder || undefined });
      if (request === scanRequest.current) { setCollection(next); setFolderInput(next.folder ?? ""); }
    } catch (e) { if (request === scanRequest.current) setError(errorText(e)); }
    finally { if (request === scanRequest.current) setLoading(false); }
  }
  useEffect(() => { void scan(""); return () => { scanRequest.current++; }; }, []);
  async function checkCodex() {
    if (!collection?.folder || checking) return;
    const request = scanRequest.current;
    setVerified({}); setChecking(true); setVerifyError("");
    try {
      const result = await mutate<{ statuses: CodexResults }>("/api/skills/verify-codex", { folder: collection.folder });
      if (request === scanRequest.current) setVerified(result.statuses);
    } catch (e) { if (request === scanRequest.current) setVerifyError(errorText(e)); }
    finally { if (request === scanRequest.current) setChecking(false); }
  }
  const names: AgentNames = ids => ids.map(id => collection?.clients.find(c => c.id === id)?.label ?? id).join(" · ");
  const includesClient = (root: SkillRoot) => !client || root.agents.includes(client);
  const value = query.trim().toLowerCase();
  const shown = collection?.skills.filter(skill => skill.locations.some(includesClient) &&
    [skill.name, skill.path, ...skill.locations.map(loc => loc.path)].some(text => text.toLowerCase().includes(value))) ?? [];
  const selected = shown.find(skill => skill.id === selectedId) ?? shown[0];
  const targets = collection?.roots.filter(root => root.scope === "project" && root.importable) ?? [];
  const blocked = loading || importBusy;
  return <div className="skills-page">
    <header className="page-heading"><div><h1>我的 Skills</h1></div>
      <div className="actions"><a className="button" href="https://skills.sh/" target="_blank" rel="noreferrer">
        浏览开源 Skills <Icon name="arrow" size={15}/></a>
        <Button icon="plus" variant="primary" disabled={blocked || importing || !targets.length}
          onClick={() => { setNotice(""); setImporting(true); }}>导入本地 Skill</Button></div>
    </header>
    <section className="skills-panel skills-context" aria-label="项目范围">
      <form onSubmit={e => { e.preventDefault(); if (!blocked) void scan(folderInput.trim()); }}>
        <label className="skills-field">项目文件夹
          <input list="skills-known-projects" value={folderInput} disabled={blocked} placeholder="输入或选择项目完整路径"
            onChange={e => setFolderInput(e.target.value)}/>
        </label>
        <datalist id="skills-known-projects"><ProjectOptions directory={projects.data}/></datalist>
        <FolderPicker disabled={blocked} onPick={folder => void scan(folder)} onError={setError}/>
        <Button type="submit" disabled={blocked || !folderInput.trim()}>打开项目</Button>
        {(collection?.folder || (!collection && !loading)) && <Button disabled={blocked} type="button" onClick={() => scan("")}>仅看用户级</Button>}
      </form>
      {collection && <p className="muted">{collection.folder ? `当前项目 · ${collection.folder}` : "当前仅查看用户级 Skills。打开项目后可查看和导入项目级 Skills。"}</p>}
      {projects.error && <ErrorBox message={projects.error} onRetry={projects.refresh}/>}
    </section>
    {error && <ErrorBox message={error} onRetry={() => scan(folderInput.trim())}/>}
    {notice && <p role="status" className="skills-notice">{notice}</p>}
    {loading && <Loading/>}
    {collection && <>
      {importing && collection.folder && <ImportSkill folder={collection.folder} targets={targets} names={names}
        busy={importBusy} setBusy={setImportBusy} cancel={() => setImporting(false)}
        onImported={destination => void scan(collection.folder!, `已导入到 ${destination}`)}/>}
      <div className="skills-columns">
        <section className="skills-panel skills-inventory" aria-label="本机 Skill 列表">
          <div className="skills-section-heading"><h2>目录中发现 <span>{shown.length}</span></h2>
            <Button disabled={importBusy} icon="refresh" onClick={() => scan(collection.folder ?? "")}>刷新</Button></div>
          <div className="skills-filters">
            <label className="skills-field">客户端<select value={client} onChange={e => setClient(e.target.value)}>
              <option value="">全部客户端</option>{collection.clients.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select></label>
            <label className="skills-field">搜索<input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="名称或路径"/></label>
          </div>
          {shown.length ? <ul className="skills-list">{shown.map(skill => <li key={skill.id}>
            <button aria-current={selected?.id === skill.id ? "true" : undefined} onClick={() => setSelectedId(skill.id)}>
              <strong>{skill.name}</strong>
              <span>{[...new Set(skill.locations.map(loc => scopeName(loc.scope)))].join(" / ")} · {names([...new Set(skill.locations.flatMap(loc => loc.agents))])}</span>
              <code>{skill.path}</code>
            </button></li>)}</ul> :
            <Empty icon="search" title={client || query ? "没有匹配的 Skill" : "扫描目录内未发现 Skill"}
              description={client || query ? "调整客户端或搜索条件后重试。" : "可在下方查看本次扫描的目录。"}/>}
        </section>
        {selected && <SkillFiles key={selected.id} skill={selected} folder={collection.folder} names={names}
          codex={verified[selected.id]} checking={checking} verify={checkCodex} verifyError={verifyError}/>}
      </div>
      {collection.issues.length > 0 && <details open className="skills-panel skills-roots"><summary>部分目录扫描遇到问题</summary>
        <ul>{collection.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul></details>}
      <details className="skills-panel skills-roots"><summary>扫描范围</summary>
        <p>扫描各客户端约定目录中带 SKILL.md 的文件夹。打开项目后可用本机 Codex 核对启用状态。插件目录和单次会话追加的路径另行管理。</p>
        <ul>{collection.roots.filter(includesClient).map(root => <li key={root.scope + root.path}>
          {scopeName(root.scope)} · {names(root.agents)} <code>{root.path}</code></li>)}</ul>
      </details>
    </>}
  </div>;
}
