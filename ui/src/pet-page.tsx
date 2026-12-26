import { useEffect, useState } from "react";
import type { PetId, PetMood, PetStatus } from "../../core/pet";
import { date, mutate, useResource } from "./api";
import { Button, ErrorBox, Panel } from "./components";
import { desktopBridge, type PetLevel, type PetPreferences } from "./desktop";
import { quotaWindow } from "./observation";
import { defaultPets, moodNames, petNames, PetCharacter, petTools, quietPet, type PetSkins } from "./pet";
import { quotaText } from "./pet-chatter";
import { PetScene } from "./pet-ride";
import type { PetPose } from "./pet-art";
import type { PetSkin } from "../../server/pet-skins";

const ids = ["codex", "claude"] as const;
type Waits = { enabled: boolean; outdated: boolean; file: string; lastAt: string | null; error: string | null };
const previews: [PetPose, string][] = [
  ["idle", "待机"], ["thinking", "思考"], ["coding", "写代码"], ["command", "跑命令"], ["reading", "查资料"],
  ["waiting_approval", "等你批准"], ["waiting_user", "等你回答"], ["done", "完成"], ["failed", "失败"],
  ["tired", "额度不足"], ["reset", "额度恢复"], ["break", "休息提醒"],
  ["petted", "摸头"], ["dragged", "被拎起"], ["dizzy", "晃晕"], ["greet", "打招呼"], ["wake", "睡醒"],
  ["walk", "走动"], ["stretch", "伸懒腰"], ["play", "喝茶"], ["yawn", "打哈欠"], ["sleep", "睡觉"],
  ["hover_start", "升空"], ["hover", "悬停"], ["high", "高处"], ["fly", "飞行"], ["scared", "恐高"], ["look_down", "向下看"],
  ["high_five", "击掌"], ["wait", "安静等候"],
];
/** Shown up in the air, as they are on the desktop. */
const levels: Partial<Record<PetPose, PetLevel>> = {
  hover_start: "middle", hover: "middle", fly: "middle", high: "high", scared: "high", look_down: "high",
};
/** What an unfinished pet cannot act out yet; it stands idle under the words instead. */
const missing = (skin: PetSkin) => (skin.standard || !skin.actions.length ? [] : previews
  .filter(([pose]) => !skin.actions.some((action) => action.name === pose)).map(([, label]) => label));
const errorText = (error: unknown) => (error instanceof Error ? error.message : "操作失败，请重试。")
  // Electron puts the channel name in front of what the desktop side said.
  .replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

function doing(status: PetStatus) {
  const { tasks, mood, title } = status;
  if (tasks.length > 1) return `${moodNames[mood]} · 共 ${tasks.length} 个任务`;
  return title ? `${moodNames[mood]} · ${title}` : moodNames[mood];
}

type Change = (action: string, value: string | boolean | number) => void;
function Slider({ label, name, value, min, max, disabled, onChange }: {
  label: string; name?: string; value: number; min: number; max: number; disabled: boolean; onChange: (value: number) => void;
}) {
  const percent = Math.round(value * 100);
  return <label className="pet-slider">
    <span>{label}</span>
    <input type="range" aria-label={name} min={min} max={max} step={5} disabled={disabled} value={percent}
      onChange={(e) => onChange(Number(e.target.value) / 100)} />
    <output>{percent}%</output>
  </label>;
}

function Character({ id, status, preferences, skins, preview, disabled, onChange }: {
  id: PetId; status: PetStatus; preferences: PetPreferences; skins: PetSkins | null; preview: PetPose | null;
  disabled: boolean; onChange: Change;
}) {
  const [broken, setBroken] = useState<{ skin: string; sheet: string } | null>(null);
  const chosen = preferences[`${id}Skin`], skin = skins?.skins.find((s) => s.id === chosen);
  const pose = preview ?? (status.mood as PetMood);
  const instead = skin?.standard ? "暂用标准动作代替" : "正在用内置形象";
  const undrawn = skin ? missing(skin) : [];
  const problem = chosen && skins && !skin ? "找不到之前选的形象，正在用内置形象。"
    : skin && broken?.skin === chosen && broken.sheet === "standard" ? "这张图不是 8 列、9 或 11 行的宠物图，正在用内置形象。"
    : skin?.problem ? `${skin.problem}${skin.actions.length ? "" : "，" + instead}。`
    : skin && broken?.skin === chosen ? `扩展动作图的尺寸不对：按 ${skin.columns} 列算，每格要是 192×208 的比例，并放得下写到的每一格。${instead}。`
    : "";
  return <section className="panel pet-card" aria-label={petNames[id]}>
    <div className="pet-card-stage"><PetScene id={id} level={levels[pose] ?? "ground"} pose={pose} skin={skin}>
      <PetCharacter id={id} pose={pose} skin={skin} onBroken={(sheet) => setBroken({ skin: chosen, sheet })} />
    </PetScene></div>
    <div className="pet-card-body">
      <h2>{petNames[id]}</h2>
      <p className="muted">跟随 {petTools[id]} · {doing(status)}</p>
      <p className="muted">{status.quota
        ? `${quotaWindow(status.quota.window)}剩余 ${quotaText(status.quota.remaining)}`
        : id === "claude" ? "打开 Claude 的用量面板，然后在总览点「刷新 Claude」" : "没有最新额度"}</p>
      <label className="check"><input type="checkbox" checked={preferences[id]} disabled={disabled}
        onChange={(e) => onChange(id, e.target.checked)} />在桌面显示</label>
      <Slider label="大小" name={`${petNames[id]}的大小`} min={60} max={200} disabled={disabled}
        value={preferences[`${id}Scale`]} onChange={(value) => onChange(`${id}Scale`, value)} />
      <label className="pet-skin">形象
        <select value={skin ? chosen : ""} disabled={disabled} onChange={(e) => onChange(`${id}Skin`, e.target.value)}>
          <option value="">默认形象</option>
          {skins?.skins.map((s) => <option key={s.id} value={s.id}>{s.name}{s.source === "petdex" ? "（Petdex）" : ""}</option>)}
        </select>
      </label>
      {problem ? <p className="amber" role="status">{problem}</p>
        : undrawn.length > 0 && <p className="muted">以下动作暂用替代姿势：{undrawn.join("、")}。</p>}
    </div>
  </section>;
}

function ClaudeWaits() {
  const { data, error, refresh } = useResource<Waits>("/api/pet/claude-waits");
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState("");
  async function set(enabled: boolean) {
    setBusy(true);
    setFailed("");
    try { await mutate("/api/pet/claude-waits", { enabled }); }
    catch (e) { setFailed(errorText(e)); }
    finally { setBusy(false); refresh(); }
  }
  return <Panel title="批准提醒">
    <div className="pet-settings">
      {(failed || error || data?.error) && <ErrorBox message={failed || error || data!.error!} />}
      {data && <>
        <label className="check"><input type="checkbox" checked={data.enabled} disabled={busy || !!data.error}
          onChange={(e) => set(e.target.checked)} />启用 Claude 批准提醒</label>
        {data.outdated && <p className="amber" role="status">程序位置变了，提醒暂时收不到。
          <Button disabled={busy} onClick={() => set(true)}>更新钩子</Button></p>}
        <p className="muted">启用时先备份 <code>{data.file}</code> 再添加通知钩子，关闭时仅移除此钩子。只记录会话和时间，不读对话、不代为批准。</p>
        {data.enabled && <p className="muted">仅对新会话生效，等待约 6 秒后提醒。{data.lastAt ? `上次收到信号：${date(data.lastAt, true)}` : "尚未收到信号"}</p>}
      </>}
      <p className="muted">Codex 提醒可在 <a className="pet-link" href="#settings">监控设置</a> 中开启「增强实时状态」。</p>
    </div>
  </Panel>;
}

export function PetPage() {
  const bridge = desktopBridge();
  const desktop = !!bridge?.pet;
  const [revision, setRevision] = useState(0);
  const [preferences, setPreferences] = useState(defaultPets);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<PetPose | null>(null);
  const pets = useResource<{ pets: PetStatus[] }>("/api/pet", revision);
  const skins = useResource<PetSkins>("/api/pet/skins");
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) setRevision((v) => v + 1); }, 5000);
    if (!bridge?.pet) return () => clearInterval(timer);
    bridge.pet("state").then((state) => { setPreferences(state); setReady(true); }).catch((e) => setError(errorText(e)));
    const unsubscribe = bridge.onPetState?.(setPreferences);
    return () => { clearInterval(timer); unsubscribe?.(); };
  }, [bridge]);
  async function send(action: string, value?: string | boolean | number) {
    setError("");
    try { setPreferences(await bridge!.pet!(action, value)); }
    catch (e) { setError(errorText(e)); }
  }
  const disabled = !desktop || !ready;
  return <div className="pet-page">
    <header className="page-heading"><h1>桌宠</h1>
      <div className="actions">
        <Button variant={preferences.visible ? "" : "primary"} disabled={disabled}
          onClick={() => send(preferences.visible ? "hide" : "show")}>{preferences.visible ? "收起桌宠" : "放到桌面"}</Button>
      </div>
    </header>
    {!desktop && <p className="notice">浏览器仅支持预览。请在桌面版启用桌宠。</p>}
    {error && <ErrorBox message={error} />}
    {pets.error && <ErrorBox message={pets.error} onRetry={pets.refresh} />}
    <div className="pet-cards">
      {ids.map((id) => <Character key={id} id={id} preview={preview} preferences={preferences} skins={skins.data} disabled={disabled}
        status={pets.data?.pets.find((p) => p.id === id) ?? quietPet(id)} onChange={send} />)}
    </div>
    <Panel title="动作预览" action={preview && <button className="text-button" onClick={() => setPreview(null)}>恢复实时状态</button>}>
      <div className="pet-previews" role="group" aria-label="动作预览">
        {previews.map(([pose, label]) => <button key={pose} aria-pressed={preview === pose}
          onClick={() => setPreview(preview === pose ? null : pose)}>{label}</button>)}
      </div>
    </Panel>
    <Panel title="外观与行为">
      <div className="pet-settings">
        <Slider label="不透明度" min={30} max={100} disabled={disabled} value={preferences.opacity}
          onChange={(value) => send("opacity", value)} />
        <label className="check"><input type="checkbox" checked={preferences.pinned} disabled={disabled}
          onChange={(e) => send("pinned", e.target.checked)} />始终置顶</label>
        <label className="check"><input type="checkbox" checked={preferences.lively} disabled={disabled}
          onChange={(e) => send("lively", e.target.checked)} />空闲时做小动作</label>
        <label className="check"><input type="checkbox" checked={preferences.walk && !preferences.fixed} disabled={disabled || preferences.fixed}
          onChange={(e) => send("walk", e.target.checked)} />空闲时走动</label>
        <label className="check"><input type="checkbox" checked={preferences.cross && preferences.walk && !preferences.fixed}
          disabled={disabled || preferences.fixed || !preferences.walk}
          onChange={(e) => send("cross", e.target.checked)} />允许跨屏移动</label>
        <label className="check"><input type="checkbox" checked={preferences.fixed} disabled={disabled}
          onChange={(e) => send("fixed", e.target.checked)} />固定位置</label>
        <label className="pet-talk">说话
          <select value={preferences.talk} disabled={disabled} onChange={(e) => send("talk", e.target.value)}>
            <option value="off">不说话</option><option value="some">偶尔</option><option value="often">经常</option>
          </select>
          <span className="muted">内置台词，不联网，不消耗额度。</span>
        </label>
        <p className="muted">额度和休息提醒沿用 <a className="pet-link" href="#settings">监控设置</a>。</p>
        <details className="inline-details"><summary>桌宠操作</summary>
          <p className="muted">单击查看任务，空闲时可摸头。右键查看更多选项。未固定时，拖到屏幕下三分之一会落地，拖到中部或顶部会悬停。</p>
        </details>
      </div>
    </Panel>
    <ClaudeWaits />
    <Panel title="换形象" action={<div className="actions">
      {desktop && <Button disabled={disabled} onClick={() => send("folder")}>打开形象文件夹</Button>}
      <Button icon="refresh" disabled={skins.loading} onClick={skins.refresh}>重新读取</Button>
    </div>}>
      <div className="pet-settings">
        {skins.error && <ErrorBox message={skins.error} />}
        <p className="muted">自定义形象放入 <code>{skins.data?.folder ?? "数据目录里的 pets"}</code> 后重新读取。自动识别 Codex 和 Petdex 形象。
          {skins.data && ` 共 ${skins.data.skins.length} 个。`}</p>
        <p className="muted">图片仅在本机读取，不复制或上传。<a className="pet-link" target="_blank" rel="noreferrer"
          href="https://github.com/ZedekiahS/ai-work-monitor-personal/blob/main/docs/PET_SKINS.md">图片格式说明</a>。</p>
        <p className="muted">图片版权归各自作者。内置 GPT 娘、Claude 娘为非官方同人，原设 ZipZipPipe，与 OpenAI、Anthropic 无关。</p>
      </div>
    </Panel>
  </div>;
}
