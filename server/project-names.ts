import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { claudeDesktopDataDirs } from "../collector/claude-quota.js";

function folderKey(folder: string) {
  const normalized = path.resolve(folder);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

// Desktop names are display hints only. Never use the registry to add folders,
// infer membership from a parent, or decide where to open or save a file.
export function projectDirectory(
  folders: string[],
  codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex"),
  claudeDirs = claudeDesktopDataDirs(),
) {
  const result = codexProjectNames(folders, codexHome);
  const titles = claudeScratchTitles(folders, claudeDirs);
  if (Object.keys(titles).length) result.names = { ...result.names, ...titles };
  return result;
}

const isScratch = (folder: string) => folder.split(/[\\/]/).includes("scratch-workspaces");
const untitled = new Set(["new session", "untitled"]);

// Claude desktop runs folder-less sessions in its own scratch-workspaces
// directory and keeps no project name for them locally. Each such directory
// belongs to exactly one session, whose metadata file (claude-code-sessions/
// <account>/<org>/local_*.json) records its cwd and title, so the title is the
// best name available. Default titles are skipped so the UI keeps its date label.
export function claudeScratchTitles(folders: string[], claudeDirs: string[]) {
  const wanted = new Map(folders.filter(isScratch).map(folder => [folderKey(folder), folder]));
  const titles: Record<string, string> = {};
  if (!wanted.size) return titles;
  const newest = new Map<string, number>();
  for (const dir of claudeDirs) {
    const root = path.join(dir, "claude-code-sessions");
    for (const file of sessionFiles(root)) {
      try {
        const stat = fs.statSync(file);
        if (stat.size > 1_000_000) continue;
        const session = JSON.parse(fs.readFileSync(file, "utf8"));
        const cwd = typeof session?.cwd === "string" && path.isAbsolute(session.cwd) ? session.cwd : "";
        const title = typeof session?.title === "string" ? session.title.trim() : "";
        const folder = cwd && wanted.get(folderKey(cwd));
        if (!folder || !title || untitled.has(title.toLowerCase())) continue;
        if ((newest.get(folder) ?? -1) >= stat.mtimeMs) continue;
        newest.set(folder, stat.mtimeMs);
        titles[folder] = title;
      } catch {
        /* unreadable or partial session file: keep the date label */
      }
    }
  }
  return titles;
}

export function sessionFiles(root: string) {
  const files: string[] = [];
  const list = (dir: string) => {
    try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  };
  for (const account of list(root)) {
    if (!account.isDirectory()) continue;
    for (const org of list(path.join(root, account.name))) {
      if (!org.isDirectory()) continue;
      const dir = path.join(root, account.name, org.name);
      for (const entry of list(dir))
        if (entry.isFile() && /^local_.*\.json$/i.test(entry.name)) files.push(path.join(dir, entry.name));
    }
  }
  return files;
}

function codexProjectNames(folders: string[], codexHome: string): {
  folders: string[]; names: Record<string, string>; nameWarning?: string;
} {
  const names: Record<string, string> = {};
  const file = path.join(codexHome, ".codex-global-state.sqlite");
  if (!folders.length || !fs.existsSync(file)) return { folders, names };
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const row = db.prepare("SELECT value FROM settings WHERE scope='global' AND key='local-projects'").get();
    if (!row) return { folders, names };
    const projects = JSON.parse(String(row.value));
    if (!projects || typeof projects !== "object" || Array.isArray(projects)) throw Error("Invalid project registry");
    const labels = new Map<string, string | null>();
    for (const project of Object.values(projects) as { name?: unknown; rootPaths?: unknown }[]) {
      const name = typeof project?.name === "string" && project.name.trim();
      if (!name || !Array.isArray(project.rootPaths)) continue;
      for (const folder of project.rootPaths) {
        if (typeof folder !== "string" || !path.isAbsolute(folder)) continue;
        const key = folderKey(folder);
        labels.set(key, labels.has(key) && labels.get(key) !== name ? null : name);
      }
    }
    for (const folder of folders) {
      const label = labels.get(folderKey(folder));
      if (label) names[folder] = label;
    }
    return { folders, names };
  } catch {
    return { folders, names, nameWarning: "暂时无法读取 Codex 项目名称，已显示文件夹名。" };
  } finally {
    db?.close();
  }
}
