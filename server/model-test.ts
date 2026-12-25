// Runs and records of 「模型测试」. One JSON file per run in the data folder; nothing
// is uploaded. Questions are not stored: the seed gives them back.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  createPart, dimensions, drawingOf, drawingPrompt, gradePart, isPart, meaningfulGap, paperVersion, partPrompt, perDimension,
  type DimensionId, type PartId, type RunCode, type Verdict,
} from "../core/model-test.js";
import type { Usage } from "../core/model.js";
import type { Ask } from "./model-test-codex.js";

export const products = ["codex", "claude", "chatgpt", "other"] as const;
export type Product = (typeof products)[number];
/** What to look for in the drawing, ticked by the user. */
export const drawingChecks = ["wheels", "pedals", "view", "beak"] as const;
export type RunPart = {
  id: PartId;
  /** "waiting" is queued for Codex, or not pasted yet for the others. */
  state: "waiting" | "running" | "done" | "failed" | "stopped";
  /** The answer as received, kept so that a wrong grade can be looked into. */
  answer?: string;
  verdicts?: Verdict[];
  usage?: Usage | null;
  ms?: number;
  usedTools?: boolean;
  error?: string;
};
export type Run = {
  id: string; createdAt: string; seed: string; version: number;
  product: Product; model: string; effort: string; parts: RunPart[]; checks?: string[];
};
export type PartSummary = Omit<RunPart, "answer" | "verdicts"> & { right?: number; total?: number };
export type RunSummary = Omit<Run, "parts"> & { parts: PartSummary[]; active: boolean };
export type RunDetail = Omit<Run, "parts"> & { parts: (RunPart & { svg?: string | null })[] };

const atOnce = 3, answerLimit = 600_000;
const text = (value: unknown, name: string, limit: number) => {
  if (typeof value !== "string" || value.length > limit) throw Error(`${name}不正确`);
  return value.trim();
};

export class ModelTests {
  private folder: string;
  private loaded?: Map<string, Run>;
  private active?: { id: string; stop: AbortController; done: Promise<void> };
  constructor(dataDir: string, private ask: Ask, private runCode: RunCode) {
    this.folder = path.join(path.resolve(dataDir), "model-tests");
  }
  private get runs() {
    if (this.loaded) return this.loaded;
    this.loaded = new Map();
    let names: string[] = [];
    try { names = fs.readdirSync(this.folder); } catch { /* No run yet. */ }
    for (const name of names.filter((n) => n.endsWith(".json"))) {
      try {
        const run: Run = JSON.parse(fs.readFileSync(path.join(this.folder, name), "utf8"));
        if (run.id + ".json" !== name || !Array.isArray(run.parts)) continue;
        // The app closed while Codex was still answering.
        if (run.product === "codex") for (const part of run.parts) if (part.state === "running" || part.state === "waiting") part.state = "stopped";
        this.loaded.set(run.id, run);
      } catch { /* Leave a file that is not ours alone. */ }
    }
    return this.loaded;
  }
  private save(run: Run) {
    // Deleted while an answer was still on its way.
    if (!this.runs.has(run.id)) return;
    fs.mkdirSync(this.folder, { recursive: true });
    const file = path.join(this.folder, run.id + ".json"), temp = file + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(run));
    fs.renameSync(temp, file);
  }
  /** For the background run, which has nobody to report a full disk to. */
  private trySave(run: Run) {
    try { this.save(run); } catch (error) { console.error("Cannot save the model test:", (error as Error).message); }
  }
  private find(id: unknown) {
    const run = typeof id === "string" ? this.runs.get(id) : undefined;
    if (!run) throw Error("没有找到这次测试");
    return run;
  }
  private summary({ parts, ...run }: Run): RunSummary {
    return {
      ...run, active: this.active?.id === run.id,
      parts: parts.map(({ answer, verdicts, ...part }) => ({
        ...part, ...(verdicts && { right: verdicts.filter((v) => v.ok).length, total: verdicts.length }),
      })),
    };
  }
  list() {
    return {
      dimensions, perDimension, paperVersion,
      runs: [...this.runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((run) => this.summary(run)),
      /** Points that count as a real difference, by rounds on each side: one dimension, then the total. */
      gaps: [1, 2, 3, 4, 5].map((a) => [1, 2, 3, 4, 5].map((b) => {
        const [x, y] = [a * perDimension, b * perDimension], six = dimensions.length;
        return [meaningfulGap(x, y, six), meaningfulGap(x * six, y * six)] as const;
      })),
    };
  }
  detail(id: unknown): RunDetail {
    const { parts, ...run } = this.find(id);
    return { ...run, parts: parts.map((part) => (part.id === "drawing" && part.answer ? { ...part, svg: drawingOf(part.answer) } : part)) };
  }
  /** Output of earlier parts, to foresee what the next run takes. */
  measured(model: string, effort: string) {
    return [...this.runs.values()].filter((run) => run.product === "codex" && run.model === model && run.effort === effort)
      .flatMap((run) => run.parts.flatMap((part) => (part.id !== "drawing" && part.usage ? [part.usage] : []))).slice(-30);
  }
  prompt(id: unknown, part: unknown) {
    const run = this.find(id);
    if (!isPart(part) || !run.parts.some((p) => p.id === part)) throw Error("这次测试没有这一项");
    return this.promptOf(run, part);
  }
  private promptOf(run: Run, part: PartId) {
    return part === "drawing" ? drawingPrompt : partPrompt(createPart(run.seed, part));
  }
  create(input: any): RunSummary {
    if (!products.includes(input?.product)) throw Error("请选择要测的 AI");
    const model = text(input.model, "模型名称", 80), effort = text(input.effort ?? "", "思考强度", 40);
    if (!model || (input.product === "codex" && !/^[\w.:/@-]+$/.test(model))) throw Error("模型名称不正确");
    const wanted: unknown[] = Array.isArray(input.parts) ? input.parts : [];
    // Kept in the fixed order, whatever the page sends.
    const parts = [...dimensions.map((d) => d.id), "drawing" as const].filter((id) => wanted.includes(id));
    if (!parts.length) throw Error("至少选一项");
    const same = input.sameAs ? this.find(input.sameAs) : null;
    if (same && same.version !== paperVersion) throw Error("出题方式已经更新，不能再用那次的题目");
    if (input.product === "codex") this.free();
    const run: Run = {
      id: randomUUID(), createdAt: new Date().toISOString(), seed: same?.seed ?? randomUUID(), version: paperVersion,
      product: input.product, model, effort, parts: parts.map((id) => ({ id, state: "waiting" })),
    };
    this.runs.set(run.id, run);
    this.save(run);
    if (run.product === "codex") this.start(run);
    return this.summary(run);
  }
  /** Ask again for the parts of a Codex run that did not finish. */
  retry(id: unknown) {
    const run = this.find(id);
    if (run.product !== "codex") throw Error("只有 Codex 的测试能重跑");
    if (run.version !== paperVersion) throw Error("出题方式已经更新，请重新开始一次测试");
    this.free();
    for (const part of run.parts) if (part.state === "failed" || part.state === "stopped") {
      part.state = "waiting";
      delete part.error;
    }
    this.start(run);
    return this.summary(run);
  }
  private free() {
    if (this.active) throw Error("还有一次测试在进行，请等它完成或先停止");
  }
  private start(run: Run) {
    const stop = new AbortController(), queue = run.parts.filter((part) => part.state === "waiting");
    const next = async () => {
      for (let part = queue.shift(); part && !stop.signal.aborted; part = queue.shift()) await this.answer(run, part, stop.signal);
    };
    const done = Promise.all(Array.from({ length: atOnce }, next)).then(() => {
      for (const part of run.parts) if (part.state === "waiting") part.state = "stopped";
      this.active = undefined;
      this.trySave(run);
    });
    this.active = { id: run.id, stop, done };
  }
  private async answer(run: Run, part: RunPart, signal: AbortSignal) {
    const from = Date.now();
    part.state = "running";
    this.trySave(run);
    try {
      const reply = await this.ask({ model: run.model, effort: run.effort, prompt: this.promptOf(run, part.id), signal });
      Object.assign(part, { usage: reply.usage, usedTools: reply.usedTools || undefined, ms: Date.now() - from });
      await this.grade(run, part, reply.text);
    } catch (error) {
      part.state = signal.aborted ? "stopped" : "failed";
      if (!signal.aborted) part.error = (error as Error).message;
    }
    this.trySave(run);
  }
  private async grade(run: Run, part: RunPart, answer: string) {
    part.answer = answer.slice(0, answerLimit);
    if (part.id === "drawing") {
      if (!drawingOf(answer)) throw Error("回答里没有完整的 SVG");
    } else part.verdicts = await gradePart(createPart(run.seed, part.id as DimensionId), answer, this.runCode);
    part.state = "done";
    delete part.error;
  }
  /** Grade an answer the user pasted from another AI. */
  async paste(id: unknown, partId: unknown, answer: unknown) {
    const run = this.find(id), part = run.parts.find((p) => p.id === partId);
    if (!part || run.product === "codex") throw Error("这次测试没有这一项");
    if (run.version !== paperVersion) throw Error("出题方式已经更新，请重新开始一次测试");
    const pasted = text(answer, "回答", answerLimit);
    if (!pasted) throw Error("请先粘贴回答");
    // Graded on a copy, so an answer that cannot be read leaves the earlier one alone.
    const graded: RunPart = { id: part.id, state: "waiting" };
    await this.grade(run, graded, pasted);
    Object.assign(part, graded);
    this.save(run);
    return this.summary(run);
  }
  setChecks(id: unknown, checks: unknown) {
    const run = this.find(id);
    if (!Array.isArray(checks)) throw Error("勾选内容不正确");
    run.checks = drawingChecks.filter((c) => checks.includes(c));
    this.save(run);
    return this.summary(run);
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
