import { useState } from "react";
import { Icon } from "./components";

export type ProjectDirectory = {
  folders: string[];
  names?: Record<string, string>;
  nameWarning?: string;
};

const parts = (folder: string) => folder.split(/[\\/]/).filter(Boolean);
function scratchDate(folder: string) {
  const path = parts(folder);
  if (path.at(-4) !== "scratch-workspaces") return;
  return /^scratch-(\d{4}-\d{2}-\d{2})-[\da-f]+$/i.exec(path.at(-1) ?? "")?.[1];
}

export function projectLabel(folder: string, directory?: ProjectDirectory | null) {
  const name = directory?.names?.[folder];
  if (name) return name;
  const date = scratchDate(folder);
  return date ? `临时会话 · ${date}` : parts(folder).at(-1) ?? folder;
}

export function ProjectOptions({ directory }: { directory: ProjectDirectory | null }) {
  return directory?.folders?.map(folder => (
    <option key={folder} value={folder} label={projectLabel(folder, directory)} />
  ));
}

export function ProjectList({ folders, directory, selected, busy, open }: {
  folders: string[]; directory: ProjectDirectory | null; selected?: string;
  busy: boolean; open: (folder: string) => void;
}) {
  const [query, setQuery] = useState("");
  const filter = query.trim().toLowerCase();
  const named: string[] = [], other: string[] = [], temporary: string[] = [];
  const counts = new Map<string, number>();
  for (const folder of folders) {
    const label = projectLabel(folder, directory);
    counts.set(label, (counts.get(label) ?? 0) + 1);
    if (filter && !label.toLowerCase().includes(filter) && !folder.toLowerCase().includes(filter)) continue;
    if (scratchDate(folder)) temporary.push(folder);
    else if (directory?.names?.[folder]) named.push(folder);
    else other.push(folder);
  }
  const item = (folder: string) => {
    const label = projectLabel(folder, directory);
    const duplicate = counts.get(label)! > 1;
    return <button key={folder} type="button" disabled={busy} title={folder}
      aria-current={selected === folder ? "true" : undefined} onClick={() => open(folder)}>
      <Icon name={scratchDate(folder) ? "conversation" : "folder"} size={16} />
      <span><strong>{label}</strong>
        {scratchDate(folder) && directory?.names?.[folder]
          ? <small>{scratchDate(folder)}{duplicate && ` · ${parts(folder).at(-1)?.slice(-6)}`}</small>
          : duplicate && <small>{scratchDate(folder) ? parts(folder).at(-1)?.slice(-6) : folder}</small>}
      </span>
    </button>;
  };
  const group = (title: string, paths: string[]) => paths.length > 0 && (
    <details open={!!filter || paths.includes(selected ?? "")}>
      <summary>{title}（{paths.length}）</summary>
      {paths.map(item)}
    </details>
  );
  return <nav aria-label="项目列表">
    <h2>项目列表</h2>
    <input type="search" aria-label="搜索项目" placeholder="搜索项目名或路径" value={query}
      onChange={e => setQuery(e.target.value)} />
    {directory?.nameWarning && <small className="amber">{directory.nameWarning}</small>}
    {named.map(item)}
    {named.length ? group("其他文件夹", other) : other.map(item)}
    {group("Claude 临时工作区", temporary.reverse())}
    {!named.length && !other.length && !temporary.length && <p className="muted small">没有匹配的项目</p>}
  </nav>;
}
