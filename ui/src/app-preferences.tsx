import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { desktopBridge, type AppPreferences } from "./desktop";

const defaults: AppPreferences = {
  closeAction: "tray", startPage: "home", rememberWindow: true, restorePet: true,
  restoreWidget: true, zoom: 100, hiddenTools: [], toolOrder: [], presentation: false,
};
const browserKey = "aiwm-app-preferences";
function browserPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(browserKey) ?? "{}");
    const ids = (list: unknown) => Array.isArray(list) && list.every(v => typeof v === "string") ? list : [];
    return { ...defaults, hiddenTools: ids(raw.hiddenTools), toolOrder: ids(raw.toolOrder) };
  } catch {
    return defaults;
  }
}
const PreferencesContext = createContext<{
  prefs: AppPreferences;
  saving: boolean;
  update: (patch: Partial<AppPreferences>) => Promise<boolean>;
}>({ prefs: defaults, saving: false, update: async () => false });

export const useAppPreferences = () => useContext(PreferencesContext);

export function AppPreferencesProvider({ children }: { children: ReactNode }) {
  const bridge = desktopBridge();
  const [prefs, setPrefs] = useState(() => bridge?.preferences ? null : browserPrefs());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!bridge?.preferences) return;
    let pending = true;
    const off = bridge.onPreferencesChange?.(value => {
      pending = false;
      setPrefs(value);
      setError("");
    });
    bridge.preferences().then(value => {
      if (pending) setPrefs(value);
    }).catch(() => {
      if (pending) setError("无法读取应用设置");
    });
    return () => { pending = false; off?.(); };
  }, [bridge, attempt]);

  if (!prefs) return error ? <div className="fatal" role="alert">{error}{" "}
    <button className="button" onClick={() => { setError(""); setAttempt(a => a + 1); }}>重新读取</button>
  </div> : null;

  async function update(patch: Partial<AppPreferences>) {
    if (!prefs || busy.current) return false;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      if (bridge?.preferences) setPrefs(await bridge.preferences(patch));
      else {
        const next = { ...prefs, ...patch };
        localStorage.setItem(browserKey, JSON.stringify({ toolOrder: next.toolOrder, hiddenTools: next.hiddenTools }));
        setPrefs(next);
      }
      return true;
    } catch {
      setError("应用设置未能保存，请重试。");
      return false;
    } finally {
      setSaving(false);
      busy.current = false;
    }
  }
  return <PreferencesContext.Provider value={{ prefs, saving, update }}>
    {children}
    {error && <div role="alert" className="toast error">{error}
      <button className="text-button" onClick={() => setError("")}>关闭</button>
    </div>}
  </PreferencesContext.Provider>;
}
