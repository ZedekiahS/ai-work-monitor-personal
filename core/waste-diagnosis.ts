// Which sessions used the most tokens in a period, and likely reasons.
// The idea of naming wasteful patterns (re-reading files, retrying the same
// failing command, long uncompacted context) follows CodeBurn's "optimize"
// report; the rules and thresholds here are our own and no code is copied.
//
// Two levels:
// - sessionHints: from indexed counters only (usage points and event kinds),
//   cheap enough for the whole ranking.
// - TranscriptAnalyzer: reads one session's original transcript on request,
//   because tool arguments and outputs are not stored in the index.

export type Severity = "high" | "medium" | "info";
export interface Hint {
  code: string;
  severity: Severity;
  title: string;
  detail: string;
}

export interface SessionCost {
  sessionId: string;
  title: string;
  project: string;
  platform: string;
  model: string;
  parentId: string | null;
  total: number;
  input: number;
  cached: number;
  output: number;
  /** Points that show a single request's input; 0 means context size is unknown. */
  responses: number;
  /** Largest single request input (cached reads included): the context size. */
  maxInput: number;
  longContextResponses: number;
  longContextTokens: number;
  /** Some long-context tokens could not be told apart from a checkpoint delta. */
  longContextPartial?: boolean;
  cacheKnownInput: number;
  cacheKnownRead: number;
  turns: number;
  toolCalls: number;
  toolErrors: number;
  failedTurns: number;
  cancelledTurns: number;
  upstreamErrors: number;
  firstAt: string;
  lastAt: string;
}

/** A request whose input is at least this large counts as long context. */
export const longContext = 150_000;

const pct = (n: number) => `${Math.round(n * 100)}%`;
const trim = (n: number, digits: number) => n.toFixed(digits).replace(/\.0+$/, "");
export const tokens = (n: number) =>
  n >= 1e8 ? `${trim(n / 1e8, 1)} 亿` : n >= 1e4 ? `${trim(n / 1e4, n >= 1e6 ? 0 : 1)} 万` : String(Math.round(n));

export function sessionHints(s: SessionCost): Hint[] {
  const hints: Hint[] = [];
  if (s.longContextResponses >= 5 && s.longContextTokens >= 0.3 * s.total)
    hints.push({
      code: "long_context",
      severity: s.longContextTokens >= 0.6 * s.total ? "high" : "medium",
      title: "上下文过长",
      detail: `${s.longContextResponses} 次请求的上下文超过 ${tokens(longContext)} Token（最长 ${tokens(s.maxInput)}），${s.longContextPartial ? "至少" : ""}占这条会话用量的 ${pct(s.longContextTokens / Math.max(1, s.total))}。每次请求都会带上整段上下文，越长越耗额度。一件事做完就压缩（/compact）或开新会话。`,
    });
  if (s.cacheKnownInput >= 1_000_000 && s.cacheKnownRead / s.cacheKnownInput < 0.5)
    hints.push({
      code: "low_cache",
      severity: s.cacheKnownRead / s.cacheKnownInput < 0.3 ? "high" : "medium",
      title: "缓存命中低",
      detail: `输入里只有 ${pct(s.cacheKnownRead / s.cacheKnownInput)} 命中缓存。中途换模型、改项目指令或会话停了很久再继续，都会让缓存失效，整段上下文按全价重算。`,
    });
  const turns = Math.max(1, s.turns);
  if (s.toolCalls >= 150 && s.toolCalls / turns >= 40)
    hints.push({
      code: "many_tools",
      severity: s.toolCalls / turns >= 80 ? "high" : "medium",
      title: "单轮工具调用多",
      detail: `平均每轮 ${Math.round(s.toolCalls / turns)} 次工具调用（共 ${s.toolCalls} 次）。每次调用的结果都会留在上下文里，可以先说清楚要改哪些文件，或把大任务拆成几轮。`,
    });
  if (s.toolErrors >= 10 && s.toolErrors / Math.max(1, s.toolCalls) >= 0.15)
    hints.push({
      code: "tool_errors",
      severity: s.toolErrors / Math.max(1, s.toolCalls) >= 0.3 ? "high" : "medium",
      title: "工具调用常报错",
      detail: `${s.toolErrors} 次工具调用返回错误（占 ${pct(s.toolErrors / Math.max(1, s.toolCalls))}）。点“查看原因”可以看看是不是同一个错误在反复重试。`,
    });
  if (s.failedTurns + s.cancelledTurns >= 3)
    hints.push({
      code: "failed_turns",
      severity: "medium",
      title: "多轮失败或中断",
      detail: `${s.failedTurns} 轮失败、${s.cancelledTurns} 轮被中断。中断前已经花掉的 Token 照样计入额度。`,
    });
  if (s.upstreamErrors >= 3)
    hints.push({
      code: "upstream_errors",
      severity: "info",
      title: "上游错误较多",
      detail: `记录到 ${s.upstreamErrors} 次上游错误（如限流或断线），自动重试会重复发送上下文。`,
    });
  return hints;
}

// ---- transcript analysis ------------------------------------------------

export interface TranscriptStats {
  toolCalls: number;
  failedCalls: number;
  reads: number;
  redundantReads: number;
  compactions: number;
}
export interface TranscriptResult {
  hints: Hint[];
  stats: TranscriptStats;
}

const readCommands = new Set(["cat", "head", "tail", "sed", "nl", "less", "more", "type", "get-content", "gc", "bat"]);
const shellSplit = (cmd: string) =>
  [...cmd.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
/** File paths read by a shell command, with the line range when one is given. */
export function shellReads(cmd: string): string[] {
  const out: string[] = [];
  for (const segment of cmd.split(/&&|\|\||;|\||\n/)) {
    const words = shellSplit(segment.trim());
    const program = (words[0] ?? "").toLowerCase().replace(/\.exe$/, "");
    if (!readCommands.has(program)) continue;
    let range = "";
    const files: string[] = [];
    for (let i = 1; i < words.length; i++) {
      const w = words[i];
      if ((/^-[nc]$/.test(w) && (program === "head" || program === "tail")) || /^-(?:TotalCount|Tail|Head|First|Last)$/i.test(w)) {
        range += w + (words[++i] ?? "");
        continue;
      }
      if (/^-/.test(w) || /^>/.test(w) || /^\d*>/.test(w)) continue;
      if (program === "sed" && /^\d*,?\d*\$?p$/.test(w)) {
        range += w;
        continue;
      }
      files.push(w);
    }
    for (const f of files) out.push(range ? `${f} @${range}` : f);
  }
  return out;
}

const patchFiles = (patch: string) =>
  [...patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map((m) => m[1].trim());

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !/^(exit code|wall time|output:|process exited|chunk id|original token count)/i.test(l)) ?? "";
/** Group key for an error message: first meaningful line, numbers blurred. */
const errorKey = (text: string) => firstLine(text).replace(/\d+/g, "#").slice(0, 160);

const short = (s: string, n = 80) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const fileLabel = (p: string) => {
  const [file, range] = p.split(" @");
  const parts = file.split(/[\\/]/).filter(Boolean);
  return (parts.length > 2 ? "…/" + parts.slice(-2).join("/") : file) + (range ? `（${range}）` : "");
};

interface Call {
  key: string;
  label: string;
}
interface Repeat {
  label: string;
  count: number;
  /** Distinct calls that produced it (errors only). */
  calls?: Set<string>;
}

/**
 * Feed transcript lines one at a time. Codex rollouts and Claude Code
 * transcripts are both JSONL; unknown rows are ignored.
 */
export class TranscriptAnalyzer {
  private calls = new Map<string, Call>();
  private identical = new Map<string, Repeat>();
  private failedByCommand = new Map<string, Repeat>();
  private failedByError = new Map<string, Repeat>();
  /** Reads since the file last changed, by read key. */
  private seen = new Map<string, number>();
  private redundant = new Map<string, number>();
  private codexCompacted = 0;
  private codexCompactEvents = 0;
  stats: TranscriptStats = { toolCalls: 0, failedCalls: 0, reads: 0, redundantReads: 0, compactions: 0 };

  constructor(
    private platform: "codex" | "claude-code",
    private scope: { session?: string; agent?: string | null; skipBefore?: number | null } = {},
  ) {}

  private index = 0;
  line(raw: string) {
    const position = this.index++;
    if (!raw.trim()) return;
    let row: any;
    try {
      row = JSON.parse(raw);
    } catch {
      return;
    }
    if (this.platform === "codex") this.codex(row, position);
    else this.claude(row);
  }

  private edited(file: string) {
    for (const key of this.seen.keys()) if (key === file || key.startsWith(file + " @")) this.seen.delete(key);
  }
  private reading = false;
  private read(key: string) {
    this.reading = true;
    this.stats.reads++;
    const n = (this.seen.get(key) ?? 0) + 1;
    this.seen.set(key, n);
    if (n > 1) {
      this.stats.redundantReads++;
      this.redundant.set(key, (this.redundant.get(key) ?? 0) + 1);
    }
  }
  private started(id: string | null, name: string, args: any, label: string) {
    this.stats.toolCalls++;
    const key = name + ":" + JSON.stringify(args ?? null);
    // Reads are counted by the re-read rule instead.
    if (!this.reading) {
      const same = this.identical.get(key) ?? { label, count: 0 };
      same.count++;
      this.identical.set(key, same);
    }
    this.reading = false;
    if (id) this.calls.set(id, { key, label });
  }
  private finished(id: string | null, failed: boolean, output: string) {
    const call = id ? this.calls.get(id) : undefined;
    if (!failed) return;
    this.stats.failedCalls++;
    if (call) {
      const f = this.failedByCommand.get(call.key) ?? { label: call.label, count: 0 };
      f.count++;
      this.failedByCommand.set(call.key, f);
    }
    const e = errorKey(output);
    if (e) {
      const f = this.failedByError.get(e) ?? { label: short(firstLine(output), 120), count: 0, calls: new Set<string>() };
      f.count++;
      f.calls!.add(call?.key ?? "?" + f.count);
      this.failedByError.set(e, f);
    }
  }

  private codex(row: any, position: number) {
    const ordinal = Number.isSafeInteger(row.ordinal) ? row.ordinal : position;
    if (this.scope.skipBefore != null && ordinal < this.scope.skipBefore) return;
    const p = row.payload ?? {};
    if (row.type === "compacted") this.codexCompacted++;
    if (row.type === "event_msg" && p.type === "context_compacted") this.codexCompactEvents++;
    if (row.type !== "response_item") return;
    if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") {
      let args: any = p.arguments ?? p.input ?? p.action ?? null;
      if (typeof args === "string") {
        try {
          args = JSON.parse(args);
        } catch {}
      }
      const name = String(p.name ?? p.type);
      let cmd = "";
      if (typeof args === "string") cmd = args;
      else if (Array.isArray(args?.command)) cmd = args.command.length >= 3 && /^-\w*c$/.test(args.command[1]) ? args.command.slice(2).join(" ") : args.command.join(" ");
      else if (typeof args?.command === "string") cmd = args.command;
      else if (typeof args?.cmd === "string") cmd = args.cmd;
      if (name === "apply_patch" || /\*\*\* Begin Patch/.test(cmd)) {
        const patch = typeof args === "string" ? args : cmd || JSON.stringify(args);
        const files = patchFiles(patch);
        for (const f of files) this.edited(f);
        // Different patches are different calls; only identical text repeats.
        this.started(p.call_id ?? null, name, patch, files.length ? `apply_patch ${files.map(fileLabel).join(", ")}` : "apply_patch");
        return;
      }
      const path = args?.path ?? args?.file_path;
      if (typeof path === "string" && /read|view|open/i.test(name)) this.read(path);
      for (const f of shellReads(cmd)) this.read(f);
      this.started(p.call_id ?? null, name, args, cmd ? short(cmd) : name);
    } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output" || p.type === "local_shell_call_output") {
      let out = p.output;
      let code: number | null = null;
      if (typeof out === "string") {
        try {
          const parsed = JSON.parse(out);
          if (parsed && typeof parsed === "object") {
            if (Number.isInteger(parsed.metadata?.exit_code)) code = parsed.metadata.exit_code;
            out = typeof parsed.output === "string" ? parsed.output : out;
          }
        } catch {}
      } else if (out && typeof out === "object") {
        if (Number.isInteger(out.metadata?.exit_code)) code = out.metadata.exit_code;
        out = typeof out.output === "string" ? out.output : typeof out.content === "string" ? out.content : JSON.stringify(out);
      }
      const text = typeof out === "string" ? out : "";
      if (code === null) {
        const m = text.match(/(?:Exit code:|exited with code)\s*(-?\d+)/i);
        if (m) code = Number(m[1]);
      }
      const failed = (code !== null && code !== 0) || p.status === "failed" || p.status === "error";
      const body = text.includes("Output:") ? text.slice(text.indexOf("Output:") + 7) : text;
      this.finished(p.call_id ?? null, failed, body);
    }
  }

  private claude(row: any) {
    if (this.scope.session && row?.sessionId !== this.scope.session) return;
    if (this.scope.agent !== undefined && (row?.agentId ?? null) !== this.scope.agent) return;
    if ((row.type === "system" && row.subtype === "compact_boundary") || row.isCompactSummary) {
      if (row.type === "system" || !this.sawBoundary) this.stats.compactions++;
      if (row.type === "system") this.sawBoundary = true;
      return;
    }
    const blocks: any[] = Array.isArray(row.message?.content) ? row.message.content : [];
    if (row.type === "assistant")
      for (const b of blocks) {
        if (b?.type !== "tool_use") continue;
        const input = b.input ?? {};
        const name = String(b.name ?? "tool");
        const file = typeof input.file_path === "string" ? input.file_path : typeof input.notebook_path === "string" ? input.notebook_path : null;
        if (name === "Read" && file) {
          const range = input.offset || input.limit ? `${input.offset ?? 1}+${input.limit ?? ""}` : "";
          this.read(range ? `${file} @${range}` : file);
        } else if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name) && file) this.edited(file);
        if (name === "Bash" && typeof input.command === "string") for (const f of shellReads(input.command)) this.read(f);
        const label = name === "Bash" && typeof input.command === "string" ? short(input.command) : file ? `${name} ${fileLabel(file)}` : name;
        // Edits differ by content; only the target matters for repetition.
        const args = ["Edit", "Write", "MultiEdit"].includes(name) ? { file, content: input.new_string ?? input.content } : input;
        this.started(typeof b.id === "string" ? b.id : null, name, args, label);
      }
    if (row.type === "user")
      for (const b of blocks) {
        if (b?.type !== "tool_result") continue;
        const text =
          typeof b.content === "string"
            ? b.content
            : Array.isArray(b.content)
              ? b.content.filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n")
              : "";
        this.finished(typeof b.tool_use_id === "string" ? b.tool_use_id : null, b.is_error === true, text);
      }
  }
  private sawBoundary = false;

  result(cost?: Pick<SessionCost, "maxInput">): TranscriptResult {
    this.stats.compactions = this.platform === "codex" ? Math.max(this.codexCompacted, this.codexCompactEvents) : this.stats.compactions;
    const hints: Hint[] = [];
    const top = <T extends { count: number }>(m: Map<string, T>, min: number) =>
      [...m.values()].filter((v) => v.count >= min).sort((a, b) => b.count - a.count);
    const rereads = [...this.redundant].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]);
    if (this.stats.redundantReads >= 5 && rereads.length)
      hints.push({
        code: "repeated_reads",
        severity: this.stats.redundantReads >= 20 ? "high" : "medium",
        title: "反复读取没改动的文件",
        detail: `有 ${this.stats.redundantReads} 次读取的文件内容和上次读时一样，内容重复进入上下文。最多的：${rereads
          .slice(0, 3)
          .map(([f, n]) => `${fileLabel(f)} 多读 ${n} 次`)
          .join("，")}。可以在指令里提醒先看已有内容，或把要点写进项目指令。`,
      });
    const retried = top(this.failedByCommand, 3);
    if (retried.length)
      hints.push({
        code: "repeated_failure",
        severity: retried[0].count >= 5 ? "high" : "medium",
        title: "同一操作反复失败",
        detail: `同样的调用失败后又原样重试：${retried
          .slice(0, 3)
          .map((r) => `“${r.label}” 失败 ${r.count} 次`)
          .join("，")}。遇到这种情况最好打断它，补充信息或换个思路。`,
      });
    // An error from one repeated call is already named above; this catches the
    // same error reached through different attempts.
    const sameError = top(this.failedByError, 4).filter((e) => (e.calls?.size ?? 0) >= 2);
    if (sameError.length)
      hints.push({
        code: "repeated_error",
        severity: sameError[0].count >= 8 ? "high" : "medium",
        title: "同一个错误反复出现",
        detail: `${sameError
          .slice(0, 2)
          .map((e) => `“${e.label}” 出现 ${e.count} 次`)
          .join("，")}。说明在原地打转，可以先手动排除这个错误再继续。`,
      });
    const failing = new Set(retried.map((r) => r.label));
    const dup = top(this.identical, 5).filter((d) => !failing.has(d.label));
    if (dup.length)
      hints.push({
        code: "identical_calls",
        severity: "info",
        title: "完全相同的调用重复多次",
        detail: dup
          .slice(0, 3)
          .map((d) => `“${d.label}” ${d.count} 次`)
          .join("，") + "。",
      });
    if (cost && cost.maxInput >= longContext && this.stats.compactions === 0)
      hints.push({
        code: "never_compacted",
        severity: "medium",
        title: "上下文从没压缩过",
        detail: `上下文最长到 ${tokens(cost.maxInput)} Token，整条会话没有压缩过。长任务中途用 /compact，或者换个新会话接着做。`,
      });
    return { hints, stats: this.stats };
  }
}
