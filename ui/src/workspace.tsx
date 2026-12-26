import { useEffect, useRef, useState } from "react";
import { compact, number, useResource, type Overview } from "./api";
import { Icon } from "./components";
import { MonitorArt } from "./monitor-art";
import { collectionStatus } from "./observation";
import { version } from "../../package.json";

export const navigation = [
  { id: "overview", title: "总览", description: "AI Monitor 监控" },
  { id: "live", title: "任务" },
  { id: "usage", title: "用量与额度", description: "Token 趋势 报表 热力图 耗额度排行" },
  { id: "processes", title: "电脑占用", description: "Codex Claude MCP CPU 内存 残留进程" },
  { id: "accounts", title: "账号与设备" },
  { id: "company", title: "公司空间" },
  { id: "settings", title: "监控设置" },
];

export const tools = [
  {
    id: "environment",
    title: "环境检查",
    icon: "environment",
    description: "检查日志目录、采集状态和本机 CLI",
  },
  {
    id: "instructions",
    title: "项目指令",
    icon: "instructions",
    description: "对比和编辑各 Agent 的项目规则",
  },
  {
    id: "skills",
    title: "我的 Skills",
    icon: "skills",
    description: "按项目浏览、预览和导入本地 Skills",
  },
  {
    id: "mcp",
    title: "MCP 管理",
    icon: "mcp",
    description: "管理 Codex 和 Claude 的 MCP 服务",
  },
  {
    id: "model-test",
    title: "模型测试",
    icon: "radar",
    description: "查 Codex 有没有换模型，看各家强项",
  },
  {
    id: "references",
    title: "只读会话引用",
    icon: "conversation",
    description: "跨 Agent 查找和引用项目历史消息",
  },
  {
    id: "migration",
    title: "环境备份与迁移",
    icon: "archive",
    description: "迁移项目指令、Skills 和 MCP 清单",
  },
  {
    id: "pet",
    title: "桌宠",
    icon: "pet",
    description: "让 GPT 娘和 Claude 娘在桌面演出 AI 的状态",
  },
] as const;

const home = { id: "home", title: "我的工具", icon: "tools" };
const logo = new URL("../../desktop/assets/icon.png", import.meta.url).href;
type Destination = { id: string; title: string; icon: string; description?: string };

function QuickJump({ items, onClose }: { items: Destination[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const matches = items.filter((item) =>
    [item.title, item.id, item.description].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, query]);
  function go(id: string) {
    dialog.current?.close();
    location.hash = id;
  }
  return (
    <dialog className="quick-jump" ref={dialog} aria-label="快速打开" onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className="jump-search">
        <Icon name="search" />
        <input autoFocus placeholder="搜索工具或页面" aria-label="搜索工具或页面" role="combobox"
          aria-expanded="true" aria-controls="jump-results" aria-autocomplete="list"
          aria-activedescendant={matches[index] && "jump-" + matches[index].id}
          value={query} onChange={e => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || !matches.length) return;
            if (e.key === "Enter" && matches[index]) go(matches[index].id);
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setIndex((index + step + matches.length) % matches.length);
            }
          }} />
        <button className="icon-button" aria-label="关闭搜索" onClick={() => dialog.current?.close()}><Icon name="close" size={17}/></button>
      </div>
      <div id="jump-results" role="listbox" aria-label="可打开的页面">
        {matches.map((item, i) => (
          <button role="option" aria-selected={index === i} tabIndex={-1} id={"jump-" + item.id}
            key={item.id} onClick={() => go(item.id)}>
            <Icon name={item.icon} size={18} />{item.title}
            {index === i && <Icon name="forward" size={16} />}
          </button>
        ))}
        {!matches.length && <p role="status">找不到匹配的工具，试试其他关键词。</p>}
      </div>
    </dialog>
  );
}

export function WorkspaceNav({ current, companyEnabled, collapsed, onToggle }: {
  current: string; companyEnabled: boolean; collapsed: boolean; onToggle: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const mobileNav = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (drawerOpen) mobileNav.current?.showModal();
  }, [drawerOpen]);
  const monitor = navigation.filter(item => item.id !== "company" || companyEnabled || current === "company")
    .map(item => ({ ...item, icon: item.id }));
  const settings = monitor.find(item => item.id === "settings")!;
  const pages = monitor.filter(item => item !== settings);
  const collapseLabel = collapsed ? "展开侧栏" : "收起侧栏";
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        const target = event.target as HTMLElement | null;
        if (event.defaultPrevented || event.isComposing || target?.isContentEditable ||
          target?.closest?.('input, textarea, select, [role="textbox"]')) return;
        if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
        event.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  const link = (item: Destination) => (
    <a className={monitor.some(page => page.id === item.id) ? "monitor-link" : "tool-link"}
      href={"#" + item.id} key={item.id} title={item.title} aria-label={item.title}
      onClick={() => mobileNav.current?.close()}
      aria-current={(current === "history" || current === "search" ? "live" : current) === item.id ? "page" : undefined}>
      <Icon name={item.icon} size={18} />
      <span>{item.title}</span>
    </a>
  );
  const brand = <a className="workspace-brand" href="#home" aria-label="AI Work Monitor 首页" onClick={() => mobileNav.current?.close()}>
    <img src={logo} alt="" width="30" height="30" /><span>AI Work Monitor</span>
  </a>;
  const search = <button className="workspace-search" aria-label="搜索工具" aria-keyshortcuts="Control+k Meta+k"
    title="搜索工具" onClick={() => { mobileNav.current?.close(); setSearching(true); }}>
    <Icon name="search" size={16} /><span>搜索工具</span>
    <kbd>{/Mac/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>
  </button>;
  const links = <>
    {link(home)}
    <div className="nav-group" role="group" aria-label="AI Monitor">
      <p>AI Monitor</p>
      {pages.map(link)}
    </div>
    <div className="nav-group" role="group" aria-label="管理工具">
      <p>管理工具</p>
      {tools.map(link)}
    </div>
  </>;
  return <>
    <nav className="tool-rail" aria-label="工具导航">
      {brand}
      {search}
      <div className="nav-body">{links}</div>
      <div className="rail-footer">
        {link(settings)}
        <button className="icon-button" aria-label={collapseLabel} aria-expanded={!collapsed} title={collapseLabel} onClick={onToggle}>
          <Icon name="rail" size={17}/>
        </button>
      </div>
    </nav>
    <div className="mobile-bar">
      <button className="icon-button" onClick={() => setDrawerOpen(true)} aria-label="打开导航"><Icon name="menu" /></button>
      {brand}{search}
    </div>
    {drawerOpen && <dialog ref={mobileNav} className="mobile-nav" aria-label="工具导航" onClose={() => setDrawerOpen(false)}
      onClick={event => { if (event.target === event.currentTarget) mobileNav.current?.close(); }}>
      <nav>
        <div className="between">{brand}
          <button className="icon-button" aria-label="关闭导航" onClick={() => mobileNav.current?.close()}><Icon name="close"/></button>
        </div>
        {links}
        {link(settings)}
      </nav>
    </dialog>}
    {searching && <QuickJump items={[home, ...pages, { id: "history", title: "任务历史", icon: "history" },
      { id: "search", title: "搜索对话", icon: "search", description: "全文搜索 会话内容 聊天记录" }, ...tools, settings]}
      onClose={() => setSearching(false)} />}
  </>;
}

function MonitorSummary({ monitor }: { monitor: string }) {
  const { data, error, refresh } = useResource<Overview>("/api/overview");
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, 15000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);
  const snapshot = error ? null : data;
  const usage = snapshot?.todayUsage?.total;
  const activity = snapshot?.activity;
  const qualifier = snapshot?.todayUsageUncertain ? "至少 " : "";
  const { active, issues } = collectionStatus(snapshot?.sources ?? []);
  const status = error ? "连接中断" : !snapshot ? "连接中"
    : issues.length ? `${issues.length} 个来源需检查`
    : active.length ? "监控已启用" : "未启用采集";
  return (
    <section className="monitor-summary" aria-labelledby="monitor-name">
      <MonitorArt />
      <div className="summary-heading">
        <h2 id="monitor-name">AI Monitor</h2>
        <span className={issues.length || error ? "amber" : active.length ? "connected" : ""}>{status}</span>
      </div>
      <div className="summary-links">
        <a href="#usage" title={usage == null ? undefined : qualifier + number(usage) + " Token"}>
          <span>今日 Token{qualifier && " · 至少"}</span><strong>{compact(usage)}</strong>
        </a>
        <a href="#live"><span>正在运行</span><strong>{snapshot ? snapshot.states.running ?? 0 : "—"}</strong></a>
        <a href="#live"><span>待处理</span><strong>{activity ? activity.waitingCount + activity.failedCount : "—"}</strong></a>
      </div>
      <a className="tool-card tool-monitor" href={"#" + (monitor || "overview")}>
        打开监控 <Icon name="forward" size={17} />
      </a>
    </section>
  );
}

export function MyTools({ monitor }: { monitor: string }) {
  const [list, setList] = useState(() => localStorage.getItem("aiwm-tools-view") === "list");
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setToday(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);
  return <main className="tool-home" id="main" tabIndex={-1}>
    <div className="home-heading">
      <h1>我的工具</h1>
      <span><Icon name="calendar" size={16}/>{today.toLocaleDateString("zh-CN", {
        year: "numeric", month: "long", day: "numeric", weekday: "long",
      })}</span>
    </div>
    <MonitorSummary monitor={monitor} />
    <div className="directory-heading">
      <h2>管理工具</h2>
      <div className="view-switch" role="group" aria-label="工具布局">
        {["网格视图", "列表视图"].map((label, i) => (
          <button key={label} aria-label={label} title={label} aria-pressed={list === !!i}
            onClick={() => { setList(!!i); localStorage.setItem("aiwm-tools-view", i ? "list" : "grid"); }}>
            <Icon name={i ? "list" : "tools"} size={16} />
          </button>
        ))}
      </div>
    </div>
    <div className={list ? "tool-cards list-view" : "tool-cards"}>
      {tools.map(tool => (
        <a key={tool.id} className={`tool-card tool-${tool.id}`} href={"#" + tool.id}>
          <span className="tool-card-icon"><Icon name={tool.icon} size={24} /></span>
          <h3>{tool.title}</h3>
          <p>{tool.description}</p>
          <Icon name="arrow" size={18} />
        </a>
      ))}
    </div>
    <footer className="home-footer"><Icon name="shield" size={15} /> 本机工作区 <span>AI Work Monitor v{version}</span></footer>
  </main>;
}
