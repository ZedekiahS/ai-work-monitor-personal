import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { scanMigrationMcp, selectMcp, validateMcp, compareMcp, inspectEnvironmentMcp } from "../server/migration-mcp.js";

function setup(t: TestContext) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "mcp-migrate-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const project = path.join(home, "project");
  fs.mkdirSync(project);
  function write(file: string, value: string) {
    const full = path.join(home, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, value);
  }
  return { home, project, write };
}

test("MCP export strips commands, URLs, headers, secrets and absolute paths; destination checks use its own declarations", async t => {
  const { home, project, write } = setup(t);
  const source = { mcpServers: {
    remote: { type: "streamable-http", url: "https://private.invalid/secret", headers: { Authorization: "not-for-export" } },
    local: { command: path.join(home, "missing-private-tool"), args: ["--secret", "not-for-export"] },
  } };
  write("project/.mcp.json", JSON.stringify(source));
  write(".claude.json", JSON.stringify({ projects: { [project]: { mcpServers: { custom: { command: "node" } } } } }));
  write(".kimi-code/mcp.json", JSON.stringify({ mcpServers: { remote: { transport: "sse", url: "private" } } }));
  const scan = await scanMigrationMcp(project, home, {});
  const items = validateMcp(selectMcp(scan, [...scan.entries.keys()]));
  assert.equal(items.length, 4);
  for (const secret of ["missing-private-tool", "not-for-export", "private.invalid", home, "Authorization"]) {
    assert.ok(!JSON.stringify(items).includes(secret));
  }
  const checks = compareMcp(items, scan);
  assert.ok(checks.every(m => m.targetState === "matched"));
  assert.equal(checks.find(m => m.name === "local")?.missingPaths, 1);
  assert.deepEqual(checks.find(m => m.name === "local")?.missingPathNames, [path.join(home, "missing-private-tool")]);
  assert.equal(checks.find(m => m.name === "custom")?.scope, "project");
  write("project/.mcp.json", JSON.stringify({ mcpServers: { remote: { command: "node" } } }));
  const other = compareMcp(items, await scanMigrationMcp(project, home, {}));
  assert.equal(other.find(m => m.name === "local")?.targetState, "missing");
  assert.equal(other.find(m => m.client === "Claude Code" && m.name === "remote")?.targetState, "different");
  write("project/.mcp.json", "{");
  const unreadable = await scanMigrationMcp(project, home, {});
  assert.ok(unreadable.warnings.length);
  assert.equal(compareMcp(items, unreadable).find(m => m.name === "local")?.targetState, "unknown");
  assert.equal(compareMcp(items, await scanMigrationMcp(null, home, {})).find(m => m.name === "local")?.targetState, "unknown");
  assert.throws(() => validateMcp([items[0], items[0]]));
  assert.throws(() => selectMcp(scan, ["absent"]));
});

test("Codex quoted TOML server names and inline tables use a real parser; missing Python is reported", async t => {
  const { home, project, write } = setup(t);
  write(".codex/config.toml", '[mcp_servers."dev.tools"]\ncommand = "node"\nargs = ["sensitive-value"]\n');
  write("project/.codex/config.toml", 'mcp_servers = { remote = { url = "https://private.invalid" } }');
  const scan = await scanMigrationMcp(project, home, {});
  const inspected = await inspectEnvironmentMcp(project, home, {});
  const win = process.platform === "win32";
  const python = spawnSync(win ? "py.exe" : "python3", [...(win ? ["-3"] : []), "-I", "-S", "-c", "import tomllib"], { windowsHide: true });
  if (python.status === 0) {
    const items = [...scan.entries.values()].map(x => x.item);
    assert.deepEqual(items.map(x => [x.name, x.scope, x.transport]).sort(), [["dev.tools", "user", "stdio"], ["remote", "project", "http"]]);
    assert.doesNotMatch(JSON.stringify(items), /sensitive-value|private.invalid/);
    assert.deepEqual(inspected.services.map(s => s.configFile).sort(),
      [path.join(home, ".codex/config.toml"), path.join(project, ".codex/config.toml")].sort());
    assert.doesNotMatch(JSON.stringify(inspected), /sensitive-value|private.invalid/);
  } else {
    assert.ok(scan.incomplete.has("Codex/user") && scan.incomplete.has("Codex/project"));
    assert.match(scan.warnings.join(" "), /Python/);
    assert.ok(inspected.warnings.some(w => w.includes(path.join(project, ".codex/config.toml"))));
  }
});

test("environment lists same-name MCP declarations by file and checks only local paths", async t => {
  const { home, project, write } = setup(t);
  const missing = Array.from({ length: 12 }, (_, i) => path.join(home, "missing-" + i));
  const network = "//private-share-fixture.invalid/data/tool";
  const shared = { command: "private-command", cwd: project,
    args: [...missing, missing[0], network, network, "--token", "/private-argument", "/route?token=private-query"],
    env: { TEST_TOKEN: "private-env" } };
  write("project/.mcp.json", JSON.stringify({ mcpServers: { reports: shared } }));
  const remote = { type: "http", url: "https://private.invalid", headers: { Authorization: "private-header" } };
  write(".claude.json", JSON.stringify({ mcpServers: { reports: remote }, projects: { [project]: { mcpServers: { reports: remote } } } }));
  write("custom-kimi/mcp.json", JSON.stringify({ mcpServers: { reports: { transport: "sse", url: "https://secret.invalid" } } }));
  const env = { KIMI_CODE_HOME: path.join(home, "custom-kimi") };
  const exists = fs.existsSync, inspectedPaths: string[] = [];
  t.mock.method(fs, "existsSync", (p: fs.PathLike) => {
    inspectedPaths.push(String(p));
    return p === network ? false : exists(p);
  });
  const { services, warnings } = await inspectEnvironmentMcp(project, home, env);
  assert.deepEqual(warnings, []);
  assert.equal(services.length, 4);
  assert.ok(services.every(s => s.name === "reports"));
  const fromProject = services.find(s => s.configFile === path.join(project, ".mcp.json"));
  assert.deepEqual(fromProject, { name: "reports", configFile: path.join(project, ".mcp.json"),
    client: "Claude Code", scope: "project", transport: "stdio", missingPaths: 12,
    missingPathNames: missing.slice(0, 10), uncheckedPaths: 1 });
  assert.deepEqual(services.filter(s => s.configFile === path.join(home, ".claude.json")).map(s => [s.scope, s.transport]).sort(),
    [["project", "http"], ["user", "http"]]);
  assert.equal(services.find(s => s.client === "Kimi Code")?.configFile, path.join(home, "custom-kimi", "mcp.json"));
  assert.ok(!inspectedPaths.includes(network));
  assert.doesNotMatch(JSON.stringify(services), /private-|private\.invalid|secret\.invalid|TEST_TOKEN|--token/);
  // Migration still exports one effective declaration per client, scope and name.
  const scan = await scanMigrationMcp(project, home, env);
  const portable = selectMcp(scan, [...scan.entries.keys()]);
  assert.equal(portable.length, 3);
  assert.equal(portable.find(s => s.client === "Claude Code" && s.scope === "project")?.transport, "http");
  assert.doesNotMatch(JSON.stringify(portable), /configFile|missingPath|uncheckedPath|missing-|\.mcp\.json/);
  const userOnly = await inspectEnvironmentMcp(null, home, env);
  assert.equal(userOnly.services.length, 2);
  assert.ok(userOnly.services.every(s => s.scope === "user"));
  await assert.rejects(() => inspectEnvironmentMcp(network, home, env), /本机项目/);
});

test("environment reports the unreadable MCP source without disclosing its contents or suppressing other clients", async t => {
  const { home, project, write } = setup(t);
  write("project/.mcp.json", '{"private-content":');
  write("project/.kimi-code/mcp.json", JSON.stringify({ mcpServers: { working: { command: "node" } } }));
  const result = await inspectEnvironmentMcp(project, home, {});
  assert.equal(result.services[0]?.name, "working");
  assert.equal(result.warnings.length, 1);
  assert.ok(result.warnings[0].includes(path.join(project, ".mcp.json")));
  assert.doesNotMatch(JSON.stringify(result), /private-content/);
});
