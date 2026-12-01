import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Collector } from "../collector/collector.js";
import { Store } from "../core/store.js";
import {
  cliPresence,
  inspectSourceDirectories,
} from "../server/environment.js";

test("Claude blocks, cache writes, incomplete appends and replays agree in mixed-platform reports", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-claude-"));
  const store = new Store(path.join(root, "data"));
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const collector = new Collector(store);
  const config = (kind: string) => ({
    id: kind,
    kind,
    path: path.join(root, kind),
    label: kind,
    environmentId: kind,
  });
  const codex = config("manual"),
    claude = config("claude-code");
  const sessions = path.join(codex.path, "sessions");
  const project = path.join(claude.path, "projects", "workspace");
  fs.mkdirSync(sessions, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  const day1 = "2026-10-01T23:59:59Z",
    day2 = "2026-10-02T00:00:01Z";
  const lines = (...rows: object[]) =>
    rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  fs.writeFileSync(
    path.join(sessions, "same.jsonl"),
    lines(
      { type: "session_meta", timestamp: day1, payload: { id: "same" } },
      {
        type: "token_usage_record",
        timestamp: day1,
        payload: {
          response_id: "r",
          usage: { input_tokens: 100, output_tokens: 10 },
        },
      },
    ),
  );
  store.setSetting("sourceConfigs", [codex]);
  await collector.run();
  const codexPoint = () =>
    store.db
      .prepare("SELECT * FROM usage_points WHERE session_id='same'")
      .all();
  const original = codexPoint();
  assert.equal(original.length, 1);

  const row = (
    uuid: string,
    id: string,
    output: number,
    final: boolean,
    timestamp: string,
  ) => ({
    type: "assistant",
    cwd: "workspace",
    sessionId: "same",
    uuid,
    timestamp,
    message: {
      role: "assistant",
      id,
      model: "claude-test",
      content: ["PRIVATE"],
      stop_reason: final ? "end_turn" : null,
      usage: {
        input_tokens: 2,
        cache_read_input_tokens: 30,
        cache_creation_input_tokens: 5,
        cache_creation: { ephemeral_5m_input_tokens: 5 },
        output_tokens: output,
        output_tokens_details: { thinking_tokens: 1 },
      },
    },
  });
  const file = path.join(project, "same.jsonl");
  fs.writeFileSync(
    file,
    lines(row("a", "r", 2, false, day1), row("b", "r", 2, false, day1)),
  );
  // An unrelated JSONL, even when it contains a copy of a response.
  fs.mkdirSync(path.join(project, "tool-results"));
  fs.writeFileSync(
    path.join(project, "tool-results", "same.jsonl"),
    lines(row("x", "excluded", 100, true, day1)),
  );
  fs.writeFileSync(
    path.join(project, "user-only.jsonl"),
    lines(
      {
        type: "user",
        sessionId: "user-only",
        uuid: "u",
        timestamp: day1,
        message: { content: "PRIVATE" },
      },
      {
        ...row("synthetic", "s", 6, true, day1),
        sessionId: "user-only",
        isApiErrorMessage: true,
      },
    ),
  );
  store.setSetting("sourceConfigs", [codex, claude]);
  await collector.run();
  assert.equal(collector.scan.errors, 0);
  assert.equal(collector.scan.filesTotal, 3);
  assert.deepEqual(codexPoint(), original);
  assert.equal(store.overview().usage.total, 110 + 39);
  const finalRow = JSON.stringify(row("c", "r", 7, true, day2));
  fs.appendFileSync(file, finalRow);
  await collector.run();
  assert.equal(store.overview().usage.total, 149);
  fs.appendFileSync(
    file,
    "\n" +
      lines(row("d", "r", 2, false, day2), row("e", "another", 7, true, day2)),
  );
  await collector.run();
  const expected = store.usage();
  assert.deepEqual(expected.days, [
    {
      date: day1.slice(0, 10),
      input: 137,
      cached: 30,
      cacheKnownInput: 37,
      cacheKnownRead: 30,
      output: 17,
      reasoning: 1,
      total: 154,
    },
    {
      date: day2.slice(0, 10),
      input: 37,
      cached: 30,
      cacheKnownInput: 37,
      cacheKnownRead: 30,
      output: 7,
      reasoning: 1,
      total: 44,
    },
  ]);
  assert.equal(store.overview().usage.total, 198);
  assert.deepEqual(
    Object.fromEntries(expected.platforms.map((p) => [p.platform, p.total])),
    { codex: 110, "claude-code": 88 },
  );
  assert.equal(store.overview().sessions, 3);
  const only = (platform: string) => new URLSearchParams({ platform });
  assert.deepEqual(
    store.usage(only("claude-code")).platforms,
    [{ platform: "claude-code", total: 88 }],
  );
  assert.equal(
    store.usage(only("codex")).days.reduce((n, d) => n + d.total, 0),
    110,
  );
  assert.deepEqual(
    store.sessions(only("claude-code")).items.map((s) => s.id).sort(),
    ["claude-code:same", "claude-code:user-only"],
  );
  assert.deepEqual(
    store.sessions(only("codex")).items.map((s) => s.id),
    ["same"],
  );
  const session = store.db
    .prepare("SELECT * FROM sessions WHERE id=?")
    .get("claude-code:user-only");
  assert.equal(store.session(session).totalTokens, null);
  assert.ok(
    !JSON.stringify(store.allEvents("claude-code:same")).includes("PRIVATE"),
  );
  store.db.prepare("DELETE FROM cursors WHERE path=?").run(file);
  await collector.run();
  assert.deepEqual(store.usage(), expected);
  assert.deepEqual(codexPoint(), original);
  const agents = path.join(project, "same", "subagents");
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(
    path.join(agents, "agent-child.jsonl"),
    lines(row("a", "r", 2, false, day1), {
      ...row("f", "child-message", 3, true, day2),
      agentId: "child",
      isSidechain: true,
    }),
  );
  await collector.run();
  assert.equal(store.overview().usage.total, 238);
  const child = store.db
    .prepare("SELECT parent_id,relation,total_tokens FROM sessions WHERE id=?")
    .get("claude-code:same:agent:child");
  assert.deepEqual(
    { ...child },
    { parent_id: "claude-code:same", relation: "spawn", total_tokens: 40 },
  );
});

test("Claude source checks recognize project transcripts and run only the selected CLI", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-claude-env-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sub = path.join(root, "projects", "project", "parent");
  fs.mkdirSync(path.join(sub, "tool-results"), { recursive: true });
  fs.writeFileSync(path.join(sub, "tool-results", "private.jsonl"), "{}");
  assert.deepEqual(await inspectSourceDirectories(root, "claude-code"), {
    directory: "readable",
    sessions: "empty",
    archived: null,
  });
  fs.mkdirSync(path.join(sub, "subagents"));
  fs.writeFileSync(path.join(sub, "subagents", "agent-child.jsonl"), "{}");
  assert.equal(
    (await inspectSourceDirectories(root, "claude-code")).sessions,
    "found",
  );
  assert.equal((await inspectSourceDirectories(root)).sessions, "missing");
  assert.deepEqual(
    await cliPresence(async (args, _, platform) => {
      assert.deepEqual(args, ["--version"]);
      assert.equal(platform, "claude-code");
      return { code: 0, stdout: "2.1.0 (Claude Code)\n", stderr: "" };
    }, "claude-code"),
    { status: "available", version: "2.1.0" },
  );
});

test("Claude transcript turns drive live and final session state, and older cursors are re-read once", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-claude-state-"));
  const store = new Store(path.join(root, "data"));
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const collector = new Collector(store);
  const source = {
    id: "claude",
    kind: "claude-code",
    path: path.join(root, "claude"),
    label: "claude",
    environmentId: "claude",
  };
  const project = path.join(source.path, "projects", "workspace");
  fs.mkdirSync(project, { recursive: true });
  store.setSetting("sourceConfigs", [source]);
  const at = (seconds: number) =>
    new Date(Date.now() - 60_000 + seconds * 1000).toISOString();
  const lines = (...rows: object[]) =>
    rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  const user = (session: string, uuid: string, s: number, extra: object = {}) => ({
    type: "user",
    sessionId: session,
    cwd: "workspace",
    uuid,
    timestamp: at(s),
    message: { role: "user", content: "PRIVATE" },
    ...extra,
  });
  const assistant = (
    session: string,
    uuid: string,
    s: number,
    stop: string | null,
    content: object[] = [{ type: "text", text: "PRIVATE" }],
    extra: object = {},
  ) => ({
    type: "assistant",
    sessionId: session,
    uuid,
    timestamp: at(s),
    message: {
      role: "assistant",
      id: "msg-" + uuid,
      model: "claude-test",
      content,
      stop_reason: stop,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    ...extra,
  });
  const tool = (id: string) => [{ type: "tool_use", id, name: "Bash", input: { command: "PRIVATE" } }];
  const result = (id: string) => ({
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "PRIVATE" }] },
  });
  const state = (session: string) =>
    (store.db.prepare("SELECT state,turn_id FROM sessions WHERE id=?").get("claude-code:" + session) as any);
  const kinds = (session: string) =>
    store.allEvents("claude-code:" + session).map((e: any) => e.kind);

  const done = path.join(project, "done.jsonl");
  fs.writeFileSync(
    done,
    lines(
      user("done", "p1", 0),
      assistant("done", "a1", 1, "tool_use", tool("call-1")),
      user("done", "r1", 2, result("call-1")),
      user("done", "meta", 3, { isMeta: true }),
      assistant("done", "a2", 4, "end_turn"),
    ),
  );
  fs.writeFileSync(
    path.join(project, "stopped.jsonl"),
    lines(
      user("stopped", "p1", 0),
      assistant("stopped", "a1", 1, "tool_use", tool("call-1")),
      user("stopped", "x", 2, { message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } }),
    ),
  );
  fs.writeFileSync(
    path.join(project, "error.jsonl"),
    lines(
      user("error", "p1", 0),
      assistant("error", "a1", 1, "stop_sequence", undefined, {
        isApiErrorMessage: true,
        message: { role: "assistant", model: "<synthetic>", content: [], stop_reason: "stop_sequence" },
      }),
    ),
  );
  await collector.run();
  assert.equal(collector.scan.errors, 0);
  assert.deepEqual({ ...state("done") }, { state: "completed", turn_id: "claude-turn:p1" });
  assert.equal(state("stopped").state, "cancelled");
  assert.equal(state("error").state, "failed");
  assert.ok(!JSON.stringify(store.allEvents("claude-code:done")).includes("PRIVATE"));
  const usage = store.usage();

  // A new prompt opens a turn; fresh tool work shows it as running.
  const live = (s: number) =>
    new Date(Date.now() - 2_000 + s).toISOString();
  fs.appendFileSync(
    done,
    lines(
      { ...user("done", "p2", 0), timestamp: live(0) },
      { ...assistant("done", "a3", 0, "tool_use", tool("call-2")), timestamp: live(1) },
    ),
  );
  await collector.run();
  const row = store.db.prepare("SELECT * FROM sessions WHERE id=?").get("claude-code:done");
  assert.equal(store.session(row).state, "running");
  assert.equal(state("done").turn_id, "claude-turn:p2");

  // Cursors written by the earlier parser re-read their transcript once.
  const before = kinds("stopped").length;
  store.db.prepare("DELETE FROM events WHERE kind IN ('turn_started','turn_cancelled','tool_started','tool_finished')").run();
  for (const c of store.db.prepare("SELECT path,context FROM cursors").all() as any[]) {
    const { claudeParsingVersion: _, ...old } = JSON.parse(c.context);
    store.db.prepare("UPDATE cursors SET context=? WHERE path=?").run(JSON.stringify(old), c.path);
  }
  await collector.run();
  assert.equal(kinds("stopped").length, before);
  assert.ok(kinds("stopped").includes("turn_cancelled"));
  assert.deepEqual(store.usage().models, usage.models.map((m) => ({ ...m, total: m.total + 2 })));
});

test("Claude stop reasons, platform-scoped uncertainty and cross-platform bindings", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-claude-review-"));
  const store = new Store(path.join(root, "data"));
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const collector = new Collector(store);
  const source = {
    id: "claude",
    kind: "claude-code",
    path: path.join(root, "claude"),
    label: "claude",
    environmentId: "claude",
  };
  const project = path.join(source.path, "projects", "workspace");
  fs.mkdirSync(project, { recursive: true });
  const at = "2026-10-01T00:00:00Z";
  const session = (id: string, stop: string) =>
    fs.writeFileSync(
      path.join(project, id + ".jsonl"),
      [
        { type: "user", sessionId: id, uuid: "p", timestamp: at, message: { content: "x" } },
        {
          type: "assistant", sessionId: id, uuid: "a", timestamp: at,
          message: { id: "m", model: "claude-test", content: [], stop_reason: stop, usage: { input_tokens: 10, output_tokens: 2 } },
        },
      ].map((r) => JSON.stringify(r)).join("\n") + "\n",
    );
  session("ended", "end_turn");
  session("truncated", "max_tokens");
  session("refused", "refusal");
  store.setSetting("sourceConfigs", [source]);
  await collector.run();
  const state = (id: string) =>
    (store.db.prepare("SELECT state FROM sessions WHERE id=?").get("claude-code:" + id) as any).state;
  assert.equal(state("ended"), "completed");
  assert.notEqual(state("truncated"), "completed");
  assert.equal(state("refused"), "failed");

  assert.equal(store.usage().usageUncertain, false);
  const sample = store.allEvents("claude-code:ended").find((e) => e.kind === "usage_response")!;
  store.insert({ ...sample, id: "uncertain-sample", data: { ...sample.data, usageUncertain: true } });
  store.projectDirty();
  const only = (platform: string) => new URLSearchParams({ platform });
  assert.equal(store.usage(only("claude-code")).usageUncertain, true);
  assert.equal(store.usage(only("codex")).usageUncertain, false);
  assert.equal(store.usage().usageUncertain, true);

  store.db.prepare("INSERT INTO accounts VALUES(?,?,?,?)").run("acct", "Codex", "codex", "manual");
  assert.throws(
    () => store.createBinding({ accountId: "acct", sourceId: "claude", from: at, to: "2026-10-02T00:00:00Z" }),
    /不同平台/,
  );
});

test("Claude export uses only the verified indexed prefix, including after restart and a v2 replay", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-indexed-claude-"));
  const dir = path.join(root, "monitor");
  let store = new Store(dir);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const source = { kind: "claude-code", id: "source", environmentId: "env", path: root, label: "fixture" };
  const logs = path.join(root, "projects", "workspace");
  fs.mkdirSync(logs, { recursive: true });
  const file = path.join(logs, "sample.jsonl");
  const row = (uuid: string, text: string) => JSON.stringify({
    sessionId: "sample", type: "user", uuid, timestamp: "2026-11-29T10:00:00Z",
    cwd: path.join(root, "example"), message: { content: text },
  }) + "\n";
  const first = row("one", "a".repeat(200));
  const second = row("two", "original");
  fs.writeFileSync(file, first);
  store.setSetting("sourceConfigs", [source]);
  let collector = new Collector(store);
  const read = () => collector.indexedClaudeTranscript("claude-code:sample", source.id);
  await collector.run();
  fs.appendFileSync(file, second);
  assert.equal(read(), first);
  await collector.run();
  assert.equal(read(), first + second);
  store.close();
  store = new Store(dir);
  collector = new Collector(store);
  assert.equal(read(), first + second);

  // Keep the session, size and original 128-byte signature while changing later bytes.
  fs.writeFileSync(file, first + row("two", "replaced"));
  assert.equal(read(), null);
  fs.writeFileSync(file, first);
  assert.equal(read(), null);
  fs.writeFileSync(file, first + second);
  store.db.exec("UPDATE cursors SET context=json_set(json_remove(context,'$.transcriptDigest','$.projectPath'),'$.claudeParsingVersion',2)");
  assert.equal(read(), null);
  await collector.run();
  assert.equal(read(), first + second);
  assert.deepEqual([...store.projectFolders().values()], [path.join(root, "example")]);
  store.setSetting("sourceConfigs", []);
  assert.equal(read(), null);
});

test("indexed project folder joins Codex and Claude usage with spaced JSON and a long first record", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-shared-project-"));
  const store = new Store(path.join(root, "monitor"));
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const cwd = path.join(root, "shared"), at = "2026-11-29T10:00:00.000Z";
  const codex = { id: "a", environmentId: "env-a", label: "Codex", kind: "manual", path: path.join(root, "codex") };
  const claude = { id: "b", environmentId: "env-b", label: "Claude", kind: "claude-code", path: path.join(root, "claude") };
  const a = path.join(codex.path, "sessions"), b = path.join(claude.path, "projects", "workspace");
  fs.mkdirSync(a, { recursive: true }); fs.mkdirSync(b, { recursive: true });
  fs.writeFileSync(path.join(a, "a.jsonl"), [
    { type: "session_meta", ordinal: 0, timestamp: at, payload: { id: "a", cwd } },
    { type: "token_usage_record", ordinal: 1, timestamp: at, payload: { response_id: "r", usage: { input_tokens: 20, output_tokens: 2 } } },
  ].map(x => JSON.stringify(x)).join("\n") + "\n");
  const file = path.join(b, "b.jsonl");
  fs.writeFileSync(file, [
    { type: "user", sessionId: "b", uuid: "u", timestamp: at, message: { content: "x".repeat(70000) }, cwd },
    { type: "assistant", sessionId: "b", uuid: "r", timestamp: at, message: { model: "m", id: "m", content: [], usage: { input_tokens: 8, output_tokens: 3 } } },
  ].map(x => JSON.stringify(x).replace('"cwd":', '"cwd": ')).join("\n") + "\n");
  store.setSetting("sourceConfigs", [codex, claude]);
  await new Collector(store).run();
  fs.renameSync(file, file + ".archived");
  assert.deepEqual([...new Set(store.projectFolders().values())], [cwd]);
  const rows = store.usageReport().rows;
  assert.equal(new Set(rows.map(row => row.projectKey)).size, 1);
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.platform, row.total])), { codex: 22, "claude-code": 11 });
});
