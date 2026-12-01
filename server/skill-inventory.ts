import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { skillManifestName } from "../core/skill-metadata.js";

export type SkillRoot = { path: string; scope: "project" | "global"; agents: string[]; importable: boolean };
export type SkillEntry = { id: string; name: string; path: string; locations: SkillRoot[] };
export type SkillCollection = { folder: string | null; roots: SkillRoot[]; skills: SkillEntry[]; issues: string[] };
export type SkillPreview = { file: string; files: string[]; text: string | null; issue?: string };

export class SkillError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function canonicalSkillProject(folder: string): string {
  if (typeof folder !== "string" || !path.isAbsolute(folder)) throw new SkillError("请选择项目文件夹的完整路径。");
  try {
    const real = fs.realpathSync.native(folder);
    if (fs.statSync(real).isDirectory()) return real;
  } catch (error) {
    throw new SkillError("无法打开项目文件夹：" + (error as Error).message);
  }
  throw new SkillError("所选路径不是项目文件夹。");
}

function within(base: string, file: string) {
  const rel = path.relative(base, file);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

// Compare the eventual location even when the last directories do not exist.
function intendedPath(file: string): string {
  if (fs.lstatSync(file, { throwIfNoEntry: false })) return fs.realpathSync.native(file);
  const parent = path.dirname(file);
  return file === parent ? file : path.join(intendedPath(parent), path.basename(file));
}

export function resolveSkillRoots(folder: string | null, home: string, env: NodeJS.ProcessEnv): SkillRoot[] {
  const roots = new Map<string, SkillRoot>();
  const add = (scope: SkillRoot["scope"], dir: string, agent: string, writable = false) => {
    const id = scope + ":" + dir;
    const root = roots.get(id) ?? { scope, path: dir, agents: [], importable: writable };
    if (!root.agents.includes(agent)) root.agents.push(agent);
    roots.set(id, root);
  };
  const config = (dir: string, variable: string) => path.resolve(env[variable] || path.join(home, dir));
  // https://learn.chatgpt.com/docs/build-skills
  // https://code.claude.com/docs/en/skills
  // https://moonshotai.github.io/kimi-code/en/customization/skills
  // https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/skill/skill-filesystem/README.md
  const shared = path.join(home, ".agents");
  const codex = config(".codex", "CODEX_HOME");
  const claude = config(".claude", "CLAUDE_CONFIG_DIR");
  const kimi = config(".kimi-code", "KIMI_CODE_HOME");
  const dsh = config(".dsh", "DSH_HOME");
  const dshShared = config(".agents", "DSH_AGENTS_HOME");
  add("global", path.join(shared, "skills"), "codex");
  // The bundled Codex skill-installer writes user installations to CODEX_HOME/skills.
  add("global", path.join(codex, "skills"), "codex");
  add("global", path.join(codex, "skills", ".system"), "codex");
  add("global", path.join(claude, "skills"), "claude-code");
  add("global", path.join(shared, "skills"), "kimi-code");
  add("global", path.join(kimi, "skills"), "kimi-code");
  add("global", path.join(dshShared, "skills"), "deepseek-harness");
  add("global", path.join(dsh, "skills"), "deepseek-harness");
  if (folder) {
    const ancestors = [folder];
    while (!fs.existsSync(path.join(ancestors.at(-1)!, ".git"))) {
      const last = ancestors.at(-1)!;
      const parent = path.dirname(last);
      if (last === parent) { ancestors.length = 1; break; }
      ancestors.push(parent);
    }
    const protectedDirs = [shared, codex, claude, kimi, dsh, dshShared];
    const safeTarget = (dir: string) => {
      try {
        const target = intendedPath(dir);
        return folder !== path.parse(folder).root && path.relative(intendedPath(home), folder) !== "" &&
          path.relative(dir, target) === "" && !protectedDirs.some(base => within(intendedPath(base), target));
      } catch { return false; } // Unresolvable links and inaccessible ancestors are read-only.
    };
    const project = (base: string, hidden: string, agent: string) => {
      const dir = path.join(base, hidden, "skills");
      add("project", dir, agent, base === folder && safeTarget(dir));
    };
    for (const ancestor of ancestors) {
      project(ancestor, ".agents", "codex");
      project(ancestor, ".claude", "claude-code");
    }
    const repo = ancestors.at(-1)!;
    project(repo, ".agents", "kimi-code");
    project(repo, ".kimi-code", "kimi-code");
    project(repo, ".agents", "deepseek-harness");
    project(repo, ".dsh", "deepseek-harness");
  }
  return [...roots.values()];
}

const manifest = "SKILL.md";
const previewLimit = 1024 * 1024;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const issueText = (error: unknown) => error instanceof Error ? error.message : String(error);

function directoryEntries(folder: string, limit: number) {
  const dir = fs.opendirSync(folder);
  const entries: fs.Dirent[] = [];
  try {
    let entry: fs.Dirent | null;
    while ((entry = dir.readSync()) && entries.length < limit) entries.push(entry);
    return { entries, truncated: !!entry };
  } finally { dir.closeSync(); }
}

function packageFiles(base: string) {
  const files = [manifest], issues = new Set<string>();
  let budget = 1000;
  const walk = (parent: string, depth: number) => {
    const absolute = path.join(base, parent);
    if (fs.realpathSync.native(absolute) !== absolute) throw new SkillError("文件夹已更改，请重新预览。");
    const { entries, truncated } = directoryEntries(absolute, budget);
    budget -= entries.length;
    if (truncated) issues.add("文件过多，列表仅显示部分内容。");
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const relative = parent ? parent + "/" + entry.name : entry.name;
      if (relative === manifest) continue;
      if (entry.isDirectory()) {
        if (depth >= 10 || budget === 0) { issues.add("部分子目录超出预览范围。"); continue; }
        walk(relative, depth + 1);
      } else if (entry.isFile()) files.push(relative);
    }
  };
  walk("", 0);
  return { files: [manifest, ...files.slice(1).sort()], issues };
}

function readFileBytes(base: string, relative: string, headerOnly = false) {
  const filename = path.join(base, relative);
  const real = fs.realpathSync.native(filename);
  if (path.relative(real, filename) !== "" || !within(base, real)) throw new SkillError("链接文件不可预览。");
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const fd = fs.openSync(real, flags);
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n) throw new SkillError("仅支持预览普通的非链接文件。");
    if (!headerOnly && info.size > BigInt(previewLimit)) throw new SkillError("此文件超过 1 MB，无法预览。");
    const current = fs.lstatSync(real, { bigint: true });
    if (current.dev !== info.dev || current.ino !== info.ino || fs.realpathSync.native(real) !== real)
      throw new SkillError("文件已更改，请重新扫描。");
    const bytes = Buffer.alloc(headerOnly ? Math.min(Number(info.size), 8192) : Number(info.size) + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = fs.readSync(fd, bytes, count, bytes.length - count, null);
      if (!read) break;
      count += read;
    }
    if (!headerOnly && count !== Number(info.size)) throw new SkillError("文件已更改，请重新预览。");
    return bytes.subarray(0, count);
  } finally { fs.closeSync(fd); }
}

function previewText(base: string, file: string) {
  const bytes = readFileBytes(base, file);
  try {
    if (bytes.includes(0)) throw Error();
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch { throw new SkillError("此文件为二进制或非 UTF-8 文本，无法预览。"); }
}

// For the display label only. Read the common plain/quoted scalar form in the
// frontmatter; leave complex YAML interpretation to the client that loads it.
function displayName(directory: string, fallback: string) {
  const head = new TextDecoder().decode(readFileBytes(directory, manifest, true));
  return skillManifestName(head) ?? fallback;
}

export class SkillInventory {
  constructor(private readonly home = os.homedir(), private readonly env: NodeJS.ProcessEnv = process.env) {}

  roots(folder?: string) {
    const project = folder === undefined ? null : canonicalSkillProject(folder);
    return { folder: project, roots: resolveSkillRoots(project, this.home, this.env) };
  }

  scan(folder?: string): SkillCollection {
    const collection = this.roots(folder);
    const skills = new Map<string, SkillEntry>(), issues: string[] = [];
    for (const root of collection.roots) {
      try {
        const { entries, truncated } = directoryEntries(root.path, 2000);
        if (truncated) issues.push(root.path + "：目录过大，仅扫描前 2000 项。");
        for (const entry of entries) {
          if (entry.name.startsWith(".") || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
          const logical = path.join(root.path, entry.name);
          try {
            const real = fs.realpathSync.native(logical);
            if (!fs.statSync(real).isDirectory()) continue;
            const info = fs.lstatSync(path.join(real, manifest), { throwIfNoEntry: false });
            if (!info) continue;
            if (!info.isFile() || info.nlink > 1) {
              issues.push(logical + "：入口不是普通的非链接 SKILL.md 文件。");
              continue;
            }
            let skill = skills.get(real);
            if (!skill) {
              let name = entry.name;
              try { name = displayName(real, entry.name); }
              catch (error) { issues.push(logical + "：" + issueText(error)); }
              skill = { id: createHash("sha256").update(real).digest("hex"), name, path: real, locations: [] };
            }
            skill.locations.push({ ...root, path: logical, importable: false });
            skills.set(real, skill);
          } catch (error) { issues.push(logical + "：" + issueText(error)); }
        }
      } catch (error) { if (!missing(error)) issues.push(root.path + "：" + issueText(error)); }
    }
    return { ...collection, skills: [...skills.values()].sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path)), issues };
  }

  preview(folder: string | undefined, id: string, file = manifest): SkillPreview {
    const collection = this.scan(folder);
    const skill = collection.skills.find(item => item.id === id);
    if (!skill) throw new SkillError("该 Skill 已移除或不在扫描范围内。", 404);
    // An external linked package may live inside an unrelated repository. Preview
    // its explicit manifest only, unless a registered root also owns the bundle.
    const ownsBundle = skill.locations.some(location => {
      const owner = fs.realpathSync.native(path.dirname(location.path));
      return path.relative(owner, path.dirname(skill.path)) === "";
    });
    const { files, issues } = ownsBundle ? packageFiles(skill.path) :
      { files: [manifest], issues: new Set(["此 Skill 链接到目录外，仅可预览 SKILL.md。"]) };
    if (!files.includes(file)) throw new SkillError("请选择该 Skill 文件列表中的文件。");
    let text: string | null = null;
    try { text = previewText(skill.path, file); } catch (error) { issues.add(issueText(error)); }
    return { file, files, text, ...(issues.size ? { issue: [...issues].join(" ") } : {}) };
  }
}
