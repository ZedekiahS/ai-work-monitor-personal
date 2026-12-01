import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { instructionProfiles, resolveGlobalInstructionPath } from "../core/instruction-profiles.js";

test("the shared AGENTS.md can belong to several clients and Kimi's own file belongs only to Kimi", () => {
  const clientsFor = (file: string) => instructionProfiles.filter(p => p.projectFiles.includes(file)).map(p => p.id);
  const shared = clientsFor("AGENTS.md");
  for (const client of ["codex", "claude-code", "kimi-code", "deepseek-harness"]) assert.ok(shared.includes(client));
  assert.deepEqual(clientsFor(".kimi-code/AGENTS.md"), ["kimi-code"]);
  assert.ok(clientsFor("agents.md").includes("kimi-code"));
  assert.ok(clientsFor("AGENTS.override.md").includes("codex"));
  assert.ok(clientsFor("AGENTS.local.md").includes("deepseek-harness"));
});

test("configured user roots apply independently and Kimi's generic instructions stay in the real home", () => {
  const home = path.join(tmpdir(), "instruction-profile-home");
  const env = {
    CODEX_HOME: path.join(tmpdir(), "custom-codex"),
    CLAUDE_CONFIG_DIR: path.join(tmpdir(), "custom-claude"),
    KIMI_CODE_HOME: path.join(tmpdir(), "custom-kimi"),
    DSH_HOME: path.join(tmpdir(), "custom-deepseek"),
    DSH_AGENTS_HOME: path.join(tmpdir(), "deepseek-shared-agents"),
  };
  const resolve = (id: string, file: string, environment: NodeJS.ProcessEnv = env) =>
    resolveGlobalInstructionPath(file, home, environment, instructionProfiles.find(p => p.id === id)!);
  assert.equal(resolve("codex", ".codex/AGENTS.override.md"), path.join(env.CODEX_HOME, "AGENTS.override.md"));
  assert.equal(resolve("claude-code", ".claude/CLAUDE.md"), path.join(env.CLAUDE_CONFIG_DIR, "CLAUDE.md"));
  assert.equal(resolve("kimi-code", ".kimi-code/AGENTS.md"), path.join(env.KIMI_CODE_HOME, "AGENTS.md"));
  assert.equal(resolve("kimi-code", ".agents/AGENTS.md"), path.join(home, ".agents", "AGENTS.md"));
  assert.equal(resolve("deepseek-harness", ".dsh/AGENTS.md"), path.join(env.DSH_HOME, "AGENTS.md"));
  assert.equal(resolve("deepseek-harness", ".agents/AGENTS.md"), path.join(env.DSH_AGENTS_HOME, "AGENTS.md"));
  assert.equal(resolve("kimi-code", ".agents/AGENTS.md", {}), resolve("deepseek-harness", ".agents/AGENTS.md", {}));
  assert.equal(resolve("codex", ".codex/AGENTS.md", {}), path.join(home, ".codex", "AGENTS.md"));
  assert.throws(() => resolve("claude-code", ".claude/settings.json"));
});
