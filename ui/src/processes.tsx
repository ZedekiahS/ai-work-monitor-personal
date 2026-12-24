import { useEffect, useState } from "react";
import type { GroupId, Leftover, ProcessEntry, ProcessGroup, ProcessReport, ToolId } from "../../server/process-usage";
import { date, relativeTime, useResource } from "./api";
import { Button, Empty, ErrorBox, Panel } from "./components";

const refreshMs = 10_000;
/** This many copies under one tool usually means finished sessions did not clean up. */
const manyCopies = 3;
const toolNames: Record<ToolId, string> = { codex: "Codex", "claude-desktop": "Claude 桌面版", "claude-code": "Claude Code" };
const groupNames: Record<GroupId, string> = { ...toolNames, mcp: "MCP 服务", commands: "AI 启动的命令" };
const kindNames: Record<Leftover["kind"], string> = { mcp: "MCP 服务", tool: "AI 工具", command: "AI 启动的命令" };

export function memoryText(bytes: number) {
  const mb = bytes / 1024 ** 2;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}
const cpuText = (value: number) => `${value.toFixed(1)}%`;
const share = (value: number, total: number) => `${(value / total * 100).toFixed(1)}%`;
const entryName = (entry: ProcessEntry) => entry.name === "desktop" ? "桌面应用" : entry.name;
const ownerName = (owner: string | null) => owner === null ? "启动它的程序已退出"
  : `由 ${toolNames[owner as ToolId] ?? owner} 启动`;

function EntryRow({ group, entry }: { group: ProcessGroup; entry: ProcessEntry }) {
  const mcp = group.id === "mcp", count = entry.processes.length;
  const details = [
    mcp || group.id === "commands" ? ownerName(entry.owner) : "",
    mcp && entry.copies > 1 ? `${entry.copies} 份` : "",
    count > 1 ? `${count} 个进程` : "",
  ].filter(Boolean).join(" · ");
  return <li><details className="process-entry">
    <summary>
      <span className="process-name"><strong>{entryName(entry)}</strong>{details && <small>{details}</small>}
        {mcp && entry.owner && entry.copies >= manyCopies && <small className="amber">重复开了 {entry.copies} 份，可能是旧会话没有清理</small>}
      </span>
      <span>{cpuText(entry.cpu)}</span><span>{memoryText(entry.memory)}</span>
    </summary>
    <ul className="process-pids">{entry.processes.map(item => <li key={item.pid}>
      <span>PID {item.pid}{item.startedAt && <small> · {date(item.startedAt, true)} 启动</small>}</span>
      <span>{cpuText(item.cpu)}</span><span>{memoryText(item.memory)}</span>
    </li>)}</ul>
  </details></li>;
}

function Leftovers({ report }: { report: ProcessReport }) {
  const items = report.leftovers, total = items.reduce((sum, item) => sum + item.memory, 0);
  const manager = report.platform === "darwin" ? "活动监视器" : "任务管理器的「详细信息」";
  return <Panel title="可能残留的后台进程"
    subtitle={items.length ? `${items.length} 项，共占用 ${memoryText(total)} 内存` : undefined}>
    {items.length ? <>
      <p className="muted">启动它们的程序已经退出，它们还在运行。如果是你特意留在后台的，可以忽略；不需要的，可在{manager}中按 PID 结束。</p>
      <div className="table-wrap"><table>
        <thead><tr><th>名称</th><th>PID</th><th>启动时间</th><th>CPU</th><th>内存</th></tr></thead>
        <tbody>{items.map(item => <tr key={item.pid}>
          <td><strong>{item.name}</strong><br/><small className="muted">{kindNames[item.kind]}{item.count > 1 && ` · 含 ${item.count} 个进程`}</small></td>
          <td>{item.pid}</td>
          <td title={date(item.startedAt)}>{relativeTime(item.startedAt)}</td>
          <td>{cpuText(item.cpu)}</td><td>{memoryText(item.memory)}</td>
        </tr>)}</tbody>
      </table></div>
    </> : <p className="muted">没有发现。</p>}
  </Panel>;
}

export function ProcessesPage() {
  const { data, error, loading, refresh } = useResource<ProcessReport>("/api/processes");
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, refreshMs);
    return () => window.clearInterval(timer);
  }, [paused, refresh]);
  const running = data?.groups.filter(group => group.count) ?? [];
  return <div className="processes-page">
    <header className="page-heading"><div><h1>电脑占用</h1>
      <p>Codex、Claude 和 MCP 服务正在使用的 CPU 和内存</p></div>
      <div className="actions">
        <Button onClick={() => setPaused(!paused)}>{paused ? "继续自动刷新" : "暂停自动刷新"}</Button>
        <Button icon="refresh" disabled={loading} onClick={refresh}>刷新</Button>
      </div>
    </header>
    {error && <ErrorBox message={error} onRetry={refresh}/>}
    {!data && !error && <p role="status">正在读取本机进程，第一次需要几秒…</p>}
    {data && <>
      <div className="metric-grid process-metrics">
        <div className="metric"><span>内存合计</span><strong>{memoryText(data.memory)}</strong>
          <small>占本机 {memoryText(data.totalMemory)} 的 {share(data.memory, data.totalMemory)}</small></div>
        <div className="metric"><span>CPU 合计</span><strong>{cpuText(data.cpu)}</strong>
          <small>占整机 {data.cores} 个逻辑核心的比例</small></div>
        <div className="metric"><span>可能残留</span><strong>{data.leftovers.length}</strong>
          <small>{data.leftovers.length ? "详见下方列表" : "没有发现残留进程"}</small></div>
      </div>
      {data.leftovers.length > 0 && <Leftovers report={data}/>}
      <Panel title="各部分占用" subtitle="点开一行可查看进程编号和启动时间">
        {running.length ? <div className="process-groups">
          <div className="process-columns" aria-hidden="true"><span/><span>CPU</span><span>内存</span></div>
          {running.map(group => <section key={group.id} aria-label={groupNames[group.id]}>
            <div className="process-group"><h3>{groupNames[group.id]}</h3>
              <span>{cpuText(group.cpu)}</span><span>{memoryText(group.memory)}</span></div>
            <ul>{group.entries.map(entry => <EntryRow key={JSON.stringify([entry.name, entry.owner])} group={group} entry={entry}/>)}</ul>
          </section>)}
        </div> : <Empty icon="processes" title="没有正在运行的 AI 工具" description="打开 Codex 或 Claude 后，这里会显示它们的占用。"/>}
      </Panel>
      <p className="muted process-note">
        更新于 {date(data.sampledAt)}，打开本页时每 10 秒更新一次，离开后不再读取。
        {data.platform === "darwin" && "CPU 按整机计算，活动监视器按单个核心计算，所以那边的数字会更大。"}
        本平台自己启动的检测进程不计入。
      </p>
    </>}
  </div>;
}
