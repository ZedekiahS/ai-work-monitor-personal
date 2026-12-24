import React, { useEffect, useMemo, useRef, useState } from "react";
import { date, number, shortId, useResource, type Session } from "./api";
import { Button, Empty, ErrorBox, Icon, Loading, Panel } from "./components";
import { platformName, sessionPlatform } from "./observation";

type Part = { text: string; hit?: true };
type Hit = { ref: string; role: "user" | "assistant"; at: string; parts: Part[] };
type Result = {
  items: { session: Session; hits: number; excerpts: Hit[] }[];
  total: number;
  page: number;
  pageSize: number;
  searchable: boolean;
  index: { state: "building" | "ready" | "error"; percent: number };
};
const who = { user: "用户", assistant: "助手" };
const periods = [["", "全部时间"], ["7", "最近 7 天"], ["30", "最近 30 天"], ["90", "最近 90 天"]];

function Parts({ parts }: { parts: Part[] }) {
  return <>{parts.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <React.Fragment key={i}>{p.text}</React.Fragment>))}</>;
}

function Context({ session, hit, query }: { session: string; hit: string; query: string }) {
  const { data, error, refresh } = useResource<{ messages: Hit[] }>(
    `/api/search/context?${new URLSearchParams({ session, ref: hit, q: query })}`,
  );
  if (error) return <ErrorBox message={error} onRetry={refresh} />;
  if (!data) return <Loading />;
  return (
    <div className="search-context">
      {data.messages.map((m) => (
        <article key={m.ref} className={m.ref === hit ? "found" : ""}>
          <header>{who[m.role]} <time>{date(m.at, true)}</time></header>
          <p><Parts parts={m.parts} /></p>
        </article>
      ))}
    </div>
  );
}

function ResultRow({ item, query, onSelect }: { item: Result["items"][number]; query: string; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState("");
  const s = item.session;
  return (
    <li className="search-result">
      <div className="between">
        <button className="session-name" onClick={() => onSelect(s.id)}>
          <span>{s.title || `会话 ${shortId(s.id)}`}</span>
        </button>
        <span className="small muted">{number(item.hits)} 条消息匹配</span>
      </div>
      <div className="subline">
        {s.parentId && (s.relation === "fork" ? "分支 · " : "子 Agent · ")}
        {platformName(sessionPlatform(s))} · {s.project || "项目未识别"} · 最近活动 {date(s.updatedAt, true)}
      </div>
      {!item.excerpts.length && <p className="muted small">原始记录现在读不到，无法显示匹配的原文。</p>}
      {item.excerpts.map((hit) => (
        <div key={hit.ref}>
          <button className="search-excerpt" aria-expanded={open === hit.ref} title="查看上下文"
            onClick={() => setOpen(open === hit.ref ? "" : hit.ref)}>
            <span className="search-who">{who[hit.role]}</span>
            <span><Parts parts={hit.parts} /></span>
            <span className={open === hit.ref ? "rotate" : ""}><Icon name="chevron" size={14} /></span>
          </button>
          {open === hit.ref && <Context session={s.id} hit={hit.ref} query={query} />}
        </div>
      ))}
    </li>
  );
}

/** Find past sessions by what was said in them. */
export function SessionSearchPage({ initialQuery = "", scopeSelector, onSelect, changes = 0 }: {
  initialQuery?: string; scopeSelector?: React.ReactNode; onSelect: (id: string) => void;
  /** Goes up when the user edits or deletes a record. Searching on every monitor revision would reread transcripts every few seconds. */
  changes?: number;
}) {
  const [text, setText] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery.trim());
  const [platform, setPlatform] = useState("");
  const [days, setDays] = useState("");
  const [page, setPage] = useState(1);
  // Typing pinyin changes the field before a word is chosen.
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    if (composing) return;
    const timer = setTimeout(() => { setQuery(text.trim()); }, 300);
    return () => clearTimeout(timer);
  }, [text, composing]);
  const from = useMemo(() => (days ? new Date(Date.now() - Number(days) * 86_400_000).toISOString() : ""), [days]);
  const filter = new URLSearchParams({ q: query, ...(platform && { platform }), ...(from && { from }) }).toString();
  const lastFilter = useRef(filter);
  const current = lastFilter.current === filter ? page : 1;
  useEffect(() => {
    lastFilter.current = filter;
    setPage(1);
  }, [filter]);
  // An empty query still reports how far the index is.
  const result = useResource<Result>(`/api/search?${filter}&page=${current}`, changes);
  const { data, error, refresh } = result;
  // Deleting the only result on the last page leaves that page empty.
  useEffect(() => {
    if (data && !data.items.length && data.total && data.page > 1) setPage(Math.ceil(data.total / data.pageSize));
  }, [data]);
  const building = data?.index.state === "building";
  useEffect(() => {
    if (!building) return;
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [building, refresh]);
  return (
    <>
      <div className="page-heading">
        <div className="task-heading"><h1>搜索对话</h1>{scopeSelector}</div>
      </div>
      <Panel>
        <div className="filters">
          <div className="filter-line">
            <label className="search-input">
              <Icon name="search" size={18} />
              <input autoFocus aria-label="搜索对话内容" placeholder="输入聊过的内容，例如报错、文件名…" value={text} maxLength={200}
                onChange={(e) => setText(e.target.value)}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={() => setComposing(false)} />
            </label>
            <select aria-label="平台筛选" value={platform} onChange={(e) => setPlatform(e.target.value)}>
              <option value="">全部平台</option>
              <option value="codex">Codex</option>
              <option value="claude-code">Claude Code</option>
            </select>
            <select aria-label="时间筛选" value={days} onChange={(e) => setDays(e.target.value)}>
              {periods.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
        </div>
        {building && (
          <p className="notice" role="status">正在为历史会话建立索引（{data!.index.percent}%），完成前结果可能不全。</p>
        )}
        {data?.index.state === "error" && (
          <p className="notice warning" role="status">搜索索引更新失败，结果可能不全。采集到新记录时会自动重试。</p>
        )}
        {error && <ErrorBox message={error} onRetry={refresh} />}
        {!query ? (
          <Empty icon="search" title="按聊过的内容找会话"
            description="搜索你和 Codex、Claude Code 说过的话。多个关键词用空格隔开，完整短语加英文双引号。工具的参数和输出不在搜索范围内。" />
        ) : !data ? (
          !error && <Loading />
        ) : data.items.length ? (
          <>
            <div className="list-summary"><span>共 {number(data.total)} 个会话</span></div>
            <ul className="search-results">
              {data.items.map((item) => <ResultRow key={item.session.id} item={item} query={query} onSelect={onSelect} />)}
            </ul>
            {data.total > data.pageSize && (
              <div className="pagination">
                <span>第 {data.page} / {Math.ceil(data.total / data.pageSize)} 页</span>
                <div className="actions">
                  <Button disabled={data.page === 1} onClick={() => setPage(data.page - 1)}>上一页</Button>
                  <Button disabled={data.page * data.pageSize >= data.total} onClick={() => setPage(data.page + 1)}>下一页</Button>
                </div>
              </div>
            )}
          </>
        ) : (
          <Empty icon="search" title={data.searchable ? "没有找到聊过这些内容的会话" : "请输入文字或数字"}
            description={data.searchable ? "可以减少关键词，或换一个当时可能用过的说法。" : undefined} />
        )}
      </Panel>
    </>
  );
}
