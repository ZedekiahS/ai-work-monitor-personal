import { useEffect, useState } from "react";
import type { Estimate, SignalRow } from "../../core/model-test-usage";
import type { AnswerSummary, CheckupDetail, CheckupSummary } from "../../server/model-checkup";
import type { CodexModel } from "../../server/model-test-codex";
import type { CheckupList, QuotaLeft } from "../../server/model-test-routes";
import { date, mutate, useResource } from "./api";
import { Button, ConfirmDialog, ErrorBox, Panel } from "./components";

const refreshMs = 3_000;
const message = (error: unknown) => (error as Error).message;
const tokens = (n: number) => n >= 10_000 ? `${(n / 10_000).toFixed(n < 100_000 ? 1 : 0)} 万` : String(Math.round(n));
const percent = (n: number) => n < 0.1 ? "不到 0.1%" : `${n.toFixed(n < 1 ? 1 : 0)}%`;
const seconds = (ms: number) => ms < 60_000 ? `${Math.round(ms / 1_000)} 秒` : `${Math.round(ms / 60_000)} 分钟`;
const shortDate = (value: string) => date(value, true).replace(/:\d{2}$/, "");
const label = (run: Pick<CheckupSummary, "model" | "effort">) => `${run.model}${run.effort ? ` · ${run.effort}` : ""}`;

type Choice = { model: string; effort: string };
function estimateText({ output, percent: share, measured, left }: Estimate & { left: QuotaLeft | null }) {
  const cost = share ? `约占每周额度的 ${percent(share[0])} 到 ${percent(share[1])}` : "平台里的额度记录或模型价格不够，算不出占多少额度";
  return `预计输出 ${tokens(output[0])} 到 ${tokens(output[1])} Token，${cost}。${measured ? "按这个模型之前体检的实际用量估算。" : "这个模型还没测过，只是粗略估计。"}${
    left ? `每周额度最近一次读到还剩 ${Math.round(left.percent)}%，${shortDate(left.resetsAt)} 重置。` : ""}`;
}

function StartForm({ list, preset, onStarted, onClose }: {
  list: CheckupList; preset: Choice | null; onStarted: (run: CheckupSummary) => void; onClose?: () => void;
}) {
  const [model, setModel] = useState(preset?.model ?? ""), [effort, setEffort] = useState(preset?.effort ?? ""), [drawing, setDrawing] = useState(false);
  const [confirming, setConfirming] = useState(!!preset), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const models = useResource<{ models: CodexModel[] }>("/api/model-test/models"), known = models.data?.models ?? [];
  // Chosen from the list, or kept as it was for a model the list does not have.
  const chosen = known.find((m) => m.id === model) ?? (model ? undefined : known.find((m) => m.isDefault) ?? known[0]);
  const modelId = chosen?.id ?? model.trim(), level = chosen && !chosen.efforts.includes(effort) ? chosen.defaultEffort : effort.trim();
  const estimate = useResource<Estimate & { left: QuotaLeft | null }>(confirming ? `/api/model-test/estimate?${new URLSearchParams({ model: modelId, effort: level, drawing: drawing ? "1" : "" })}` : null);
  async function start() {
    setBusy(true);
    setError("");
    try { onStarted(await mutate<CheckupSummary>("/api/model-test/start", { model: modelId, effort: level, drawing })); }
    catch (e) { setError(message(e)); setConfirming(false); }
    setBusy(false);
  }
  return <Panel title="开始一次体检" subtitle={`用你登录的 Codex 发 ${list.requests} 次固定的请求，从回答里找有没有换成别的模型的迹象。会用掉一点额度。`}
    action={onClose && <Button disabled={busy} onClick={onClose}>取消</Button>}>
    <fieldset className="model-test-form" disabled={busy || confirming}>
      <div className="two-fields">
        <label className="field">模型
          {known.length && (chosen || !model) ? <select value={modelId} onChange={(e) => { setModel(e.target.value); setEffort(""); }}>{known.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
            : <input value={model} maxLength={80} placeholder="例如 gpt-6.3-astra" onChange={(e) => setModel(e.target.value)}/>}
          {models.loading && <small role="status">正在读取 Codex 的模型列表…</small>}
          {models.error && <small className="amber">没读到模型列表，可以手动填写。{models.error}</small>}</label>
        <label className="field">思考强度
          {chosen?.efforts.length ? <select value={level} onChange={(e) => setEffort(e.target.value)}>{chosen.efforts.map((e) => <option key={e}>{e}</option>)}</select>
            : <input value={effort} maxLength={40} placeholder="没有可以不填" onChange={(e) => setEffort(e.target.value)}/>}
          <small>选你平时用的强度，以后都用同一档，前后才好比。</small></label>
      </div>
      <label className="check"><input type="checkbox" checked={drawing} onChange={(e) => setDrawing(e.target.checked)}/>顺便画一只骑自行车的鹈鹕（只是看看，不算进结论，多用一些额度）</label>
    </fieldset>
    <div className="model-test-start">
      {error && <ErrorBox message={error}/>}
      {confirming ? <>
        <p role="status">{estimate.data ? estimateText(estimate.data) : estimate.error || "正在估算用量…"}开始后可以随时停止。</p>
        <div className="actions"><Button variant="primary" disabled={busy || estimate.loading || !modelId} onClick={start}>确认开始</Button>
          <Button disabled={busy} onClick={() => setConfirming(false)}>返回修改</Button></div>
      </> : <Button variant="primary" icon="play" disabled={busy || !modelId} onClick={() => setConfirming(true)}>看预计用量</Button>}
    </div>
  </Panel>;
}

const findingNames = { ok: "正常", watch: "有疑点", other: "指向别的模型", unknown: "看不出" } as const;
const answerNames = { candy: "糖果题", numbers: "数字指纹", drawing: "鹈鹕" } as const;
const states: Record<AnswerSummary["state"], string> = { waiting: "排队中", running: "正在回答…", done: "完成", failed: "没有完成", stopped: "已停止" };
const tone = { clear: "mint", watch: "amber", other: "model-alarm", unfinished: "muted", ok: "mint", unknown: "muted" } as const;

function Answers({ id, revision }: { id: string; revision: number }) {
  const { data, error } = useResource<CheckupDetail>(`/api/model-test/run?id=${encodeURIComponent(id)}`, revision);
  if (!data) return error ? <ErrorBox message={error}/> : <p className="muted" role="status">正在读取…</p>;
  const svg = data.answers.find((a) => a.kind === "drawing")?.svg;
  return <>
    {/* As an image the browser runs no scripts in it and loads nothing from outside. */}
    {svg && <figure className="model-drawing"><img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt={`${label(data)} 画的鹈鹕骑自行车`}/><figcaption>{label(data)} 画的鹈鹕，不算进结论</figcaption></figure>}
    <ul className="run-parts">{data.answers.map((a, i) => <li key={i}>
      <div className="run-part"><strong>{answerNames[a.kind]}</strong>
        <span className={a.state === "failed" ? "amber" : ""}>{states[a.state]}</span>
        <small className="muted">{[a.ms && `用时 ${seconds(a.ms)}`, a.usage && `输出 ${tokens(a.usage.output)} Token，其中思考 ${tokens(a.usage.reasoning)}`].filter(Boolean).join(" · ")}</small></div>
      {a.error && <p className="amber">{a.error}</p>}
      {a.usedTools && <p className="amber">回答时用了工具，这一次不算。</p>}
      {(a.text || a.kind !== "drawing") && <details><summary>看题目和回答</summary><pre>{a.prompt}</pre>{a.text && <pre>{a.text}</pre>}</details>}
    </li>)}</ul>
  </>;
}

function ResultPanel({ run, revision, waitMinutes, onAgain, onChange }: {
  run: CheckupSummary; revision: number; waitMinutes: number; onAgain: () => void; onChange: () => void;
}) {
  const [deleting, setDeleting] = useState(false), [failed, setFailed] = useState(""), [detail, setDetail] = useState(false);
  async function send(action: "stop" | "retry" | "delete") {
    setFailed("");
    try { await mutate(`/api/model-test/${action}`, { id: run.id }); onChange(); } catch (e) { setFailed(message(e)); }
  }
  const { review } = run, done = run.answers.filter((a) => a.state === "done").length;
  const unfinished = run.answers.some((a) => a.state === "failed" || a.state === "stopped");
  const errors = [...new Set(run.answers.flatMap((a) => a.error ?? []))], next = Date.parse(run.finishedAt ?? run.createdAt) + waitMinutes * 60_000;
  return <Panel title={label(run)} subtitle={`${shortDate(run.createdAt)} 的体检`} action={<div className="actions">
    {run.active ? <Button onClick={() => send("stop")}>停止</Button> : <>
      {unfinished && <Button icon="refresh" onClick={() => send("retry")}>补测没完成的</Button>}
      <Button icon="refresh" onClick={onAgain}>再测一次</Button></>}
    <Button icon="trash" onClick={() => setDeleting(true)}>删除</Button>
  </div>}>
    {failed && <ErrorBox message={failed}/>}
    <div className="checkup-result">
      {run.active ? <><h3 role="status">正在体检，已完成 {done} / {run.answers.length} 次</h3><p>通常要几分钟，可以先去做别的。</p></>
        : <><h3 role="status" className={tone[review.level]}>{review.title}</h3><p>{review.advice}{review.again && next > Date.now() && `最早 ${shortDate(new Date(next).toISOString())} 再测。`}</p></>}
      {errors.map((e) => <p key={e} className="amber">{e}</p>)}
    </div>
    {done > 0 && <div className="table-wrap"><table className="findings">
      <thead><tr><th>线索</th><th>结果</th><th>依据</th></tr></thead>
      <tbody>{review.findings.map((f) => <tr key={f.title}><th scope="row">{f.title}</th><td className={f.state === "other" ? "model-alarm" : tone[f.state]}>{findingNames[f.state]}</td><td>{f.text}</td></tr>)}</tbody>
    </table></div>}
    <details className="checkup-detail" onToggle={(e) => setDetail(e.currentTarget.open)}><summary>看每次请求和回答</summary>{detail && <Answers id={run.id} revision={revision}/>}</details>
    {deleting && <ConfirmDialog title="删除这次体检？" description="结论和回答会从本机删除，不能恢复。以后的体检也不再拿它做对比。" confirm="删除" onConfirm={() => send("delete")} onClose={() => setDeleting(false)}/>}
  </Panel>;
}

function Records({ runs, open, onOpen }: { runs: CheckupSummary[]; open: string; onOpen: (id: string) => void }) {
  return <Panel title="体检记录" subtitle="同一个模型、同一档思考强度的记录会互相对比">
    <div className="table-wrap"><table>
      <thead><tr><th>时间</th><th>模型</th><th>结论</th><th>糖果题</th><th>思考量</th><th/></tr></thead>
      <tbody>{runs.map((run) => <tr key={run.id}>
        <td>{shortDate(run.createdAt)}</td><td>{label(run)}</td>
        <td className={run.active ? "" : tone[run.review.level]}>{run.active ? "进行中" : run.review.title}</td>
        <td>{run.review.candy.of ? `${run.review.candy.right} / ${run.review.candy.of}` : "—"}</td>
        <td>{run.review.reasoning === null ? "—" : `${tokens(run.review.reasoning)} Token`}</td>
        <td><Button aria-pressed={open === run.id} disabled={open === run.id} onClick={() => onOpen(run.id)}>{open === run.id ? "正在看" : "查看"}</Button></td>
      </tr>)}</tbody>
    </table></div>
  </Panel>;
}

const signalNames: Record<SignalRow["verdict"], string> = { few: "记录太少，看不出来", watch: "停在 516 的比例偏高，值得留意", normal: "没有出现这种现象" };
function SignalPanel() {
  const [asked, setAsked] = useState(false);
  const { data, error, loading, refresh } = useResource<{ days: number; rows: SignalRow[] }>(asked ? "/api/model-test/signal" : null);
  return <Panel title="不耗额度的检查" subtitle="只统计平台已经记录的 Codex 用量，不发送任何请求"
    action={<Button disabled={asked && loading} onClick={() => asked ? refresh() : setAsked(true)}>{asked ? "重新检查" : "检查"}</Button>}>
    <p className="muted">GPT-5.5 时期，有用户发现 Codex 的思考经常正好停在 516 Token 就草草作答，OpenAI 没有正式确认。这里看你的记录里有没有同样的情况。它只是一条线索，不能说明换了模型。</p>
    {error && <ErrorBox message={error}/>}
    {asked && loading && !data && <p className="muted" role="status">正在统计…</p>}
    {data && (data.rows.length ? <div className="table-wrap"><table>
      <thead><tr><th>模型</th><th>思考到 516 以上的回复</th><th>正好停在 516</th><th>结论</th></tr></thead>
      <tbody>{data.rows.map((row) => <tr key={row.model}><td>{row.model}</td><td>{row.long} 次</td>
        <td>{row.stuck} 次（{(row.stuck / row.long * 100).toFixed(1)}%）</td><td className={row.verdict === "watch" ? "amber" : ""}>{signalNames[row.verdict]}</td></tr>)}</tbody>
    </table></div> : <p className="muted">最近 {data.days} 天没有思考这么长的 Codex 记录。</p>)}
  </Panel>;
}

export function Checkup() {
  const [revision, setRevision] = useState(0), { data: list, error, refresh } = useResource<CheckupList>("/api/model-test", revision);
  const [form, setForm] = useState<{ preset: Choice | null } | null>(null), [open, setOpen] = useState("");
  const changed = () => setRevision((v) => v + 1), active = list?.runs.find((run) => run.active);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => { if (!document.hidden) changed(); }, refreshMs);
    return () => window.clearInterval(timer);
  }, [active?.id]);
  if (!list) return error ? <ErrorBox message={error} onRetry={refresh}/> : <p role="status">正在读取…</p>;
  const shown = list.runs.find((run) => run.id === open) ?? list.runs[0];
  return <>
    {error && <ErrorBox message={error} onRetry={refresh}/>}
    {form || !shown ? <StartForm key={JSON.stringify(form?.preset)} list={list} preset={form?.preset ?? null} onClose={shown && (() => setForm(null))} onStarted={(run) => {
      setForm(null);
      setOpen(run.id);
      changed();
    }}/> : <div className="actions"><Button variant="primary" icon="plus" disabled={!!active} onClick={() => setForm({ preset: null })}>开始一次体检</Button></div>}
    {shown && <ResultPanel key={shown.id} run={shown} revision={revision} waitMinutes={list.waitMinutes} onChange={changed}
      onAgain={() => setForm({ preset: { model: shown.model, effort: shown.effort } })}/>}
    {list.runs.length > 1 && <Records runs={list.runs} open={shown.id} onOpen={setOpen}/>}
    <SignalPanel/>
  </>;
}
