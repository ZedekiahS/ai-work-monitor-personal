// Pets the user already has on this computer, in the Codex pet format:
// <folder>/pet.json plus a spritesheet of 192x208 cells in 8 columns, or only our
// own actions while the art is unfinished. They are read in place and never
// copied, changed or shared; the art belongs to its authors.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface PetSkin {
  id: string;
  name: string;
  source: "platform" | "codex" | "petdex";
  /** Whether it has the nine standard rows. Without them, undrawn actions show the idle one. */
  standard: boolean;
  /** Our own actions from the optional second sheet. See docs/PET_SKINS.md. */
  actions: PetAction[];
  /** Cells per row of that sheet. */
  columns: number;
  /** What is wrong with the second sheet, in words for the user. Unless some actions are left, it is not used. */
  problem: string | null;
}
export interface PetAction {
  name: string;
  /** Cells to play in order, counted from 0, left to right and then down. */
  cells: number[];
  /** How long each of them stays. */
  ms: number[];
  motion: (typeof motions)[number] | null;
  /** What to play instead while she hangs in the air, for example with moving wings. */
  air?: Pick<PetAction, "cells" | "ms">;
}
/** Movement the app adds to an action, so that a single drawing need not look frozen. */
export const motions = ["hop", "swing", "wobble", "sway"] as const;
export const actionNames = [
  "tired", "reset", "break", "sleep", "petted", "thinking", "reading", "coding", "command",
  "waiting_approval", "waiting_user", "done", "stretch", "play", "handoff_give", "handoff_take",
  "idle", "dragged", "dizzy", "greet", "wake", "walk",
  "hover", "hover_start", "fly", "high", "scared", "look_down", "yawn", "high_five", "wait", "prop_hover", "prop_high",
];
const types: Record<string, string> = { ".png": "image/png", ".webp": "image/webp" };
const maxSheet = 32 * 1024 * 1024;
const whole = (value: unknown, min: number, max: number) => Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
const cellList = (cells: unknown): cells is number[] =>
  Array.isArray(cells) && whole(cells.length, 1, 40) && cells.every((cell) => whole(cell, 0, 255));
/** One time for all the cells or one for each of them, as a list; null when it is neither. */
const times = (ms: unknown, cells: number[]): number[] | null => {
  const list = Array.isArray(ms) ? ms : cells.map(() => ms ?? 150);
  return list.length === cells.length && list.every((time) => whole(time, 60, 5000)) ? list : null;
};

export class PetSkins {
  private roots: Record<PetSkin["source"], string>;
  constructor(own: string, home = os.homedir(), env: NodeJS.ProcessEnv = process.env) {
    this.roots = {
      platform: own,
      codex: path.join(path.resolve(env.CODEX_HOME || path.join(home, ".codex")), "pets"),
      petdex: path.join(home, ".petdex", "pets"),
    };
  }
  /** pet.json comes from the internet, so it may only name a picture in its own folder. */
  private picture(dir: string, name: unknown) {
    try {
      const file = fs.realpathSync(path.resolve(dir, String(name)));
      const type = types[path.extname(file).toLowerCase()];
      const stat = fs.statSync(file);
      return type && file.startsWith(dir + path.sep) && stat.isFile() && stat.size <= maxSheet ? { file, type } : null;
    } catch {
      return null;
    }
  }
  private extra(dir: string, value: any) {
    const none = (problem: string | null) => ({ extra: null, actions: [], columns: 8, problem });
    if (value === undefined) return none(null);
    const list: any[] = Array.isArray(value?.actions) ? value.actions : [];
    // With `columns` the sheet is a set of drawings that actions pick from;
    // without it, each action has a row of its own.
    const picked = value?.columns !== undefined, columns = picked ? value.columns : 8;
    if (!whole(columns, 1, 16)) return none("aiWorkMonitor 的 columns 需为 1–16");
    const seen = new Set<string>(), actions: PetAction[] = [];
    let problem: string | null = null;
    for (const [row, action] of list.entries()) {
      const name = String(action?.name);
      // A misspelt name, or one that only a later version knows, costs just that action.
      if (!actionNames.includes(name)) {
        problem ??= `跳过了不认识的扩展动作「${name.slice(0, 40)}」`;
        continue;
      }
      if (seen.has(name)) return none(`扩展动作「${name}」写了两次`);
      seen.add(name);
      let cells: number[];
      if (picked) {
        cells = action.cells;
        if (!cellList(cells))
          return none(`扩展动作「${name}」的 cells 需为 1–40 个格子编号`);
      } else {
        if (!whole(action.frames, 1, 8)) return none(`扩展动作「${name}」的 frames 需为 1–8`);
        cells = Array.from({ length: action.frames }, (_, i) => row * 8 + i);
      }
      const ms = times(action.ms, cells);
      if (!ms)
        return none(`扩展动作「${name}」的 ms 需为 60–5000，写成一串时每帧一个`);
      if (action.motion !== undefined && !motions.includes(action.motion))
        return none(`扩展动作「${name}」的 motion 只能是 ${motions.join("、")}`);
      const air = picked && action.air !== undefined && cellList(action.air?.cells)
        ? { cells: action.air.cells, ms: times(action.air.ms, action.air.cells) } : null;
      if (action.air !== undefined && !air?.ms)
        return none(`扩展动作「${name}」的 air 需写 cells 和 ms，规则与动作本身相同`);
      actions.push({ name, cells, ms, motion: action.motion ?? null, ...(air?.ms && { air: { cells: air.cells, ms: air.ms } }) });
    }
    if (!list.length) return none("pet.json 的 aiWorkMonitor 里没有 actions");
    const extra = this.picture(dir, value.spritesheetPath);
    if (!extra) return none("没有找到扩展动作图，或它不是 32 MB 以内的 PNG / WebP");
    return { extra, actions, columns: columns as number, problem };
  }
  private read(source: PetSkin["source"], folder: string) {
    try {
      const dir = fs.realpathSync(path.join(this.roots[source], folder));
      const manifestFile = path.join(dir, "pet.json");
      if (fs.statSync(manifestFile).size > 256 * 1024) return null;
      const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8").replace(/^\uFEFF/, ""));
      const sheet = this.picture(dir, manifest.spritesheetPath || "spritesheet.webp");
      const own = this.extra(dir, manifest.aiWorkMonitor);
      if (!sheet) {
        if (manifest.aiWorkMonitor === undefined) return null;
        if (own.extra && !own.actions.some((action) => action.name === "idle"))
          Object.assign(own, { actions: [], problem: "没有标准图时，扩展动作里至少要有 idle" });
      }
      const name = typeof manifest.displayName === "string" && manifest.displayName.trim();
      return { name: (name || folder).slice(0, 80), sheet, ...own };
    } catch {
      return null;
    }
  }
  list(): { skins: PetSkin[]; folder: string } {
    const skins: PetSkin[] = [];
    for (const source of ["platform", "codex", "petdex"] as const) {
      let folders: string[] = [];
      try {
        folders = fs.readdirSync(this.roots[source]).sort();
      } catch {}
      for (const folder of folders.slice(0, 500)) {
        const skin = this.read(source, folder);
        // Petdex can install the same pet for Codex as well; list it once.
        if (skin && !(source === "petdex" && skins.some((s) => s.id === "codex:" + folder)))
          skins.push({
            id: `${source}:${folder}`, name: skin.name, source, standard: !!skin.sheet,
            actions: skin.actions, columns: skin.columns, problem: skin.problem,
          });
      }
    }
    return { skins, folder: this.roots.platform };
  }
  sheet(id: string, extra = false) {
    const [, source, folder] = /^(platform|codex|petdex):([^/\\]+)$/.exec(id) ?? [];
    if (!folder || folder === "." || folder === "..") return null;
    const skin = this.read(source as PetSkin["source"], folder);
    return (extra ? skin?.extra : skin?.sheet) ?? null;
  }
}
