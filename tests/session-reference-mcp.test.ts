import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Collector } from "../collector/collector.js";
import { Store } from "../core/store.js";
import { sessionReferenceConfig } from "../server/session-reference-config.js";

const entry = fileURLToPath(new URL("../server/session-reference-mcp.ts", import.meta.url));
const nodeArgs = ["--import", import.meta.resolve("tsx"), entry];

test("standalone clients launch the read-only server in Node mode when the runtime is Electron", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-mcp-runtime-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, "dist", "server");
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, "session-reference-mcp.js"), "");
  const database = path.join(root, "monitor.sqlite");
  const generate = () => sessionReferenceConfig(root, root, database);
  const original = generate();
  assert.doesNotMatch(original.codex, /ELECTRON_RUN_AS_NODE/);
  assert.equal(JSON.parse(original.claude).mcpServers.aiwm_sessions.env, undefined);
  Object.defineProperty(process.versions, "electron", { configurable: true, value: "45.1.0" });
  try {
    const desktop = generate();
    const config = JSON.parse(desktop.claude).mcpServers.aiwm_sessions;
    assert.equal(config.command, process.execPath);
    assert.deepEqual(config.env, { ELECTRON_RUN_AS_NODE: "1" });
    assert.match(desktop.codex, /^env = \{ ELECTRON_RUN_AS_NODE = "1" \}$/m);
    assert.deepEqual(config.args, JSON.parse(original.claude).mcpServers.aiwm_sessions.args);
  } finally { Reflect.deleteProperty(process.versions, "electron"); }
});

test("MCP exposes read-only quotes through tools and resources, checking current client roots on each read", { timeout: 15000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-mcp-"));
  const project = path.join(temp, "reference project"), other = path.join(temp, "other");
  fs.mkdirSync(project); fs.mkdirSync(other);
  const caseVariant = path.join(temp, "Reference Project");
  const distinctCaseSibling = !fs.existsSync(caseVariant);
  if (distinctCaseSibling) fs.mkdirSync(caseVariant);
  const store = new Store(path.join(temp, "monitor"));
  t.after(() => { store.close(); fs.rmSync(temp, { recursive: true, force: true }); });
  const collector = new Collector(store);
  const source = { id: "test-source", kind: "manual", environmentId: "test", label: "test", path: path.join(temp, "codex") };
  fs.mkdirSync(path.join(source.path, "sessions"), { recursive: true });
  const lines = [
    { type: "session_meta", payload: { id: "blue", cwd: project }, timestamp: "2026-11-20T10:00:00Z" },
    { type: "event_msg", payload: { type: "agent_message", message: "tulips are violet" }, timestamp: "2026-11-20T10:00:01Z" },
  ];
  fs.writeFileSync(path.join(source.path, "sessions", "blue.jsonl"), lines.map(l => JSON.stringify(l)).join("\n") + "\n");
  store.setSetting("sourceConfigs", [source]);
  await collector.run();

  const args = [...nodeArgs, "--project", project, "--database", store.file];
  const wrong = spawnSync(process.execPath, args, { cwd: other, windowsHide: true, encoding: "utf8" });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /项目根目录/);
  const child = spawn(process.execPath, args, { cwd: project, windowsHide: true, stdio: "pipe" });
  const exited = new Promise(resolve => child.once("exit", resolve));
  try {
    const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const receive = async () => JSON.parse((await replies.next()).value!);
    const send = (message: Record<string, unknown>) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    let id = 0, active = project;
    const request = async (method: string, params: Record<string, unknown> = {}) => {
      send({ id: ++id, method, params });
      let reply = await receive();
      if (reply.method === "roots/list") {
        send({ id: reply.id, result: { roots: [{ uri: pathToFileURL(active).href }] } });
        reply = await receive();
      }
      assert.equal(reply.id, id);
      return reply;
    };
    child.stdin.write("broken json\n");
    assert.equal((await receive()).error.code, -32700);
    const init = await request("initialize", { protocolVersion: "future", capabilities: { roots: {} }, clientInfo: { name: "test", version: "1" } });
    assert.equal(init.result.protocolVersion, "2025-11-25");
    assert.ok((await request("resources/list")).error);
    send({ method: "notifications/initialized" });
    const tools = (await request("tools/list")).result.tools;
    assert.deepEqual(tools.map((t: { name: string }) => t.name), ["list_project_sessions", "read_project_session"]);
    assert.ok(tools.every((t: { annotations: { readOnlyHint: boolean } }) => t.annotations.readOnlyHint));
    const list = (await request("tools/call", { name: "list_project_sessions", arguments: { provider: "codex", query: "tulips" } })).result;
    assert.equal(JSON.parse(list.content[0].text).sessions[0].id, "blue");
    const resource = (await request("resources/list")).result.resources[0];
    const resourceRead = (await request("resources/read", { uri: resource.uri })).result.contents[0];
    const toolRead = (await request("tools/call", { name: "read_project_session", arguments: { id: "blue" } })).result.content[0];
    assert.equal(resourceRead.text, toolRead.text);
    assert.equal(JSON.parse(toolRead.text).messages[0].text, "tulips are violet");
    assert.equal((await request("tools/call", { name: "read_project_session", arguments: { id: "blue", project: other } })).error.code, -32602);
    assert.equal((await request("resources/read", { uri: pathToFileURL(store.file).href })).error.code, -32602);
    active = caseVariant;
    const variantRead = await request("resources/read", { uri: resource.uri });
    if (distinctCaseSibling) assert.match(variantRead.error.message, /当前项目/);
    else assert.equal(variantRead.result.contents[0].text, toolRead.text);
    active = other;
    for (const [method, params] of [
      ["resources/list", {}], ["resources/read", { uri: resource.uri }],
      ["tools/call", { name: "read_project_session", arguments: { id: "blue" } }],
    ] as const) {
      const reply = await request(method, params);
      assert.match(reply.error.message, /当前项目/);
      assert.doesNotMatch(JSON.stringify(reply), /tulips|blue/);
    }
  } finally {
    child.stdin.end();
    await exited;
  }
});
