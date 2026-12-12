import { useEffect, useMemo, useRef, useState } from "react";
import type { InstructionFile, InstructionProject } from "../../server/project-instructions";
import { ApiError, date, mutate, useResource } from "./api";
import { Button, Empty, ErrorBox, Icon } from "./components";
import { ProjectList, projectLabel, type ProjectDirectory } from "./project-list";
import { desktopBridge } from "./desktop";

type Client = { id: string; label: string; note?: string; defaultFile?: string };
type Project = InstructionProject & { clients: Client[] };
type Draft = { text: string; revision: string | null };
type Preview =
  | { kind: "save"; path: string }
  | { kind: "discard"; path: string }
  | { kind: "append"; path: string; text: string; source: string }
  | { kind: "restore"; path: string; backupId: string; createdAt: string }
  | { kind: "unlock"; path: string };

const lines = (text: string) => text.replace(/\r\n/g, "\n");
const draftKey = (folder: string, path: string) => JSON.stringify([folder, path]);

type LineRange = { from: number; to: number; rows: string[] };
type Hunk = { kind: "change" | "equal" | "overview"; a: LineRange; b: LineRange };

function compareLines(before: string, after: string): Hunk[] {
  const a = lines(before).split("\n"), b = lines(after).split("\n");
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  if (start === endA && start === endB) return [];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const hunk = (kind: Hunk["kind"], fromA: number, toA: number, fromB: number, toB: number): Hunk => ({
    kind, a: { from: fromA, to: toA, rows: a.slice(fromA, toA) }, b: { from: fromB, to: toB, rows: b.slice(fromB, toB) },
  });
  const height = endA - start, width = endB - start, stride = width + 1;
  if (height === 0 || width === 0) return [hunk("change", start, endA, start, endB)];
  // Bound both LCS memory and DOM nodes for large or heavily reordered files.
  const overview = () => [hunk("overview", start, endA, start, endB)];
  if ((height + 1) * stride > 500_000) return overview();
  const matches = new Uint16Array((height + 1) * stride);
  for (let i = height - 1; i >= 0; i--) {
    for (let j = width - 1; j >= 0; j--) {
      const k = i * stride + j;
      matches[k] = a[start + i] === b[start + j] ? 1 + matches[k + stride + 1]
        : Math.max(matches[k + stride], matches[k + 1]);
    }
  }
  const hunks: Hunk[] = [];
  let i = 0, j = 0;
  while (i < height || j < width) {
    const fromA = i, fromB = j;
    while (i < height && j < width && a[start + i] === b[start + j]) { i++; j++; }
    if (i > fromA) hunks.push(hunk("equal", start + fromA, start + i, start + fromB, start + j));
    else {
      while (i < height || j < width) {
        if (i < height && j < width && a[start + i] === b[start + j]) break;
        const k = i * stride + j;
        if (j === width || (i < height && matches[k + stride] >= matches[k + 1])) i++;
        else j++;
      }
      hunks.push(hunk("change", start + fromA, start + i, start + fromB, start + j));
    }
    if (hunks.length > 100) return overview();
  }
  return hunks;
}

export function Difference({ before, after, left, right }: {
  before: string; after: string; left: string; right: string;
}) {
  const hunks = useMemo(() => compareLines(before, after), [before, after]);
  if (!hunks.length) return <p className="muted">文件内容相同。</p>;
  return <div className="instruction-comparison">
    {hunks[0].kind === "overview" && <p className="muted">差异较大，以下展示首末改动之间的完整区间，包含未改动的行。</p>}
    {hunks.map(({ kind, a, b }, index) => kind === "equal" ?
      <div className="instruction-common" key={index}>
        <small>{a.rows.length} 行相同</small>
        {a.rows.length <= 3 && <pre>{a.rows.join("\n")}</pre>}
      </div> :
      <div className="instruction-diff" data-kind={kind} key={index}>
        {[{ label: left, range: a }, { label: right, range: b }].map(({ label, range }, side) =>
          <section key={side}><h4>{label} <small>{range.rows.length ? `第 ${range.from + 1}–${range.to} 行` : "此处为空"}</small></h4>
            <pre>{range.rows.join("\n")}</pre></section>)}
      </div>)}
  </div>;
}

function appendSelection(previous: string, selected: string) {
  if (!previous) return selected;
  const separator = previous.endsWith("\n\n") ? "" : previous.endsWith("\n") ? "\n" : "\n\n";
  return previous + separator + selected;
}

function FileEditor({ file, text, dirty, busy, choices, other, clients, select, edit, save, discard, append, restore, showReference }: {
  file: InstructionFile; text: string; dirty: boolean; busy: boolean; choices: InstructionFile[];
  other?: InstructionFile; clients: Client[]; select: (path: string) => void; edit: (text: string) => void;
  save: () => void; discard: () => void; append: (selected: string) => void; restore: (id: string) => void; showReference: (path: string) => void;
}) {
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const selected = text.slice(selection.start, selection.end);
  const names = file.agents.map(id => clients.find(c => c.id === id)?.label ?? id).join(" · ");
  return <section className="instruction-editor" aria-label={file.path + " 编辑区"}>
    <label className="instruction-filename">
      <span>{names}</span>
      <select aria-label={file.path + " 切换文件"} value={file.path} disabled={busy} onChange={e => select(e.target.value)}>
        {choices.map(item => <option key={item.path} value={item.path}>{item.path}</option>)}
      </select>
    </label>
    {file.references.map(ref => <button type="button" className="instruction-reference" key={ref}
      onClick={() => showReference(ref)} disabled={busy}>查看引用的 {ref} <Icon name="arrow" size={13}/></button>)}
    {file.issue && <p className="instruction-issue">{file.issue}</p>}
    <textarea aria-label={file.path + " 内容"} spellCheck={false} value={text} readOnly={!file.writable || busy}
      placeholder={file.writable && file.revision === null ? "输入项目指令，保存后创建文件" : ""}
      onChange={e => { setSelection({ start: 0, end: 0 }); edit(e.target.value); }}
      onSelect={e => setSelection({ start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd })}/>
    <div className="instruction-file-status">
      <small>{dirty ? "有未保存的修改" : file.revision === null ? (file.writable ? "尚未创建" : "只读") : (file.writable ? "已读取" : "只读")}</small>
      <div className="actions">
        {dirty && <Button disabled={busy} onClick={discard}>放弃草稿</Button>}
        {file.writable && <Button variant="primary" disabled={busy || !dirty} onClick={save}>预览保存</Button>}
      </div>
    </div>
    {other?.writable && <Button icon="copy" disabled={busy || !selected.trim()} onClick={() => append(selected)}
      title="在上方编辑区选中要追加的段落">追加选区到 {other.path}</Button>}
    {file.writable && file.backups.length > 0 && <details className="instruction-backups">
      <summary>备份版本（{file.backups.length}）</summary>
      <ul>{file.backups.map(b => <li key={b.id}><time dateTime={b.createdAt}>{date(b.createdAt)}</time>
        <Button disabled={busy || dirty} title={dirty ? "请先保存当前草稿" : undefined} onClick={() => restore(b.id)}>恢复此版</Button></li>)}</ul>
    </details>}
  </section>;
}

export function ProjectInstructionsPage({ initialFolder = "" }: { initialFolder?: string } = {}) {
  const known = useResource<ProjectDirectory>("/api/instructions/projects");
  const picker = desktopBridge()?.pickDirectory;
  const [input, setInput] = useState(initialFolder), [project, setProject] = useState<Project | null>(null);
  const [visited, setVisited] = useState<string[]>([]), [slots, setSlots] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState("");
  const [unlocked, setUnlocked] = useState<string[]>([]);
  const request = useRef(0);
  const previewRef = useRef<HTMLElement>(null);
  const projectFiles = project?.files.filter(f => f.scope === "project") ?? [];
  const globals = project?.files.filter(f => f.scope === "global") ?? [];
  const recent = [...new Set([...visited, ...(known.data?.folders ?? [])])];
  // Global rules stay read-only until the user confirms an unlock for that file.
  const editable = (file: InstructionFile): InstructionFile => file.scope === "global"
    ? { ...file, writable: unlocked.includes(file.path) && (file.writable || !!file.unlockable) } : file;
  const draftFor = (file: InstructionFile) => drafts[draftKey(project!.folder, file.path)]?.text ?? lines(file.text);
  function edit(file: InstructionFile, text: string) {
    const key = draftKey(project!.folder, file.path);
    setDrafts(previous => {
      const next = { ...previous };
      if (text === lines(file.text)) delete next[key];
      else next[key] = { text, revision: previous[key] ? previous[key].revision : file.revision };
      return next;
    });
    setNotice(""); setPreview(null);
  }
  function select(slot: number, path: string) {
    setPreview(null);
    setSlots(previous => {
      const next = [...previous], existing = next.indexOf(path);
      if (existing !== -1) next[existing] = previous[slot];
      next[slot] = path;
      return next;
    });
  }
  async function open(folder: string, reviewPath?: string) {
    const id = ++request.current;
    setBusy(true); setError(""); setNotice(""); setPreview(null);
    try {
      const result = await mutate<Project>("/api/instructions/open", { folder });
      if (id !== request.current) return;
      const files = result.files.filter(f => f.scope === "project");
      if (result.folder !== project?.folder) {
        // Keep one editor for each physical file even when several clients share it.
        const existing = files.filter(f => f.revision !== null);
        const defaults = [...new Set(result.clients.map(c => c.defaultFile))].flatMap(path => files.filter(f => f.path === path));
        const first = existing[0] ?? defaults[0] ?? files[0];
        const others = existing.filter(f => f.path !== first?.path);
        const second = others.find(f => f.agents.some(agent => !first.agents.includes(agent))) ?? others[0]
          ?? defaults.find(f => f.path !== first?.path) ?? files.find(f => f.path !== first?.path);
        setSlots([first?.path, second?.path].filter((p): p is string => !!p));
      }
      setProject(result); setInput(result.folder); setConflict("");
      setVisited(previous => [result.folder, ...previous.filter(path => path !== result.folder)]);
      if (reviewPath) {
        const file = result.files.map(editable).find(f => f.path === reviewPath);
        if (file?.writable && drafts[draftKey(result.folder, file.path)] !== undefined) {
          setNotice("已读取磁盘上的最新版本。请核对草稿后再保存。");
          setPreview({ kind: "save", path: reviewPath });
        }
      }
    } catch (e) {
      if (id === request.current) setError(e instanceof Error ? e.message : "读取项目失败");
    } finally { if (id === request.current) setBusy(false); }
  }
  useEffect(() => {
    if (initialFolder) void open(initialFolder);
    return () => { request.current++; };
  }, [initialFolder]);
  const found = project?.files.find(f => f.path === preview?.path);
  const target = found && editable(found);
  const displayedFiles = slots.map(path => projectFiles.find(f => f.path === path));
  const targetDraft = target && project ? drafts[draftKey(project.folder, target.path)] : undefined;
  useEffect(() => { if (preview) previewRef.current?.focus(); }, [preview]);
  async function confirm() {
    if (!project || !target || !preview || busy) return;
    const text = draftFor(target);
    if (preview.kind === "unlock") {
      setUnlocked(previous => [...new Set([...previous, target.path])]);
      setPreview(null);
      setNotice(`${target.path} 已解锁，可以编辑。保存前仍会显示改动预览。`);
      return;
    }
    if (preview.kind === "discard") {
      edit(target, lines(target.text));
      setNotice(`已放弃 ${target.path} 的草稿。`);
      return;
    }
    if (preview.kind === "append") {
      edit(target, appendSelection(text, preview.text));
      setNotice(`所选内容已加入 ${target.path} 的草稿。`);
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const common = { folder: project.folder, path: target.path, revision: target.revision,
        ...(target.scope === "global" && { unlockGlobal: true }) };
      const saved = preview.kind === "save"
        ? await mutate<InstructionFile>("/api/instructions/save", { ...common, text })
        : await mutate<InstructionFile>("/api/instructions/restore", { ...common, backupId: preview.backupId });
      setProject({ ...project, files: project.files.map(f => f === found ? saved : f) });
      const key = draftKey(project.folder, target.path);
      setDrafts(previous => { const next = { ...previous }; delete next[key]; return next; });
      setNotice(`${target.path} 已${preview.kind === "save" ? "保存" : "恢复"}。`);
      setConflict("");
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(target.path);
      setError(e instanceof Error ? e.message : "写入失败");
    } finally { setBusy(false); setPreview(null); }
  }
  const agents = (file: InstructionFile) => file.agents.map(id => project?.clients.find(c => c.id === id)?.label ?? id).join(" · ");
  return <div className="project-instructions">
    <header className="page-heading"><h1>项目指令</h1>
      {picker && <Button icon="folder" disabled={busy} onClick={async () => {
        try { const folder = await picker(); if (folder) await open(folder); }
        catch (e) { setError((e as Error).message); }
      }}>选择文件夹</Button>}
    </header>
    <div className="instruction-layout">
      <aside className="instruction-projects">
        {!!recent.length && <ProjectList folders={recent} directory={known.data} selected={project?.folder} busy={busy} open={open}/>}
        {known.error && <ErrorBox message={known.error} onRetry={known.refresh}/>}
        <details open={!recent.length && !known.loading}>
          <summary>按路径打开</summary>
          <form onSubmit={e => { e.preventDefault(); if (!busy && input.trim()) void open(input.trim()); }}>
            <input id="instruction-folder" aria-label="项目文件夹" value={input} placeholder="输入文件夹完整路径" onChange={e => setInput(e.target.value)}/>
            <Button type="submit" disabled={busy || !input.trim()}>打开项目</Button>
          </form>
        </details>
      </aside>
      <div className="instruction-workspace" aria-busy={busy}>
        {error && <ErrorBox message={error}/>}
        {conflict && project && <Button disabled={busy} icon="refresh" onClick={() => open(project.folder, conflict)}>重新读取并比较 {conflict}</Button>}
        {notice && <p role="status" className="instruction-notice">{notice}</p>}
        {!project ? <Empty icon="tools" title={busy ? "正在读取项目…" : "选择项目文件夹"}
          description="打开一个项目，在这里并排查看和编辑 Agent 的指令文件。"/> : <>
          <header className="instruction-project-heading"><div><h2>{projectLabel(project.folder, known.data)}</h2><small>{project.folder}</small></div>
            <Button icon="refresh" disabled={busy} onClick={() => open(project.folder)}>重新读取</Button></header>
          <div className="instruction-editors">
            {displayedFiles.map((file, slot) => {
              if (!file) return null;
              const path = file.path, other = displayedFiles[1 - slot];
              return <FileEditor key={draftKey(project.folder, path)} file={file} text={draftFor(file)} busy={busy}
                dirty={draftFor(file) !== lines(file.text)} clients={project.clients} choices={projectFiles} other={other}
                edit={text => edit(file, text)} select={path => select(slot, path)}
                showReference={ref => select(other ? 1 - slot : slot, ref)}
                save={() => setPreview({ kind: "save", path })}
                discard={() => setPreview({ kind: "discard", path })}
                append={text => { if (other) setPreview({ kind: "append", path: other.path, source: path, text }); }}
                restore={id => { const backup = file.backups.find(b => b.id === id);
                  if (backup) setPreview({ kind: "restore", path, backupId: id, createdAt: backup.createdAt }); }}/>;
            })}
          </div>
          {preview && target && <section className="instruction-preview" aria-label="写入预览" ref={previewRef} tabIndex={-1}>
            <h3>{{ save: "保存预览", restore: "恢复备份", append: "追加选区预览", discard: "放弃草稿", unlock: "解锁全局指令" }[preview.kind]} · {target.path}</h3>
            {preview.kind === "save" && targetDraft && targetDraft.revision !== target.revision &&
              <p role="alert" className="instruction-issue">编辑期间磁盘版本有变化。请核对最新内容，确认后才会写入草稿。</p>}
            {preview.kind === "append" && target.references.includes(preview.source) &&
              <p className="instruction-issue">目标文件已引用 {preview.source}。追加后，这一段也将直接保存在目标文件中。</p>}
            {preview.kind === "unlock" ? <p>这是 {agents(target)} 的全局指令，会影响这台电脑上的所有项目。解锁后可以在这里编辑，每次保存前都会自动备份当前版本。</p> :
              preview.kind === "restore" ? <p>恢复 {date(preview.createdAt)} 的版本。当前磁盘版本将留存为备份。</p> :
              preview.kind === "discard" ? <p>放弃这份未保存的修改，恢复为上次读取的内容。</p> :
              <Difference before={preview.kind === "save" ? target.text : draftFor(target)}
                after={preview.kind === "save" ? draftFor(target) : appendSelection(draftFor(target), preview.text)}
                left={preview.kind === "save" ? "磁盘版本" : "当前草稿"} right={preview.kind === "save" ? "待保存草稿" : "追加后的草稿"}/>}
            <div className="actions"><Button disabled={busy} onClick={() => setPreview(null)}>取消</Button>
              <Button disabled={busy || (preview.kind !== "discard" && preview.kind !== "unlock" && !target.writable)} variant="primary" onClick={confirm}>
                {{ append: "加入目标草稿", restore: "确认恢复", save: "确认保存", discard: "确认放弃", unlock: "确认解锁" }[preview.kind]}
              </Button></div>
          </section>}
          {displayedFiles[0] && displayedFiles[1] &&
            <details className="instruction-disclosure" onToggle={e => setCompareOpen(e.currentTarget.open)}>
              <summary>比较两份指令的内容</summary>
              {compareOpen && <Difference before={draftFor(displayedFiles[0])} after={draftFor(displayedFiles[1])} left={slots[0]} right={slots[1]}/>}
            </details>}
          {!!globals.length && <details className="instruction-disclosure" open={unlocked.length > 0 || undefined}>
            <summary>{unlocked.length ? "全局指令 · 已解锁" : "全局指令 · 只读"}</summary>
            {globals.map(file => {
              const key = draftKey(project.folder, file.path), dirty = draftFor(file) !== lines(file.text);
              if (unlocked.includes(file.path)) return <div key={file.path} className="instruction-global">
                <FileEditor file={editable(file)} text={draftFor(file)} busy={busy} dirty={dirty}
                  clients={project.clients} choices={[file]} select={() => undefined} showReference={() => undefined}
                  edit={text => edit(file, text)} append={() => undefined}
                  save={() => setPreview({ kind: "save", path: file.path })}
                  discard={() => setPreview({ kind: "discard", path: file.path })}
                  restore={id => { const backup = file.backups.find(b => b.id === id);
                    if (backup) setPreview({ kind: "restore", path: file.path, backupId: id, createdAt: backup.createdAt }); }}/>
                <Button disabled={busy || dirty} title={dirty ? "请先保存或放弃草稿" : undefined}
                  onClick={() => { setUnlocked(previous => previous.filter(p => p !== file.path)); setPreview(null); }}>重新锁定</Button>
              </div>;
              return <section key={key}><h3>{file.path}</h3><small>{agents(file)}</small>
                {file.issue && <p>{file.issue}</p>}
                {file.revision !== null ? <pre>{file.text}</pre> : !file.issue && <p>未找到全局指令</p>}
                {file.unlockable ? <Button disabled={busy} onClick={() => setPreview({ kind: "unlock", path: file.path })}>
                  {file.revision === null ? "解锁并创建" : "解锁编辑"}</Button>
                  : file.revision === null && !file.issue && <small>对应的配置文件夹不存在，需先运行一次该 Agent。</small>}
              </section>;
            })}
          </details>}
          {project.clients.some(c => c.note) && <details className="instruction-disclosure"><summary>Agent 读取约定</summary>
            {project.clients.filter(c => c.note).map(c => <p key={c.id}><strong>{c.label}</strong> · {c.note}</p>)}
          </details>}
        </>}
      </div>
    </div>
  </div>;
}
