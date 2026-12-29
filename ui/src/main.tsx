import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  date,
  mutate,
  useResource,
  type Accounts,
  type Source,
  type Scan,
} from "./api";
import { Button, Empty, ErrorBox, Icon } from "./components";
import { SessionBrowser, SessionDetail } from "./sessions";
import { SessionSearchPage } from "./session-search";
import { AccountsPage, OverviewPage, SettingsPage, UsagePage } from "./pages";
import { EmployeeConnector } from "./sync";
import { EnvironmentPage } from "./environment";
import { ProjectInstructionsPage } from "./project-instructions";
import { SkillsPage } from "./skills";
import { McpPage } from "./mcp";
import { ProcessesPage } from "./processes";
import { ModelTestPage } from "./model-test";
import { SpaceCleanupPage } from "./space-cleanup";
import { SessionReferencesPage } from "./session-references";
import { EnvironmentMigrationPage } from "./environment-migration";
import { UsageWidget } from "./widget";
import { PetWindow } from "./pet";
import { PetTalkWindow } from "./pet-talk";
import { PetPage } from "./pet-page";
import { UpdateBanner } from "./update";
import { AppPreferencesProvider, useAppPreferences } from "./app-preferences";
import { AppSettingsPage, PresentationScreen } from "./app-settings";
import { MyTools, WorkspaceNav, navigation, tools } from "./workspace";

const isMonitor = (id: string) =>
  id === "history" || id === "search" || navigation.some((item) => item.id === id);
function readRoute(previousMonitor = "", visitedInstructions = false) {
  const hash = location.hash.slice(1);
  const id = hash.split("?")[0];
  if (isMonitor(id)) return { tool: "monitor", monitor: hash, hash, visitedInstructions };
  return {
    tool: id === "app-settings" || tools.some((item) => item.id === id) ? id : "home",
    monitor: previousMonitor,
    visitedInstructions: visitedInstructions || id === "instructions",
    hash,
  };
}
function navigate(hash: string) {
  location.hash = hash;
}
function taskScope(value: string | null) {
  return value === "live" || value === "history" ? value : undefined;
}
function EnvironmentTool({ hash }: { hash: string }) {
  const source = useResource<{ sources: Source[] }>("/api/sources");
  const query = new URLSearchParams(hash.split("?")[1]);
  const from = taskScope(query.get("from"));
  const initialSourceId = query.get("source") || "";
  const openSourceSettings = (sourceId: string) => {
    const context = new URLSearchParams();
    if (from) context.set("from", from);
    if (sourceId) context.set("source", sourceId);
    // Back from settings should reopen the source chosen in Doctor.
    const doctorHash = context.size ? `environment?${context}` : "environment";
    if (hash !== doctorHash) {
      window.history.replaceState(window.history.state, "", `#${doctorHash}`);
    }
    context.set("section", "sources");
    navigate(`settings?${context}`);
  };
  return (
    <main id="main" tabIndex={-1}>
      {source.error && (
        <ErrorBox message={source.error} onRetry={source.refresh} />
      )}
      {!source.data && !source.error && <p role="status">正在读取采集来源…</p>}
      {source.data && (
        <EnvironmentPage
          sources={source.data.sources}
          initialSourceId={initialSourceId}
          onReturn={from ? () => navigate(from) : undefined}
          onSourceSettings={openSourceSettings}
        />
      )}
    </main>
  );
}
function Platform() {
  const { prefs: { presentation } } = useAppPreferences();
  const [route, setRoute] = useState(() => readRoute());
  const [companyEnabled, setCompanyEnabled] = useState(
    () =>
      localStorage.getItem("aiwm-company-visible") === "true" ||
      location.hash === "#company",
  );
  const enableCompany = () => {
    localStorage.setItem("aiwm-company-visible", "true");
    setCompanyEnabled(true);
    navigate("company");
  };
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("aiwm-rail") === "compact");
  useEffect(() => {
    const change = () => setRoute((previous) => readRoute(previous.monitor, previous.visitedInstructions));
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useLayoutEffect(() => {
    document.getElementById("main")?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    const title = route.tool === "app-settings" ? "应用设置" :
      tools.find((tool) => tool.id === route.tool)?.title || "我的工具";
    document.title = presentation ? "AI Work Monitor · 演示模式" :
      route.tool === "monitor"
        ? `${navigation.find((item) => item.id === route.monitor.split("?")[0])?.title || "任务"} · AI Monitor`
        : title;
  }, [route, presentation]);
  return <>
    {presentation && <PresentationScreen />}
    <div
      hidden={presentation}
      inert={presentation}
      className={`app-shell platform-shell ${collapsed ? "rail-compact" : ""}`}
    >
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        跳至主要内容
      </a>
      <WorkspaceNav
        current={route.tool === "monitor" ? route.monitor.split("?")[0] : route.tool}
        companyEnabled={companyEnabled}
        collapsed={collapsed}
        onToggle={() => {
          setCollapsed(!collapsed);
          localStorage.setItem("aiwm-rail", collapsed ? "full" : "compact");
        }}
      />
      <UpdateBanner />
      {route.tool === "app-settings" && (
        <div className="platform-content">
          <AppSettingsPage section={new URLSearchParams(route.hash.split("?")[1]).get("section") ?? undefined} />
        </div>
      )}
      {route.tool === "home" && (
        <div className="platform-content">
          <MyTools monitor={route.monitor} />
        </div>
      )}
      {route.tool === "environment" && (
        <div className="platform-content">
          <EnvironmentTool hash={route.hash} />
        </div>
      )}
      {route.tool === "space" && (
        <div className="platform-content">
          <main id="main" tabIndex={-1}><SpaceCleanupPage /></main>
        </div>
      )}
      {route.visitedInstructions && (
        <div className="platform-content" hidden={route.tool !== "instructions"}>
          <main id={route.tool === "instructions" ? "main" : undefined} tabIndex={-1}>
            <ProjectInstructionsPage />
          </main>
        </div>
      )}
      {route.tool === "skills" && (
        <div className="platform-content">
          <main id="main" tabIndex={-1}><SkillsPage /></main>
        </div>
      )}
      {route.tool === "mcp" && (
        <div className="platform-content">
          <main id="main" tabIndex={-1}><McpPage /></main>
        </div>
      )}
      {route.tool === "model-test" && (
        <div className="platform-content">
          <main id="main" tabIndex={-1}><ModelTestPage /></main>
        </div>
      )}
      {route.tool === "migration" && (
        <div className="platform-content">
          <main id="main" tabIndex={-1}><EnvironmentMigrationPage /></main>
        </div>
      )}
      {route.tool === "pet" && (
        <div className="platform-content">
          <main id="main" tabIndex={-1}><PetPage /></main>
        </div>
      )}
      {route.tool === "references" && (
        <div className="platform-content">
          <main id="main" tabIndex={-1}><SessionReferencesPage /></main>
        </div>
      )}
      {route.monitor && (
        <Monitor route={route.monitor} visible={route.tool === "monitor"} onEnableCompany={enableCompany} />
      )}
    </div>
  </>;
}
function Monitor({ route, visible, onEnableCompany }: { route: string; visible: boolean; onEnableCompany: () => void }) {
  const [page, search] = route.split("?");
  const query = new URLSearchParams(search);
  const showSources = page === "settings" && query.get("section") === "sources";
  const returnToTasks = showSources ? taskScope(query.get("from")) : undefined;
  // Source settings is part of this task's round trip. Keep its list and page in memory.
  const tasks = taskScope(page) ?? returnToTasks;
  const [revision, setRevision] = useState(0),
    [recordChanges, setRecordChanges] = useState(0),
    [online, setOnline] = useState(false),
    [selected, setSelected] = useState<string | null>(null),
    [toast, setToast] = useState<{ text: string; error: boolean } | null>(null),
    [notificationsOpen, setNotifications] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectionOrigin = useRef<HTMLElement | null>(null);
  const openSession = (id: string) => {
    if (!selected)
      selectionOrigin.current = document.activeElement as HTMLElement;
    setSelected(id);
  };
  const closeSession = () => {
    setSelected(null);
    requestAnimationFrame(() => selectionOrigin.current?.focus());
  };
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  const notify = useCallback((text: string, error = false) => {
    setToast({ text, error });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 6000);
  }, []);
  const account = useResource<Accounts>("/api/accounts", revision),
    source = useResource<{ sources: Source[]; scan: Scan }>(
      "/api/sources",
      revision,
    ),
    notifications = useResource<{
      items: {
        id: string;
        title: string;
        body: string;
        createdAt: string;
        sessionId?: string;
      }[];
    }>("/api/notifications", revision);
  useEffect(() => {
    if (!visible) {
      setNotifications(false);
      setSelected(null);
      return;
    }
    refresh();
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const es = new EventSource("/api/events", { withCredentials: true });
    es.onopen = () => setOnline(true);
    es.onerror = () => setOnline(false);
    es.onmessage = () => {
      if (!debounce)
        debounce = setTimeout(() => {
          refresh();
          debounce = null;
        }, 500);
    };
    const fallback = setInterval(refresh, 5000);
    return () => {
      es.close();
      clearInterval(fallback);
      if (debounce) clearTimeout(debounce);
    };
  }, [refresh, visible]);
  const requested = visible && page === "live" ? query.get("session") : null;
  useEffect(() => {
    if (!requested) return;
    openSession(requested);
    // Used up, so that asking for the same task again opens it again.
    location.replace("#live");
  }, [requested]);
  const current = navigation.find(
    (n) => n.id === (page === "history" || page === "search" ? "live" : page),
  )!;
  const props = { revision, notify, onChanged: refresh };
  const scopeSelector = (
    <div className="segmented" role="group" aria-label="任务范围">
      {[["live", "当前"], ["history", "历史"], ["search", "搜索对话"]].map(([id, label]) => (
        <button key={id} aria-pressed={(tasks ?? page) === id} onClick={() => navigate(id)}>{label}</button>
      ))}
    </div>
  );
  return (
    <div className="monitor-workspace" hidden={!visible}>
      <div className="platform-content">
        <header className="topbar">
          <div className="breadcrumbs">
            <span>AI Monitor</span>
            <Icon name="chevron" size={12} />
            <strong>{current.title}</strong>
          </div>
          <div className="topbar-actions">
            <span className="local-only">
              <span className={`status-dot ${online ? "" : "offline"}`} />
              {online ? "本机监控已连接" : "正在重连本机监控"}
            </span>
            <button
              className="icon-button notification-button"
              aria-label={`通知 ${notifications.data?.items.length || 0} 条`}
              aria-expanded={notificationsOpen}
              onClick={() => setNotifications((v) => !v)}
            >
              <Icon name="bell" />
              {!!notifications.data?.items.length && <i />}
            </button>
          </div>
        </header>
        {notificationsOpen && (
          <section className="notification-popover" aria-label="通知">
            <div className="between">
              <h2>待处理通知</h2>
              <button
                className="icon-button"
                aria-label="关闭通知"
                onClick={() => setNotifications(false)}
              >
                <Icon name="close" size={18} />
              </button>
            </div>
            {notifications.error && <ErrorBox message={notifications.error} />}{" "}
            {notifications.data?.items.length ? (
              notifications.data.items.map((n) => (
                <article key={n.id}>
                  <strong>{n.title}</strong>
                  <p>{n.body}</p>
                  <div className="between">
                    <small>{date(n.createdAt, true)}</small>
                    <div className="actions">
                      {n.sessionId && (
                        <Button
                          onClick={() => {
                            openSession(n.sessionId!);
                            setNotifications(false);
                          }}
                        >
                          查看
                        </Button>
                      )}
                      <Button
                        onClick={async () => {
                          try {
                            await mutate(
                              `/api/notifications/${encodeURIComponent(n.id)}/ack`,
                            );
                            refresh();
                          } catch (e) {
                            notify((e as Error).message, true);
                          }
                        }}
                      >
                        已知晓
                      </Button>
                    </div>
                  </div>
                </article>
              ))
            ) : (
              <Empty icon="bell" title="没有待处理通知" />
            )}
          </section>
        )}
        <main id={visible ? "main" : undefined} tabIndex={-1}>
          {account.error && (
            <ErrorBox message={account.error} onRetry={account.refresh} />
          )}
          {source.error && (
            <ErrorBox message={source.error} onRetry={source.refresh} />
          )}
          {page === "accounts" && !account.data && !account.error && (
            <p role="status">正在读取账号与设备…</p>
          )}
          {page === "overview" && (
            <OverviewPage
              {...props}
              onSelect={openSession}
              onNavigate={navigate}
              accounts={account.data}
            />
          )}{" "}
          {tasks && (
            <div hidden={page !== tasks}>
              <SessionBrowser
                {...props}
                live={tasks === "live"}
                scopeSelector={scopeSelector}
                onSearchText={(q) => navigate(`search?${new URLSearchParams({ q })}`)}
                visible={visible && page === tasks}
                onCheckSource={(id) =>
                  navigate(
                    `environment?${new URLSearchParams({ from: tasks, ...(id ? { source: id } : {}) })}`,
                  )
                }
                onSelect={openSession}
                accounts={account.data}
                sources={source.data?.sources}
              />
            </div>
          )}{" "}
          {page === "search" && (
            <SessionSearchPage key={search} initialQuery={query.get("q") ?? ""} scopeSelector={scopeSelector} onSelect={openSession} changes={recordChanges} />
          )}{" "}
          {page === "usage" && (
            <UsagePage revision={revision} accounts={account.data} notify={notify} onOpenSession={openSession} />
          )}{" "}
          {visible && page === "processes" && <ProcessesPage />}{" "}
          {page === "accounts" &&
            account.data &&
            source.data &&
            !account.error &&
            !source.error && (
              <AccountsPage
                {...props}
                accounts={account.data}
                sources={source.data?.sources || []}
                onEnableCompany={onEnableCompany}
              />
            )}{" "}
          {page === "company" && (
            <EmployeeConnector {...props} accounts={account.data} />
          )}{" "}
          {page === "settings" && (
            <SettingsPage
              {...props}
              showSources={visible && showSources}
              checkedSource={showSources ? query.get("source") ?? undefined : undefined}
              onReturnToTasks={returnToTasks ? () => navigate(returnToTasks) : undefined}
            />
          )}
        </main>
      </div>
      {selected && (
        <SessionDetail
          id={selected}
          revision={revision}
          onClose={closeSession}
          onSelect={openSession}
          notify={notify}
          onChanged={() => {
            refresh();
            setRecordChanges((v) => v + 1);
          }}
        />
      )}{" "}
      {toast && (
        <div
          className={`toast ${toast.error ? "error" : ""}`}
          role={toast.error ? "alert" : "status"}
        >
          <Icon name={toast.error ? "warning" : "check"} size={18} />
          <span>{toast.text}</span>
          <button
            className="icon-button"
            aria-label="关闭提示"
            onClick={() => setToast(null)}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
    </div>
  );
}

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: string }
> {
  state = { error: "" };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  render() {
    return this.state.error ? (
      <div className="fatal">
        <h1>界面遇到问题</h1>
        <p>请重新加载页面后再试。</p>
        <details>
          <summary>错误详情</summary>
          <pre>{this.state.error}</pre>
        </details>
        <Button onClick={() => location.reload()}>重新加载页面</Button>
      </div>
    ) : (
      this.props.children
    );
  }
}
export function App() {
  const query = new URLSearchParams(location.search), view = query.get("view");
  return (
    <ErrorBoundary>
      {view === "widget" ? (
        <UsageWidget />
      ) : view === "pet" ? (
        <PetWindow id={query.get("pet") === "claude" ? "claude" : "codex"} />
      ) : view === "pet-talk" ? (
        <PetTalkWindow />
      ) : (
        <AppPreferencesProvider><Platform /></AppPreferencesProvider>
      )}
    </ErrorBoundary>
  );
}
