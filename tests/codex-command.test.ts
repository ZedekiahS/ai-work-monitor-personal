import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { resolveCliCommand } from "../collector/codex-command.js";

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-cli-path-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(...parts: string[]) {
    const full = path.join(root, ...parts);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "");
    return full;
  }
  return { root, write };
}

test("explicit CLI and PATH native/Node entries win without querying packages, including missing configured paths", async t => {
  const { root, write } = fixture(t);
  const dir = path.join(root, "工具");
  const exe = write("工具", "codex.exe");
  const shim = write("工具", "codex.cmd");
  const npm = write("工具", "node_modules", "@openai", "codex", "bin", "codex.js");
  const claude = write("工具", "node_modules", "@anthropic-ai", "claude-code", "cli.js");
  const options = { host: "win32" as const, env: { PATH: '"' + dir + '"' }, packages: () => assert.fail("unexpected Appx lookup") };
  assert.deepEqual(await resolveCliCommand("codex", options), [exe]);
  for (const filename of ["missing.exe", "missing.cmd"]) {
    const selected = path.join(dir, filename);
    assert.deepEqual(await resolveCliCommand("codex", { ...options, env: { PATH: dir, CODEX_CLI_PATH: selected } }), [selected]);
  }
  assert.deepEqual(await resolveCliCommand("codex", { ...options, env: { CODEX_CLI_PATH: shim } }),
    [process.execPath, npm]);
  fs.unlinkSync(exe);
  assert.deepEqual(await resolveCliCommand("codex", options), [process.execPath, npm]);
  assert.deepEqual(await resolveCliCommand("claude-code", options), [process.execPath, claude]);
  assert.deepEqual(await resolveCliCommand("claude-code", { ...options, env: {} }), ["claude.exe"]);
  assert.deepEqual(await resolveCliCommand("codex", { ...options, host: "linux" }), ["codex"]);
});

test("Windows uses the newest registered OpenAI desktop package that actually contains the CLI", async t => {
  const { root, write } = fixture(t);
  const packages = ["26.9.0.0", "26.100.0.0", "26.11.0.0"].map(version => ({
    Version: version, PackageFamilyName: "OpenAI.Codex_2p2nqsd0c76g0", InstallLocation: path.join(root, version),
  }));
  write("26.9.0.0", "app", "resources", "codex.exe");
  write("26.100.0.0", "app", "Codex.exe"); // GUI only.
  const expected = write("26.11.0.0", "app", "resources", "codex.exe");
  write("fake", "app", "resources", "codex.exe");
  packages.push({ Version: "99.0.0.0", InstallLocation: path.join(root, "fake"), PackageFamilyName: "OpenAI.Codex_other" });
  const resolve = () => resolveCliCommand("codex", { host: "win32", env: {}, packages: async () => packages });
  assert.deepEqual(await resolve(), [expected]);
  const updated = write("26.100.0.0", "app", "resources", "codex.exe");
  assert.deepEqual(await resolve(), [updated]);
});

test("the desktop GUI on PATH can never be launched as the Codex CLI", async t => {
  const { write } = fixture(t);
  const launcher = write("OpenAI.Codex_1.2.3.4_x64__2p2nqsd0c76g0", "app", "Codex.exe");
  const dir = path.dirname(launcher);
  const options = { host: "win32" as const, env: { PATH: dir }, packages: async () => [] };
  assert.deepEqual(await resolveCliCommand("codex", options), [path.join(dir, "resources", "codex.exe")]);
  assert.deepEqual(await resolveCliCommand("codex", { ...options, env: {} }), ["codex.exe"]);
});

test("macOS selects an explicit CLI, a PATH executable or the CLI inside the user's desktop app", async t => {
  const { root, write } = fixture(t);
  const options = { host: "darwin" as const, env: { HOME: root, PATH: path.join(root, "bin") } };
  const bundled = write("Applications", "Codex.app", "Contents", "Resources", "codex");
  fs.chmodSync(bundled, 0o755);
  write("Applications", "Codex.app", "Contents", "MacOS", "Codex");
  assert.deepEqual(await resolveCliCommand("codex", options), [bundled]);
  assert.deepEqual(await resolveCliCommand("claude-code", options), ["claude"]);
  const launcher = write("Moved apps", "Codex.app", "Contents", "MacOS", "codex");
  fs.chmodSync(launcher, 0o755);
  assert.deepEqual(await resolveCliCommand("codex", { ...options, env: { ...options.env, PATH: path.dirname(launcher) } }), [bundled]);
  const cli = write("bin", "codex");
  fs.chmodSync(cli, 0o755);
  assert.deepEqual(await resolveCliCommand("codex", options), [cli]);
  const explicit = path.join(root, "specific-cli");
  assert.deepEqual(await resolveCliCommand("codex", { ...options, env: { ...options.env, CODEX_CLI_PATH: explicit } }), [explicit]);
});
