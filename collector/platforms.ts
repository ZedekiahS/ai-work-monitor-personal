import path from "node:path";

export type Platform = "codex" | "claude-code";
export const platformOf = (kind?: string): Platform =>
  kind === "claude-code" ? "claude-code" : "codex";

export function historyDirectories(platform: Platform) {
  return platform === "claude-code"
    ? ["projects"]
    : ["sessions", "archived_sessions"];
}

// Claude also writes unrelated JSONL files under project work directories.
export function claudeTranscript(relative: string) {
  const parts = relative.split(path.sep);
  const name = parts.at(-1)!;
  if (!name.endsWith(".jsonl")) return null;
  if (parts.length === 2) return { session: name.slice(0, -6), agent: null };
  if (
    parts.length === 4 &&
    parts[2] === "subagents" &&
    /^agent-.+\.jsonl$/.test(name)
  )
    return { session: parts[1], agent: name.slice(6, -6) };
  return null;
}

export function isTranscript(platform: Platform, relative: string) {
  return platform === "claude-code"
    ? !!claudeTranscript(relative)
    : relative.endsWith(".jsonl");
}
