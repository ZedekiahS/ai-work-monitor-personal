import { strict as assert } from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { editCodexEnabled, McpManager } from "../server/mcp-manager.js";

function setup(t: TestContext) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mcp-manage-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const project = path.join(home, "project");
  fs.mkdirSync(project);
  const write = (file: string, value: string | Buffer) => {
    const full = path.join(home, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, value);
    return full;
  };
  const read = (file: string) => fs.readFileSync(path.join(home, file), "utf8");
  const desktop = path.join(home, "desktop", "claude_desktop_config.json");
  const manager = new McpManager(path.join(home, "data"), { home, env: {}, platform: "linux", desktopConfig: desktop });
  return { home, project, write, read, manager, desktop };
}

const codexToml = `# my settings
model = "gpt-5"

[mcp_servers.docs]
# docs server
command = "npx"
args = ["-y", "docs-mcp", "--api-key", "sk-live-123456"]

[mcp_servers.docs.env]
DOCS_TOKEN = "abc"

[mcp_servers."web search"]
url = "https://example.com/mcp?api_key=secret-value&lang=zh"
enabled = false # off for now
`;

test("Codex: lists servers with secrets masked and toggles enabled with a minimal text edit", async t => {
  const { write, read, manager } = setup(t);
  write(".codex/config.toml", codexToml.replace(/\n/g, "\r\n"));
  const inv = await manager.scan();
  const docs = inv.servers.find(s => s.name === "docs")!;
  const web = inv.servers.find(s => s.name === "web search")!;
  assert.equal(docs.enabled, true);
  assert.equal(web.enabled, false);
  const shown = JSON.stringify(inv);
  for (const secret of ["sk-live-123456", "abc\"", "secret-value"]) assert.ok(!shown.includes(secret), secret);
  assert.deepEqual(docs.env.map(e => [e.key, e.secret]), [["DOCS_TOKEN", true]]);
  assert.ok(web.url?.includes("lang=zh"));
  assert.ok(docs.secrets >= 2);

  const revealed = await manager.reveal(undefined, docs.id);
  assert.deepEqual((revealed.config.env as Record<string, string>).DOCS_TOKEN, "abc");

  const off = await manager.toggle(undefined, docs.id, docs.revision, false);
  assert.equal(off.enabled, false);
  const text = read(".codex/config.toml");
  assert.ok(text.includes("[mcp_servers.docs]\r\nenabled = false\r\n# docs server"));
  assert.ok(text.includes("# my settings"));
  assert.ok(!/(?<!\r)\n/.test(text), "line endings kept");

  const on = await manager.toggle(undefined, web.id, web.revision, true);
  assert.equal(on.enabled, true);
  assert.ok(read(".codex/config.toml").includes("enabled = true # off for now"));
  const files = (await manager.scan()).files.find(f => f.client === "codex")!;
  assert.equal(files.backups.length, 2);
});

test("Codex: refuses stale revisions and servers declared without their own table", async t => {
  const { write, manager } = setup(t);
  write(".codex/config.toml", `mcp_servers = { inline = { command = "node" } }\n`);
  const inline = (await manager.scan()).servers[0];
  await assert.rejects(manager.toggle(undefined, inline.id, inline.revision, false), /手动/);
  write(".codex/config.toml", codexToml);
  const docs = (await manager.scan()).servers.find(s => s.name === "docs")!;
  write(".codex/config.toml", codexToml.replace("docs-mcp", "docs-mcp@2"));
  await assert.rejects(manager.toggle(undefined, docs.id, docs.revision, false), /修改/);
});

test("editCodexEnabled leaves other tables alone", () => {
  const next = editCodexEnabled(codexToml, "web search", true)!;
  assert.equal(next.replace("enabled = true", "enabled = false"), codexToml);
  assert.equal(editCodexEnabled(codexToml, "missing", true), null);
});

test("Claude Code: toggles per project through disabledMcpServers and keeps the rest of ~/.claude.json", async t => {
  const { write, read, manager, project } = setup(t);
  const state = { numStartups: 4, mcpServers: { github: { type: "http", url: "https://api.example.com/mcp", headers: { Authorization: "Bearer ghp_secret" } } },
    projects: { [project]: { allowedTools: [], mcpServers: { local: { command: "node", args: ["x.js"] } }, disabledMcpServers: [] } } };
  write(".claude.json", JSON.stringify(state, null, 2));
  write("project/.mcp.json", JSON.stringify({ mcpServers: { shared: { command: "uvx", env: { KEY: "v" } } } }));

  const global = await manager.scan();
  const gh = global.servers.find(s => s.name === "github")!;
  assert.equal(gh.enabled, null);
  assert.equal(gh.canToggle, false);
  assert.ok(!JSON.stringify(global).includes("ghp_secret"));

  const inv = await manager.scan(project);
  assert.deepEqual(inv.servers.filter(s => s.client === "claude-code").map(s => [s.scope, s.name, s.enabled]),
    [["user", "github", true], ["local", "local", true], ["project", "shared", true]]);
  const shared = inv.servers.find(s => s.name === "shared")!;
  await manager.toggle(project, shared.id, shared.revision, false);
  const saved = JSON.parse(read(".claude.json"));
  assert.deepEqual(saved.projects[project].disabledMcpServers, ["shared"]);
  assert.equal(saved.numStartups, 4);
  assert.ok(read(".claude.json").startsWith("{\n  \""));

  // Unrelated writes by Claude Code do not count as a conflict.
  saved.numStartups = 5;
  fs.writeFileSync(path.join(path.dirname(project), ".claude.json"), JSON.stringify(saved, null, 2));
  const off = (await manager.scan(project)).servers.find(s => s.name === "shared")!;
  assert.equal(off.enabled, false);
  await manager.toggle(project, off.id, off.revision, true);
  assert.deepEqual(JSON.parse(read(".claude.json")).projects[project].disabledMcpServers, []);
});

test("Claude Code: a project Claude Code has not opened cannot be toggled", async t => {
  const { write, manager, project } = setup(t);
  write(".claude.json", JSON.stringify({ mcpServers: { a: { command: "node" } } }));
  const a = (await manager.scan(project)).servers[0];
  assert.equal(a.canToggle, false);
  await assert.rejects(manager.toggle(project, a.id, a.revision, false), /启动一次/);
});

test("Claude desktop: disabling moves the entry to the platform's list and enabling restores it", async t => {
  const { manager, desktop } = setup(t);
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  const original = { globalShortcut: "Ctrl+Space", mcpServers: { fs: { command: "npx", args: ["-y", "fs-mcp", "C:\\Users"] }, other: { command: "x" } } };
  fs.writeFileSync(desktop, "\ufeff" + JSON.stringify(original, null, 2) + "\n");
  const fsServer = (await manager.scan()).servers.find(s => s.name === "fs")!;
  const off = await manager.toggle(undefined, fsServer.id, fsServer.revision, false);
  assert.equal(off.enabled, false);
  const raw = fs.readFileSync(desktop);
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.deepEqual(Object.keys(JSON.parse(raw.toString("utf8").slice(1)).mcpServers), ["other"]);
  const on = await manager.toggle(undefined, off.id, off.revision, true);
  assert.equal(on.enabled, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(desktop, "utf8").slice(1)).mcpServers.fs, original.mcpServers.fs);

  const file = (await manager.scan()).files.find(f => f.client === "claude-desktop")!;
  assert.equal(file.backups.length, 2);
  const restored = await manager.restore(undefined, file.path, file.revision, file.backups.at(-1)!.id);
  assert.deepEqual(restored.servers.filter(s => s.client === "claude-desktop").map(s => s.name), ["fs", "other"]);
  assert.equal(fs.readFileSync(desktop, "utf8").slice(1), JSON.stringify(original, null, 2) + "\n");
});

test("Claude desktop: restoring the backup taken while a server was disabled keeps it re-enableable", async t => {
  const { manager, desktop } = setup(t);
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  const fsConfig = { command: "npx", args: ["-y", "fs-mcp"] };
  fs.writeFileSync(desktop, JSON.stringify({ mcpServers: { fs: fsConfig, other: { command: "x" } } }, null, 2) + "\n");
  const fsServer = (await manager.scan()).servers.find(s => s.name === "fs")!;
  const off = await manager.toggle(undefined, fsServer.id, fsServer.revision, false);
  await manager.toggle(undefined, off.id, off.revision, true);
  // The newest backup is the file as it was while fs was disabled.
  const file = (await manager.scan()).files.find(f => f.client === "claude-desktop")!;
  const restored = await manager.restore(undefined, file.path, file.revision, file.backups[0].id);
  const fsAfter = restored.servers.find(s => s.client === "claude-desktop" && s.name === "fs")!;
  assert.ok(fsAfter, "still listed");
  assert.equal(fsAfter.enabled, false);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(desktop, "utf8")).mcpServers), ["other"]);
  const on = await manager.toggle(undefined, fsAfter.id, fsAfter.revision, true);
  assert.equal(on.enabled, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(desktop, "utf8")).mcpServers.fs, fsConfig);
  // Restoring a file that has the server again takes it out of the stash.
  const disabled = (await manager.scan()).servers.find(s => s.client === "claude-desktop" && s.name === "fs")!;
  await manager.toggle(undefined, disabled.id, disabled.revision, false);
  const latest = (await manager.scan()).files.find(f => f.client === "claude-desktop")!;
  const back = await manager.restore(undefined, latest.path, latest.revision, latest.backups[0].id);
  const names = back.servers.filter(s => s.client === "claude-desktop").map(s => [s.name, s.enabled]);
  assert.deepEqual(names, [["fs", true], ["other", true]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(desktop), "..", "data", "mcp-disabled.json"), "utf8")), {});
});

test("Claude desktop: a backup can be restored over a config that is not valid JSON", async t => {
  const { manager, desktop } = setup(t);
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  fs.writeFileSync(desktop, JSON.stringify({ mcpServers: { fs: { command: "npx" } } }, null, 2) + "\n");
  const fsServer = (await manager.scan()).servers.find(s => s.name === "fs")!;
  await manager.toggle(undefined, fsServer.id, fsServer.revision, false);
  fs.writeFileSync(desktop, "{ broken");
  const file = (await manager.scan()).files.find(f => f.client === "claude-desktop")!;
  const restored = await manager.restore(undefined, file.path, file.revision, file.backups[0].id);
  assert.deepEqual(JSON.parse(fs.readFileSync(desktop, "utf8")).mcpServers, { fs: { command: "npx" } });
  assert.ok(restored.servers.some(s => s.client === "claude-desktop" && s.name === "fs" && s.enabled));
});

test("broken configs are reported per file without hiding the others", async t => {
  const { write, manager } = setup(t);
  write(".claude.json", "{ not json");
  write(".codex/config.toml", codexToml);
  const inv = await manager.scan();
  assert.match(inv.files.find(f => f.client === "claude-code")!.issue!, /JSON/);
  assert.equal(inv.servers.filter(s => s.client === "codex").length, 2);
});

test("Codex: project-level servers can be toggled", async t => {
  const { write, read, manager, project } = setup(t);
  write("project/.codex/config.toml", `[mcp_servers.local]\ncommand = "node"\n`);
  const local = (await manager.scan(project)).servers.find(s => s.scope === "project")!;
  const off = await manager.toggle(project, local.id, local.revision, false);
  assert.equal(off.enabled, false);
  assert.ok(read("project/.codex/config.toml").includes("enabled = false"));
});

test("Claude desktop: concurrent toggles keep every stashed declaration", async t => {
  const { manager, desktop } = setup(t);
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  fs.writeFileSync(desktop, JSON.stringify({ mcpServers: { a: { command: "a" }, b: { command: "b" } } }, null, 2));
  const [a, b] = (await manager.scan()).servers;
  const results = await Promise.allSettled([manager.toggle(undefined, a.id, a.revision, false), manager.toggle(undefined, b.id, b.revision, false)]);
  assert.ok(results.every(r => r.status === "fulfilled"));
  const after = (await manager.scan()).servers;
  assert.deepEqual(after.map(s => [s.name, s.enabled]), [["a", false], ["b", false]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(desktop, "utf8")).mcpServers, {});
});
