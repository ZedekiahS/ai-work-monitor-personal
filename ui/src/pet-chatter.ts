// Decides what the pets say and when. The words are in pet-lines.ts, the bubble
// that shows them in pet-talk.tsx.
import type { PetId, PetMood, PetStatus } from "../../core/pet";
import type { PetPreferences } from "./desktop";
import { chats, lines, type Chat, type Occasion } from "./pet-lines";

type Talk = PetPreferences["talk"];
/** How much they may say, and which of them are on the desktop. */
export type Company = Pick<PetPreferences, "talk" | PetId>;
/** What the user is doing with a pet right now. */
export type PetAct = "petted" | "dizzy" | "wake" | "dragged" | "greet" | "scared" | "yawn";
/** Sent by a pet's window whenever it draws itself, at least every few seconds. */
export interface PetReport {
  id: PetId; status: PetStatus; act: PetAct | null;
  /** How far she is above the bottom of her window, and whether she is up in the air. */
  lift: number; aloft: boolean;
}
/** `plain`: nothing else is written over the pet's head. */
export interface Speech { id: PetId; text: string; until: number; plain: boolean; lift: number }

const second = 1000, minute = 60 * second;
/** A pet not heard of for this long is not on the desktop. */
const goneAfter = 15 * second;
/** The same occasion does not make a pet speak again before this. */
const pause: Record<Exclude<Occasion, "working" | "alone" | "aloft">, number> = {
  petted: 0, dizzy: 0, wake: 0, dragged: 5 * minute, scared: minute, yawn: 30 * minute, hello: 30 * minute,
  waiting_approval: minute, waiting_user: minute, failed: 3 * minute, done: 3 * minute, start: 5 * minute,
  break: 15 * minute, reset: 30 * minute, tired: 60 * minute, night: 120 * minute,
};
/** Said about ordinary work, so much rarer when the user wants less of it. */
const ordinary = new Set<Occasion>(["start", "done"]);
const news = ["waiting_approval", "waiting_user", "failed", "done", "break", "reset", "tired"] as const;
const quiet = new Set<PetMood>(["idle", "sleep", "tired"]);
export const works = new Set<PetMood>(["coding", "command", "reading", "thinking"]);
const isNews = (mood: PetMood): mood is (typeof news)[number] => (news as readonly PetMood[]).includes(mood);
const other = (id: PetId): PetId => (id === "codex" ? "claude" : "codex");
const percent = (status?: PetStatus) => status?.quota?.remaining ?? null;
export const quotaText = (value: number) => (value > 0 && value < 1 ? "<1" : String(Math.floor(value))) + "%";
export const readingTime = (text: string) => Math.min(8000, 1800 + text.length * 160);

export class Chatter {
  /** How many tasks each AI worked on today, once known. */
  today: Record<PetId, number> | null = null;
  private pets = new Map<PetId, PetReport & { at: number }>();
  private speech: Speech | null = null;
  private queue: [PetId, string][] = [];
  /** Whether the queue is a conversation, which anything that really happens may cut short. */
  private chatting = false;
  private spoke = new Map<string, number>();
  private recent: string[] = [];
  private nextChat = 0;
  constructor(private random: () => number = Math.random) {}

  hear(report: PetReport, now: number, { talk, ...shown }: Company) {
    // The window of a pet that was put away is only hidden, and goes on reporting.
    if (!shown[report.id]) return;
    const before = this.pets.get(report.id);
    this.pets.set(report.id, { ...report, at: now });
    const { id, act, status: { mood } } = report;
    if (!before) this.say(id, mood === "waiting_approval" || mood === "waiting_user" ? mood : "hello", now, talk);
    else if (act !== before.act && act === "greet") this.greet(now);
    else if (act !== before.act && act) this.say(id, act as Occasion, now, talk);
    else if (mood !== before.status.mood && isNews(mood)) this.say(id, mood, now, talk);
    else if (works.has(mood) && quiet.has(before.status.mood)) this.say(id, "start", now, talk);
  }

  /** What to show now; called a few times a second. */
  tick(now: number, { talk, ...shown }: Company): Speech | null {
    for (const [id, pet] of this.pets) if (!shown[id] || now - pet.at > goneAfter) this.pets.delete(id);
    if (talk === "off") {
      this.stop();
      return null;
    }
    if (this.speech) {
      if (now < this.speech.until && this.pets.has(this.speech.id)) return this.speech;
      // A short breath between two lines.
      this.speech = null;
      return null;
    }
    if (this.chatting && this.queue.some(([id]) => !this.pets.has(id))) this.queue = [];
    if (!this.queue.length) {
      this.chatting = false;
      const wait = (talk === "often" ? 4 + 4 * this.random() : 15 + 10 * this.random()) * minute;
      if (!this.nextChat) this.nextChat = now + Math.min(wait, 3 * minute);
      else if (now >= this.nextChat) {
        this.nextChat = now + wait;
        this.chat(now);
      }
    }
    const next = this.queue.shift();
    const speaker = next && this.pets.get(next[0]);
    if (speaker) this.speech = {
      id: next[0], text: next[1], until: now + readingTime(next[1]),
      plain: !speaker.status.quota && (speaker.status.mood === "idle" || speaker.status.mood === "sleep"), lift: speaker.lift,
    };
    return this.speech;
  }

  private stop() {
    this.speech = null;
    this.queue = [];
    this.chatting = false;
  }
  private rested(id: PetId, occasion: Occasion, now: number, talk: Talk = "often") {
    const wait = occasion === "working" || occasion === "alone" || occasion === "aloft" ? 0 : pause[occasion] * (ordinary.has(occasion) && talk === "some" ? 4 : 1);
    return now - (this.spoke.get(id + occasion) ?? -Infinity) >= wait;
  }
  private say(id: PetId, occasion: Occasion, now: number, talk: Talk) {
    if (talk === "off" || !this.rested(id, occasion, now, talk)) return;
    const text = this.pick(lines[id][occasion].map((line) => this.fill(line, id, now)));
    if (!text) return;
    if (this.chatting) this.stop();
    // What a pet says next replaces what it was saying; the other one may finish.
    if (this.speech?.id === id) this.speech = null;
    this.queue = [...this.queue.filter(([speaker]) => speaker !== id), [id, text]];
    this.spoke.set(id + occasion, now);
  }
  private greet(now: number) {
    // Both windows report the same meeting.
    if (this.pets.size < 2 || now - (this.spoke.get("greet") ?? -Infinity) < 5 * second) return;
    this.spoke.set("greet", now);
    this.start(this.fitting(now, (chat) => chat.when === "greet"));
  }

  /** Something to pass the time, unless there is news the user should see first. */
  private chat(now: number) {
    const here = [...this.pets.values()];
    if (!here.length || here.some(({ status, act }) => act || (isNews(status.mood) && status.mood !== "tired"))) return;
    const awake = here.filter(({ status }) => status.mood !== "sleep").map(({ id }) => id);
    const hour = new Date(now).getHours();
    if (hour >= 23 || hour < 5) {
      const id = awake.find((pet) => this.rested(pet, "night", now));
      const text = id && this.pick(lines[id].night.map((line) => this.fill(line, id, now)));
      if (text) {
        for (const pet of awake) this.spoke.set(pet + "night", now);
        this.start([[[id, text]]]);
        return;
      }
    }
    const mumbling = (occasion: "working" | "alone" | "aloft", fits: (pet: PetReport) => boolean) =>
      awake.filter((id) => fits(this.pets.get(id)!)).flatMap((id) => lines[id][occasion].flatMap((line) => {
        const text = this.fill(line, id, now);
        return text ? [[[id, text]] as [PetId, string][]] : [];
      }));
    const talks = here.length === 2 ? this.fitting(now, (chat) => chat.when !== "greet" && this.fits(chat)) : [];
    // In company they mostly talk to each other.
    const musing = talks.length && this.random() < 0.7 ? []
      : [...mumbling("alone", ({ status }) => status.mood === "idle"), ...mumbling("aloft", ({ status, aloft }) => aloft && status.mood === "idle")];
    this.start([...talks, ...mumbling("working", ({ status }) => works.has(status.mood)), ...musing]);
  }
  private fits({ when }: Chat) {
    const mood = (id: PetId) => this.pets.get(id)!.status.mood;
    const busy = (id: PetId) => works.has(mood(id)), asleep = (id: PetId) => mood(id) === "sleep";
    if (when === "codexAsleep" || when === "claudeAsleep") {
      const id = when === "codexAsleep" ? "codex" : "claude";
      return asleep(id) && !asleep(other(id));
    }
    if (asleep("codex") || asleep("claude")) return false;
    const today = this.today, left = { codex: percent(this.pets.get("codex")!.status), claude: percent(this.pets.get("claude")!.status) };
    switch (when) {
      case "codexMore": return !!today && today.claude > 0 && today.codex > today.claude;
      case "claudeMore": return !!today && today.codex > 0 && today.claude > today.codex;
      case "codexLow": return left.codex !== null && left.claude !== null && left.codex <= 25 && left.claude > left.codex;
      case "claudeLow": return left.codex !== null && left.claude !== null && left.claude <= 25 && left.codex > left.claude;
      case "codexBusy": return busy("codex") && !busy("claude");
      case "claudeBusy": return busy("claude") && !busy("codex");
      default: return !busy("codex") && !busy("claude");
    }
  }
  private fitting(now: number, wanted: (chat: Chat) => boolean) {
    return chats.filter(wanted).flatMap((chat) => {
      const says = chat.says.map(([id, line]) => [id, this.fill(line, id, now)] as const);
      return says.every(([, text]) => text) ? [says as [PetId, string][]] : [];
    });
  }
  private start(choices: [PetId, string][][]) {
    const first = this.pick(choices.map((says) => says[0][1]));
    if (!first) return;
    this.stop();
    this.queue = [...choices.find((says) => says[0][1] === first)!];
    this.chatting = true;
  }
  /** One of them at random, but not what was just heard. */
  private pick(texts: (string | null)[]) {
    const known = texts.filter((text) => text !== null);
    const unheard = known.filter((text) => !this.recent.includes(text));
    const from = unheard.length ? unheard : known;
    const text = from[Math.floor(this.random() * from.length)];
    if (text) this.recent = [...this.recent.filter((x) => x !== text), text].slice(-12);
    return text;
  }
  /** Puts the numbers in, or gives up on the line when one is unknown. */
  private fill(line: string, id: PetId, now: number): string | null {
    const quota = (pet: PetId) => {
      const left = percent(this.pets.get(pet)?.status);
      return left === null ? null : quotaText(left);
    };
    const facts: Record<string, string | number | null | undefined> = {
      任务: this.pets.get(id)?.status.tasks.length || null,
      额度: quota(id),
      codex今天: this.today?.codex,
      claude今天: this.today?.claude,
      codex额度: quota("codex"),
      claude额度: quota("claude"),
      几点: `${new Date(now).getHours()} 点`,
    };
    let known = true;
    const text = line.replace(/\{(.+?)\}/g, (_, name) => {
      const value = facts[name];
      if (value === null || value === undefined) known = false;
      return String(value);
    });
    return known ? text : null;
  }
}
