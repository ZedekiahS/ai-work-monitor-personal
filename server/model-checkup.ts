// Check-ups and records of 「模型体检」. One JSON file per check-up in the data folder;
// nothing is uploaded.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { checkupAnswers, drawingOf, reviewAll, type Answer, type Checkup, type Review } from "../core/model-checkup.js";
import type { Ask } from "./model-test-codex.js";

export type AnswerSummary = Omit<Answer, "text" | "prompt">;
export type CheckupSummary = Omit<Checkup, "answers"> & { answers: AnswerSummary[]; active: boolean; review: Review };
export type CheckupDetail = Omit<Checkup, "answers"> & { answers: (Answer & { svg?: string | null })[] };

const atOnce = 3, textLimit = 600_000;

export class ModelCheckups {
  private folder: string;
  private loaded?: Map<string, Checkup>;
  private active?: { id: string; stop: AbortController; done: Promise<void> };
  constructor(dataDir: string, private ask: Ask) {
    this.folder = path.join(path.resolve(dataDir), "model-checkups");
  }
  private get runs() {
    if (this.loaded) return this.loaded;
    this.loaded = new Map();
    let names: string[] = [];
    try { names = fs.readdirSync(this.folder); } catch { /* No check-up yet. */ }
    for (const name of names.filter((n) => n.endsWith(".json"))) {
      try {
        const run: Checkup = JSON.parse(fs.readFileSync(path.join(this.folder, name), "utf8"));
        if (run.id + ".json" !== name || !Array.isArray(run.answers)) continue;
        // The app closed while Codex was still answering.
        for (const answer of run.answers) if (answer.state === "running" || answer.state === "waiting") answer.state = "stopped";
        this.loaded.set(run.id, run);
      } catch { /* Leave a file that is not ours alone. */ }
    }
    return this.loaded;
  }
  private save(run: Checkup) {
    // Deleted while an answer was still on its way.
    if (!this.runs.has(run.id)) return;
    fs.mkdirSync(this.folder, { recursive: true });
    const file = path.join(this.folder, run.id + ".json"), temp = file + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(run));
    fs.renameSync(temp, file);
  }
  /** For the background run, which has nobody to report a full disk to. */
  private trySave(run: Checkup) {
    try { this.save(run); } catch (error) { console.error("Cannot save the model check-up:", (error as Error).message); }
  }
  private find(id: unknown) {
    const run = typeof id === "string" ? this.runs.get(id) : undefined;
    if (!run) throw Error("没有找到这次体检");
    return run;
  }
  /** The latest first. */
  list(): CheckupSummary[] {
    const reviews = reviewAll([...this.runs.values()]);
    return [...this.runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((run) => ({
      ...run, active: this.active?.id === run.id, review: reviews.get(run.id)!,
      answers: run.answers.map(({ text, prompt, ...answer }) => answer),
    }));
  }
  private summary(run: Checkup) { return this.list().find((r) => r.id === run.id)!; }
  detail(id: unknown): CheckupDetail {
    const run = this.find(id);
    return { ...run, answers: run.answers.map((a) => (a.kind === "drawing" && a.text ? { ...a, svg: drawingOf(a.text) } : a)) };
  }
  /** What earlier requests took, to foresee the next check-up. */
  measured(model: string, effort: string) {
    return [...this.runs.values()].filter((run) => run.model === model && run.effort === effort)
      .flatMap((run) => run.answers.flatMap((a) => (a.kind !== "drawing" && a.usage ? [a.usage] : []))).slice(-40);
  }
  create(input: any): CheckupSummary {
    const { model, effort = "" } = input ?? {};
    if (typeof model !== "string" || !/^[\w.:/@-]{1,80}$/.test(model)) throw Error("模型名称不正确");
    if (typeof effort !== "string" || !/^[\w-]{0,40}$/.test(effort)) throw Error("思考强度不正确");
    this.free();
    const run: Checkup = { id: randomUUID(), createdAt: new Date().toISOString(), model, effort, answers: checkupAnswers(input.drawing === true) };
    this.runs.set(run.id, run);
    this.save(run);
    this.start(run);
    return this.summary(run);
  }
  /** Ask again for what did not finish. */
  retry(id: unknown) {
    const run = this.find(id);
    this.free();
    run.answers = run.answers.map((a) => (a.state === "failed" || a.state === "stopped"
      ? { kind: a.kind, state: "waiting", prompt: a.prompt, ...(a.wanted && { wanted: a.wanted }) } : a));
    this.start(run);
    return this.summary(run);
  }
  private free() {
    if (this.active) throw Error("还有一次体检在进行，请等它完成或先停止");
  }
  private start(run: Checkup) {
    const stop = new AbortController(), queue = run.answers.filter((a) => a.state === "waiting");
    const next = async () => {
      for (let answer = queue.shift(); answer && !stop.signal.aborted; answer = queue.shift()) await this.request(run, answer, stop.signal);
    };
    const done = Promise.all(Array.from({ length: atOnce }, next)).then(() => {
      for (const answer of run.answers) if (answer.state === "waiting") answer.state = "stopped";
      run.finishedAt = new Date().toISOString();
      this.active = undefined;
      this.trySave(run);
    });
    this.active = { id: run.id, stop, done };
  }
  private async request(run: Checkup, answer: Answer, signal: AbortSignal) {
    const from = Date.now();
    answer.state = "running";
    this.trySave(run);
    try {
      const reply = await this.ask({ model: run.model, effort: run.effort, prompt: answer.prompt, signal });
      Object.assign(answer, {
        text: reply.text.slice(0, textLimit), usage: reply.usage, ms: Date.now() - from, served: reply.served,
        ...(reply.usedTools && { usedTools: true }), ...(reply.rerouted && { rerouted: reply.rerouted }),
      });
      if (answer.kind === "drawing" && !drawingOf(reply.text)) throw Error("回答里没有完整的 SVG");
      answer.state = "done";
    } catch (error) {
      answer.state = signal.aborted ? "stopped" : "failed";
      if (!signal.aborted) answer.error = (error as Error).message;
    }
    this.trySave(run);
  }
  async stop(id?: unknown) {
    const active = this.active;
    if (!active || (id !== undefined && active.id !== id)) return;
    active.stop.abort();
    await active.done;
  }
  async remove(id: unknown) {
    const run = this.find(id);
    await this.stop(run.id);
    this.runs.delete(run.id);
    fs.rmSync(path.join(this.folder, run.id + ".json"), { force: true });
  }
}
