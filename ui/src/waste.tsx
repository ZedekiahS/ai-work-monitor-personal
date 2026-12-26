import { useState } from "react";
import { api, compact, useResource } from "./api";
import { Button, Empty, ErrorBox, Loading, Panel } from "./components";
import { platformName } from "./observation";

type Hint = { code: string; severity: "high" | "medium" | "info"; title: string; detail: string };
type Row = {
  sessionId: string;
  title: string;
  project: string;
  platform: string;
  model: string;
  parentId: string | null;
  total: number;
  responses: number;
  maxInput: number;
  turns: number;
  toolCalls: number;
  lastAt: string;
  hints: Hint[];
};
type Ranking = { total: number; sessionCount: number; sessions: Row[] };
type Detail = {
  available: boolean;
  limitation: string | null;
  hints: Hint[];
  stats: { toolCalls: number; failedCalls: number; reads: number; redundantReads: number; compactions: number } | null;
};
const severityLabel = { high: "影响大", medium: "值得注意", info: "提示" } as const;

function HintList({ hints }: { hints: Hint[] }) {
  return (
    <ul className="waste-hints">
      {hints.map((h) => (
        <li key={h.code} className={`waste-hint ${h.severity}`}>
          <strong>
            {h.title}
            <span className="waste-severity">{severityLabel[h.severity]}</span>
          </strong>
          <p>{h.detail}</p>
        </li>
      ))}
    </ul>
  );
}

function TranscriptCheck({ id }: { id: string }) {
  const [state, setState] = useState<{ loading: boolean; error: string; data: Detail | null }>({ loading: false, error: "", data: null });
  const run = async () => {
    setState({ loading: true, error: "", data: null });
    try {
      setState({ loading: false, error: "", data: await api<Detail>(`/api/usage/waste/${encodeURIComponent(id)}`) });
    } catch (e) {
      setState({ loading: false, error: e instanceof Error ? e.message : String(e), data: null });
    }
  };
  const d = state.data;
  if (state.loading) return <Loading />;
  if (state.error) return <ErrorBox message={state.error} onRetry={run} />;
  if (!d)
    return (
      <div className="waste-check">
        <Button icon="search" onClick={run}>查看原因</Button>
        <span className="muted small">读取这条会话的本机记录文件，找反复读文件、反复失败等情况。只在本机分析，不保存内容。</span>
      </div>
    );
  if (!d.available) return <p className="muted small">{d.limitation}</p>;
  return (
    <div className="waste-check-result">
      {d.stats && (
        <p className="muted small">
          整条会话：工具调用 {d.stats.toolCalls} 次，失败 {d.stats.failedCalls} 次；读文件 {d.stats.reads} 次，其中 {d.stats.redundantReads} 次是重复读取；压缩上下文 {d.stats.compactions} 次。
        </p>
      )}
      {d.hints.length ? <HintList hints={d.hints} /> : <p className="muted small">记录里没发现明显的重复操作。</p>}
    </div>
  );
}

/** Sessions that used the most tokens in the selected period, with likely reasons. */
export function WasteView({
  query,
  revision,
  onOpenSession,
}: {
  query: URLSearchParams;
  revision: number;
  onOpenSession?: (id: string) => void;
}) {
  const r = useResource<Ranking>(`/api/usage/waste?${query}`, revision),
    d = r.data;
  const [open, setOpen] = useState<string | null>(null);
  if (r.error) return <ErrorBox message={r.error} onRetry={r.refresh} />;
  if (!d) return <Loading />;
  if (!d.sessions.length) return <Empty title="所选时间没有用量记录" icon="usage" />;
  const flagged = d.sessions.filter((s) => s.hints.length).length;
  return (
    <Panel
      title="耗额度最多的会话"
      subtitle={`共 ${d.sessionCount} 条会话用了 ${compact(d.total)} Token${d.sessions.length < d.sessionCount ? ` · 展示前 ${d.sessions.length} 条` : ""}${flagged ? ` · ${flagged} 条有优化建议` : ""}`}
    >
      <ol className="waste-list">
        {d.sessions.map((s, i) => {
          const share = d.total ? s.total / d.total : 0;
          const expanded = open === s.sessionId;
          return (
            <li key={s.sessionId} className={`waste-row ${expanded ? "open" : ""}`}>
              <button
                className="waste-summary"
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : s.sessionId)}
              >
                <span className="waste-rank">{i + 1}</span>
                <span className="waste-main">
                  <span className="waste-title">
                    {s.title || "未命名会话"}
                    {s.parentId && <span className="tag">子任务</span>}
                  </span>
                  <span className="muted small">
                    {platformName(s.platform)} · {s.project || "项目未识别"} · {s.model || "模型未知"} · {s.turns} 轮 · {s.toolCalls} 次工具调用
                  </span>
                  {s.hints.length > 0 && (
                    <span className="waste-chips">
                      {s.hints.map((h) => (
                        <span key={h.code} className={`waste-chip ${h.severity}`}>{h.title}</span>
                      ))}
                    </span>
                  )}
                </span>
                <span className="waste-amount">
                  <strong>{compact(s.total)}</strong>
                  <span className="muted small">{(share * 100).toFixed(share >= 0.1 ? 0 : 1)}%</span>
                  <span className="waste-bar" aria-hidden="true">
                    <span style={{ width: `${Math.max(2, share * 100)}%` }} />
                  </span>
                </span>
              </button>
              {expanded && (
                <div className="waste-detail">
                  {s.hints.length ? (
                    <HintList hints={s.hints} />
                  ) : (
                    <p className="muted small">用量未见明显异常。</p>
                  )}
                  <TranscriptCheck id={s.sessionId} />
                  {onOpenSession && (
                    <Button variant="ghost" onClick={() => onOpenSession(s.sessionId)}>
                      打开会话详情
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <p className="muted small">
        上下文大小按单次请求的输入 Token（含缓存读取）估算。时间段外的用量不计入排行，“查看原因”分析的是整条会话。
      </p>
    </Panel>
  );
}
