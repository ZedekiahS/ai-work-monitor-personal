import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { SkillError, SkillInventory } from "../server/skill-inventory.js";
import { queryCodex, verifyCodexSkills } from "../server/skill-verification.js";

function fixture(t: TestContext) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-verify-test-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home"), folder = path.join(root, "project");
  const install = (dir: string) => {
    fs.mkdirSync(dir, { recursive: true });
    const manifest = path.join(dir, "SKILL.md");
    fs.writeFileSync(manifest, "---\nname: same-id\n---\n");
    return manifest;
  };
  const global = install(path.join(home, ".agents/skills/shared"));
  const local = install(path.join(folder, ".agents/skills/local"));
  const absent = install(path.join(folder, ".agents/skills/missing"));
  const claude = install(path.join(folder, ".claude/skills/other"));
  const inventory = new SkillInventory(home, {}).scan(folder);
  return { folder, root, global, local, absent, claude, inventory };
}

test("client verification binds enabled, disabled and unlisted to exact manifest paths in the chosen project", async t => {
  const { folder, global, local, absent, claude, inventory } = fixture(t);
  const { statuses } = await verifyCodexSkills(inventory, async cwd => {
    assert.equal(cwd, folder);
    return { data: [{ cwd, skills: [{ path: global, enabled: true }, { path: local, enabled: false }], errors: [] }] };
  });
  const id = (file: string) => inventory.skills.find(skill => skill.path === path.dirname(file))!.id;
  assert.deepEqual(statuses, { [id(global)]: "enabled", [id(local)]: "disabled", [id(absent)]: "unlisted" });
  assert.equal(statuses[id(claude)], undefined);
});

test("incomplete, different-project and incompatible client responses cannot mark missing skills unlisted", async t => {
  const { folder, global, root, inventory } = fixture(t);
  const entry = { cwd: folder, skills: [], errors: [] };
  const invalid = [
    {}, { data: [] }, { data: [entry, entry] },
    ...[
      { cwd: root }, { errors: [{}] }, { errors: undefined }, { skills: null },
      { skills: [{ path: global }] }, { skills: [{ path: global, enabled: "true" }] },
      { skills: [{ path: "SKILL.md", enabled: true }] }, { skills: [{ path: folder, enabled: true }] },
      { skills: [{ path: global, enabled: true }, { path: global, enabled: false }] },
    ].map(patch => ({ data: [{ ...entry, ...patch }] })),
  ];
  for (const response of invalid) await assert.rejects(verifyCodexSkills(inventory, async () => response), /不完整/);
  await assert.rejects(verifyCodexSkills({ ...inventory, folder: null }, async () => assert.fail()), /先选择/);
});

test("Skill check identifies missing programs, failed initialization and unsupported methods without exposing client output", async t => {
  const { root, folder } = fixture(t);
  const fixtureCli = path.join(root, "cli.cjs");
  fs.writeFileSync(fixtureCli, `
    const mode = process.argv[2];
    require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
      const {id, method} = JSON.parse(line);
      if (method === "initialized") return;
      const result = method === "initialize" && mode !== "init-error"
        ? { result: {} }
        : { error: { code: mode === "unsupported" ? -32601 : -32603, message: "private-client-details" } };
      process.stdout.write(JSON.stringify({ id, ...result }) + "\\n");
    });
  `);
  for (const [command, message] of [
    [[path.join(root, "missing-codex.exe")], /找不到.*Codex 程序/],
    [[process.execPath, fixtureCli, "init-error"], /本机服务初始化失败/],
    [[process.execPath, fixtureCli, "unsupported"], /不支持 skills\/list/],
    [[process.execPath, fixtureCli, "other-error"], /读取项目 Skill 清单失败/],
  ] as const) {
    await assert.rejects(queryCodex(folder, [...command]), (e: unknown) => {
      assert.ok(e instanceof SkillError && e.status === 503);
      assert.match(e.message, message);
      assert.doesNotMatch(e.message, /private-client-details/);
      return true;
    });
  }
});
