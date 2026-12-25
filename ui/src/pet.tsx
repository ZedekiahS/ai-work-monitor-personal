import { useEffect, useRef, useState } from "react";
import type { PetId, PetMood, PetStatus, PetTask } from "../../core/pet";
import type { PetSkin } from "../../server/pet-skins";
import { useResource } from "./api";
import { desktopBridge, type PetCommandValue, type PetPreferences } from "./desktop";
import { quotaWindow } from "./observation";
import { PetFigure, type PetPose } from "./pet-art";
import { quotaText } from "./pet-chatter";
import { petClipTime, PetSprite } from "./pet-sprite";
import { usePetReport } from "./pet-talk";

export const petNames: Record<PetId, string> = { codex: "GPT 娘", claude: "Claude 娘" };
export const petTools: Record<PetId, string> = { codex: "Codex", claude: "Claude" };
/** What the pet says above its head; quiet moods say nothing. */
export const moodNames: Record<PetMood, string> = {
  waiting_approval: "等你批准",
  waiting_user: "等你回答",
  failed: "任务失败了",
  done: "做完啦",
  break: "起来活动一下",
  coding: "写代码中",
  command: "跑命令中",
  reading: "查资料中",
  thinking: "思考中",
  reset: "额度恢复了",
  tired: "额度快用完了",
  idle: "待机",
  sleep: "睡着了",
};
const quiet = new Set<PetMood>(["idle", "sleep"]);
export const defaultPets: PetPreferences = {
  visible: false, pinned: true, lively: true, talk: "some", opacity: 1,
  codex: true, claude: true, codexScale: 1, claudeScale: 1, codexSkin: "", claudeSkin: "",
};
export type PetSkins = { skins: PetSkin[]; folder: string };

export const quietPet = (id: PetId): PetStatus => ({ id, mood: "idle", sessionId: null, title: null, at: null, next: null, tasks: [], quota: null });

/** `finished`: a task announced a moment ago, which a click should still find. */
type ShownStatus = PetStatus & { finished?: PetTask };
/** What a click offers: the task the pet is talking about first, then the others. */
export function petTasks(status: ShownStatus): PetTask[] {
  const { sessionId, finished } = status;
  const tasks = finished ? [...status.tasks, finished] : status.tasks;
  if (!sessionId) return tasks;
  const current = tasks.find((task) => task.id === sessionId) ?? { id: sessionId, title: status.title ?? "", mood: status.mood };
  return [current, ...tasks.filter((task) => task !== current)];
}
const menuItems = (tasks: PetTask[]) => tasks.slice(0, 20).map((task) => ({ id: task.id, label: `${moodNames[task.mood]} · ${task.title}` }));

/** The user's own skin when it can be shown, otherwise the built-in drawing. */
export function PetCharacter({ id, pose, skin, facing, onBroken }: {
  id: PetId; pose: PetPose; skin?: PetSkin; facing?: "left" | "right"; onBroken?: (sheet: "standard" | "extra") => void;
}) {
  const [broken, setBroken] = useState("");
  return skin && broken !== skin.id && (skin.standard || skin.actions.length)
    ? <PetSprite key={skin.id} skin={skin} pose={pose} facing={facing} onBroken={(sheet) => {
      if (sheet === "standard" || !skin.standard) setBroken(skin.id);
      onBroken?.(sheet);
    }} />
    : <PetFigure id={id} pose={pose} />;
}

export function Pet({ status, skin, pose, facing, onOpen, onTasks, onPet }: {
  status: ShownStatus; skin?: PetSkin; pose: PetPose; facing?: "left" | "right";
  onOpen: (sessionId: string) => void; onTasks: (tasks: PetTask[]) => void; onPet: () => void;
}) {
  const { quota } = status, tasks = petTasks(status);
  const hint = tasks.length > 1 ? "点击选择要打开的任务" : tasks.length ? "点击打开任务" : "";
  return <button className="pet"
    aria-label={[petNames[status.id], moodNames[status.mood], status.title, hint].filter(Boolean).join("，")}
    title={[status.title, hint].filter(Boolean).join("\n") || undefined}
    onClick={() => (tasks.length > 1 ? onTasks(tasks) : tasks.length ? onOpen(tasks[0].id) : onPet())}>
    <span className={`pet-bubble mood-${status.mood}`} hidden={quiet.has(status.mood)}>{moodNames[status.mood]}</span>
    <span className="pet-stage"><PetCharacter id={status.id} pose={pose} skin={skin} facing={facing} /></span>
    {status.tasks.length > 1 && <span className="pet-count" title={`${status.tasks.length} 个任务`}>{status.tasks.length}</span>}
    {quota && <span className={`pet-quota ${quota.low ? "low" : ""}`}
      title={`${petTools[status.id]} ${quotaWindow(quota.window)}剩余 ${quotaText(quota.remaining)}`}>
      <i style={{ width: quota.remaining + "%" }} /><b>{quotaText(quota.remaining)}</b>
    </span>}
  </button>;
}

const pastimes: PetPose[] = ["stretch", "play", "reading"];
/** Now and then an idle pet does something for itself. */
function usePastime(enabled: boolean) {
  const [pose, setPose] = useState<PetPose | null>(null);
  useEffect(() => {
    if (!enabled) {
      setPose(null);
      return;
    }
    const timer = pose
      ? setTimeout(() => setPose(null), 4000)
      : setTimeout(() => setPose(pastimes[Math.floor(Math.random() * pastimes.length)]), 20_000 + Math.random() * 40_000);
    return () => clearTimeout(timer);
  }, [enabled, pose]);
  return enabled ? pose : null;
}

/** Things that happened, as opposed to what is going on. */
const news = new Set<PetMood>(["done", "failed", "reset", "break"]);
const encores = 3;
/** A task that keeps finishing, turn after turn, is cheered for only this often. */
const cheerAgainAfter = 5 * 60_000;
/** News is acted out a few times. Then the pet stands still under its words, or goes back to its other work. */
export function useNews(status: PetStatus, once: number): { status: ShownStatus; told: boolean } {
  const { mood, sessionId, at, next } = status;
  const key = news.has(mood) ? [mood, sessionId, at].join(" ") : null;
  const [phase, setPhase] = useState<{ key: string; over: boolean } | null>(null);
  const cheered = useRef(new Map<string | null, number>());
  useEffect(() => {
    if (!key) return;
    const again = mood === "done" && Date.now() - (cheered.current.get(sessionId) ?? -Infinity) < cheerAgainAfter;
    if (again) setPhase({ key, over: false });
    const timer = setTimeout(() => {
      if (mood === "done" && !again) cheered.current.set(sessionId, Date.now());
      setPhase({ key, over: true });
    }, once * encores);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, once]);
  if (!key || phase?.key !== key) return { status, told: false };
  if (!next || !phase.over) return { status, told: true };
  return { status: { ...status, ...next, next: null, finished: { id: sessionId!, title: status.title ?? "", mood } }, told: false };
}

type Press = { x: number; y: number; moved: boolean; edge: number; way: number; turns: number[]; shaken: boolean };
export const pressAt = (x: number, y: number): Press => ({ x, y, moved: false, edge: x, way: 0, turns: [], shaken: false });
/** Follows a drag from side to side; three quick turns are a shake. */
export function trackShake(press: Press, x: number, time: number) {
  const moved = x - press.edge;
  if (press.way && Math.sign(moved) === press.way) press.edge = x;
  else if (Math.abs(moved) > 30) {
    if (press.way) press.turns = [...press.turns.filter((turn) => time - turn < 1500), time];
    press.way = Math.sign(moved);
    press.edge = x;
    if (press.turns.length >= 3) press.shaken = true;
  }
  return press.shaken;
}

/** Short answers to what the user does with a pet, and how long they last. */
const reactions = { petted: 1800, greet: 1750, wake: 1350, dizzy: 2650 };
type Reaction = keyof typeof reactions;
const awakeFor = 2 * 60_000;

/** One pet's transparent desktop window. */
export function PetWindow({ id }: { id: PetId }) {
  const [preferences, setPreferences] = useState(defaultPets);
  const [revision, setRevision] = useState(0);
  const [reaction, setReaction] = useState<{ pose: Reaction } | null>(null);
  const [dragging, setDragging] = useState<"left" | "right" | null>(null);
  const [shaken, setShaken] = useState(false);
  const press = useRef<Press | null>(null);
  const awakeUntil = useRef(0);
  const suppressClick = useRef(false);
  const pets = useResource<{ pets: PetStatus[] }>("/api/pet", revision);
  const chosen = preferences[`${id}Skin`];
  const skins = useResource<PetSkins>(chosen ? "/api/pet/skins" : null);
  const known = (!pets.error && pets.data?.pets) || [];
  const skin = skins.data?.skins.find((s) => s.id === chosen);
  const latest = known.find((p) => p.id === id) ?? quietPet(id);
  const { status: real, told } = useNews(latest, (skin && petClipTime(skin, latest.mood)) || 1000);
  // Touching a sleeping pet wakes it for a while.
  const status = real.mood === "sleep" && Date.now() < awakeUntil.current ? { ...real, mood: "idle" as const } : real;
  const busy = known.some((p) => p.mood === "waiting_approval" || p.mood === "waiting_user");
  const pastime = usePastime(preferences.lively && status.mood === "idle");
  const send = (action: string, value?: PetCommandValue) => void desktopBridge()?.pet?.(action, value).catch(() => {});

  useEffect(() => {
    document.body.classList.add("pet-mode");
    document.documentElement.classList.add("pet-mode");
    document.title = petNames[id];
    const bridge = desktopBridge();
    bridge?.pet?.("state").then(setPreferences).catch(() => {});
    const unsubscribe = bridge?.onPetState?.(setPreferences);
    let events: EventSource | null = null, soon: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => setRevision((v) => v + 1);
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, 3000);
    const visibility = () => {
      events?.close();
      events = null;
      if (document.hidden) return;
      refresh();
      events = new EventSource("/api/events", { withCredentials: true });
      events.onmessage = () => { soon ??= setTimeout(() => { soon = null; refresh(); }, 400); };
    };
    document.addEventListener("visibilitychange", visibility);
    visibility();
    return () => {
      events?.close();
      clearInterval(timer);
      if (soon) clearTimeout(soon);
      unsubscribe?.();
      document.removeEventListener("visibilitychange", visibility);
      document.body.classList.remove("pet-mode");
      document.documentElement.classList.remove("pet-mode");
    };
  }, [id]);
  const react = (pose: Reaction) => {
    awakeUntil.current = Date.now() + awakeFor;
    setReaction({ pose });
  };
  useEffect(() => {
    if (!reaction) return;
    const timer = setTimeout(() => setReaction(null), reactions[reaction.pose]);
    return () => clearTimeout(timer);
  }, [reaction]);
  useEffect(() => desktopBridge()?.onPetGreet?.(() => {
    // Nobody chats while one of them needs the user.
    if (!busy) setReaction((now) => (now?.pose === "dizzy" ? now : { pose: "greet" }));
    awakeUntil.current = Date.now() + awakeFor;
  }), [busy]);

  const release = () => {
    if (press.current?.moved) {
      if (press.current.shaken) react("dizzy");
      send("dragEnd");
      setDragging(null);
      setShaken(false);
      suppressClick.current = true;
      // The click that follows a drag arrives in this same turn, or not at all.
      setTimeout(() => (suppressClick.current = false));
    }
    press.current = null;
  };
  const act = dragging ? (shaken ? "dizzy" : "dragged") : reaction?.pose ?? null;
  const pose: PetPose = act ?? pastime ?? (told ? "idle" : status.mood);
  usePetReport(pets.data && !pets.error ? { id, status, act } : null);
  return <main className="pet-window" style={{ zoom: preferences[`${id}Scale`] }}
    onContextMenu={(e) => { e.preventDefault(); send("menu", menuItems(petTasks(status))); }}
    onClickCapture={(e) => { if (suppressClick.current) { e.stopPropagation(); e.preventDefault(); } }}
    onPointerDown={(e) => {
      if (e.button === 0) press.current = pressAt(e.screenX, e.screenY);
    }}
    onPointerMove={(e) => {
      const start = press.current;
      if (!start) return;
      if (!start.moved) {
        if (Math.hypot(e.screenX - start.x, e.screenY - start.y) < 5) return;
        start.moved = true;
        awakeUntil.current = Date.now() + awakeFor;
        setDragging(e.screenX < start.x ? "left" : "right");
        e.currentTarget.setPointerCapture?.(e.pointerId);
        send("dragStart");
      } else if (Math.abs(e.screenX - start.x) > 2) setDragging(e.screenX < start.x ? "left" : "right");
      start.x = e.screenX;
      if (trackShake(start, e.screenX, e.timeStamp)) setShaken(true);
      send("dragMove");
    }}
    onPointerUp={release} onPointerCancel={release}>
    <Pet status={status} skin={skin} pose={pose} facing={dragging ?? undefined}
      onOpen={(sessionId) => send("open", sessionId)}
      onTasks={(tasks) => send("tasks", menuItems(tasks))}
      onPet={() => react(status.mood === "sleep" ? "wake" : "petted")} />
  </main>;
}
