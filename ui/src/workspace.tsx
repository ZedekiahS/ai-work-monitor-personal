import { useEffect, useRef, useState } from "react";
import { compact, number, useResource, type Overview } from "./api";
import { Icon } from "./components";
import { useAppPreferences } from "./app-preferences";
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
  { id: "settings", title: "监控设置", description: "采集频率 数据来源 额度提醒 休息提醒 预算 免打扰" },
];

const appSettings = {
  id: "app-settings", title: "应用设置", icon: "settings",
  description: "开机自启 开机启动 登录时启动 关闭窗口 托盘 启动页面 演示模式 缩放 存储 缓存 工具管理 隐藏 排序 更新",
};

export const tools = [
  {
    id: "environment",
    title: "环境检查",
    icon: "environment",
    description: "检查日志目录、采集状态和本机 CLI",
  },
  {
    id: "space",
    title: "空间清理",
    icon: "space",
    description: "只读扫描项目磁盘占用，隔离与恢复文件",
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
    description: "按项目预览和导入本地 Skills",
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
    description: "检查 Codex 模型切换迹象，对比模型表现",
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
    description: "用 GPT 娘和 Claude 娘显示 AI 状态",
  },
] as const;

function useToolList() {
  const { prefs, update, saving } = useAppPreferences();
  // Drop retired IDs, keep each tool once and append new tools in their default order.
  const ids = new Set([...prefs.toolOrder, ...tools.map(tool => tool.id)]);
  const all = Array.from(ids, id => tools.find(tool => tool.id === id)).filter(tool => tool !== undefined);
  const visible = all.filter(tool => !prefs.hiddenTools.includes(tool.id));
  return { all, visible, update, saving };
}

export function ToolOrderSettings() {
  const { all, visible, update, saving } = useToolList();
  const [drag, setDrag] = useState<{ from: number; over: number } | null>(null);
  const isDefault = visible.length === tools.length && all.every((tool, i) => tool === tools[i]);
  function move(from: number, to: number) {
    if (saving || from === to || to < 0 || to >= all.length) return;
    const order = all.map(tool => tool.id);
    order.splice(to, 0, ...order.splice(from, 1));
    void update({ toolOrder: order });
  }
  return <section className="app-pref-section tool-order" aria-label="工具管理">
    <div className="between">
      <h2>工具管理</h2>
      <button type="button" className="text-button" disabled={saving || isDefault}
        onClick={() => void update({ toolOrder: [], hiddenTools: [] })}>
        <Icon name="refresh" size={14}/>恢复默认
      </button>
    </div>
    <p>拖动调整首页和侧栏顺序。隐藏的工具仍可通过搜索打开。</p>
    <ol aria-label="工具顺序">
      {all.map((tool, i) => {
        const shown = visible.includes(tool);
        const insert = drag && drag.over === i && drag.from !== i;
        return <li key={tool.id} className={`tool-${tool.id}`}
          data-insert={insert ? (drag.from < i ? "after" : "before") : undefined}
          data-hidden={!shown || undefined}
          onDragOver={event => {
            if (!drag || saving) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            if (drag.over !== i) setDrag({ ...drag, over: i });
          }}
          onDrop={event => {
            if (!drag) return;
            event.preventDefault();
            move(drag.from, i);
            setDrag(null);
          }}>
          <div className="tool-grip" title="拖动排序" draggable={!saving}
            onDragStart={event => {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("application/x-aiwm-tool", tool.id);
              setDrag({ from: i, over: i });
            }} onDragEnd={() => setDrag(null)}>
            <Icon name={tool.icon} size={18}/>{tool.title}
          </div>
          {[-1, 1].map(step => {
            const direction = step < 0 ? "上移" : "下移";
            return <button key={step} type="button" className="icon-button" title={direction}
              aria-label={direction + tool.title} aria-disabled={saving || !all[i + step]}
              onClick={() => move(i, i + step)}>
              <Icon name="chevron" size={16}/>
            </button>;
          })}
          <input className="login-switch" type="checkbox" role="switch" aria-label={"显示" + tool.title}
            aria-disabled={saving} checked={shown} onChange={event => {
              if (saving) return;
              const checked = event.currentTarget.checked;
              const hiddenTools = all.filter(item => item === tool ? !checked : !visible.includes(item));
              void update({ hiddenTools: hiddenTools.map(item => item.id) });
            }}/>
        </li>;
      })}
    </ol>
  </section>;
}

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
  const { all, visible } = useToolList();
  const { prefs: { presentation } } = useAppPreferences();
  const collapseLabel = collapsed ? "展开侧栏" : "收起侧栏";
  useEffect(() => {
    if (presentation) return;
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
  }, [presentation]);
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
      {monitor.map(link)}
    </div>
    {visible.length > 0 && <div className="nav-group" role="group" aria-label="管理工具">
      <p>管理工具</p>
      {visible.map(link)}
    </div>}
  </>;
  return <>
    <nav className="tool-rail" aria-label="工具导航">
      {brand}
      {search}
      <div className="nav-body">{links}</div>
      <div className="rail-footer">
        {link(appSettings)}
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
        {link(appSettings)}
      </nav>
    </dialog>}
    {searching && <QuickJump items={[home, ...monitor, { id: "history", title: "任务历史", icon: "history" },
      { id: "search", title: "搜索对话", icon: "search", description: "全文搜索 会话内容 聊天记录" }, ...all, appSettings]}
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
  const { visible } = useToolList();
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
      <div className="actions">
        <h2>管理工具</h2>
        <a className="text-button" href="#app-settings?section=tools" aria-label="编辑工具列表">编辑</a>
      </div>
      {visible.length > 0 && <div className="view-switch" role="group" aria-label="工具布局">
        {["网格视图", "列表视图"].map((label, i) => (
          <button key={label} aria-label={label} title={label} aria-pressed={list === !!i}
            onClick={() => { setList(!!i); localStorage.setItem("aiwm-tools-view", i ? "list" : "grid"); }}>
            <Icon name={i ? "list" : "tools"} size={16} />
          </button>
        ))}
      </div>}
    </div>
    {!visible.length ? <p className="muted">所有工具已隐藏，点击「编辑」重新显示。</p> :
    <div className={list ? "tool-cards list-view" : "tool-cards"}>
      {visible.map(tool => (
        <a key={tool.id} className={`tool-card tool-${tool.id}`} href={"#" + tool.id}>
          <span className="tool-card-icon"><Icon name={tool.icon} size={24} /></span>
          <h3>{tool.title}</h3>
          <p>{tool.description}</p>
          <Icon name="arrow" size={18} />
        </a>
      ))}
    </div>}
    <footer className="home-footer"><Icon name="shield" size={15} /> 本机工作区 <span>AI Work Monitor v{version}</span></footer>
  </main>;
}
