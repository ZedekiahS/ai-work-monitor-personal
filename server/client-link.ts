// Links that open a task's conversation in the app it runs in.
import fs from "node:fs";
import path from "node:path";
import type { PetId } from "../core/pet.js";
import { claudeDesktopDataDirs } from "../collector/claude-quota.js";
import { sessionFiles } from "./project-names.js";

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Null when the app has no link to this conversation; the platform's own page is shown then. */
export function clientLink(client: PetId, id: string, claudeDirs = claudeDesktopDataDirs()): string | null {
  // As in collector/claude.ts; a subagent is shown inside the session that started it.
  const session = client === "claude" ? id.replace(/^claude-code:/, "").split(":agent:")[0] : id;
  if (!uuid.test(session)) return null;
  // https://learn.chatgpt.com/docs/reference/commands
  if (client === "codex") return "codex://threads/" + session;
  const own = claudeDesktopSession(session, claudeDirs);
  // Not in Claude's documentation, which only has links for new sessions.
  return own && "claude://claude.ai/claude-code-desktop/" + own;
}

/** Claude desktop has its own id for a session; its record names the transcript that belongs to it. */
function claudeDesktopSession(session: string, dirs: string[]) {
  const files = dirs
    .flatMap((dir) => sessionFiles(path.join(dir, "claude-code-sessions")))
    .flatMap((file) => {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      return stat && stat.size <= 1_000_000 ? [{ file, at: stat.mtimeMs }] : [];
    })
    .sort((a, b) => b.at - a.at);
  let earlier: string | null = null;
  for (const { file } of files) {
    try {
      const text = fs.readFileSync(file, "utf8");
      if (!text.includes(session)) continue;
      const record = JSON.parse(text);
      if (!/^local_[\w-]{1,80}$/.test(record.sessionId)) continue;
      if (record.cliSessionId === session) return record.sessionId as string;
      // A conversation can go on in a new transcript; the record keeps the ids of the old ones.
      if (Array.isArray(record.priorCliSessionIds) && record.priorCliSessionIds.includes(session)) earlier ??= record.sessionId;
    } catch {
      /* unreadable or half-written: not this one */
    }
  }
  return earlier;
}
