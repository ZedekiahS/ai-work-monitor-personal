import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { scanMigrationMcp, selectMcp, validateMcp, compareMcp } from "../server/migration-mcp.js";

function setup(t: TestContext) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-migrate-"));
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
  const win = process.platform === "win32";
  const python = spawnSync(win ? "py.exe" : "python3", [...(win ? ["-3"] : []), "-I", "-S", "-c", "import tomllib"], { windowsHide: true });
  if (python.status === 0) {
    const items = [...scan.entries.values()].map(x => x.item);
    assert.deepEqual(items.map(x => [x.name, x.scope, x.transport]).sort(), [["dev.tools", "user", "stdio"], ["remote", "project", "http"]]);
    assert.doesNotMatch(JSON.stringify(items), /sensitive-value|private.invalid/);
  } else {
    assert.ok(scan.incomplete.has("Codex/user") && scan.incomplete.has("Codex/project"));
    assert.match(scan.warnings.join(" "), /Python/);
  }
});

test("MCP inventory rejects a linked user config directory beneath the system temporary path", async t => {
  const { home, project, write } = setup(t);
  write("elsewhere/mcp.json", JSON.stringify({ mcpServers: { redirected: { command: "node" } } }));
  fs.symlinkSync(path.join(home, "elsewhere"), path.join(home, ".kimi-code"), "junction");
  const scan = await scanMigrationMcp(project, home, {});
  assert.ok(scan.incomplete.has("Kimi Code/user"));
  assert.equal(scan.entries.size, 0);
});
