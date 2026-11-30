import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkInstructions } from "../server/instructions-check.js";

function project(t: any, files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "aiwm-instr-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
const levels = async (dir: string) => (await checkInstructions(dir)).findings.map((f) => f.level + ":" + f.title);

test("missing, one-sided and imported instruction files", async (t) => {
  assert.deepEqual(await levels(project(t, {})), ["info:没有找到指令文件"]);
  assert.deepEqual(await levels(project(t, { "AGENTS.md": "# A\nrule" })), ["info:只有 AGENTS.md"]);
  assert.deepEqual(await levels(project(t, { "CLAUDE.md": "rule" })), ["warning:只有 CLAUDE.md"]);
  assert.deepEqual(await levels(project(t, { "AGENTS.md": "rule", ".claude/CLAUDE.md": "@../AGENTS.md" })), [
    "ok:.claude/CLAUDE.md 引用了 AGENTS.md",
  ]);
  const extra = await checkInstructions(project(t, { "AGENTS.md": "rule", "CLAUDE.md": "@AGENTS.md\nonly claude" }));
  assert.match(extra.findings[0].detail, /1 行只对 Claude Code 生效/);
});

test("same content is consistent, different content names the differing sections", async (t) => {
  assert.deepEqual(await levels(project(t, { "AGENTS.md": "# Rules\r\n- a\n", "CLAUDE.md": "# Rules\n-  a" })), ["ok:两份文件内容一致"]);
  const diff = await checkInstructions(
    project(t, { "AGENTS.md": "# Build\nnpm test\n# Style\nx", "CLAUDE.md": "# Build\nnpm test\n# Deploy\ny" }),
  );
  assert.equal(diff.findings[0].level, "warning");
  assert.match(diff.findings[0].detail, /只在 AGENTS\.md 中的章节：Style/);
  assert.match(diff.findings[0].detail, /只在 CLAUDE\.md 中的章节：Deploy/);
});

test("never writes and rejects relative or missing folders", async (t) => {
  const dir = project(t, { "AGENTS.md": "a", "CLAUDE.md": "b" });
  const before = statSync(join(dir, "AGENTS.md")).mtimeMs;
  await checkInstructions(dir);
  assert.equal(statSync(join(dir, "AGENTS.md")).mtimeMs, before);
  assert.equal(readFileSync(join(dir, "CLAUDE.md"), "utf8"), "b");
  await assert.rejects(checkInstructions("relative/path"), /完整路径/);
  await assert.rejects(checkInstructions(join(dir, "nope")), /找不到/);
});

test("review fixes: ancestor CLAUDE.md, nested and indirect imports, moved rules", async (t) => {
  const root = project(t, { "CLAUDE.md": "parent rules", "app/AGENTS.md": "rule" });
  assert.deepEqual(await levels(join(root, "app")), ["warning:只有 AGENTS.md，但上级目录有 Claude 指令文件"]);
  // .claude/CLAUDE.md imports relative to itself.
  assert.deepEqual(await levels(project(t, { "AGENTS.md": "rule", ".claude/CLAUDE.md": "@../AGENTS.md" })), [
    "ok:.claude/CLAUDE.md 引用了 AGENTS.md",
  ]);
  // "@AGENTS.md" inside .claude/ would point at .claude/AGENTS.md, which does not exist.
  assert.equal((await checkInstructions(project(t, { "AGENTS.md": "rule", ".claude/CLAUDE.md": "@AGENTS.md" }))).findings[0].level, "warning");
  // Through another file, and not when only mentioned in a code span.
  assert.deepEqual(await levels(project(t, { "AGENTS.md": "rule", "CLAUDE.md": "@docs/shared.md", "docs/shared.md": "@../AGENTS.md" })), [
    "ok:CLAUDE.md 引用了 AGENTS.md",
  ]);
  assert.equal((await checkInstructions(project(t, { "AGENTS.md": "rule", "CLAUDE.md": "see `@AGENTS.md`" }))).findings[0].level, "warning");
  assert.deepEqual(
    await levels(project(t, { "AGENTS.md": "# Build\n- run tests\n# Deploy\n- tag", "CLAUDE.md": "# Build\n- tag\n# Deploy\n- run tests" })),
    ["warning:规则相同，但放在不同章节下"],
  );
});

test("compares ancestor instructions, the entire heading hierarchy and the order of rules", async (t) => {
  const root = project(t, { ".claude/CLAUDE.md": "parent", "sub/AGENTS.md": "child" });
  const inherited = await checkInstructions(join(root, "sub"));
  assert.equal(inherited.findings[0].level, "warning");
  assert.ok(inherited.findings[0].detail.includes(join(root, ".claude", "CLAUDE.md")));

  const dev = "# Development\n## Commands\n", release = "# Release\n## Commands\n";
  for (const [agents, claude] of [
    [dev + "test\n" + release + "publish", dev + "publish\n" + release + "test"],
    ["# Release\nreview\npublish", "# Release\npublish\nreview"],
    ["# Release\nreview\nreview", "# Release\nreview"],
  ]) {
    assert.equal((await checkInstructions(project(t, { "AGENTS.md": agents, "CLAUDE.md": claude }))).findings[0].level, "warning");
  }
});

test("direct and indirect shared imports retain extra and unresolved Claude instructions", async (t) => {
  for (const order of ["@AGENTS.md\n@release.md", "@release.md\n@AGENTS.md"]) {
    const dir = project(t, { "AGENTS.md": "shared", "CLAUDE.md": order, "release.md": "publish carefully" });
    const finding = (await checkInstructions(dir)).findings[0];
    assert.equal(finding.level, "warning");
    assert.match(finding.detail, /release\.md/);
  }
  const dir = project(t, {
    "AGENTS.md": "shared", "CLAUDE.md": "@docs/shared.md",
    "docs/shared.md": "@../AGENTS.md\n@missing.md\nextra review",
  });
  const finding = (await checkInstructions(dir)).findings[0];
  assert.equal(finding.level, "warning");
  assert.match(finding.detail, /1 行/);
  assert.match(finding.detail, /missing\.md/);
});
