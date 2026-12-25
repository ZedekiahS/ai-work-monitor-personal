// What the desktop pets act out, derived from facts the monitor already has.
// Nothing here reads conversations: tool names and event times are enough.
export type PetId = "codex" | "claude";
export type PetMood =
  | "waiting_approval"
  | "waiting_user"
  | "failed"
  | "done"
  | "break"
  | "coding"
  | "command"
  | "reading"
  | "thinking"
  | "reset"
  | "tired"
  | "idle"
  | "sleep";

export interface PetSession {
  id: string;
  title: string;
  provider: string;
  /** The stored state, before the monitor's short freshness limit turns it into "unknown". */
  state: string;
  stateAt: string | null;
  child: boolean;
  lastEventAt: string | null;
  /** Last time the model itself said something or started a tool. */
  lastModelAt: string | null;
  /** The most recent tool call, and whether its result is still missing. */
  tool: { name: string; at: string; open: boolean } | null;
  /** When Claude Code reported that it had been waiting for this session's user. */
  reportedWaitAt?: string | null;
}
export interface PetTask {
  id: string;
  title: string;
  mood: PetMood;
}
export interface PetQuota {
  provider: string;
  group: string;
  window: string;
  remainingPercent: number | null;
  resetsAt: string | null;
  observedAt: string;
  fresh: boolean;
}
export interface PetStatus {
  id: PetId;
  mood: PetMood;
  /** The task a click should open; null when the mood is not about one task. */
  sessionId: string | null;
  title: string | null;
  /** When the news in `mood` happened, which tells one piece of news from the next. */
  at: string | null;
  /** The work that goes on while a finished task is announced. */
  next: { mood: PetMood; sessionId: string; title: string } | null;
  /** Tasks being worked on or waiting, most urgent first. Subagents belong to their task. */
  tasks: PetTask[];
  quota: { remaining: number; window: string; resetsAt: string | null; low: boolean } | null;
}

const second = 1000,
  minute = 60 * second;
/** Outcomes interrupt other work only briefly; a failure then stays while nothing else happens. */
const newsFor = 45 * second,
  failureFor = 10 * minute;
const waitingFor = 12 * 60 * minute;
/** Logs are written when a step completes, so a quiet minute is normal and a long command more so. */
const workingFor = 5 * minute,
  toolFor = 30 * minute;
const toolShownFor = 10 * second;
const sleepAfter = 10 * minute;
const resetFor = 10 * minute;
const breakFor = 3 * minute;
// Tools that do nothing but put a question to the user.
const asks = /^(askuserquestion|exitplanmode|request_user_input(_async)?)$/;

export const petOf = (provider: string): PetId => (provider.startsWith("claude") ? "claude" : "codex");

const toolName = (name: string) => name.toLowerCase().split(/__|\./).at(-1)!;
export function toolMood(name: string): "coding" | "command" | "reading" | "thinking" {
  const tool = toolName(name);
  if (/patch|edit|write(?!_stdin)/.test(tool)) return "coding";
  if (/bash|shell|exec|command|stdin|terminal/.test(tool)) return "command";
  if (/read|grep|glob|search|fetch|view|list|open/.test(tool)) return "reading";
  return "thinking";
}

export function petStatus(
  id: PetId,
  input: {
    sessions: PetSession[];
    quotas: PetQuota[];
    lowThreshold: number;
    /** When this AI's quota was last announced as reset. */
    resetAt?: string | null;
    /** When a rest was last suggested, null once the user has rested. */
    breakAt?: string | null;
  },
  now = Date.now(),
): PetStatus {
  const age = (at: string | null | undefined) => {
    const t = at ? now - Date.parse(at) : NaN;
    return Number.isFinite(t) ? Math.max(0, t) : Infinity;
  };
  const sessions = input.sessions.filter((s) => petOf(s.provider) === id);
  const newest = (list: PetSession[]) =>
    list.reduce<PetSession | null>((a, b) => (!a || age(b.stateAt) < age(a.stateAt) ? b : a), null);
  // A permission request carries no call id, so its answer is never recorded.
  // The model speaking again some seconds later shows that it was answered.
  const answered = (s: PetSession) => age(s.stateAt) - age(s.lastModelAt) > 5 * second;
  const waitOf = (s: PetSession): { mood: PetMood; at: string } | null => {
    if ((s.state === "waiting_approval" || s.state === "waiting_user") && !answered(s))
      return age(s.stateAt) < waitingFor ? { mood: s.state, at: s.stateAt! } : null;
    if (s.state !== "running") return null;
    if (s.tool?.open && asks.test(toolName(s.tool.name)) && age(s.tool.at) < waitingFor)
      return { mood: "waiting_user", at: s.tool.at };
    // Claude Code's report has no matching "answered"; the tool's result, or
    // anything else written later when no tool is left open, ends the wait.
    const at = s.reportedWaitAt;
    if (at && age(at) < waitingFor && (s.tool?.open ? age(s.tool.at) >= age(at) : age(s.lastEventAt) >= age(at)))
      return { mood: "waiting_approval", at };
    return null;
  };
  const working = sessions.filter(
    (s) =>
      ["running", "waiting_approval", "waiting_user"].includes(s.state) && !waitOf(s) &&
      age(s.lastEventAt ?? s.stateAt) < (s.tool?.open ? toolFor : workingFor),
  );
  const workMood = (s: PetSession): PetMood =>
    s.tool && (s.tool.open || age(s.tool.at) < toolShownFor) ? toolMood(s.tool.name) : "thinking";
  const waits = sessions
    .flatMap((s) => { const wait = waitOf(s); return wait ? [{ s, ...wait }] : []; })
    // An approval blocks the work itself, so it comes before a question.
    .sort((a, b) => Number(b.mood === "waiting_approval") - Number(a.mood === "waiting_approval") || age(a.at) - age(b.at));
  working.sort((a, b) => age(a.lastEventAt) - age(b.lastEventAt));
  // Subagents finish all the time; only the outcome of the task itself is news.
  const outcome = (state: string, within: number) =>
    newest(sessions.filter((s) => !s.child && s.state === state && age(s.stateAt) < within));

  const fresh = input.quotas.filter((q) => petOf(q.provider) === id && q.fresh && q.remainingPercent !== null);
  // With several accounts, follow the one read last; of its windows, the tightest.
  const current = fresh.reduce<PetQuota | null>((a, b) => (!a || age(b.observedAt) < age(a.observedAt) ? b : a), null);
  const tight = fresh
    .filter((q) => q.group === current?.group)
    .reduce<PetQuota | null>((a, b) => (!a || b.remainingPercent! < a.remainingPercent! ? b : a), null);
  const remaining = tight ? Math.max(0, Math.min(100, tight.remainingPercent!)) : 0;
  const quota = tight
    ? { remaining, window: tight.window, resetsAt: tight.resetsAt, low: remaining <= input.lowThreshold }
    : null;

  const mains = working.filter((s) => !s.child);
  const tasks: PetTask[] = [
    ...waits.map(({ s, mood }) => ({ id: s.id, title: s.title, mood })),
    ...(mains.length || waits.length ? mains : working.slice(0, 1)).map((s) => ({ id: s.id, title: s.title, mood: workMood(s) })),
  ];
  const status = (mood: PetMood, s: { id: string; title: string } | null = null, at: string | null = null): PetStatus => ({
    id, mood, sessionId: s?.id ?? null, title: s?.title ?? null, at, next: null, tasks, quota,
  });
  if (waits.length) return status(waits[0].mood, waits[0].s);
  const failed = outcome("failed", failureFor),
    done = outcome("completed", newsFor);
  const news = [failed && age(failed.stateAt) < newsFor ? failed : null, done].filter((s) => s !== null);
  const latest = newest(news);
  if (latest && latest === done) {
    const [s] = working;
    return { ...status("done", done, done.stateAt), next: s ? { mood: workMood(s), sessionId: s.id, title: s.title } : null };
  }
  if (latest) return status("failed", latest, latest.stateAt);
  if (age(input.breakAt) < breakFor) return status("break", null, input.breakAt);
  if (working.length) return status(workMood(working[0]), working[0]);
  if (failed) return status("failed", failed, failed.stateAt);
  if (age(input.resetAt) < resetFor) return status("reset", null, input.resetAt);
  if (quota?.low) return status("tired");
  const quiet = Math.min(Infinity, ...sessions.map((s) => age(s.lastEventAt)));
  return status(quiet > sleepAfter ? "sleep" : "idle");
}
