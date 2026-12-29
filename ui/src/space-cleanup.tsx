import { useEffect, useMemo, useRef, useState } from "react";
import {
  spaceKinds, spaceProjectLimit, spaceReasons, type SpaceDirectory, type SpaceItem, type SpaceAnomaly,
  spaceMoveLimit, type SpaceBatch, type SpaceHistoryEntry, type SpaceProject, type SpaceResult, type SpaceScan,
  type SpaceQuarantineRequest, type SpaceRestoreRequest, type SpaceImageRequest, type SpaceImageScan,
  type SpacePurgePreview, type SpacePurgeRequest,
} from "../../core/space-cleanup";
import { api, mutate, number, useResource } from "./api";
import { Button, ConfirmDialog, Empty, ErrorBox, Icon } from "./components";

export function fileSize(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const i = Math.min(4, Math.max(0, Math.floor(Math.log2(bytes || 1) / 10)));
  return (bytes / 1024 ** i).toLocaleString("zh-CN", { maximumFractionDigits: i ? 2 : 0 }) + " " + units[i];
}
const time = (t: number) => new Date(t).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const total = (items: { bytes: number }[]) => items.reduce((sum, i) => sum + i.bytes, 0);
const writer = (id: SpaceItem["writer"]) => id === "claude-code" ? "Claude Code" : "Codex";
const activity = (p: SpaceProject) => p.activity.map(a => writer(a.provider)).join("、");
const absolute = (p: Pick<SpaceProject, "folder">, file: string) => p.folder + (p.folder.includes("\\") ? "\\" + file.replaceAll("/", "\\") : "/" + file);
type Options = { folders: string[]; checkWrites: boolean };

function Search({ label, value, change }: { label: string; value: string; change: (v: string) => void }) {
  return <label className="sp-search"><Icon name="search" size={16} />
    <input type="search" aria-label={label} placeholder={label} value={value} onChange={e => change(e.target.value)} />
  </label>;
}

function CleanupMark() {
  return <svg className="sp-clean-mark" viewBox="0 0 120 102" fill="none" aria-hidden="true">
    <path fill="#233b48" d="m9 80 40-12 58 12-39 16z" />
    <path fill="#428d91" d="M16 30q-1-8 6-8l19-2 9 7 35-3q6 0 6 7l3 44-69 7z" />
    <path fill="#87a8eb" d="m28 34 48-15 9 36-46 13z" />
    <path fill="#c4ebe6" d="m36 31 51-3 2 37-51 4z" />
    <path fill="#319b87" d="M25 83q-5 0-4-6l3-32 73-4-5 33q-1 4-5 4z" />
    <path fill="#75e4c1" d="M22 81q3 1 4-4l3-32q0-4 5-4l56-5q6 0 5 6l-4 31q0 4-5 4z" />
    <path stroke="#d4ffee" strokeWidth="2.5" strokeLinecap="round" d="m37 49 17-1.5" />
    <path d="m80 65 22-29q4-5 9 0 2 3-2 7L85 69" fill="#91b8ff" stroke="#132637" strokeWidth="3" />
    <path d="M73 58q4-5 8-1l14 12q4 3 1 7l-6 7-23-18z" fill="#5282c8" stroke="#132637" strokeWidth="3" />
    <path d="M68 63q-9 9-23 11 13 17 39 16l9-9z" fill="#ffda94" stroke="#132637" strokeWidth="3" strokeLinejoin="round" />
    <path d="m71 75-12 8m21-3-9 8" stroke="#c68c52" strokeWidth="2.5" strokeLinecap="round" />
    <path fill="#b8ffeb" d="M82 2q1 11 11 12-10 2-11 12-2-10-12-12Q80 13 82 2ZM10 47q1 7 7 8-6 1-7 8-2-7-8-8 6-1 8-8Z" />
    <circle cx="104" cy="20" r="3" fill="#82b3ff" />
  </svg>;
}

function Picker({ directory, initial, start, back, pending }: {
  directory: SpaceDirectory; initial: Options; start: (v: Options) => void; back?: () => void; pending: boolean;
}) {
  const [folders, choose] = useState(() => initial.folders.filter(f => directory.projects.some(p => p.folder === f)));
  const [checkWrites, setWrites] = useState(initial.checkWrites);
  const [query, search] = useState("");
  const needle = query.trim().toLowerCase();
  const filtered = directory.projects.filter(p => (p.name + " " + p.folder).toLowerCase().includes(needle));
  const toAdd = filtered.filter(p => !folders.includes(p.folder)).map(p => p.folder);
  const tooMany = folders.length + toAdd.length > spaceProjectLimit;
  return <section className="sp-picker sp-box">
    <header className="sp-banner">
      <CleanupMark />
      <div><h2>选择扫描项目</h2><small>扫描只统计占用，不改动文件。</small></div>
      <div className="actions">
        {back && <Button onClick={back} disabled={pending}>返回结果</Button>}
        <Button icon="search" variant="primary" disabled={!folders.length || pending} onClick={() => start({ folders, checkWrites })}>开始扫描</Button>
      </div>
    </header>
    <div className="sp-pick-tools">
      <Search label="搜索项目或路径" value={query} change={search} />
      <button type="button" disabled={pending || !toAdd.length || tooMany}
        onClick={() => choose([...folders, ...toAdd])}>{needle ? "全选匹配项目" : "全选项目"}</button>
      <button type="button" disabled={pending || !folders.length} onClick={() => choose([])}>清空选择</button>
      <small aria-live="polite">已选 {folders.length} / {directory.projects.length} 个项目</small>
    </div>
    {tooMany && <p className="amber">一次最多扫描 {spaceProjectLimit} 个项目，请先缩小范围。</p>}
    {directory.warning && <p className="amber">{directory.warning}</p>}
    <div className="sp-folders">
      {filtered.map(p => <label key={p.folder}>
        <input type="checkbox" checked={folders.includes(p.folder)} aria-label={p.name}
          disabled={pending || (folders.length >= spaceProjectLimit && !folders.includes(p.folder))}
          onChange={e => choose(e.target.checked ? [...folders, p.folder] : folders.filter(f => f !== p.folder))} />
        <Icon name="folder" />
        <span><strong>{p.name}</strong><small title={p.folder}>{p.folder}</small></span>
        <small>{activity(p)}</small>
      </label>)}
      {!filtered.length && <Empty icon="folder" title={directory.projects.length ? "没有匹配的项目" : "还没有可扫描的项目"}
        description={directory.projects.length ? "试试文件夹名。" : "在「项目指令」中打开项目，或先添加本机会话来源。"} />}
    </div>
    <div className="sp-opt"><label><input type="checkbox" checked={checkWrites} disabled={pending}
      onChange={e => setWrites(e.target.checked)} />核对 AI 写入记录</label>
      <small>在本机抽查近期会话，仅标注明确写入的文件。</small>
    </div>
  </section>;
}

const sections = { suggested: "建议清理", batch: "按批次确认", anomaly: "异常空间占用", protected: "默认保护" };
type Scope = keyof typeof sections;
const scopes = Object.keys(sections) as Scope[];
type Entry = {
  result: SpaceResult; id: string; scope: Scope; path: string; title: string; origin: string;
  bytes: number; count: number; modified?: number; files: SpaceItem[];
  children?: SpaceAnomaly["children"];
};
const selectable = (e: Entry) => e.scope === "batch" || e.scope === "suggested";
const basename = (file: string) => file.split("/").at(-1) || file;

// Apply filters before grouping. A batch checkbox must only select visible matches.
function groupEntries(projects: SpaceResult[], { query = "", kind = "", minBytes = 0, before, selected }: {
  query?: string; kind?: string; minBytes?: number; before?: number; selected?: Set<SpaceItem>;
} = {}) {
  const rows: Entry[] = [];
  const needle = query.trim().toLowerCase();
  const match = (v: string) => v.toLowerCase().includes(needle);
  for (const result of projects) {
    const projectMatch = !needle || match(result.name) || match(result.folder);
    const batches = new Map<string, Entry>();
    for (const file of result.items) {
      if (selected && !selected.has(file)) continue;
      if (kind && kind !== file.kind) continue;
      if (file.bytes < minBytes || (before !== undefined && file.modified > before)) continue;
      if (!projectMatch && !match(file.path) && !match(file.origin) && !(file.keep && match(file.keep))
        && !(file.writer && match(writer(file.writer)))) continue;
      const scope = file.reason === "cache" || file.reason === "duplicate" ? "suggested" : "batch";
      const path = file.batch || file.path.slice(0, file.path.lastIndexOf("/") + 1).replace(/\/$/, "") || file.path;
      const key = scope + "/" + path;
      let batch = batches.get(key);
      if (!batch) {
        batch = { id: JSON.stringify([result.folder, scope, path]), scope, result, path,
          title: basename(path), origin: "", count: 0, bytes: 0, files: [] };
        batches.set(key, batch);
      }
      batch.count++;
      batch.files.push(file);
      batch.bytes += file.bytes;
      batch.modified = Math.max(batch.modified ?? 0, file.modified);
    }
    for (const batch of batches.values()) {
      if (batch.count === 1) batch.title = basename(batch.files[0].path);
      const labels = new Set(batch.files.map(f => f.reason === "duplicate" ? "已核实副本" : spaceKinds[f.kind]));
      batch.origin = [...labels].join("、");
      rows.push(batch);
    }
    if (selected) continue;
    for (const a of result.anomalies ?? []) {
      if (!projectMatch && !match(a.path) && !match(a.origin) &&
        !a.children?.some(child => match(child.path)) && !a.examples.some(f => match(f.path))) continue;
      rows.push({ result, id: JSON.stringify([result.folder, "anomaly", a.path]), scope: "anomaly",
        title: basename(a.path), path: a.path, origin: a.origin, count: a.count,
        bytes: a.bytes, modified: a.modified, files: a.examples, children: a.children });
    }
    for (const group of result.protected) {
      if (kind && kind !== group.kind) continue;
      const files = [...(group.written ?? []), ...group.examples.filter(f => !f.writer || !group.written?.length)];
      if (!projectMatch && !match(spaceKinds[group.kind]) && !files.some(f => match(f.path) || match(f.origin) ||
        (f.writer && match(writer(f.writer))))) continue;
      rows.push({ result, id: JSON.stringify([result.folder, "protected", group.reason, group.kind]),
        scope: "protected", path: "", title: spaceKinds[group.kind], count: group.count,
        origin: spaceReasons[group.reason], modified: group.modified, bytes: group.bytes, files });
    }
  }
  return rows.sort((a, b) => b.bytes - a.bytes);
}

function initialScope(entries: Entry[]): Scope {
  return (["suggested", "anomaly", "batch", "protected"] as const)
    .find(scope => entries.some(e => e.scope === scope)) ?? "suggested";
}
function WarningList({ results }: { results: SpaceResult[] }) {
  const notes = results.flatMap(r => {
    const s = r.skipped;
    const skipped = [s.projects && s.projects + " 个独立项目", s.links && s.links + " 个链接",
      s.private && s.private + " 个保留目录", s.duplicates && s.duplicates + " 个重复硬链接",
      s.errors && s.errors + " 个无法读取的路径"].filter(Boolean).join("、");
    const messages = [r.error, skipped && "已跳过 " + skipped, ...r.warnings].filter(Boolean);
    return messages.length ? [<li key={r.folder}>{r.name}　{messages.join(" · ")}</li>] : [];
  });
  const failed = results.filter(r => r.error).length;
  const partial = results.some(r => r.skipped.errors || r.warnings.some(w => /扫描数量|扫描结果/.test(w)));
  return <details className="sp-notes">
    <summary>{!!failed && <span className="amber">{failed} 个项目未能扫描 · </span>}
      {partial && <span className="amber">部分路径未统计 · </span>}扫描范围{notes.length ? "与跳过项" : ""}</summary>
    <p>按文件逻辑大小统计。仅可勾选 Git 已忽略的产物。跳过其他代码库、链接及私密目录。所选大小与实际可释放空间可能不同。</p>
    <ul>{notes}</ul>
  </details>;
}

function Detail({ entry, selected, toggle }: { entry: Entry; selected: Set<SpaceItem>; toggle: (files: SpaceItem[]) => void }) {
  const { result, files, scope, origin } = entry;
  const [limit, show] = useState(20);
  const canSelect = selectable(entry);
  return <div className="sp-detail">
    <p>{canSelect ? [...new Set(files.map(f => spaceReasons[f.reason]))].join(" ") + " 已核对 Git 忽略规则。"
      : scope === "anomaly" ? origin + " · 仅统计占用，文件保持原位。" : origin}</p>
    <p>项目活动　{activity(result) || "未找到本机活动"}{result.checkedWrites ? "　仅标注近期已核实的写入，不推断创建者。" : "　未开启写入核对。"}</p>
    {scope === "anomaly" && <p>{absolute(result, entry.path)}</p>}
    {!!entry.children?.length && <section className="sp-children" aria-label="较大的子目录">
      <strong>较大的子目录</strong>
      {entry.children.map(child => <div key={child.path} title={absolute(result, child.path)}>
        <span>{basename(child.path)}</span><small>{number(child.count)} 个文件</small>
        <strong>{fileSize(child.bytes)}</strong>
      </div>)}
    </section>}
    {!canSelect && !!files.length && <strong>{files.some(f => f.writer) ? "含写入记录的文件与较大文件示例" : "较大的文件示例"}</strong>}
    {files.slice(0, limit).map(file => <div key={file.path}>
      {canSelect && files.length > 1 && <input type="checkbox" aria-label={"选择 " + absolute(result, file.path)}
        checked={selected.has(file)} onChange={() => toggle([file])} />}
      <span>{absolute(result, file.path)}
        {file.keep && <small className="sp-keep">保留　{absolute(result, file.keep)}</small>}
      </span>
      <small>{file.writer ? writer(file.writer) + " 有写入记录 · " : ""}{file.origin} · {time(file.modified)} · {fileSize(file.bytes)}</small>
    </div>)}
    {limit < files.length && <Button className="sp-more" onClick={() => show(limit + 20)}>再看 {Math.min(20, files.length - limit)} 个文件</Button>}
  </div>;
}

function Results({ scan, pending, quarantine }: {
  scan: SpaceScan; pending: boolean; quarantine: (body: SpaceQuarantineRequest) => void;
}) {
  const [confirm, ask] = useState<Set<SpaceItem>>();
  const [query, search] = useState(""), [folder, focus] = useState(""), [kind, filter] = useState("");
  const [minBytes, setMinBytes] = useState(""), [days, setDays] = useState("");
  const [sort, setSort] = useState<"size" | "oldest" | "newest">("size");
  const [selected, choose] = useState(new Set<SpaceItem>());
  const [shown, show] = useState(40);
  const [expanded, expand] = useState<string>();
  const projects = useMemo(() => [...scan.results].sort((a, b) => b.bytes - a.bytes), [scan]);
  const current = useMemo(() => folder ? projects.filter(p => p.folder === folder) : projects, [folder, projects]);
  const entries = useMemo(() => groupEntries(current), [current]);
  const [view, change] = useState<Scope | "selected">(() => initialScope(entries));
  const filtered = !!(query.trim() || kind || minBytes || days);
  const visible = useMemo(() => filtered ? groupEntries(current, {
    query, kind, minBytes: Number(minBytes), before: days ? scan.started - Number(days) * 86400000 : undefined,
  }) : entries, [current, filtered, query, kind, minBytes, days, scan.started, entries]);
  const picked = useMemo(() => selected.size ? groupEntries(projects, { selected }) : [], [projects, selected]);
  const list = useMemo(() => {
    const rows = view === "selected" ? [...picked] : visible.filter(e => e.scope === view);
    if (sort === "size") return rows;
    return rows.sort((a, b) => ((a.modified ?? 0) - (b.modified ?? 0)) * (sort === "oldest" ? 1 : -1));
  }, [view, visible, picked, sort]);
  const canSelect = view === "suggested" || view === "batch";
  const matches = useMemo(() => canSelect ? list.flatMap(row => row.files) : [], [list, canSelect]);
  const selectedHere = matches.reduce((n, f) => n + Number(selected.has(f)), 0);
  const all = matches.length > 0 && selectedHere === matches.length;
  const hidden = selected.size - selectedHere;
  const summary = useMemo(() => scopes.map(scope => {
    const rows = entries.filter(e => e.scope === scope);
    return { scope, count: rows.length, bytes: total(rows) };
  }), [entries]);
  const matched = useMemo(() => entries.reduce((n, e) => n + e.files.filter(f => f.writer).length, 0), [entries]);
  const checked = current.some(p => p.checkedWrites);
  const quick = !selected.size && view === "suggested" && scan.state === "done";
  const overLimit = (quick ? matches.length : selected.size) > spaceMoveLimit;
  function reset(next: typeof view) { change(next); expand(undefined); show(40); }
  function switchScope(next: typeof view) { filter(""); search(""); setMinBytes(""); setDays(""); reset(next); }
  function selectProject(next: string) {
    focus(next);
    if (filtered) { reset(view); return; }
    const target = groupEntries(next ? projects.filter(p => p.folder === next) : projects);
    switchScope(view !== "selected" && target.some(e => e.scope === view) ? view : initialScope(target));
  }
  function toggle(files: SpaceItem[]) {
    const next = new Set(selected);
    const remove = files.every(f => next.has(f));
    for (const file of files) remove ? next.delete(file) : next.add(file);
    choose(next);
  }
  function moveSelected() {
    if (!confirm || !confirm.size || confirm.size > spaceMoveLimit || pending || scan.state !== "done") return;
    // Keep the snapshot shown in the dialog, using the scanner's original ordering.
    const selection = scan.results.flatMap((result, project) => {
      const files: number[] = [];
      result.items.forEach((file, i) => { if (confirm.has(file)) files.push(i); });
      return files.length ? [{ project, files }] : [];
    });
    quarantine({ scanId: scan.id, selection, confirm: true });
  }
  const name = folder ? current[0]?.name : "全部项目";
  const review = view === "selected";
  const count = list.reduce((n, e) => n + e.count, 0);
  const amount = fileSize(total(list));
  const reviewing = <button type="button" aria-pressed={review} disabled={!selected.size && !review}
    onClick={() => { focus(""); switchScope(review ? initialScope(groupEntries(projects)) : "selected"); }}>
    {review ? "返回预览 · " : ""}已选 {number(selected.size)} 项　<strong>{fileSize(total(picked))}</strong></button>;
  return <>
    {scan.state === "cancelled" && <p role="status" className="amber">扫描已停止，仅展示已完成的项目。重新扫描完成后才能隔离文件。</p>}
    {scan.error && <ErrorBox message={scan.error} />}
    <section className={"sp-box sp-banner sp-" + view}>
      <CleanupMark />
      <div className="sp-finding" aria-live="polite">
        <div>{review ? "已选文件" : sections[view]}<small>{name}{filtered && " · 筛选后"} · {number(count)} 个文件</small></div>
        <strong>{amount}</strong>
      </div>
      <div className="sp-next">
        {quick && <Button variant="primary" icon="shield" className="sp-quick"
          disabled={pending || !matches.length || overLimit} onClick={() => ask(new Set(matches))}>一键清理</Button>}
        {quick && <small>先隔离，可恢复，暂不释放空间</small>}
        {!quick && <small>{review ? "可展开批次调整选择" : view === "batch" ? "按需勾选，逐批核对"
          : !canSelect ? "仅供查看，不参与清理" : selected.size ? "仅处理手动勾选的文件" : "扫描完成后可清理"}</small>}
      </div>
    </section>
    <div className="sp-scope">
      <WarningList results={current} />
      <small>{time(scan.finished ?? scan.started)} · {number(current.reduce((n,p) => n + p.files, 0))} 个文件
        {checked && (matched ? " · 已核实 " + number(matched) + " 个文件的 AI 写入记录" : " · 抽查未匹配到 AI 写入记录")}</small>
    </div>
    <div className="sp-workspace">
      <aside className="sp-box sp-ranking">
        <header><h2>项目占用</h2><small>{projects.length} 个项目</small></header>
        <button type="button" className="sp-all" aria-pressed={!folder} disabled={!folder} onClick={() => selectProject("")}>
          全部项目<strong>{fileSize(total(projects))}</strong>
        </button>
        <div>{projects.map(p => <button key={p.folder} type="button" title={p.folder} aria-pressed={folder === p.folder}
          onClick={() => selectProject(folder === p.folder ? "" : p.folder)}>
          <span>{p.name}</span><strong>{p.error ? "未能扫描" : fileSize(p.bytes)}</strong>
          <span className="sp-track"><i style={{width: (100 * p.bytes / (projects[0]?.bytes || 1)) + "%"}} /></span>
        </button>)}</div>
      </aside>
      <section className="sp-box sp-preview" aria-label="清理预览">
        <div className="sp-tabs" role="group" aria-label="查看范围">{summary.map(({scope, bytes, count}) =>
          <button type="button" key={scope} className={"sp-" + scope} data-scope={scope} aria-pressed={view === scope}
            onClick={() => { if (scope !== view) switchScope(scope); }}>
            <span>{sections[scope]} <small>{number(count)} {scope === "protected" ? "组" : scope === "anomaly" ? "项" : "批"}</small></span><strong>{fileSize(bytes)}</strong>
          </button>)}
        </div>
        <div className="sp-filter">
          {review ? <h2>已选文件</h2> : <>
            <Search label="搜索文件或项目" value={query} change={s => { search(s); reset(view); }} />
            {view !== "anomaly" && <select value={kind} aria-label="文件类型" onChange={e => { filter(e.target.value); reset(view); }}>
              <option value="">全部类型</option>
              {Object.entries(spaceKinds).filter(([k]) => view === "protected" ||
                (view === "suggested" ? ["cache", "package"] : ["cache", "package", "report", "log", "capture"]).includes(k))
                .map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>}
            {canSelect && <>
              <select value={minBytes} aria-label="文件大小" onChange={e => { setMinBytes(e.target.value); reset(view); }}>
                <option value="">文件大小</option>
                {[1, 10, 100, 500].map(n => <option key={n} value={n * 1024 ** 2}>≥ {n} MiB</option>)}
              </select>
              <select value={days} aria-label="最后修改" onChange={e => { setDays(e.target.value); reset(view); }}>
                <option value="">最后修改</option>
                {[7, 30, 90].map(n => <option key={n} value={n}>{n} 天前</option>)}
              </select>
            </>}
            {filtered && <button type="button" onClick={() => switchScope(view)}>重置筛选</button>}
          </>}
          <select aria-label="排列顺序" value={sort} onChange={e => { setSort(e.target.value as typeof sort); reset(view); }}>
            <option value="size">从大到小</option><option value="oldest">最早修改</option><option value="newest">最近修改</option>
          </select>
        </div>
        <div className="sp-bulk">
          {canSelect && <button type="button" disabled={!matches.length || pending}
            onClick={() => toggle(matches)}>{all ? "取消全选" : "全选筛选结果"}</button>}
          <small>{number(list.length)} {canSelect || review ? "批" : "项"} · {amount}</small>
          {!selected.size && <div className="sp-subtotal">{reviewing}</div>}
        </div>
        {quick && overLimit && <p className="sp-limit amber" role="alert">超过单批 {number(spaceMoveLimit)} 个文件，请先筛选或手动勾选。</p>}
        {!!list.length && <div className="sp-line sp-head"><span></span><span>{view === "protected" ? "保护类别 / 项目" : view === "anomaly" ? "目录 / 项目" : "批次 / 项目"}</span>
          <span>识别依据</span><span>最后修改</span><span>大小</span><span></span></div>}
        {list.slice(0, shown).map(entry => {
          const { id, scope, result, files, count } = entry;
          const open = expanded === id, single = selectable(entry) && count === 1 ? files[0] : undefined;
          const path = single?.path ?? entry.path;
          const selectedCount = selectable(entry) ? files.filter(f => selected.has(f)).length : 0;
          const partial = selectedCount > 0 && selectedCount < count;
          return <div className={"sp-row sp-" + scope} key={id}>
            <div className="sp-line">
              {selectable(entry) ? <input type="checkbox" aria-label={(single ? "选择 " : "选择批次 ") + absolute(result, path)}
                checked={selectedCount === count} ref={node => { if (node) node.indeterminate = partial; }}
                onChange={() => toggle(files)} /> : <Icon name={scope === "anomaly" ? "space" : "shield"} size={17} />}
              <button type="button" className="sp-filename" aria-expanded={open} title={path ? absolute(result, path) : result.folder}
                onClick={() => expand(open ? undefined : id)}>
                <strong>{entry.title}</strong>
                <small>{result.name}{path && " / " + path}</small>
              </button>
              <div className="sp-origin"><span title={entry.origin}>{entry.origin}</span>
                <small>{single?.writer ? writer(single.writer) + " 有写入记录" : single ? single.origin
                  : (partial ? "已选 " + selectedCount + " / " : "") + number(count) + " 个文件"}</small></div>
              <span className="sp-when">{entry.modified != null ? time(entry.modified) : "—"}</span>
              <strong>{fileSize(entry.bytes)}</strong>
              <button type="button" aria-label={"详情 " + id} aria-expanded={open} onClick={() => expand(open ? undefined : id)}><Icon name="chevron" size={16} /></button>
            </div>
            {open && <Detail entry={entry} selected={selected} toggle={toggle} />}
          </div>;
        })}
        {!list.length && <Empty icon="space" title={view === "selected" ? "尚未选择文件" : "这个范围内没有匹配项"}
          description={view === "selected" ? "在建议清理或按批次确认中勾选文件。" : "试试切换类别或查看其他项目。"} />}
        {shown < list.length && <Button className="sp-more" onClick={() => show(shown + 40)}>再看 {Math.min(40, list.length - shown)} 项</Button>}
      </section>
    </div>
    {(!!selected.size || review) && <div className="sp-box sp-selection">
      <div className="sp-subtotal" aria-live="polite">
        {reviewing}
        {!!selected.size && <button type="button" aria-label="清空选择" onClick={() => {
          choose(new Set()); if (review) switchScope(initialScope(entries));
        }}>清空选择</button>}
      </div>
      {overLimit ? <span className="amber" role="alert">每次最多隔离 {number(spaceMoveLimit)} 个文件，请减少勾选数量。</span>
        : !review && !!hidden && <small>含当前列表外的 {number(hidden)} 项</small>}
      {!!selected.size && scan.state === "done" && <Button variant="primary" icon="shield" disabled={pending || overLimit}
        onClick={() => ask(selected)}>移入隔离区</Button>}
    </div>}
    {confirm && <ConfirmDialog title={`隔离 ${number(confirm.size)} 个文件（${fileSize(total([...confirm]))}）？`}
      description={`${quick ? "仅处理当前范围内的建议清理项。" : ""}涉及${projects.filter(p => p.items.some(item => confirm.has(item))).map(p => p.name).join("、")}。文件将移出原路径，保存在同一磁盘，不会释放空间。可在「隔离记录」中恢复，原路径已有文件时不会覆盖。`}
      confirm="确认隔离" danger={false} onConfirm={moveSelected} onClose={() => ask(undefined)} />}
  </>;
}

function ImageReview({ scan, pending, request, quarantine }: {
  scan: SpaceImageScan | null; pending: boolean; request: (cancelId?: string) => void;
  quarantine: (body: SpaceImageRequest) => void;
}) {
  const [expanded, expand] = useState<number>();
  const [index, ask] = useState<number>();
  const start = <Button className="sp-images-start" variant="primary" icon={scan ? "refresh" : "search"}
    disabled={pending} onClick={() => request()}>{scan ? "重新核对" : "核对重复图片"}</Button>;
  if (!scan) return <section className="sp-box sp-images-empty">
    <Empty icon="copy" title="核对测试批次中的重复图片"
      description="只核对本机项目中 recovery-lab 测试批次的 PNG，与基线同路径的图片逐张比对 SHA-256。核对不会移动文件。" action={start} />
  </section>;
  if (scan.state === "running") return <section className="sp-progress sp-box sp-images-running">
    <header><h2>正在核对重复图片</h2>
      <Button icon="pause" disabled={pending} onClick={() => request(scan.id)}>停止核对</Button>
    </header>
    <progress aria-label="图片批次核对进度" max={scan.total || 1} value={scan.total ? scan.completed : undefined} />
    <p role="status">{scan.total ? `已核对 ${number(scan.completed)} / ${number(scan.total)} 批` : (scan.current || "正在查找测试批次")}
      {!!scan.total && scan.current && " · " + scan.current}</p>
  </section>;
  const { batches } = scan;
  const eligible = batches.filter(b => !b.deleted && !b.quarantineId && b.count > 0 && b.count <= spaceMoveLimit);
  const confirm = index === undefined ? undefined : batches[index];
  const keep = [...new Set(batches.map(b => absolute(b, b.keep)))];
  const warnings = !!scan.warnings.length && <details className="sp-notes amber">
    <summary>核对提示（{number(scan.warnings.length)}）</summary>
    <ul>{scan.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
  </details>;
  if (scan.state !== "done" || !batches.length) return <section className="sp-box sp-images-empty">
    <Empty icon="copy" title={scan.state === "cancelled" ? "已停止核对" : scan.state === "failed" ? "核对未完成" : "未发现重复图片"}
      description={scan.error || (scan.state === "done" ? "当前项目中没有找到可匹配的测试批次。" : "重新核对完成后才能隔离。")} action={start} />
    {warnings}
  </section>;
  return <section className="sp-box sp-images-result" aria-label="重复图片核对结果">
    <header><div><h2>可隔离的重复图片</h2>
      <small>已核对 {number(scan.completed)} 批{scan.finished && " · " + time(scan.finished)}</small>
    </div>{start}</header>
    <div className="sp-image-summary">
      <div><strong className="sp-size">{fileSize(total(eligible))}</strong>
        <small>{number(eligible.length)} 批 · {number(eligible.reduce((n, b) => n + b.count, 0))} 张</small></div>
      <div><strong>{number(batches.reduce((n, b) => n + b.extra, 0))}</strong><small>新增保留</small></div>
      <div><strong>{number(batches.reduce((n, b) => n + b.skipped, 0))}</strong><small>跳过</small></div>
    </div>
    <div className="sp-image-keep"><Icon name="shield" size={16} />
      <div><strong>保留基线</strong>{keep.map(path => <span key={path}>{path}</span>)}</div>
    </div>
    {warnings}
    <div className="sp-image-line sp-image-head" aria-hidden="true">
      <span>测试批次</span><span>重复图片</span><span>新增 / 跳过</span><span>占用</span><span>操作</span>
    </div>
    {batches.map((b, i) => {
      const open = expanded === i;
      return <div className="sp-image-batch" data-batch={b.name} key={i}>
        <div className="sp-image-line">
          <button type="button" className="sp-image-name" aria-expanded={open} title={absolute(b, b.path)}
            onClick={() => expand(open ? undefined : i)}>
            <Icon name="chevron" size={16} /><span><strong>{b.name}</strong><small>{b.project}</small></span>
          </button>
          <span>{number(b.count)} 张</span>
          <span><small>新增 / 跳过　</small>{number(b.extra)} / {number(b.skipped)}</span>
          <strong>{fileSize(b.bytes)}</strong>
          {b.deleted ? <small>已永久删除</small> : b.quarantineId ? <span className="sp-isolated">已隔离</span> : !b.count ? <small>无重复项</small>
            : b.count > spaceMoveLimit ? <small className="amber">超出单批上限</small>
            : <Button className="sp-image-isolate" aria-label={"隔离批次 " + b.name} disabled={pending}
              onClick={() => ask(i)}>隔离本批</Button>}
        </div>
        {open && <div className="sp-detail">
          <p>重复图片　{absolute(b, b.path)}</p>
          <p>保留基线　{absolute(b, b.keep)}</p>
          <p>SHA-256 相同 · inbox {number(b.inbox)} 张 · photo-archive {number(b.archive)} 张</p>
          {b.samples.map(sample => <div key={sample}>{sample}</div>)}
        </div>}
      </div>;
    })}
    {confirm && index !== undefined && <ConfirmDialog title={`隔离「${confirm.name}」的 ${number(confirm.count)} 张重复图片？`}
      description={`${confirm.project} · ${fileSize(confirm.bytes)}。基线和非重复文件保留在原位。移走副本可能影响重跑测试，同盘隔离不会释放空间。可在「隔离记录」中恢复。`}
      confirm="确认隔离" danger={false} onConfirm={() => quarantine({ imageScanId: scan.id, batch: index, confirm: true })}
      onClose={() => ask(undefined)} />}
  </section>;
}

function PurgeDialog({ batch, preview, pending, onClose, onConfirm }: {
  batch: SpaceBatch; preview: SpacePurgePreview; pending: boolean;
  onClose: () => void; onConfirm: (request: SpacePurgeRequest) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const submitted = useRef(false);
  const [phrase, setPhrase] = useState("");
  const [expired, setExpired] = useState(() => Date.now() >= preview.expires);
  useEffect(() => {
    ref.current?.showModal();
    const timer = setTimeout(() => setExpired(true), Math.max(0, preview.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [preview.expires]);
  const disabled = pending || expired || !phrase || phrase !== preview.challenge;
  function submit() {
    if (disabled || submitted.current) return;
    if (Date.now() >= preview.expires) { setExpired(true); return; }
    submitted.current = true;
    onConfirm({ id: batch.id, token: preview.token, phrase, confirm: true });
  }
  return <dialog ref={ref} className="confirm-dialog sp-purge-dialog" aria-labelledby="sp-purge-title" onCancel={onClose}>
    <h2 id="sp-purge-title">永久删除隔离文件？</h2>
    <p>{batch.projects.join("、")} · {time(batch.created)}<br />
      本批仍在隔离的 {number(preview.count)} 个文件（{fileSize(preview.bytes)}）将被永久删除。</p>
    <strong className="sp-purge-warning">文件不会进入回收站，删除后无法恢复。</strong>
    {!!preview.samples.length && <div className="sp-purge-samples">文件示例
      <ul>{preview.samples.map(path => <li key={path}>{path}</li>)}</ul>
    </div>}
    <label>请输入「<strong className="sp-purge-challenge">{preview.challenge}</strong>」确认
      <input type="text" autoComplete="off" aria-label="永久删除确认文字" className="sp-purge-input"
        value={phrase} disabled={expired || pending} onChange={e => setPhrase(e.target.value)} />
    </label>
    {expired && <p role="alert">确认已过期，请取消后重新核对。</p>}
    <div className="actions">
      <Button type="button" className="sp-purge-cancel" onClick={onClose}>取消</Button>
      <Button type="button" variant="danger" className="sp-purge-confirm" disabled={disabled}
        onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} onClick={submit}>确认永久删除</Button>
    </div>
  </dialog>;
}

function History({ pending, latest, move }: {
  pending: boolean; latest?: SpaceBatch; move: (body: SpaceRestoreRequest | SpacePurgeRequest) => void;
}) {
  const history = useResource<SpaceHistoryEntry[]>("/api/space/quarantine");
  const [confirm, ask] = useState<SpaceBatch>();
  const [purge, setPurge] = useState<{ batch: SpaceBatch; preview: SpacePurgePreview }>();
  const [loadingId, setLoadingId] = useState("");
  const [problem, report] = useState<{ id: string; message: string }>();
  const locked = pending || history.loading || !!loadingId;
  async function previewPurge(batch: SpaceBatch) {
    if (locked) return;
    setLoadingId(batch.id); report(undefined);
    try {
      const preview = await mutate<SpacePurgePreview>("/api/space/purge/preview", { id: batch.id });
      if (preview.id !== batch.id || preview.count !== batch.moved) throw Error("隔离项已变化，请重新打开隔离记录。");
      setPurge({ batch, preview });
    } catch (error) { report({ id: batch.id, message: (error as Error).message }); }
    finally { setLoadingId(""); }
  }
  const batches = history.data ?? [];
  const rows = latest ? [latest, ...batches.filter(b => b.id !== latest.id)] : batches;
  return <section className="sp-box sp-history" aria-label="隔离记录">
    <header><h2>隔离记录</h2><small>同盘隔离不释放空间，恢复时不会覆盖已有文件。</small></header>
    {history.error && <ErrorBox message={history.error} onRetry={history.refresh} />}
    {history.loading && <p role="status">正在读取隔离记录…</p>}
    {!rows.length && !history.error && !history.loading && <p>暂无隔离记录</p>}
    {rows.map(b => b.state === "unavailable" ? <article key={b.id}>
      <p role="alert" className="amber">无法读取批次 {b.id} · {b.error}</p>
    </article> : <article key={b.id}>
      <div className="sp-batch-info">
        <div>
          <strong>{b.projects.join("、")}</strong>
          <small>{time(b.created)} · 共 {number(b.count)} 个文件 · {fileSize(b.bytes)}</small>
        </div>
        <div role="status" className={b.state === "partial" ? "amber" : ""}>
          {b.state === "partial" && "需核对 · "}
          {[
            b.state !== "restored" && b.state !== "deleted" && "隔离中 " + number(b.moved) + " 项",
            b.restored > 0 && "已恢复 " + number(b.restored) + " 项",
            !!b.deleted && "已永久删除 " + number(b.deleted) + " 项" + (b.deletedBytes !== undefined ? "（" + fileSize(b.deletedBytes) + "）" : ""),
          ].filter(Boolean).join(" · ")}
        </div>
        {b.moved > 0 && b.state !== "deleted" && b.state !== "restored" && <>
          <Button className="sp-restore" disabled={locked} onClick={() => ask(b)}>恢复到原位置</Button>
          {(b.canPurge ?? b.state === "quarantined") && <Button variant="subtle" className="sp-purge"
            disabled={locked} onClick={() => previewPurge(b)}>{loadingId === b.id ? "正在核对…" : "永久删除"}</Button>}
        </>}
      </div>
      {problem?.id === b.id && <p role="alert" className="amber">{problem.message}</p>}
      {b.conflicts > 0 && <p role="alert" className="amber">{number(b.conflicts)} 项冲突，未覆盖原路径。请核对后再试。</p>}
      {!!b.errors.length && <ul role="alert" className="amber">{b.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
      <details className="sp-notes">
        <summary>查看批次详情</summary>
        <p>批次　{b.id}</p>
        {b.locations.map(path => <p key={path}>隔离目录　{path}</p>)}
        {b.samples.map(path => <p key={path}>文件示例　{path}</p>)}
      </details>
    </article>)}
    {confirm && <ConfirmDialog title={`恢复 ${number(confirm.moved)} 个文件？`}
      description={`${time(confirm.created)} · ${confirm.projects.join("、")}。文件将移回原位置。原路径已被占用时保留隔离件，不会覆盖。`}
      confirm="确认恢复" danger={false} onConfirm={() => move({ id: confirm.id, confirm: true })} onClose={() => ask(undefined)} />}
    {purge && <PurgeDialog {...purge} pending={locked} onConfirm={move} onClose={() => setPurge(undefined)} />}
  </section>;
}

export function SpaceCleanupPage() {
  const directory = useResource<SpaceDirectory>("/api/space/projects");
  const [scan, setScan] = useState<SpaceScan | null>();
  const [picker, pick] = useState(false), [problem, report] = useState("");
  const [action, busy] = useState<"scan" | "images" | "cancel" | "quarantine" | "restore" | "purge">();
  const [history, showHistory] = useState(false), [latest, setLatest] = useState<SpaceBatch>();
  const pending = !!action;
  const moving = action === "quarantine" || action === "restore" || action === "purge";
  const heading = useRef<HTMLElement>(null);
  const [imageView, viewImages] = useState(false);
  const images = useResource<SpaceImageScan>(imageView && !moving ? "/api/space/images" : null);
  const checking = images.data?.state === "running";
  useEffect(() => {
    if (!checking || pending || images.loading || images.error) return;
    const timer = setTimeout(images.refresh, 1000);
    return () => clearTimeout(timer);
  }, [checking, pending, images.data, images.loading, images.error, images.refresh]);
  const [options, save] = useState<Options>({ folders: [], checkWrites: false });
  const [revision, update] = useState(0);
  const running = scan?.state === "running";
  useEffect(() => {
    if (pending || (scan !== undefined && !running)) return;
    let stopped = false;
    const timer = setTimeout(async () => {
      try {
        const status = await api<SpaceScan | null>("/api/space/status");
        if (!stopped) { setScan(status); report(""); }
      } catch (error) { if (!stopped) report((error as Error).message); }
    }, running ? 800 : 0);
    return () => { stopped = true; clearTimeout(timer); };
  }, [scan, running, revision, pending]);
  async function request(action: "scan" | "cancel", data: Options | { id: string }) {
    if (pending) return;
    busy(action); report("");
    try {
      const response = await mutate<SpaceScan>("/api/space/" + action, data);
      if ("folders" in data) save(data);
      setScan(response); pick(false);
    } catch (error) { report((error as Error).message); }
    finally { busy(undefined); }
  }
  async function checkImages(cancelId?: string) {
    if (pending || running) return;
    busy(cancelId ? "cancel" : "images"); report("");
    try {
      if (cancelId) await mutate("/api/space/cancel", { id: cancelId });
      else await mutate("/api/space/images", {});
    } catch (error) { report((error as Error).message); }
    finally { images.refresh(); busy(undefined); }
  }
  const previous = scan?.results.length ? { folders: scan.results.map(p => p.folder), checkWrites: options.checkWrites } : options;
  async function move(data: SpaceQuarantineRequest | SpaceImageRequest | SpaceRestoreRequest | SpacePurgeRequest) {
    if (pending || running || checking) return;
    const kind = "token" in data ? "purge" : "id" in data ? "restore" : "quarantine";
    busy(kind); report(""); setLatest(undefined);
    heading.current?.scrollIntoView({ block: "start" });
    // Even a lost response may have moved files. Never reuse this scan.
    save(previous); setScan(null); pick(false);
    try {
      setLatest(await mutate<SpaceBatch>("/api/space/" + kind, data));
    } catch (error) {
      report((error as Error).message + " 请核对隔离记录。");
    } finally {
      showHistory(true); busy(undefined);
    }
  }
  return <div className="sp-page">
    <header className="page-heading" ref={heading}>
      <div><h1>空间清理{imageView && " / 重复图片"}</h1></div>
      <div className="actions">
        <Button className="sp-images-toggle" icon={imageView ? "folder" : "copy"} disabled={pending || running || (checking && !images.error)}
          onClick={() => { viewImages(!imageView); showHistory(false); report(""); }}>
          {imageView ? "返回项目扫描" : "重复图片"}
        </Button>
        <Button icon="history" aria-expanded={history} disabled={pending} onClick={() => {
          setLatest(undefined); showHistory(!history);
        }}>{history ? "收起隔离记录" : "隔离记录"}</Button>
        {!imageView && !picker && !running && scan && <>
          <Button icon="folder" disabled={pending} onClick={() => { pick(true); directory.refresh(); }}>选择项目</Button>
          <Button icon="refresh" disabled={pending || !previous.folders.length}
            onClick={() => request("scan", previous)}>重新扫描</Button>
        </>}
      </div>
    </header>
    {problem && <ErrorBox message={problem} onRetry={scan === null ? undefined : () => { setScan(undefined); update(revision + 1); }} />}
    {history && !moving && <History latest={latest} pending={pending || running || checking || scan === undefined} move={move} />}
    {moving && <section className="sp-progress sp-box" role="status">
      {action === "restore" ? "正在恢复文件…" : action === "purge" ? "正在永久删除隔离文件…" : "正在核对并隔离文件…"}
    </section>}
    {imageView && !moving && (images.error ? <ErrorBox message={images.error} onRetry={images.refresh} />
      : images.loading && !images.data ? <p role="status">正在读取核对结果…</p>
      : <ImageReview key={images.data?.id} scan={images.data} pending={pending || (images.loading && !checking)}
          request={checkImages} quarantine={move} />)}
    <div hidden={imageView || moving}>
    {running && scan ? <section className="sp-progress sp-box" role="status">
      <header><h2>正在扫描 {scan.current}</h2><Button icon="pause" disabled={pending} onClick={() => request("cancel", {id: scan.id})}>停止</Button></header>
      <progress max={scan.total} value={scan.completed || undefined} />
      <p>已完成 {scan.completed} / {scan.total} 个项目，已读取 {number(scan.files)} 个文件</p>
    </section> : scan === undefined ? !problem && <p role="status">正在读取扫描状态…</p>
      : picker || !scan ? <>
        {directory.error && <ErrorBox message={directory.error} onRetry={directory.refresh} />}
        {directory.data && <Picker directory={directory.data} pending={pending}
          initial={previous} start={o => request("scan", o)} back={scan ? () => pick(false) : undefined} />}
        {directory.loading && !directory.data && <p role="status">正在读取本机项目…</p>}
      </> : <Results key={scan.id} scan={scan} pending={pending} quarantine={move} />}
    </div>
  </div>;
}
