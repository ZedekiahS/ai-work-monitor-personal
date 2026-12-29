import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useResource, type Overview } from "./api";
import { useAppPreferences } from "./app-preferences";
import { AppStorage } from "./app-storage";
import { Button, Icon } from "./components";
import { desktopBridge } from "./desktop";
import { LoginItemPanel } from "./login-item";
import { UpdateSettingsPanel } from "./update";
import { ToolOrderSettings } from "./workspace";

function Row({ title, children }: { title: string; children: ReactNode }) {
  return <label className="app-pref-row"><span>{title}</span>{children}</label>;
}
function Toggle({ title, field }: { title: string; field: "rememberWindow" | "restorePet" | "restoreWidget" }) {
  const { prefs, saving, update } = useAppPreferences();
  return <Row title={title}>
    <input type="checkbox" role="switch" className="login-switch" aria-label={title}
      checked={prefs[field]} disabled={saving}
      onChange={event => void update({ [field]: event.currentTarget.checked })} />
  </Row>;
}
function GeneralSettings() {
  const { prefs, saving, update } = useAppPreferences();
  return <>
    <section className="app-pref-section">
      <h2><Icon name="overview" size={17}/>启动与退出</h2>
      <LoginItemPanel />
      {desktopBridge()?.preferences && <>
        <Row title="启动页面">
          <select aria-label="启动页面" value={prefs.startPage} disabled={saving}
            onChange={e => void update({ startPage: e.target.value as typeof prefs.startPage })}>
            <option value="home">我的工具</option>
            <option value="overview">监控总览</option>
            <option value="last">上次打开的页面</option>
          </select>
        </Row>
        <Row title="关闭主窗口时">
          <select aria-label="关闭主窗口时" value={prefs.closeAction} disabled={saving}
            onChange={e => void update({ closeAction: e.target.value as typeof prefs.closeAction })}>
            <option value="tray">收进托盘，继续监控</option>
            <option value="quit">退出应用，停止监控</option>
            <option value="ask">每次询问</option>
          </select>
        </Row>
      </>}
    </section>
    {desktopBridge()?.preferences && <>
      <section className="app-pref-section">
        <h2><Icon name="accounts" size={17}/>窗口与显示</h2>
        <Row title="界面缩放">
          <select aria-label="界面缩放" disabled={saving} value={prefs.zoom}
            onChange={e => void update({ zoom: Number(e.target.value) })}>
            {[90, 100, 110, 125, 150].map(zoom =>
              <option key={zoom} value={zoom}>{zoom}%{zoom === 100 ? "（默认）" : ""}</option>)}
          </select>
        </Row>
        <Toggle title="记住窗口大小和位置" field="rememberWindow" />
        <Toggle title="启动时恢复桌宠" field="restorePet" />
        <Toggle title="启动时恢复用量浮窗" field="restoreWidget" />
      </section>
      <section className="app-pref-section presentation-setting">
        <div>
          <h2><Icon name="environment" size={17}/>演示模式</h2>
          <p>只显示任务数量，暂时隐藏桌宠和浮窗，暂停桌面通知。</p>
        </div>
        <Button disabled={saving} onClick={() => void update({ presentation: true })}>开启演示</Button>
      </section>
    </>}
  </>;
}

export function AppSettingsPage({ section }: { section?: string }) {
  const [error, setError] = useState("");
  const desktop = desktopBridge();
  const tabs = [
    ...(desktop?.preferences || desktop?.loginItem ? [["general", "常规", "settings"]] : []),
    ["tools", "工具管理", "tools"],
    ...(desktop?.storage ? [["storage", "应用存储", "space"]] : []),
    ["updates", "版本更新", "refresh"],
  ];
  const active = tabs.some(([id]) => id === section) ? section : tabs[0][0];
  return <main id="main" tabIndex={-1} className="app-pref-page">
    <div className="page-heading">
      <h1>应用设置</h1>
      <a href="#settings" className="text-button">监控设置 <Icon name="forward" size={15}/></a>
    </div>
    <nav aria-label="应用设置分类" className="app-pref-tabs">
      {tabs.map(([id, title, icon]) => <a key={id} href={"#app-settings?section=" + id}
        aria-current={id === active ? "page" : undefined}><Icon name={icon} size={16}/>{title}</a>)}
    </nav>
    {active === "general" && <GeneralSettings />}
    {active === "tools" && <ToolOrderSettings />}
    {active === "storage" && <AppStorage />}
    {active === "updates" && <>
      {error && <p role="alert" className="amber">{error}</p>}
      <UpdateSettingsPanel notify={setError} />
    </>}
  </main>;
}

// Render only the three aggregate counters while the private workspace remains
// mounted behind the curtain. This keeps unsaved edits and task filters intact.
export function PresentationScreen() {
  const { update, saving } = useAppPreferences();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    // Tray actions can arrive while an existing confirmation is modal.
    dialog.current?.showModal();
  }, []);
  const { data, refresh, error } = useResource<Overview>("/api/overview");
  useEffect(() => {
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [refresh]);
  const snapshot = error ? null : data;
  return <dialog className="presentation-screen" ref={dialog} aria-label="演示模式"
    onCancel={e => e.preventDefault()}>
    <div>
      <p><Icon name="accounts" size={19}/> AI Work Monitor · 演示模式</p>
      <dl>
        <div><dt>正在运行</dt><dd>{snapshot ? snapshot.states.running ?? 0 : "—"}</dd></div>
        <div><dt>等待处理</dt><dd>{snapshot?.activity?.waitingCount ?? "—"}</dd></div>
        <div><dt>任务失败</dt><dd>{snapshot?.activity?.failedCount ?? "—"}</dd></div>
      </dl>
      {error && <p role="status">监控连接中断</p>}
      <Button autoFocus disabled={saving} onClick={() => void update({ presentation: false })}>退出演示模式</Button>
    </div>
  </dialog>;
}
