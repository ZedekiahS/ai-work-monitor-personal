// One self-contained HTML page of a session's recorded history: the same
// events the history replay shows, readable offline. Layout ideas (turns,
// collapsed tool calls, inline CSS, no script) follow claude-code-log (MIT,
// daaain) and claude-code-transcripts (Apache-2.0, simonw); no code is copied.
// Paths, e-mail addresses and likely secrets are replaced before rendering.
import type { Event, Session } from "./model.js";
import { providerTokenPatterns } from "./embedded-credential.js";

const secretPatterns: RegExp[] = [
  ...providerTokenPatterns,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];
// key = value, key: value and JSON "key": "value" for keys that name a credential
// (apiKey, OPENAI_API_KEY, client_secret, refresh_token, password, ...).
const assignment =
  /\b([A-Za-z0-9_.-]*(?:api[_-]?key|apikey|token|secret|password|passwd|pwd|credentials?|private[_-]?key))(["']?\s*[:=]\s*)("(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'|[^\s"'`,;}\]]{4,})/gi;
const bearer = /\b(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/g;
const email = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
// Windows drive and UNC paths, and home-rooted POSIX paths.
const windowsPath = /(?:\b[A-Za-z]:|\\\\[^\\\s]+)(?:[\\/][^\\/\s"'<>|*?`()[\]]+)+[\\/]?/g;
const posixPath = /(?:~|\/(?:Users|home|root|mnt|var|opt|tmp|private))(?:\/[^\/\s"'<>`()[\]]+)+\/?/g;

export function redact(text: string) {
  let out = text;
  for (const p of secretPatterns) out = out.replace(p, "[已隐藏的密钥]");
  out = out
    .replace(assignment, (_m, key, sep, value: string) => {
      const quote = /^["']/.test(value) ? value[0] : "";
      return `${key}${sep}${quote}[已隐藏]${quote}`;
    })
    .replace(bearer, "$1[已隐藏]")
    .replace(email, "[已隐藏的邮箱]")
    .replace(windowsPath, "[路径]")
    .replace(posixPath, "[路径]");
  return out;
}
const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clean = (s: unknown) => escape(redact(String(s ?? "")));
const time = (iso: string) => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toISOString().replace("T", " ").slice(0, 19) + " UTC"
    : "时间未知";
};
// Instruction and environment blocks the tools inject into the first message.
export const injected = (text: string) =>
  /^\s*(?:#\s*AGENTS\.md instructions|<environment_context>|<user_instructions>|<INSTRUCTIONS>|<system-reminder>|<command-|<local-command-)/i.test(
    text,
  );
const outcome: Record<string, string> = {
  turn_completed: "本轮完成",
  turn_failed: "本轮失败",
  turn_cancelled: "本轮中断",
};

type Item =
  | { type: "message"; role: "user" | "assistant"; at: string; text: string }
  | { type: "tools"; at: string; names: string[]; finished: number }
  | { type: "mark"; at: string; text: string };

/**
 * Claude Code keeps message text only in its own transcript, which this
 * program indexes without storing the text. For an export the transcript is
 * read again and turned into the same event shapes the renderer uses.
 */
export function claudeTranscriptEvents(jsonl: string, sessionId: string, visibleProject?: (folder: string) => boolean): Event[] {
  const [, session, , agent = null] = sessionId.split(":");
  const out: Event[] = [];
  // Some transcript rows omit cwd. Carry the most recent explicit directory
  // for this session so a switch to another project also covers those rows.
  let inProject = !visibleProject;
  const push = (row: any, kind: string, data: Record<string, unknown>) =>
    out.push({
      id: `${row.uuid}:${out.length}`,
      kind,
      occurredAt: row.timestamp,
      sequence: out.length,
      data,
    } as unknown as Event);
  for (const line of jsonl.split("\n")) {
    let row: any;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row?.sessionId !== session || (row.agentId ?? null) !== agent) continue;
    if (visibleProject && typeof row.cwd === "string") inProject = visibleProject(row.cwd);
    if (
      !["user", "assistant"].includes(row.type) ||
      row.isMeta || (visibleProject && (!inProject || row.isCompactSummary || row.isVisibleInTranscriptOnly || row.isApiErrorMessage)) ||
      !Number.isFinite(Date.parse(row.timestamp))
    )
      continue;
    const content = row.message?.content;
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    const text = blocks
      .filter((b: any) => b?.type === "text" && typeof b.text === "string")
      .map((b: any) => b.text)
      .join("\n\n");
    if (text.trim()) push(row, row.type === "user" ? "user_message" : "agent_message", { text });
    for (const b of blocks) {
      if (b?.type === "tool_use") push(row, "tool_started", { name: b.name });
      if (b?.type === "tool_result") push(row, "tool_finished", {});
    }
  }
  // Turn outcomes come from the indexed events (see the export route), so the
  // export agrees with the task detail instead of re-deriving them here.
  return out;
}

export function renderSessionHtml(
  session: Session,
  events: Event[],
  exportedAt = new Date().toISOString(),
  fromTranscript = false,
) {
  const claude = session.id.startsWith("claude-code:");
  const items: Item[] = [];
  let textCount = 0;
  for (const e of [...events].sort(
    (a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.sequence - b.sequence,
  )) {
    const last = items.at(-1);
    if (e.kind === "user_message" || e.kind === "agent_message") {
      const text = typeof e.data.text === "string" ? e.data.text.trim() : "";
      if (!text) continue;
      textCount++;
      items.push({
        type: "message",
        role: e.kind === "user_message" ? "user" : "assistant",
        at: e.occurredAt,
        text,
      });
    } else if (e.kind === "tool_started" || e.kind === "tool_finished") {
      const group =
        last?.type === "tools"
          ? last
          : (items[items.push({ type: "tools", at: e.occurredAt, names: [], finished: 0 }) - 1] as Extract<Item, { type: "tools" }>);
      if (e.kind === "tool_started") group.names.push(String(e.data.name ?? "未命名工具"));
      else group.finished++;
    } else if (outcome[e.kind]) {
      items.push({
        type: "mark",
        at: e.occurredAt,
        text: outcome[e.kind] + (e.data.stopReason ? `（${e.data.stopReason}）` : ""),
      });
    }
  }
  const body = items
    .map((item) => {
      if (item.type === "mark")
        return `<div class="mark"><span>${escape(item.text)}</span><time>${time(item.at)}</time></div>`;
      if (item.type === "tools") {
        const counts = new Map<string, number>();
        for (const n of item.names) counts.set(n, (counts.get(n) ?? 0) + 1);
        const list = [...counts]
          .map(([n, c]) => `<li><code>${clean(n)}</code>${c > 1 ? ` × ${c}` : ""}</li>`)
          .join("");
        return `<details class="tools"><summary>工具调用 ${item.names.length || item.finished} 次 <time>${time(item.at)}</time></summary>${
          list ? `<ul>${list}</ul>` : ""
        }<p class="note">只记录了工具名称，没有记录参数和输出。</p></details>`;
      }
      const who = item.role === "user" ? "用户" : "助手";
      const text = `<div class="text">${clean(item.text)}</div>`;
      return injected(item.text)
        ? `<details class="msg ${item.role}"><summary>${who} · 指令与环境上下文（已折叠）<time>${time(item.at)}</time></summary>${text}</details>`
        : `<section class="msg ${item.role}"><header>${who}<time>${time(item.at)}</time></header>${text}</section>`;
    })
    .join("\n");
  const firstMessage = items.find((i) => i.type === "message");
  const partial =
    !fromTranscript && firstMessage?.type === "message" && firstMessage.role === "assistant"
      ? '<p class="notice">这份记录从会话中途开始，更早的内容本程序没有记录到。</p>\n'
      : "";
  const platform = claude ? "Claude Code" : "Codex";
  const notice = fromTranscript
    ? "对话正文是导出时从本机 Claude Code 记录文件读取的，本程序不保存正文。"
    : claude
      ? "没有读取这条会话的 Claude Code 记录文件（来源已停用、文件不可读或与索引不一致）。本程序不保存正文，这份导出只包含轮次和工具调用名称。"
      : textCount
      ? ""
      : "这条记录里没有可导出的对话正文。";
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${clean(session.title)} · 会话导出</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1d2522;--muted:#66736f;--line:#dde4e1;--user:#eef6f3;--assistant:#f6f6f2}
@media (prefers-color-scheme:dark){:root{--bg:#121816;--fg:#e4ece9;--muted:#93a39e;--line:#2c3935;--user:#18241f;--assistant:#1b1f1d}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,"Segoe UI","Microsoft YaHei",sans-serif}
main{max-width:860px;margin:0 auto;padding:32px 20px 64px}
h1{font-size:22px;margin:0 0 8px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:16px 0;color:var(--muted);font-size:13px}
dd{margin:0;color:var(--fg)}
.notice{border:1px solid var(--line);border-radius:8px;padding:10px 14px;font-size:13px;color:var(--muted)}
.msg{border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin:14px 0}
.msg.user{background:var(--user)}.msg.assistant{background:var(--assistant)}
.msg header,.msg summary{font-weight:600;font-size:13px;display:flex;gap:12px;justify-content:space-between}
.text{white-space:pre-wrap;word-break:break-word;margin-top:6px}
time{color:var(--muted);font-weight:400;font-size:12px}
.tools{margin:10px 0;padding:6px 16px;border-left:3px solid var(--line);font-size:13px;color:var(--muted)}
.tools summary{cursor:pointer}.tools ul{margin:6px 0;padding-left:20px}.note{margin:4px 0;font-size:12px}
.mark{display:flex;justify-content:space-between;font-size:12px;color:var(--muted);border-top:1px dashed var(--line);padding-top:6px;margin-top:18px}
footer{margin-top:40px;font-size:12px;color:var(--muted)}
</style></head><body><main>
<h1>${clean(session.title)}</h1>
<dl>
<dt>工具</dt><dd>${platform}</dd>
<dt>项目</dt><dd>${clean(session.project || "未识别")}</dd>
<dt>模型</dt><dd>${clean(session.model || "未知")}</dd>
<dt>开始</dt><dd>${time(session.startedAt)}</dd>
<dt>最后活动</dt><dd>${time(session.updatedAt)}</dd>
<dt>会话 ID</dt><dd><code>${clean(session.id)}</code></dd>
</dl>
<p class="notice">由 AI Monitor 在本机导出，导出时间 ${time(exportedAt)}。文件路径、邮箱和疑似密钥已替换为占位文字，分享前仍请自行检查。${notice}</p>
${partial}${body || '<p class="notice">没有可展示的记录。</p>'}
<footer>共 ${events.length} 条记录，其中 ${textCount} 条带正文。</footer>
</main></body></html>`;
}
