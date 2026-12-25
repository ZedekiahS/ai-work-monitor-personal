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
        : id === "claude" ? "没有最新额度，打开一次 Claude 桌面版的托盘用量面板后更新" : "没有最新额度"}</p>
      <label className="check"><input type="checkbox" checked={preferences[id]} disabled={disabled}
        onChange={(e) => onChange(id, e.target.checked)} />在桌面显示</label>
      <Slider label="大小" name={`${petNames[id]}的大小`} min={60} max={200} disabled={disabled}
        value={preferences[`${id}Scale`]} onChange={(value) => onChange(`${id}Scale`, value)} />
      <label className="pet-skin">形象
        <select value={skin ? chosen : ""} disabled={disabled} onChange={(e) => onChange(`${id}Skin`, e.target.value)}>
          <option value="">内置占位形象</option>
          {skins?.skins.map((s) => <option key={s.id} value={s.id}>{s.name}{s.source === "petdex" ? "（Petdex）" : ""}</option>)}
        </select>
      </label>
      {problem ? <p className="amber" role="status">{problem}</p>
        : undrawn.length > 0 && <p className="muted">还没画：{undrawn.join("、")}。先用相近的姿势或待机代替，状态看头上的文字。</p>}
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
  return <Panel title="Claude 等你批准时提醒"
    subtitle="Claude 的日志里不会写它在等你批准，需要在 Claude Code 的设置里加一条通知钩子才能知道。">
    <div className="pet-settings">
      {(failed || error || data?.error) && <ErrorBox message={failed || error || data!.error!} />}
      {data && <>
        <label className="check"><input type="checkbox" checked={data.enabled} disabled={busy || !!data.error}
          onChange={(e) => set(e.target.checked)} />启用 Claude 批准提醒</label>
        {data.outdated && <p className="amber" role="status">程序位置变了，提醒暂时收不到。
          <Button disabled={busy} onClick={() => set(true)}>更新钩子</Button></p>}
        <p className="muted">打开时会先备份再修改 <code>{data.file}</code>，关闭时只移除这一条。它只记下哪个会话在等你和时间，不能替你批准，也不读取对话内容。</p>
        <p className="muted">新开的 Claude Code 会话生效，等待约 6 秒后提醒。批准之后，要等那一步执行完桌宠才会切换动作。
          {data.enabled && (data.lastAt ? ` 最近一次收到：${date(data.lastAt, true)}。` : " 还没有收到过。")}</p>
      </>}
      <p className="muted">Codex 等你批准的提醒，在 <a className="pet-link" href="#settings">监控设置</a> 的「增强实时状态」中开启。</p>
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
    <header className="page-heading"><div><h1>桌宠</h1>
      <p>每个 AI 一只，在桌面上演出它正在做什么。点一下跳到 Codex 或 Claude 里的那个对话，右键有更多选项。</p></div>
      <div className="actions">
        <Button variant={preferences.visible ? "" : "primary"} disabled={disabled}
          onClick={() => send(preferences.visible ? "hide" : "show")}>{preferences.visible ? "收起桌宠" : "放到桌面"}</Button>
      </div>
    </header>
    {!desktop && <p className="notice">现在是在浏览器里打开的，只能预览。请从 AI Work Monitor 桌面程序打开这一页，再把桌宠放到桌面。</p>}
    {error && <ErrorBox message={error} />}
    {pets.error && <ErrorBox message={pets.error} onRetry={pets.refresh} />}
    <div className="pet-cards">
      {ids.map((id) => <Character key={id} id={id} preview={preview} preferences={preferences} skins={skins.data} disabled={disabled}
        status={pets.data?.pets.find((p) => p.id === id) ?? quietPet(id)} onChange={send} />)}
    </div>
    <Panel title="动作预览" subtitle="点一个动作，在上面看效果。再点一次回到实时状态。">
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
          onChange={(e) => send("lively", e.target.checked)} />没有任务时偶尔做点小动作</label>
        <label className="check"><input type="checkbox" checked={preferences.walk && !preferences.fixed} disabled={disabled || preferences.fixed}
          onChange={(e) => send("walk", e.target.checked)} />没有任务时到处走动</label>
        <label className="check"><input type="checkbox" checked={preferences.cross && preferences.walk && !preferences.fixed}
          disabled={disabled || preferences.fixed || !preferences.walk}
          onChange={(e) => send("cross", e.target.checked)} />可以去旁边的屏幕（在地上就走过去，在空中就飞过去）</label>
        <label className="check"><input type="checkbox" checked={preferences.fixed} disabled={disabled}
          onChange={(e) => send("fixed", e.target.checked)} />固定在原处，不下落也不走动</label>
        <p className="muted">放在屏幕下面三分之一会落到任务栏上；放在中间会停在空中，GPT 娘扇翅膀，Claude 娘踩着魔法飞盘；放到最上面会先害怕几秒，再慢慢缓过来。</p>
        <label className="pet-talk">说话
          <select value={preferences.talk} disabled={disabled} onChange={(e) => send("talk", e.target.value)}>
            <option value="off">不说话</option><option value="some">偶尔</option><option value="often">经常</option>
          </select>
          <span className="muted">台词是写好的，不联网，也不消耗额度。两位都闲着时会互相聊几句，只有一位时会自言自语。</span>
        </label>
        <p className="muted">额度快用完的提醒线和休息提醒，沿用 <a className="pet-link" href="#settings">监控设置</a> 里的选项。</p>
      </div>
    </Panel>
    <ClaudeWaits />
    <Panel title="换形象" action={<div className="actions">
      {desktop && <Button disabled={disabled} onClick={() => send("folder")}>打开形象文件夹</Button>}
      <Button icon="refresh" disabled={skins.loading} onClick={skins.refresh}>重新读取</Button>
    </div>}>
      <div className="pet-settings">
        {skins.error && <ErrorBox message={skins.error} />}
        <p className="muted">把宠物文件夹放进 <code>{skins.data?.folder ?? "数据目录里的 pets"}</code>，点「重新读取」，再在上面选择。已经装在 Codex 或 Petdex 里的宠物会自动列出来。
          {skins.data && ` 目前找到 ${skins.data.skins.length} 个。`}</p>
        <p className="muted">图片只在本机读取，不会复制或上传，版权归各自作者。自己画的话，看 <a className="pet-link" target="_blank" rel="noreferrer"
          href="https://github.com/ZedekiahS/ai-work-monitor-personal/blob/main/docs/PET_SKINS.md">图片格式说明</a>。</p>
        <p className="muted">内置形象是本项目自己画的占位图，参考社区流传的 GPT 娘和 Claude 娘，原设 ZipZipPipe。这是非官方同人，与 OpenAI、Anthropic 无关。</p>
      </div>
    </Panel>
  </div>;
}
