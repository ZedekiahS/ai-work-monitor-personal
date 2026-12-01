import { useEffect, useRef, useState } from "react";
import type { inspectHandoff } from "../../server/review-handoff";
import type { formatReviewPackage } from "../../server/review-package";
import { download, mutate, useResource } from "./api";
import { Button, CopyButton, ErrorBox, Panel } from "./components";
import { desktopBridge, type ClaudeHandoff, type ClaudeHandoffResult } from "./desktop";

type Inspection = Awaited<ReturnType<typeof inspectHandoff>>;
type Preview = ReturnType<typeof formatReviewPackage>;
const maxFiles = 64;
const fileStatus: Record<string, string> = { A: "新增", M: "修改", D: "删除", T: "类型变化", U: "冲突" };
const message = (e: unknown) => e instanceof Error ? e.message : "操作失败，请重试。";

function OpenInClaude({ folder, preview, onPrepared }: {
  folder: string; preview: Preview; onPrepared: (handoff: ClaudeHandoff) => void;
}) {
  const [opening, setOpening] = useState(false), [opened, setOpened] = useState(false);
  const [error, setError] = useState("");
  const handoff = useRef<ClaudeHandoff | null>(null);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const { claudeHandoffPrepare: prepare, claudeHandoffOpen: launch } = desktopBridge() ?? {};
  if (!prepare || !launch) return null;

  const open = async () => {
    if (opening) return;
    setOpening(true);
    setError("");
    try {
      if (!handoff.current) {
        const saved = await prepare({ folder, filename: preview.filename, markdown: preview.markdown });
        if (!active.current) return;
        handoff.current = saved;
        onPrepared(saved);
      }
      await launch(handoff.current.id);
      if (active.current) setOpened(true);
    } catch (e) {
      if (active.current) setError(message(e));
    } finally {
      if (active.current) setOpening(false);
    }
  };

  return <div className="handoff-launch">
    <div className="handoff-actions">
      <Button variant="primary" icon="arrow" disabled={opening} onClick={open}>
        {opening ? "正在打开…" : opened ? "重新在 Claude 中打开" : "在 Claude 中打开"}
      </Button>
      <small className="muted" role="status">{opened ? "请在 Claude 中确认项目并手动发送，完成后回来查看审查结果。"
        : <>交接包将保存到项目的 <code>.aiwm-handoffs</code> 目录，由你在 Claude 中确认发送。</>}</small>
    </div>
    {error && <ErrorBox message={error}/>}
  </div>;
}

function ReviewResult({ handoff }: { handoff: ClaudeHandoff }) {
  const [result, setResult] = useState<ClaudeHandoffResult | null>(null);
  const [reading, setReading] = useState(false), [error, setError] = useState("");
  async function read() {
    const getResult = desktopBridge()?.claudeHandoffResult;
    if (!getResult || reading) return;
    setReading(true);
    setError("");
    try {
      setResult(await getResult(handoff.id));
    } catch (e) {
      setResult(null);
      setError(message(e));
    } finally {
      setReading(false);
    }
  }
  return <Panel title="最近一次 Claude 交接" className="handoff-panel" action={
    <Button icon="refresh" onClick={read} disabled={reading}>{reading ? "正在读取…" : "查看审查结果"}</Button>
  }>
    <div className="handoff-result-source"><strong>{handoff.filename}</strong><small className="muted">{handoff.folder}</small></div>
    {error && <ErrorBox message={error}/>}
    {result?.status === "pending" && <p className="muted" role="status">尚未读到 claude-review.md。请在 Claude 中确认已发送，等它保存审查结果后再查看。</p>}
    {result?.status === "ready" && (result.markdown.trim()
      ? <pre className="handoff-result" aria-label="Claude 审查结果" tabIndex={0}>{result.markdown}</pre>
      : <p className="muted" role="status">claude-review.md 目前为空，等 Claude 写入后再查看。</p>)}
  </Panel>;
}

function ReviewDraft({ initial, onPrepared }: { initial: Inspection; onPrepared: (handoff: ClaudeHandoff) => void }) {
  const [inspection, setInspection] = useState(initial);
  const [revision, setRevision] = useState(initial.revision);
  const [paths, setPaths] = useState<string[]>([]);
  const [notes, setNotes] = useState({ title: "", focus: "", tests: "" });
  const [reading, setReading] = useState(false), [readError, setReadError] = useState("");
  const [generating, setGenerating] = useState(false), [previewError, setPreviewError] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const readVersion = useRef(0), previewVersion = useRef(0);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const available = inspection.files.filter(file => !file.excluded).map(file => file.path);
  const ready = !reading && !readError && inspection.revision === revision;

  useEffect(() => () => { readVersion.current++; previewVersion.current++; }, []);
  useEffect(() => { if (preview) previewHeading.current?.focus(); }, [preview]);

  function invalidatePreview() {
    previewVersion.current++;
    setPreview(null);
    setGenerating(false);
    setPreviewError("");
  }
  async function readRevision(value: string) {
    const version = ++readVersion.current;
    invalidatePreview();
    setRevision(value);
    setPaths([]);
    setReading(true);
    setReadError("");
    try {
      const data = await mutate<Inspection>("/api/handoff/inspect", { folder: initial.folder, revision: value });
      if (readVersion.current === version) setInspection(data);
    } catch (e) {
      if (readVersion.current === version) setReadError(message(e));
    } finally {
      if (readVersion.current === version) setReading(false);
    }
  }
  function selectFiles(files: string[]) {
    invalidatePreview();
    setPaths(files);
  }
  function edit(field: keyof typeof notes, value: string) {
    invalidatePreview();
    setNotes(previous => ({ ...previous, [field]: value }));
  }
  async function generate() {
    if (!ready || !paths.length || generating) return;
    const version = ++previewVersion.current;
    setGenerating(true);
    setPreview(null);
    setPreviewError("");
    try {
      const result = await mutate<Preview>("/api/handoff/preview", {
        folder: initial.folder, revision, paths, ...notes,
      });
      if (previewVersion.current === version) setPreview(result);
    } catch (e) {
      if (previewVersion.current === version) setPreviewError(message(e));
    } finally {
      if (previewVersion.current === version) setGenerating(false);
    }
  }
  return <>
    <div className="handoff-columns">
      <Panel title="选择改动" className="handoff-panel">
        <div className="handoff-revision">
          <label className="handoff-field">Git 来源
            <select value={revision} onChange={e => readRevision(e.target.value)}>
              <option value="staged">已暂存的改动</option>
              {revision !== "staged" && !inspection.commits.some(commit => commit.sha === revision) &&
                <option value={revision}>{revision.slice(0, 8)} · 当前所选提交</option>}
              {inspection.commits.map(commit => <option key={commit.sha} value={commit.sha}>
                {commit.sha.slice(0, 8)} · {commit.subject}
              </option>)}
            </select>
          </label>
          <Button type="button" icon="refresh" onClick={() => readRevision(revision)} disabled={reading}>刷新</Button>
        </div>
        {reading && <p className="muted" role="status">正在读取文件清单…</p>}
        {readError && <ErrorBox message={readError} onRetry={() => readRevision(revision)}/>}
        {ready && (inspection.files.length ? <>
          <div className="handoff-file-heading">
            <span>已选 {paths.length} / {available.length} 个可用文件</span>
            {available.length > 0 && available.length <= maxFiles && paths.length !== available.length &&
              <button className="text-button" onClick={() => selectFiles(available)}>全选</button>}
            {paths.length > 0 && <button className="text-button" onClick={() => selectFiles([])}>清除选择</button>}
          </div>
          {available.length > maxFiles && <p className="muted">每包最多选择 {maxFiles} 个文件。</p>}
          <ul className="handoff-file-list" aria-label="改动文件">{inspection.files.map(file => <li key={file.path}>
            <label>
              <input type="checkbox" aria-label={file.path}
                disabled={Boolean(file.excluded) || (!paths.includes(file.path) && paths.length >= maxFiles)}
                checked={paths.includes(file.path)} onChange={e => selectFiles(e.target.checked
                  ? [...paths, file.path] : paths.filter(path => path !== file.path))}/>
              <span className="handoff-file-name"><code>{file.path}</code>
                {file.excluded && <small>{file.excluded}</small>}
              </span>
              <span className="handoff-file-status">{fileStatus[file.status] ?? file.status}</span>
            </label>
          </li>)}</ul>
        </> : <p className="muted">{revision === "staged" ? "暂存区为空。可以选择一次提交，或先在 Git 中暂存要审查的文件。"
          : "这次提交没有文件改动，可选择其他 Git 来源。"}</p>)}
      </Panel>
      <Panel title="审查任务" className="handoff-panel">
        <label className="handoff-field">任务标题
          <input value={notes.title} placeholder="代码改动审查" maxLength={200} onChange={e => edit("title", e.target.value)}/>
        </label>
        <label className="handoff-field">审查重点
          <textarea value={notes.focus} rows={3} maxLength={8000} placeholder="希望接手的 AI 重点检查什么？"
            onChange={e => edit("focus", e.target.value)}/>
        </label>
        <label className="handoff-field">已运行的测试（选填）
          <textarea value={notes.tests} rows={2} maxLength={16000} placeholder="填写实际执行的命令和结果"
            onChange={e => edit("tests", e.target.value)}/>
        </label>
        {previewError && <ErrorBox message={previewError}/>}
        <Button variant="primary" disabled={!ready || !paths.length || generating} onClick={generate}>
          {generating ? "正在生成…" : "预览交接包"}
        </Button>
      </Panel>
    </div>
    {preview && <section className="panel handoff-panel" aria-labelledby="handoff-preview-heading">
      <div className="handoff-preview-heading">
        <div><h2 id="handoff-preview-heading" ref={previewHeading} tabIndex={-1}>交接包预览</h2>
          <small className="muted" title="按 UTF-8 字节数粗估，具体数值因模型而异。">约 {preview.estimatedTokens.toLocaleString("zh-CN")} Token</small>
        </div>
        <div className="handoff-actions">
          <CopyButton value={preview.markdown} label="复制 Markdown"/>
          <Button icon="download" onClick={() => download(preview.filename, preview.markdown, "text/markdown;charset=utf-8")}>
            保存 .md
          </Button>
        </div>
      </div>
      <textarea className="handoff-markdown" aria-label="交接包 Markdown 全文" readOnly spellCheck={false} value={preview.markdown}/>
      <OpenInClaude key={previewVersion.current} folder={initial.folder} preview={preview} onPrepared={onPrepared}/>
    </section>}
  </>;
}

export function ReviewHandoffPage() {
  const projects = useResource<{ folders: string[] }>("/api/instructions/projects");
  const [handoff, setHandoff] = useState<ClaudeHandoff | null>(null), [recentError, setRecentError] = useState("");
  const recentVersion = useRef(0);
  async function loadRecent() {
    const latest = desktopBridge()?.claudeHandoffLatest;
    if (!latest) return;
    const version = ++recentVersion.current;
    setRecentError("");
    try {
      const saved = await latest();
      if (version === recentVersion.current) setHandoff(saved);
    } catch (e) {
      if (version === recentVersion.current) setRecentError(message(e));
    }
  }
  useEffect(() => {
    void loadRecent();
    return () => { recentVersion.current++; };
  }, []);
  function remember(saved: ClaudeHandoff) {
    recentVersion.current++;
    setRecentError("");
    setHandoff(saved);
  }
  const [folder, setFolder] = useState(""), [inspection, setInspection] = useState<Inspection | null>(null);
  const [reading, setReading] = useState(false), [error, setError] = useState("");
  const request = useRef(0);
  const picker = desktopBridge()?.pickDirectory;
  useEffect(() => () => { request.current++; }, []);

  function editFolder(value: string) {
    request.current++;
    setFolder(value);
    setInspection(null);
    setReading(false);
    setError("");
  }
  async function open(value: string) {
    editFolder(value);
    if (!value.trim()) return;
    const version = request.current;
    setReading(true);
    try {
      const result = await mutate<Inspection>("/api/handoff/inspect", { folder: value.trim() });
      if (version === request.current) { setFolder(result.folder); setInspection(result); }
    } catch (e) {
      if (version === request.current) setError(message(e));
    } finally {
      if (version === request.current) setReading(false);
    }
  }
  async function browse() {
    const version = request.current;
    try {
      const path = await picker?.();
      if (version === request.current && path && path !== inspection?.folder) await open(path);
    } catch (e) {
      if (version === request.current) setError(message(e));
    }
  }
  return <div className="handoff-page">
    <header className="page-heading"><div>
      <h1>多 AI 协作台</h1>
      <p>把选定的 Git 改动、审查重点和测试结果整理成 Markdown，交给另一个 AI 复核。</p>
    </div></header>
    <Panel title="项目交接包" className="handoff-panel">
      <form className="handoff-folder" onSubmit={e => { e.preventDefault(); if (!reading && !inspection) void open(folder); }}>
        <label className="handoff-field">项目文件夹
          <input list="handoff-projects" value={folder} placeholder="输入或选择本地 Git 仓库的完整路径"
            onChange={e => editFolder(e.target.value)}/>
        </label>
        <datalist id="handoff-projects">{projects.data?.folders.map(path => <option key={path} value={path}/>)}</datalist>
        {picker && <Button type="button" onClick={browse}>选择文件夹</Button>}
        <Button type="submit" disabled={!folder.trim() || reading || Boolean(inspection)}>{reading ? "正在读取…" : "打开项目"}</Button>
      </form>
      {error && <ErrorBox message={error}/>}
    </Panel>
    {inspection && <ReviewDraft key={inspection.folder} initial={inspection} onPrepared={remember}/>}
    {recentError && <ErrorBox message={recentError} onRetry={loadRecent}/>}
    {handoff && <ReviewResult key={handoff.id} handoff={handoff}/>}
  </div>;
}
