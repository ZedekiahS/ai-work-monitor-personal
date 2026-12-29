import { useEffect, useRef, useState } from "react";
import { Button } from "./components";
import { desktopBridge, type LoginItemState } from "./desktop";

export function LoginItemPanel() {
  const bridge = desktopBridge();
  const [state, setState] = useState<LoginItemState | null>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const request = useRef(0);

  async function update(value?: boolean, silent?: boolean) {
    if (!bridge?.loginItem) return;
    const id = ++request.current;
    setError("");
    setSaving(value !== undefined);
    try {
      const next = await bridge.loginItem(value, silent);
      if (request.current === id) setState(next);
    } catch {
      if (request.current !== id) return;
      if (value === undefined) setState(undefined);
      setError(value === undefined ? "无法读取开机自启状态。" : "开机自启更改未生效，请检查系统登录项。");
    } finally {
      if (request.current === id) setSaving(false);
    }
  }

  useEffect(() => {
    if (!bridge?.loginItem) return;
    const refresh = () => void update();
    refresh();
    window.addEventListener("focus", refresh);
    const unsubscribe = bridge.onLoginItemChange?.(refresh);
    return () => {
      request.current++;
      window.removeEventListener("focus", refresh);
      unsubscribe?.();
    };
  }, [bridge]);

  if (!bridge?.loginItem || state === null) return null;
  return <>
    <div className="app-pref-row">
      <label htmlFor="login-switch">开机自启</label>
      {state ?
      <input type="checkbox" role="switch" aria-label="开机自启" className="login-switch"
        id="login-switch"
        checked={state.enabled} disabled={saving} onChange={e => update(e.target.checked)} />
      : error ? <Button onClick={() => update()}>重新读取</Button> : <small>正在读取…</small>}
    </div>
    {state?.enabled && typeof state.silent === "boolean" &&
      <label className="app-pref-row">登录时
        <select aria-label="登录时" value={state.silent ? "tray" : "normal"} disabled={saving}
          onChange={e => update(true, e.target.value === "tray")}>
          <option value="tray">仅在托盘运行</option>
          <option value="normal">打开主窗口</option>
        </select>
      </label>}
    {error && <p className="panel-note amber" role="alert">{error}</p>}
    {state?.note && <p className="panel-note" role="status">{state.note}</p>}
  </>;
}
