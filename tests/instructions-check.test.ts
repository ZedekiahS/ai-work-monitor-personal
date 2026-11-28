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
  assert.deepEqual(await levels(project(t, { "AGENTS.md": "# A\nrule" })), ["warning:只有 AGENTS.md"]);
  assert.deepEqual(await levels(project(t, { "CLAUDE.md": "rule" })), ["warning:只有 CLAUDE.md"]);
  assert.deepEqual(await levels(project(t, { "AGENTS.md": "rule", ".claude/CLAUDE.md": "@AGENTS.md" })), [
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
