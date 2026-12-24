// Pets the user already has on this computer, in the Codex pet format:
// <folder>/pet.json plus a spritesheet of 192x208 cells in 8 columns. They are
// read in place and never copied, changed or shared; the art belongs to its authors.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface PetSkin {
  id: string;
  name: string;
  source: "codex" | "petdex";
  /** Our own actions from the optional second sheet, one row each. See docs/PET_SKINS.md. */
  actions: { name: string; frames: number; ms: number }[];
  /** Why the second sheet is ignored, in words for the user. */
  problem: string | null;
}
export const actionNames = [
  "tired", "reset", "break", "sleep", "petted", "thinking", "reading", "coding", "command",
  "waiting_approval", "waiting_user", "done", "stretch", "play", "handoff_give", "handoff_take",
];
const types: Record<string, string> = { ".png": "image/png", ".webp": "image/webp" };
const maxSheet = 32 * 1024 * 1024;

export class PetSkins {
  private roots: Record<PetSkin["source"], string>;
  constructor(home = os.homedir(), env: NodeJS.ProcessEnv = process.env) {
    this.roots = {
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
    const none = (problem: string | null) => ({ extra: null, actions: [], problem });
    if (value === undefined) return none(null);
    const list: any[] = Array.isArray(value?.actions) ? value.actions : [];
    const seen = new Set<string>();
    for (const action of list) {
      const name = String(action?.name);
      if (!actionNames.includes(name)) return none(`扩展动作里有不认识的名字「${name.slice(0, 40)}」`);
      if (seen.has(name)) return none(`扩展动作「${name}」写了两次`);
      seen.add(name);
      if (!Number.isInteger(action.frames) || action.frames < 1 || action.frames > 8) return none(`扩展动作「${name}」的 frames 需为 1–8`);
      if (action.ms !== undefined && !(Number.isInteger(action.ms) && action.ms >= 60 && action.ms <= 2000))
        return none(`扩展动作「${name}」的 ms 需为 60–2000`);
    }
    if (!list.length) return none("pet.json 的 aiWorkMonitor 里没有 actions");
    const extra = this.picture(dir, value.spritesheetPath);
    if (!extra) return none("没有找到扩展动作图，或它不是 32 MB 以内的 PNG / WebP");
    return { extra, actions: list.map((a) => ({ name: a.name as string, frames: a.frames as number, ms: (a.ms ?? 150) as number })), problem: null };
  }
  private read(source: PetSkin["source"], folder: string) {
    try {
      const dir = fs.realpathSync(path.join(this.roots[source], folder));
      const manifestFile = path.join(dir, "pet.json");
      if (fs.statSync(manifestFile).size > 256 * 1024) return null;
      const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8").replace(/^\uFEFF/, ""));
      const sheet = this.picture(dir, manifest.spritesheetPath || "spritesheet.webp");
      if (!sheet) return null;
      const name = typeof manifest.displayName === "string" && manifest.displayName.trim();
      return { name: (name || folder).slice(0, 80), sheet, ...this.extra(dir, manifest.aiWorkMonitor) };
    } catch {
      return null;
    }
  }
  list(): { skins: PetSkin[]; folder: string } {
    const skins: PetSkin[] = [];
    for (const source of ["codex", "petdex"] as const) {
      let folders: string[] = [];
      try {
        folders = fs.readdirSync(this.roots[source]).sort();
      } catch {}
      for (const folder of folders.slice(0, 500)) {
        const skin = this.read(source, folder);
        // Petdex can install the same pet for Codex as well; list it once.
        if (skin && !(source === "petdex" && skins.some((s) => s.id === "codex:" + folder)))
          skins.push({ id: `${source}:${folder}`, name: skin.name, source, actions: skin.actions, problem: skin.problem });
      }
    }
    return { skins, folder: this.roots.codex };
  }
  sheet(id: string, extra = false) {
    const [, source, folder] = /^(codex|petdex):([^/\\]+)$/.exec(id) ?? [];
    if (!folder || folder === "." || folder === "..") return null;
    const skin = this.read(source as PetSkin["source"], folder);
    return (extra ? skin?.extra : skin?.sheet) ?? null;
  }
}
