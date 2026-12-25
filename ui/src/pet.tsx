import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { PetId, PetMood, PetStatus, PetTask } from "../../core/pet";
import type { PetSkin } from "../../server/pet-skins";
import { useResource } from "./api";
import { desktopBridge, type PetCommandValue, type PetLevel, type PetMeeting, type PetMotion, type PetPreferences } from "./desktop";
import { quotaWindow } from "./observation";
import { PetFigure, type PetPose } from "./pet-art";
import { quotaText, works } from "./pet-chatter";
import { needsRide, PetScene } from "./pet-ride";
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
  visible: false, pinned: true, lively: true, walk: true, cross: true, fixed: false, talk: "some", opacity: 1,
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
export function PetCharacter({ id, pose, skin, facing, aloft, onBroken }: {
  id: PetId; pose: PetPose; skin?: PetSkin; facing?: "left" | "right"; aloft?: boolean; onBroken?: (sheet: "standard" | "extra") => void;
}) {
  const [broken, setBroken] = useState("");
  return skin && broken !== skin.id && (skin.standard || skin.actions.length)
    ? <PetSprite key={skin.id} skin={skin} pose={pose} facing={facing} aloft={aloft} onBroken={(sheet) => {
      if (sheet === "standard" || !skin.standard) setBroken(skin.id);
      onBroken?.(sheet);
    }} />
    : <PetFigure id={id} pose={pose} facing={facing} />;
}

export function Pet({ status, skin, pose, facing, level = "ground", onOpen, onTasks, onPet }: {
  status: ShownStatus; skin?: PetSkin; pose: PetPose; facing?: "left" | "right"; level?: PetLevel;
  onOpen: (sessionId: string) => void; onTasks: (tasks: PetTask[]) => void; onPet: () => void;
}) {
  const { quota, mood } = status, tasks = petTasks(status);
  const hint = tasks.length > 1 ? "点击选择要打开的对话" : tasks.length ? "点击打开对话" : "";
  return <button className="pet"
    aria-label={[petNames[status.id], moodNames[status.mood], status.title, hint].filter(Boolean).join("，")}
    title={[status.title, hint].filter(Boolean).join("\n") || undefined}
    onClick={() => (tasks.length > 1 ? onTasks(tasks) : tasks.length ? onOpen(tasks[0].id) : onPet())}>
    <span className={["pet-bubble", `mood-${mood}`, quiet.has(mood) && "quiet", needsRide(status.id, level, pose, skin) && "raised"].filter(Boolean).join(" ")}
      hidden={quiet.has(mood) && !quota}>
      {!quiet.has(mood) && moodNames[mood]}
      {quota && <span className={`pet-quota ${quota.low ? "low" : ""}`}
        title={`${petTools[status.id]} ${quotaWindow(quota.window)}剩余 ${quotaText(quota.remaining)}`}>
        {quotaText(quota.remaining)}<i style={{ "--left": quota.remaining + "%" } as CSSProperties} />
      </span>}
    </span>
    <span className="pet-stage"><PetScene id={status.id} level={level} pose={pose} facing={facing} skin={skin}>
      <PetCharacter id={status.id} pose={pose} skin={skin} facing={facing} aloft={level !== "ground"} />
    </PetScene></span>
    {status.tasks.length > 1 && <span className="pet-count" title={`${status.tasks.length} 个任务`}>{status.tasks.length}</span>}
  </button>;
}

const pastimes: Record<PetLevel, PetPose[]> = {
  ground: ["stretch", "play", "reading"],
  middle: ["stretch", "play", "reading", "look_down"],
  high: ["look_down", "look_down", "look_down", "stretch", "play", "reading"],
};
/** Now and then an idle pet does something for itself, or goes for a walk. */
export function usePastime({ idle, lively, level, stroll }: {
  idle: boolean; lively: boolean; level: PetLevel; stroll: (() => void) | null;
}) {
  const [pose, setPose] = useState<PetPose | null>(null);
  const [round, setRound] = useState(0);
  const latest = useRef({ stroll, level });
  latest.current = { stroll, level };
  const walks = !!stroll, enabled = idle && (lively || walks);
  useEffect(() => {
    if (!enabled) {
      setPose(null);
      return;
    }
    const timer = pose ? setTimeout(() => setPose(null), 4000) : setTimeout(() => {
      const { stroll, level } = latest.current, choices = pastimes[level];
      if (stroll && (!lively || Math.random() < 0.6)) stroll();
      else setPose(choices[Math.floor(Math.random() * choices.length)]);
      setRound((n) => n + 1);
    }, (walks ? 12_000 : 20_000) + Math.random() * (walks ? 28_000 : 40_000));
    return () => clearTimeout(timer);
  }, [enabled, lively, walks, pose, round]);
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

/** Short things a pet does in answer to something, and how long they last. */
const reactions = {
  petted: 1800, greet: 1750, wake: 1350, dizzy: 2650, scared: 1500, hover_start: 1100, high_five: 1000, yawn: 2400,
};
type Reaction = {
  pose: keyof typeof reactions;
  /** She has nothing to say about it. */
  quiet?: boolean;
};
const awakeFor = 2 * 60_000;
/** How long a pet stands by while the other one works. */
const patience = 90_000;

/** What the pet does of its own accord, in the order it does it. */
function useReactions() {
  const [queue, setQueue] = useState<Reaction[]>([]);
  const current = queue.at(0) ?? null;
  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(() => setQueue(([, ...rest]) => rest), reactions[current.pose]);
    return () => clearTimeout(timer);
  }, [current]);
  return [current, (...next: Reaction[]) => setQueue(next)] as const;
}

/** One pet's transparent desktop window. */
export function PetWindow({ id }: { id: PetId }) {
  const [preferences, setPreferences] = useState(defaultPets);
  const [revision, setRevision] = useState(0);
  const [reaction, play] = useReactions();
  const [dragging, setDragging] = useState<"left" | "right" | null>(null);
  const [shaken, setShaken] = useState(false);
  const [motion, setMotion] = useState<PetMotion | null>(null);
  const [friendSide, setFriendSide] = useState<PetMeeting["side"]>("right");
  const [waiting, setWaiting] = useState(false);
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
  const { mood } = status;
  const friend = known.find((p) => p.id !== id);
  const friendWorks = !!friend && works.has(friend.mood);
  const level = preferences.levels?.[id] ?? "ground";
  const send = (action: string, value?: PetCommandValue) => desktopBridge()?.pet?.(action, value).catch(() => null);

  const waits = waiting && friendWorks && mood === "idle";
  const free = mood === "idle" && !reaction && !dragging && !waits;
  const roams = preferences.walk && !preferences.fixed && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pastime = usePastime({ idle: free && !motion, lively: preferences.lively, level, stroll: roams ? () => void send("stroll") : null });
  const walking = motion === "left" || motion === "right" ? motion : null;
  // Work, a question or being touched: she stops where she is.
  useEffect(() => { if (walking && !free) void send("stand"); }, [walking, free]);

  useEffect(() => {
    document.body.classList.add("pet-mode");
    document.documentElement.classList.add("pet-mode");
    document.title = petNames[id];
    const bridge = desktopBridge();
    bridge?.pet?.("state").then(setPreferences).catch(() => {});
    const unsubscribe = [bridge?.onPetState?.(setPreferences), bridge?.onPetMotion?.(setMotion)];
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
      for (const stop of unsubscribe) stop?.();
      document.removeEventListener("visibilitychange", visibility);
      document.body.classList.remove("pet-mode");
      document.documentElement.classList.remove("pet-mode");
    };
  }, [id]);

  const before = useRef(mood);
  useEffect(() => {
    // Nobody falls asleep in an instant, and new work wakes her at once.
    if (before.current === "idle" && mood === "sleep") play({ pose: "yawn" });
    if (before.current === "sleep" && works.has(mood)) play({ pose: "wake", quiet: true });
    before.current = mood;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mood]);

  const meet = ({ side, visit }: PetMeeting) => {
    setFriendSide(side);
    const asleep = [mood, friend?.mood].includes("sleep");
    // Nobody chats while one of them needs the user, and a visitor lets the other one sleep.
    if (known.some((p) => p.mood === "waiting_approval" || p.mood === "waiting_user") || (visit && asleep)) return;
    awakeUntil.current = Date.now() + awakeFor;
    // One at work goes on with it, and the other sits down quietly beside her.
    if (works.has(mood)) return;
    setWaiting(friendWorks);
    if (reaction?.pose === "dizzy") return;
    if (friendWorks) play({ pose: "greet", quiet: true });
    else play({ pose: "greet" }, { pose: "high_five", quiet: true });
  };
  const met = useRef(meet);
  met.current = meet;
  useEffect(() => desktopBridge()?.onPetGreet?.((meeting) => met.current(meeting)), []);
  useEffect(() => {
    if (!waiting) return;
    if (!friendWorks) {
      setWaiting(false);
      if (friend?.mood === "done" && mood === "idle") play({ pose: "high_five", quiet: true });
      return;
    }
    const timer = setTimeout(() => setWaiting(false), patience);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, friendWorks]);

  const touch = (pose: "petted" | "wake") => {
    awakeUntil.current = Date.now() + awakeFor;
    play({ pose });
  };
  /** Let go in the air, she first has to find her balance there. */
  const settle = (from: PetLevel, to: PetLevel, dizzy: boolean) => {
    const start: Reaction[] = [];
    if (dizzy) start.push({ pose: "dizzy" });
    else if (to === "high" && from !== "high") start.push({ pose: "scared" });
    if (to !== "ground" && to !== from) start.push({ pose: "hover_start", quiet: true });
    if (start.length) play(...start);
  };
  const release = () => {
    if (press.current?.moved) {
      const dizzy = press.current.shaken;
      void send("dragEnd")?.then((state) => settle(level, state?.levels?.[id] ?? "ground", dizzy));
      setDragging(null);
      setShaken(false);
      suppressClick.current = true;
      // The click that follows a drag arrives in this same turn, or not at all.
      setTimeout(() => (suppressClick.current = false));
    }
    press.current = null;
  };
  const held = dragging ? (shaken ? "dizzy" : "dragged") : null;
  const resting: PetPose = level === "high" ? "high" : level === "middle" ? "hover" : "idle";
  const pose: PetPose = held ?? (motion === "fall" ? "dragged" : reaction?.pose)
    ?? (walking ? (level === "ground" ? "walk" : "fly") : waits ? "wait" : pastime ?? (told || mood === "idle" ? resting : mood));
  const said = reaction && !reaction.quiet && reaction.pose !== "hover_start" && reaction.pose !== "high_five" ? reaction.pose : null;
  usePetReport(pets.data && !pets.error ? {
    id, status, act: held ?? said, aloft: level !== "ground",
    lift: needsRide(status.id, level, pose, skin) ? 14 : 0,
  } : null);
  return <main className="pet-window" style={{ zoom: preferences[`${id}Scale`] }}
    onContextMenu={(e) => { e.preventDefault(); void send("menu", menuItems(petTasks(status))); }}
    onClickCapture={(e) => { if (suppressClick.current) { e.stopPropagation(); e.preventDefault(); } }}
    onPointerEnter={() => { if (walking) void send("stand"); }}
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
        setWaiting(false);
        e.currentTarget.setPointerCapture?.(e.pointerId);
        void send("dragStart");
      } else if (Math.abs(e.screenX - start.x) > 2) setDragging(e.screenX < start.x ? "left" : "right");
      start.x = e.screenX;
      if (trackShake(start, e.screenX, e.timeStamp)) setShaken(true);
      void send("dragMove");
    }}
    onPointerUp={release} onPointerCancel={release}>
    <Pet status={status} skin={skin} pose={pose} level={level} facing={dragging ?? walking ?? friendSide}
      onOpen={(sessionId) => void send("open", sessionId)}
      onTasks={(tasks) => void send("tasks", menuItems(tasks))}
      onPet={() => touch(mood === "sleep" ? "wake" : "petted")} />
  </main>;
}
