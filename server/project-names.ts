import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

function folderKey(folder: string) {
  const normalized = path.resolve(folder);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

// Desktop names are display hints only. Never use the registry to add folders,
// infer membership from a parent, or decide where to open or save a file.
export function projectDirectory(
  folders: string[],
  codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex"),
) {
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
