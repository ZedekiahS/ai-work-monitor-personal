import path from "node:path";
import { claudeStopReasons, hash, type Event, type ParserContext } from "../core/model.js";

// Bump to re-read indexed transcripts when the parser emits new facts.
export const claudeParsingVersion = 3;

const counter = (value: unknown) =>
  Number.isSafeInteger(value) && Number(value) >= 0;

export function parseClaudeLine(
  raw: string,
  ctx: ParserContext,
  transcript: { session: string; agent: string | null },
  position: number,
  observedAt = new Date().toISOString(),
): Event[] {
  const row = JSON.parse(raw);
  if (
    row?.sessionId !== transcript.session ||
    !["user", "assistant"].includes(row.type) ||
    (row.agentId ?? null) !== transcript.agent ||
    typeof row.timestamp !== "string" ||
    !Number.isFinite(Date.parse(row.timestamp))
  )
    return [];
  const parent = "claude-code:" + transcript.session;
  ctx.sessionId = transcript.agent
    ? parent + ":agent:" + transcript.agent
    : parent;
  const event = (
    kind: string,
    key: unknown,
    upstreamId: string | null,
    data: Event["data"],
  ): Event => ({
    id:
      "evt:" + hash(JSON.stringify(["claude-code", ctx.sessionId, kind, key])),
    kind,
    upstreamId,
    provider: "claude-code",
    sessionId: ctx.sessionId,
    deviceId: ctx.deviceId,
    sourceId: ctx.sourceId,
    environmentId: ctx.environmentId,
    accountId: null,
    projectId: ctx.projectId,
    agentId: ctx.sessionId,
    turnId: ctx.turnId,
    occurredAt: new Date(row.timestamp).toISOString(),
    observedAt,
    receivedAt: observedAt,
    sequence: position,
    schemaVersion: 2,
    evidence: "confirmed",
    data,
  });
  const events: Event[] = [];
  if (!ctx.headerSeen) {
    const cwd = typeof row.cwd === "string" ? path.normalize(row.cwd) : "";
    ctx.projectId = cwd
      ? "project:" + hash(ctx.environmentId + ":" + cwd)
      : "unknown";
    ctx.projectPath = cwd && path.isAbsolute(cwd) ? cwd : undefined;
    const projectLabel = cwd ? path.basename(cwd) : "未知项目";
    events.push(
      event("session_meta", ctx.sessionId, null, {
        title:
          "Claude Code · " +
          projectLabel +
          " · " +
          (transcript.agent ?? transcript.session).slice(0, 8),
        projectLabel,
        parentId: transcript.agent ? parent : null,
        relation: transcript.agent ? "spawn" : null,
      }),
    );
  }
  const msg = row.message;
  events.push(...turnEvents(row, ctx, event));
  const measured =
    row.type === "assistant" &&
    !row.isApiErrorMessage &&
    msg?.model !== "<synthetic>" &&
    typeof msg?.id === "string" &&
    msg.id &&
    msg.usage;
  if (!measured) {
    if (typeof row.uuid === "string")
      events.push(
        event(
          row.type === "user" ? "user_message" : "agent_message",
          row.uuid,
          null,
          {},
        ),
      );
    ctx.headerSeen = true;
    return events;
  }
  if (typeof row.uuid === "string")
    events.push(event("agent_message", row.uuid, null, {}));
  const u = msg.usage;
  const read = u.cache_read_input_tokens ?? 0,
    write = u.cache_creation_input_tokens ?? 0;
  const reasoning = u.output_tokens_details?.thinking_tokens ?? 0;
  if (
    ![u.input_tokens, read, write, u.output_tokens, reasoning].every(counter) ||
    reasoning > u.output_tokens
  )
    throw Error("Invalid Claude Code token counters");
  const input = u.input_tokens + read + write,
    output = u.output_tokens;
  if (!Number.isSafeInteger(input + output))
    throw Error("Invalid Claude Code token total");
  const usage = {
    input,
    cached: read,
    output,
    reasoning,
    total: input + output,
  };
  const final = typeof msg.stop_reason === "string" && !!msg.stop_reason;
  events.push(
    event(
      "usage_response",
      [msg.id, row.uuid ?? position, usage, final],
      msg.id,
      {
        model: typeof msg.model === "string" ? msg.model : "未知",
        usage,
        cacheReadReported: counter(u.cache_read_input_tokens),
        final,
      },
    ),
  );
  ctx.headerSeen = true;
  return events;
}

const ended = new Map(Object.entries(claudeStopReasons).flatMap(
  ([kind, reasons]) => reasons.map((reason) => [reason, kind] as const),
));
const interrupted = (block: unknown) =>
  typeof block === "string"
    ? block.startsWith("[Request interrupted by user")
    : (block as any)?.type === "text" &&
      typeof (block as any).text === "string" &&
      (block as any).text.startsWith("[Request interrupted by user");

// Lifecycle facts written to the transcript. A user row that carries neither a
// tool result nor an interruption marker opens a new turn. Rows are written
// only when a block completes, so silence between rows stays unknown.
function turnEvents(
  row: any,
  ctx: ParserContext,
  event: (
    kind: string,
    key: unknown,
    upstreamId: string | null,
    data: Event["data"],
  ) => Event,
): Event[] {
  const msg = row.message;
  const blocks: any[] = Array.isArray(msg?.content) ? msg.content : [];
  if (row.type === "user") {
    if (
      typeof msg?.content === "string" ? interrupted(msg.content) : blocks.some(interrupted)
    )
      return ctx.turnId ? [event("turn_cancelled", row.uuid, null, {})] : [];
    const results = blocks.filter((b) => b?.type === "tool_result");
    if (results.length)
      return results.map((b, i) =>
        event("tool_finished", [row.uuid, i], null, {
          callId: typeof b.tool_use_id === "string" ? b.tool_use_id : null,
          status: b.is_error === true ? "error" : "observed",
        }),
      );
    if (
      row.isMeta ||
      row.isCompactSummary ||
      row.isVisibleInTranscriptOnly ||
      typeof row.uuid !== "string"
    )
      return [];
    ctx.turnId = "claude-turn:" + row.uuid;
    return [event("turn_started", row.uuid, null, {})];
  }
  if (!ctx.turnId) return [];
  const events = blocks
    .filter((b) => b?.type === "tool_use")
    .map((b) =>
      event("tool_started", [row.uuid, b.id], null, {
        name: typeof b.name === "string" ? b.name : "tool",
        callId: typeof b.id === "string" ? b.id : null,
      }),
    );
  if (row.isApiErrorMessage)
    events.push(event("turn_failed", row.uuid, null, {}));
  else if (msg?.model !== "<synthetic>") {
    // Only explicit outcomes end a turn. Truncation (max_tokens) may be
    // continued by Claude Code, and unknown reasons stay unknown.
    const kind = ended.get(msg?.stop_reason);
    if (kind)
      events.push(
        event(kind, [ctx.turnId, msg.id ?? row.uuid], null, {
          stopReason: msg.stop_reason,
        }),
      );
  }
  return events;
}
