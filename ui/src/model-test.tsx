import { useEffect, useState } from "react";
import type { Estimate, SignalRow } from "../../core/model-test-usage";
import type { CodexModel } from "../../server/model-test-codex";
import type { RunDetail, RunPart, RunSummary } from "../../server/model-test";
import { api, mutate, useResource } from "./api";
import { Button, ConfirmDialog, Empty, ErrorBox, Panel } from "./components";
import { groupKey, modelLabel, ScoreChart, scoredParts, shortDate, tally, type Series, type TestList } from "./model-test-chart";
import { SiteGuide } from "./model-test-guide";

const refreshMs = 3_000, maxSeries = 3;
const message = (error: unknown) => (error as Error).message;
const tokens = (n: number) => n >= 10_000 ? `${(n / 10_000).toFixed(n < 100_000 ? 1 : 0)} 万` : String(Math.round(n));
const percent = (n: number) => n < 0.1 ? "不到 0.1%" : `${n.toFixed(n < 1 ? 1 : 0)}%`;
const minutes = (ms: number) => ms < 60_000 ? `${Math.round(ms / 1_000)} 秒` : `${Math.round(ms / 60_000)} 分钟`;
const partTitle = (list: TestList, id: string) => list.dimensions.find((d) => d.id === id)?.title ?? "画图题";

const products = [
  { id: "codex", title: "Codex", hint: "调用本机已登录的 Codex 自动答题，会用掉它的额度。" },
  { id: "claude", title: "Claude", hint: "每个维度复制一次题目，到 Claude 里新开对话发送，再把回答贴回来。" },
  { id: "chatgpt", title: "ChatGPT", hint: "每个维度复制一次题目，到 ChatGPT 里新开对话发送，再把回答贴回来。" },
  { id: "other", title: "其他 AI", hint: "DeepSeek、Kimi 等都可以。每个维度复制一次题目，再把回答贴回来。" },
] as const;

function estimateText({ output, percent: share, measured }: Estimate) {
  const cost = share ? `约占每周额度的 ${percent(share[0])} 到 ${percent(share[1])}` : "平台里的额度记录或模型价格不够，算不出占多少额度";
  return `预计输出 ${tokens(output[0])} 到 ${tokens(output[1])} Token，${cost}。${measured ? "按这个模型之前的实际用量估算。" : "这个模型还没测过，只是粗略估计。"}`;
}

function StartForm({ list, onStarted }: { list: TestList; onStarted: (run: RunSummary) => void }) {
  const [product, setProduct] = useState<(typeof products)[number]["id"]>("codex");
  const [model, setModel] = useState(""), [effort, setEffort] = useState("");
  const [sameAs, setSameAs] = useState("");
  const [parts, setParts] = useState<string[]>(list.dimensions.map((d) => d.id));
  const [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const codex = product === "codex", scored = parts.filter((p) => p !== "drawing").length;
  const models = useResource<{ models: CodexModel[] }>(codex ? "/api/model-test/models" : null);
  const known = codex ? models.data?.models ?? [] : [], chosen = known.find((m) => m.id === model) ?? known.find((m) => m.isDefault) ?? known[0];
  const modelId = chosen?.id ?? model.trim(), level = chosen ? (chosen.efforts.includes(effort) ? effort : chosen.defaultEffort) : effort.trim();
  const estimate = useResource<Estimate>(confirming ? `/api/model-test/estimate?${new URLSearchParams({ model: modelId, effort: level, parts: String(scored) })}` : null);
  const reusable = list.runs.filter((run) => run.version === list.paperVersion);
  async function start() {
    setBusy(true);
    setError("");
    try {
      onStarted(await mutate<RunSummary>("/api/model-test/start", { product, model: modelId, effort: level, parts, sameAs: sameAs || undefined }));
    } catch (e) { setError(message(e)); setConfirming(false); }
    setBusy(false);
  }
  const toggle = (id: string) => setParts(parts.includes(id) ? parts.filter((p) => p !== id) : [...parts, id]);
  return <Panel title="开始一次测试" subtitle={`一轮 ${list.dimensions.length * list.perDimension} 题，每个维度 ${list.perDimension} 题。题目随机生成，由程序对答案，不用另一个 AI 打分。`}>
    <fieldset className="model-test-form" disabled={busy || confirming}>
      <div className="field"><span>测哪个 AI</span>
        <div className="segmented">{products.map((p) => <button key={p.id} type="button" aria-pressed={product === p.id} onClick={() => setProduct(p.id)}>{p.title}</button>)}</div>
        <small>{products.find((p) => p.id === product)!.hint}</small></div>
      <div className="two-fields">
        <label className="field">模型
          {known.length ? <select value={modelId} onChange={(e) => { setModel(e.target.value); setEffort(""); }}>{known.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
            : <input value={model} maxLength={80} placeholder={codex ? "例如 gpt-6.3-astra" : "照着 AI 界面上的名字写"} onChange={(e) => setModel(e.target.value)}/>}
          {codex && models.loading && <small role="status">正在读取 Codex 的模型列表…</small>}
          {codex && models.error && <small className="amber">没读到模型列表，可以手动填写。{models.error}</small>}</label>
        <label className="field">思考强度
          {chosen?.efforts.length ? <select value={level} onChange={(e) => setEffort(e.target.value)}>{chosen.efforts.map((e) => <option key={e}>{e}</option>)}</select>
            : <input value={effort} maxLength={40} placeholder="没有可以不填" onChange={(e) => setEffort(e.target.value)}/>}</label>
      </div>
      <label className="field">题目
        <select value={sameAs} onChange={(e) => setSameAs(e.target.value)}>
          <option value="">随机出新题</option>
          {reusable.map((run) => <option key={run.id} value={run.id}>和 {shortDate(run.createdAt)} 的 {modelLabel(run)} 用同一套</option>)}
        </select>
        <small>比较两个模型时用同一套题更公平；看同一个模型有没有变化，用新题。</small></label>
      <div className="field"><span>测哪些</span>
        <div className="part-checks">{[...list.dimensions, { id: "drawing", title: "画图题（鹈鹕骑车，不计分）" }].map((d) =>
          <label key={d.id} className="check"><input type="checkbox" checked={parts.includes(d.id)} onChange={() => toggle(d.id)}/>{d.title}</label>)}</div></div>
    </fieldset>
    <div className="model-test-start">
      {error && <ErrorBox message={error}/>}
      {confirming ? <>
        <p role="status">{estimate.data ? estimateText(estimate.data) : estimate.error || "正在估算用量…"}{parts.includes("drawing") && " 画图题没有算在内。"}开始后可以随时停止。</p>
        <div className="actions"><Button variant="primary" disabled={busy || estimate.loading} onClick={start}>确认开始</Button>
          <Button disabled={busy} onClick={() => setConfirming(false)}>返回修改</Button></div>
      </> : <Button variant="primary" icon="play" disabled={busy || !modelId || !parts.length} onClick={() => codex ? setConfirming(true) : void start()}>{codex ? "看预计用量" : "出题"}</Button>}
    </div>
  </Panel>;
}

function Verdicts({ part }: { part: RunPart }) {
  return <div className="table-wrap"><table className="verdicts">
    <thead><tr><th>题号</th><th>难度</th><th>结果</th><th>正确答案</th><th>它的回答</th></tr></thead>
    <tbody>{part.verdicts!.map((v, i) => <tr key={i}>
      <td>{i + 1}</td><td>{v.level}</td><td className={v.ok ? "mint" : "amber"}>{v.ok ? "对" : "错"}</td><td>{v.expected}</td><td>{v.got}</td>
    </tr>)}</tbody>
  </table></div>;
}

function CopyPrompt({ run, part }: { run: RunDetail; part: RunPart }) {
  const [note, setNote] = useState("");
  async function copy() {
    try {
      const { prompt } = await api<{ prompt: string }>(`/api/model-test/prompt?${new URLSearchParams({ id: run.id, part: part.id })}`);
      await navigator.clipboard.writeText(prompt);
      setNote("已复制");
    } catch (e) { setNote(message(e)); }
  }
  return <span className="copy-prompt"><Button icon="copy" onClick={copy}>复制题目</Button>{note && <small role="status" className="muted">{note}</small>}</span>;
}

function PasteBox({ run, part, onChange }: { run: RunDetail; part: RunPart; onChange: () => void }) {
  const [text, setText] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    setError("");
    try {
      await mutate("/api/model-test/answer", { id: run.id, part: part.id, text });
      setText("");
      onChange();
    } catch (e) { setError(message(e)); }
    setBusy(false);
  }
  return <>
    <div className="paste-box">
      <CopyPrompt run={run} part={part}/>
      <textarea rows={2} value={text} aria-label={`${part.id === "drawing" ? "画图题" : "这一项"}的回答`} onChange={(e) => setText(e.target.value)}
        placeholder={part.state === "done" ? "重新贴回答会覆盖这一项的结果" : "新开一个对话发送题目，再把完整回答贴到这里"}/>
      <Button disabled={busy || !text.trim()} onClick={send}>{part.id === "drawing" ? "保存" : "打分"}</Button>
    </div>
    {error && <ErrorBox message={error}/>}
  </>;
}

function partStatus(run: RunDetail, part: RunPart) {
  switch (part.state) {
    case "waiting": return run.product === "codex" ? "排队中" : "等你贴回答";
    case "running": return "正在答题…";
    case "failed": return "没有完成";
    case "stopped": return "已停止";
    case "done": return part.verdicts ? `${part.verdicts.filter((v) => v.ok).length} / ${part.verdicts.length} 对` : "已画好";
  }
}

function RunPanel({ id, list, active, revision, onChange, onClose }: {
  id: string; list: TestList; active: boolean; revision: number; onChange: () => void; onClose: () => void;
}) {
  const { data: run, error } = useResource<RunDetail>(`/api/model-test/run?id=${encodeURIComponent(id)}`, revision);
  const [deleting, setDeleting] = useState(false), [failed, setFailed] = useState("");
  async function send(action: "stop" | "retry" | "delete") {
    setFailed("");
    try {
      await mutate(`/api/model-test/${action}`, { id });
      if (action === "delete") onClose();
      onChange();
    } catch (e) { setFailed(message(e)); }
  }
  if (!run) return error ? <ErrorBox message={error}/> : null;
  const unfinished = run.parts.some((p) => p.state === "failed" || p.state === "stopped");
  return <Panel title={modelLabel(run)} subtitle={`${shortDate(run.createdAt)} 开始`} action={<div className="actions">
    {active && <Button onClick={() => send("stop")}>停止</Button>}
    {run.product === "codex" && !active && unfinished && run.version === list.paperVersion && <Button icon="refresh" onClick={() => send("retry")}>重跑没完成的</Button>}
    <Button icon="trash" onClick={() => setDeleting(true)}>删除</Button>
    <Button onClick={onClose}>收起</Button>
  </div>}>
    {(failed || error) && <ErrorBox message={failed || error}/>}
    <ul className="run-parts">{run.parts.map((part) => <li key={part.id}>
      <div className="run-part"><strong>{partTitle(list, part.id)}</strong>
        <span className={part.state === "failed" ? "amber" : ""}>{partStatus(run, part)}</span>
        <small className="muted">{[part.ms && `用时 ${minutes(part.ms)}`, part.usage && `输出 ${tokens(part.usage.output)} Token，其中思考 ${tokens(part.usage.reasoning)}`].filter(Boolean).join(" · ")}</small></div>
      {part.error && <p className="amber">{part.error}</p>}
      {part.usedTools && <p className="amber">答题时用了工具，这一项的分数可能偏高。</p>}
      {part.verdicts && <details><summary>看每道题</summary><Verdicts part={part}/>{run.product === "codex" && run.version === list.paperVersion && <CopyPrompt run={run} part={part}/>}</details>}
      {part.state === "failed" && part.answer && <details><summary>看原始回答</summary><pre>{part.answer}</pre></details>}
      {run.product !== "codex" && run.version === list.paperVersion && <PasteBox run={run} part={part} onChange={onChange}/>}
    </li>)}</ul>
    {deleting && <ConfirmDialog title="删除这次测试？" description="分数和回答会从本机删除，不能恢复。" confirm="删除" onConfirm={() => send("delete")} onClose={() => setDeleting(false)}/>}
  </Panel>;
}

const looks = [["wheels", "两个轮子完整，大小一致"], ["pedals", "脚踩在脚踏上"], ["view", "是侧面视角"], ["beak", "鸟嘴像鹈鹕"]] as const;
function Drawing({ run, onChange }: { run: RunSummary; onChange: () => void }) {
  const { data, error } = useResource<RunDetail>(`/api/model-test/run?id=${encodeURIComponent(run.id)}`);
  const [failed, setFailed] = useState("");
  const svg = data?.parts.find((p) => p.id === "drawing")?.svg, checks = run.checks ?? [];
  async function toggle(id: string) {
    setFailed("");
    try {
      await mutate("/api/model-test/checks", { id: run.id, checks: checks.includes(id) ? checks.filter((c) => c !== id) : [...checks, id] });
      onChange();
    } catch (e) { setFailed(message(e)); }
  }
  return <figure>
    {/* As an image the browser runs no scripts in it and loads nothing from outside. */}
    {svg ? <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt={`${modelLabel(run)} 画的鹈鹕骑自行车`}/> : <p className="muted">{error || "正在读取…"}</p>}
    <figcaption><strong>{modelLabel(run)}</strong><small className="muted">{shortDate(run.createdAt)}</small>
      {looks.map(([id, title]) => <label key={id} className="check"><input type="checkbox" checked={checks.includes(id)} onChange={() => toggle(id)}/>{title}</label>)}
      {failed && <small className="amber">{failed}</small>}</figcaption>
  </figure>;
}

function Records({ list, picked, open, onPick, onOpen }: {
  list: TestList; picked: string[]; open: string; onPick: (keys: string[]) => void; onOpen: (id: string) => void;
}) {
  const groups = new Map<string, RunSummary[]>();
  for (const run of list.runs) groups.set(groupKey(run), [...(groups.get(groupKey(run)) ?? []), run]);
  const pick = (key: string, label: string, usable: boolean) => <input type="checkbox" aria-label={`把${label}放进图里`} checked={picked.includes(key)}
    disabled={!usable || (!picked.includes(key) && picked.length >= maxSeries)}
    onChange={() => onPick(picked.includes(key) ? picked.filter((k) => k !== key) : [...picked, key])}/>;
  return <Panel title="测试记录" subtitle={`勾选后放进图里比较，最多 ${maxSeries} 组`}>
    <div className="table-wrap"><table>
      <thead><tr><th>对比</th><th>模型</th><th>时间</th><th>总分</th><th/></tr></thead>
      <tbody>{[...groups].flatMap(([key, runs]) => {
        const scored = runs.filter((run) => scoredParts(run).length), label = modelLabel(runs[0]);
        const total = (series: RunSummary[]) => tally({ key: "", label: "", runs: series })?.score ?? "—";
        return [
          ...(scored.length > 1 ? [<tr key={key}><td>{pick(key, `${label} 的 ${scored.length} 次合计`, true)}</td><td><strong>{label}</strong></td>
            <td>{scored.length} 次合计</td><td><strong>{total(scored)}</strong></td><td/></tr>] : []),
          ...runs.map((run) => <tr key={run.id}><td>{pick(run.id, `${label} ${shortDate(run.createdAt)} 的测试`, run.parts.some((p) => p.state === "done"))}</td><td>{label}</td>
            <td>{shortDate(run.createdAt)}</td><td>{total([run])}{scoredParts(run).length > 0 && scoredParts(run).length < list.dimensions.length && <small className="muted">（只测了 {scoredParts(run).length} 项）</small>}</td>
            <td><Button aria-expanded={open === run.id} onClick={() => onOpen(open === run.id ? "" : run.id)}>{run.active ? "进行中" : open === run.id ? "收起" : "查看"}</Button></td></tr>),
        ];
      })}</tbody>
    </table></div>
  </Panel>;
}

const signalNames: Record<SignalRow["verdict"], string> = { few: "记录太少，看不出来", watch: "停在 516 的比例偏高，值得留意", normal: "没有出现这种异常" };
function SignalPanel() {
  const [asked, setAsked] = useState(false);
  const { data, error, loading, refresh } = useResource<{ days: number; rows: SignalRow[] }>(asked ? "/api/model-test/signal" : null);
  return <Panel title="不耗额度的检查" subtitle="只统计平台已经记录的 Codex 用量，不发送任何请求"
    action={<Button disabled={asked && loading} onClick={() => asked ? refresh() : setAsked(true)}>{asked ? "重新检查" : "检查"}</Button>}>
    <p className="muted">GPT-5.5 时期，有用户发现 Codex 的思考经常正好停在 516 Token 就草草作答，OpenAI 没有正式确认。这里看你的记录里有没有同样的情况。</p>
    {error && <ErrorBox message={error}/>}
    {asked && loading && !data && <p className="muted" role="status">正在统计…</p>}
    {data && (data.rows.length ? <div className="table-wrap"><table>
      <thead><tr><th>模型</th><th>思考到 516 以上的回复</th><th>正好停在 516</th><th>结论</th></tr></thead>
      <tbody>{data.rows.map((row) => <tr key={row.model}><td>{row.model}</td><td>{row.long} 次</td>
        <td>{row.stuck} 次（{(row.stuck / row.long * 100).toFixed(1)}%）</td><td className={row.verdict === "watch" ? "amber" : ""}>{signalNames[row.verdict]}</td></tr>)}</tbody>
    </table></div> : <p className="muted">最近 {data.days} 天没有思考这么长的 Codex 记录。</p>)}
  </Panel>;
}

function SelfTest() {
  const [revision, setRevision] = useState(0), { data: list, error, refresh } = useResource<TestList>("/api/model-test", revision);
  const [starting, setStarting] = useState<boolean | null>(null), [open, setOpen] = useState(""), [chosen, setChosen] = useState<string[] | null>(null);
  const changed = () => setRevision((v) => v + 1), active = list?.runs.find((run) => run.active);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => { if (!document.hidden) changed(); }, refreshMs);
    return () => window.clearInterval(timer);
  }, [active?.id]);
  if (!list) return error ? <ErrorBox message={error} onRetry={refresh}/> : <p role="status">正在读取…</p>;
  const latest = list.runs.find((run) => scoredParts(run).length);
  const picked = chosen ?? (latest ? [latest.id] : []);
  const series = picked.flatMap((key): Series[] => {
    const run = list.runs.find((r) => r.id === key);
    if (run) return [{ key, label: `${modelLabel(run)} ${shortDate(run.createdAt)}`, runs: [run] }];
    const runs = list.runs.filter((r) => groupKey(r) === key && scoredParts(r).length);
    return runs.length ? [{ key, label: `${modelLabel(runs[0])} ${runs.length} 次合计`, runs }] : [];
  });
  const drawings = [...new Set(series.flatMap((s) => s.runs))].filter((run) => run.parts.some((p) => p.id === "drawing" && p.state === "done"));
  const charted = series.filter((s) => tally(s)), formOpen = starting ?? !list.runs.length;
  return <>
    {error && <ErrorBox message={error} onRetry={refresh}/>}
    {formOpen ? <StartForm list={list} onStarted={(run) => {
      setStarting(false);
      setOpen(run.id);
      // Compared with what is on the chart already, once it has a score.
      setChosen([...picked.slice(0, maxSeries - 1), run.id]);
      changed();
    }}/>
      : <div className="actions"><Button variant="primary" icon="plus" onClick={() => setStarting(true)}>开始一次测试</Button></div>}
    {open && list.runs.some((run) => run.id === open) && <RunPanel key={open} id={open} list={list} active={active?.id === open} revision={revision} onChange={changed} onClose={() => setOpen("")}/>}
    {list.runs.length > 0 && <Panel title="六维图" subtitle="分数只反映这几十道题，比的是整套产品，不只是背后的模型">
      {charted.length ? <ScoreChart list={list} series={charted}/> : <Empty title="还没有可以画的分数" description="完成一个维度，或在下面勾选一次测试后，这里就会出图。"/>}
    </Panel>}
    {drawings.length > 0 && <Panel title="画图题" subtitle="同一句话让 AI 画鹈鹕骑自行车，靠眼睛看，不计分"><div className="drawings">{drawings.map((run) => <Drawing key={run.id} run={run} onChange={changed}/>)}</div></Panel>}
    {list.runs.length > 0 && <Records list={list} picked={series.map((s) => s.key)} open={open} onPick={setChosen} onOpen={setOpen}/>}
    <SignalPanel/>
  </>;
}

export function ModelTestPage() {
  const [tab, setTab] = useState<"test" | "guide">("test");
  return <div className="model-test-page">
    <header className="page-heading"><div><h1>模型测试</h1><p>自己出题测 AI 的六项能力，或者找现成的榜单看</p></div>
      <div className="segmented">
        <button aria-pressed={tab === "test"} onClick={() => setTab("test")}>自己测</button>
        <button aria-pressed={tab === "guide"} onClick={() => setTab("guide")}>去哪测</button>
      </div>
    </header>
    <div className="model-test-tab" hidden={tab !== "test"}><SelfTest/></div>
    {tab === "guide" && <div className="model-test-tab"><SiteGuide/></div>}
  </div>;
}
