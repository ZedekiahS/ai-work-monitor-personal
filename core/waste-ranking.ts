// Ranking of sessions by tokens used in a period, with counter-based hints.
import type { DatabaseSync } from "node:sqlite";
import type { Usage } from "./model.js";
import { legacyResponseCacheKnown } from "./usage.js";
import { longContext, sessionHints, type Hint, type SessionCost } from "./waste-diagnosis.js";

export interface WasteRanking {
  total: number;
  sessionCount: number;
  sessions: (SessionCost & { hints: Hint[] })[];
}

/**
 * Input of one request, when the point shows it. A response record is one
 * request; a cumulative checkpoint delta can span several, so only the
 * last-request counter that Codex writes beside it is used.
 */
export function requestInput(kind: unknown, usage: Usage, lastInput: unknown): number | null {
  if (kind === "usage_response") return usage.input;
  return typeof lastInput === "number" && Number.isFinite(lastInput) ? lastInput : null;
}

/** Largest single-request input of a session, or 0 when no point shows one. */
export function maxRequestInput(db: DatabaseSync, sessionId: string) {
  let max = 0;
  for (const r of db
    .prepare(`SELECT usage,json_extract(event_json,'$.kind') kind,json_extract(event_json,'$.data.lastUsage.input') lastInput
      FROM usage_points WHERE session_id=?`)
    .all(sessionId) as any[])
    max = Math.max(max, requestInput(r.kind, JSON.parse(r.usage), r.lastInput) ?? 0);
  return max;
}

export function wasteRanking(db: DatabaseSync, params = new URLSearchParams()): WasteRanking {
  const from = params.get("from") ?? "",
    to = params.get("to") ?? "9999",
    only = params.get("platform") || null;
  const limit = Math.min(100, Math.max(1, Number(params.get("limit")) || 20));
  const rows = db
    .prepare(`
      SELECT u.session_id id,u.usage,u.occurred_at at,
        json_extract(u.event_json,'$.kind') kind,json_extract(u.event_json,'$.data.lastUsage.input') lastInput,
        json_extract(u.event_json,'$.data.lastUsage.total') lastTotal,
        json_extract(u.event_json,'$.provider') platform,
        json_extract(u.event_json,'$.data.cacheReadKnown') cacheReadKnown,
        ((json_extract(u.event_json,'$.data.usageBasis')='response_record'
          OR (json_extract(u.event_json,'$.data.usageBasis')='mixed_coverage_lower_bound'
              AND json_extract(u.event_json,'$.kind')='usage_response'))
          AND coalesce(json_extract(u.event_json,'$.data.usageUncertain'),0)=0) legacyResponse
      FROM usage_points u JOIN sessions s ON s.id=u.session_id
      WHERE u.occurred_at>=? AND u.occurred_at<=? AND (? IS NULL OR platform=?)
    `)
    .all(from, to, only, only) as any[];
  const by = new Map<string, SessionCost>();
  let total = 0;
  for (const r of rows) {
    const u = JSON.parse(r.usage) as Usage;
    total += u.total;
    let s = by.get(r.id);
    if (!s) {
      s = {
        sessionId: r.id, title: "", project: "", platform: r.platform ?? "codex", model: "", parentId: null,
        total: 0, input: 0, cached: 0, output: 0, responses: 0, maxInput: 0, longContextResponses: 0, longContextTokens: 0, longContextPartial: false,
        cacheKnownInput: 0, cacheKnownRead: 0, turns: 0, toolCalls: 0, toolErrors: 0, failedTurns: 0, cancelledTurns: 0,
        upstreamErrors: 0, firstAt: r.at, lastAt: r.at,
      };
      by.set(r.id, s);
    }
    s.total += u.total;
    s.input += u.input;
    s.cached += u.cached;
    s.output += u.output;
    const request = requestInput(r.kind, u, r.lastInput);
    if (request !== null) {
      s.responses++;
      s.maxInput = Math.max(s.maxInput, request);
      if (request >= longContext) {
        s.longContextResponses++;
        if (r.kind === "usage_response") s.longContextTokens += u.total;
        else {
          // A checkpoint delta can span many requests; only its latest one is
          // known to be long, so count that request alone (a lower bound).
          s.longContextTokens += Math.min(u.total, typeof r.lastTotal === "number" ? r.lastTotal : request);
          if (u.total > (typeof r.lastTotal === "number" ? r.lastTotal : request)) s.longContextPartial = true;
        }
      }
    }
    if (r.cacheReadKnown === 1 || (r.cacheReadKnown === null && r.legacyResponse === 1 && legacyResponseCacheKnown(s.platform, u))) {
      s.cacheKnownInput += u.input;
      s.cacheKnownRead += u.cached;
    }
    if (r.at < s.firstAt) s.firstAt = r.at;
    if (r.at > s.lastAt) s.lastAt = r.at;
  }
  const top = [...by.values()].sort((a, b) => b.total - a.total).slice(0, limit);
  const meta = db.prepare("SELECT title,project,model,parent_id FROM sessions WHERE id=?");
  const kinds = db.prepare(`
    SELECT kind,count(*) n,sum(json_extract(json,'$.data.status') IN ('error','failed')) errors,
      sum(json_extract(json,'$.data.category')='upstream_error') upstream
    FROM projected_events WHERE session_id=? AND occurred_at>=? AND occurred_at<=?
      AND kind IN ('turn_started','tool_started','tool_finished','turn_failed','turn_cancelled','diagnostic')
    GROUP BY kind`);
  for (const s of top) {
    const m = meta.get(s.sessionId) as any;
    s.title = m?.title ?? "";
    s.project = m?.project ?? "";
    s.model = m?.model ?? "";
    s.parentId = m?.parent_id ?? null;
    for (const k of kinds.all(s.sessionId, from, to) as any[]) {
      if (k.kind === "turn_started") s.turns = k.n;
      else if (k.kind === "tool_started") s.toolCalls = k.n;
      else if (k.kind === "tool_finished") s.toolErrors = k.errors ?? 0;
      else if (k.kind === "turn_failed") s.failedTurns = k.n;
      else if (k.kind === "turn_cancelled") s.cancelledTurns = k.n;
      else if (k.kind === "diagnostic") s.upstreamErrors = k.upstream ?? 0;
    }
  }
  return {
    total,
    sessionCount: by.size,
    sessions: top.map((s) => ({ ...s, hints: sessionHints(s) })),
  };
}
