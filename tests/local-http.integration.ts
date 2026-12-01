import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import http from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { Store } from "../core/store.js";
import { SyncClient } from "../collector/sync.js";
import type { RuntimeInfo } from "../core/runtime-info.js";

test("桌面端口冲突时服务只在实际绑定的本机端口接受请求", { timeout: 30000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-port-"));
  const holder = net.createServer(socket => socket.end());
  holder.listen(0, "127.0.0.1");
  await once(holder, "listening");
  const preferred = (holder.address() as net.AddressInfo).port;
  const key = "test-port-fallback";
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: {
      ...process.env, AIWM_PORT: String(preferred), AIWM_LAUNCH_TOKEN: key,
      AIWM_DATA_DIR: path.join(dir, "data"), CODEX_HOME: path.join(dir, "codex"),
      CLAUDE_CONFIG_DIR: path.join(dir, "claude"), AIWM_QUOTA_DISABLED: "1",
    },
    stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
  });
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exited;
    await new Promise<void>(resolve => holder.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const listening = await Promise.race([
    new Promise<{ port: number; runtimeInfo: RuntimeInfo }>(resolve => child.on("message", (msg: any) => {
      if (msg?.type === "credential-key-request")
        child.send({ type: "credential-key", key: Buffer.alloc(32, 1).toString("base64") });
      if (msg?.type === "listening") resolve(msg);
    })),
    exited.then(() => { throw Error("服务在绑定端口前退出"); }),
  ]);
  const { port, runtimeInfo } = listening;
  assert.ok(Number.isInteger(port) && port > 0 && port !== preferred);
  const base = "http://127.0.0.1:" + port;
  const auth = { Authorization: "Bearer " + key };
  assert.equal((await fetch(base + "/api/runtime/self")).status, 401);
  const current = await fetch(base + "/api/runtime/self", { headers: auth });
  assert.equal(current.status, 200);
  assert.deepEqual(await current.json(), runtimeInfo);
  assert.equal(runtimeInfo.port, port);
  assert.equal(runtimeInfo.kind, "source");
  assert.equal(runtimeInfo.root, process.cwd());
  assert.equal(runtimeInfo.buildCommit, null);
  assert.equal(runtimeInfo.buildDirty, null);
  assert.equal((await fetch(base + "/api/overview")).status, 401);
  assert.equal((await fetch(base + "/api/overview", { headers: { ...auth, Origin: base } })).status, 200);
  assert.equal((await fetch(base + "/api/overview", {
    headers: { ...auth, Origin: "http://127.0.0.1:" + preferred },
  })).status, 403);
  assert.equal(holder.listening, true);
});

test(
  "真实本机HTTP：鉴权/Origin、私密正文不导出、备注、备份恢复和删除标记",
  { timeout: 60000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-http-"));
    const source = path.join(dir, "source");
    fs.mkdirSync(path.join(source, "sessions"), { recursive: true });
    const at = new Date().toISOString();
    const fixture = [
      {
        type: "session_meta",
        ordinal: 0,
        timestamp: at,
        payload: { id: "http-fixture", cwd: "C:\\private-project" },
      },
      {
        type: "event_msg",
        ordinal: 1,
        timestamp: at,
        payload: {
          type: "user_message",
          message: "Sensitive private prompt <script>alert(1)</script>",
        },
      },
      {
        type: "event_msg",
        ordinal: 2,
        timestamp: at,
        payload: { type: "task_started", turn_id: "t1" },
      },
      ...[
        { input_tokens: 2000, cached_input_tokens: 1500 },
        { input_tokens: 100, cached_input_tokens: 0 },
        { input_tokens: 50 },
      ].map((usage, index) => ({
        type: "token_usage_record", timestamp: at, ordinal: 3 + index,
        payload: { response_id: "response-" + index, usage: { ...usage, output_tokens: 1 } },
      })),
    ];
    fs.writeFileSync(
      path.join(source, "sessions", "fixture.jsonl"),
      fixture.map((x) => JSON.stringify(x)).join("\n") + "\n",
    );
    const socket = net.createServer();
    await new Promise<void>((r) => socket.listen(0, "127.0.0.1", r));
    const port = (socket.address() as net.AddressInfo).port;
    await new Promise<void>((r) => socket.close(() => r()));
    const key = "fixture-http-product-key";
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "server/index.ts"],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          USERPROFILE: dir,
          HOME: dir,
          KIMI_CODE_HOME: path.join(dir, "kimi-home"),
          DSH_HOME: path.join(dir, "deepseek-home"),
          DSH_AGENTS_HOME: path.join(dir, "deepseek-shared"),
          AIWM_DATA_DIR: path.join(dir, "monitor"),
          CODEX_HOME: source,
          CODEX_CLI_PATH: path.join(dir, "missing-test-cli.exe"),
          CLAUDE_CONFIG_DIR: path.join(dir, "claude-home"),
          CLAUDE_CLI_PATH: path.join(dir, "missing-claude-cli.exe"),
          AIWM_QUOTA_DISABLED: "1",
          AIWM_PORT: String(port),
          AIWM_LAUNCH_TOKEN: key,
        },
        stdio: "ignore",
        windowsHide: true,
      },
    );
    const base = "http://127.0.0.1:" + port;
    const headers = {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    };
    const request = async (p: string, method = "GET", body?: any) => {
      const r = await fetch(base + p, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: r.status, data: await r.json() };
    };
    try {
      let ready = false;
      for (let i = 0; i < 100; i++) {
        try {
          const x = await request("/api/sessions");
          if (x.data.total === 1) {
            ready = true;
            break;
          }
        } catch {}
        await delay(100);
      }
      assert.equal(ready, true);
      await t.test("环境备份下载件跨项目恢复，校验内容、覆盖冲突、MCP 清单和二进制附件", async () => {
        const from = fs.mkdtempSync(path.join(dir, "migration-source-"));
        const to = fs.mkdtempSync(path.join(dir, "migration-target-"));
        const root = ".claude/skills/report";
        for (const folder of [from, to]) fs.mkdirSync(path.join(folder, root), { recursive: true });
        const asset = Buffer.alloc(820 * 1024, 0xd3);
        fs.writeFileSync(path.join(from, "AGENTS.md"), "new rules\r\n");
        fs.writeFileSync(path.join(from, root, "SKILL.md"), "# Report\n");
        fs.writeFileSync(path.join(from, root, "asset.bin"), asset);
        fs.writeFileSync(path.join(from, ".mcp.json"), JSON.stringify({ mcpServers: { docs: {
          type: "http", url: "https://PRIVATE_TEST.invalid/mcp", headers: { Authorization: "PRIVATE_TEST_TOKEN" },
        } } }));
        fs.writeFileSync(path.join(to, "AGENTS.md"), "previous rules");
        fs.writeFileSync(path.join(to, root, "keep.md"), "target-only");
        const post = (op: string, body: unknown) => request("/api/migration/" + op, "POST", body);
        const scan = await post("scan", { folder: from });
        assert.equal(scan.status, 200);
        const ids = scan.data.items.filter((i: { scope: string }) => i.scope === "project").map((i: { id: string }) => i.id);
        assert.equal(ids.length, 2);
        const mcpIds = scan.data.mcp.map((m: { id: string }) => m.id);
        assert.equal(mcpIds.length, 1);
        const exported = await post("export", { folder: from, ids, mcpIds });
        assert.equal(exported.status, 200);
        const bundle = exported.data.bundle;
        assert.match(bundle.sha256, /^[a-f0-9]{64}$/);
        assert.doesNotMatch(JSON.stringify(bundle), /PRIVATE_TEST|migration-source-/);
        assert.ok(JSON.stringify(bundle).length > 1024 * 1024);
        const corrupted = structuredClone(bundle);
        corrupted.items[0].files[0].data = "YQ==";
        assert.equal((await post("preview", { folder: to, bundle: corrupted })).status, 400);
        async function preview() {
          const { data, status } = await post("preview", { folder: to, bundle });
          assert.equal(status, 200, data.error);
          return data;
        }
        const initial = await preview();
        assert.equal(initial.mcp[0].targetState, "missing");
        assert.equal(initial.mcp[0].requiresAuth, true);
        assert.equal(initial.items.find((i: { name: string }) => i.name === "AGENTS.md").status, "changed");
        const apply = (token: string, overwrite: boolean) => post("apply", { token, ids, overwrite });
        assert.equal((await apply(initial.token, false)).status, 400);
        fs.writeFileSync(path.join(to, "AGENTS.md"), "edited since preview");
        assert.equal((await apply(initial.token, true)).status, 409);
        assert.equal(fs.existsSync(path.join(to, root, "asset.bin")), false);
        const fresh = await preview();
        const applied = await apply(fresh.token, true);
        assert.equal(applied.status, 200, applied.data.error);
        assert.deepEqual(applied.data, { restored: 2, unchanged: 0 });
        assert.deepEqual((await apply(fresh.token, true)).data, applied.data);
        assert.equal(fs.readFileSync(path.join(to, "AGENTS.md"), "utf8"), "new rules\r\n");
        assert.deepEqual(fs.readFileSync(path.join(to, root, "asset.bin")), asset);
        assert.equal(fs.readFileSync(path.join(to, root, "keep.md"), "utf8"), "target-only");
        assert.equal(fs.existsSync(path.join(to, ".mcp.json")), false);
      });
      await t.test("迁移扫描和导出均拦截配置中的明文密钥，其他项目和变量引用仍可备份", async () => {
        const folder = fs.mkdtempSync(path.join(dir, "migration-credentials-"));
        const skill = path.join(folder, ".claude", "skills", "report");
        fs.mkdirSync(skill, { recursive: true });
        fs.writeFileSync(path.join(skill, "SKILL.md"), "# Report");
        const rules = path.join(folder, "AGENTS.md"), config = path.join(skill, "settings.json");
        fs.writeFileSync(rules, "Use the project defaults.");
        const template = JSON.stringify({ api_key: "${REPORT_API_KEY}" });
        fs.writeFileSync(config, template);
        const scan = () => request("/api/migration/scan", "POST", { folder });
        const good = await scan();
        assert.equal(good.status, 200);
        const skillId = good.data.items.find((i: { name: string }) => i.name === "report").id;
        const rulesId = good.data.items.find((i: { name: string }) => i.name === "AGENTS.md").id;
        const pack = (...ids: string[]) => request("/api/migration/export", "POST", { folder, ids, mcpIds: [] });
        const fixtureSecret = "synthetic-migration-value-804126";
        const configWithKey = JSON.stringify({ api_key: fixtureSecret });
        // Windows editors can also save JSON as UTF-16 with a byte order mark.
        const utf16 = Buffer.from("\uFEFF" + configWithKey, "utf16le");
        for (const bytes of [Buffer.from(configWithKey), utf16, Buffer.from(utf16).swap16(), Buffer.from(configWithKey, "utf16le")]) {
          fs.writeFileSync(config, bytes);
          const refused = await pack(rulesId, skillId);
          assert.equal(refused.status, 400);
          assert.equal(refused.data.bundle, undefined);
          assert.match(refused.data.error, /settings\.json/);
          assert.ok(!JSON.stringify(refused.data).includes(fixtureSecret));
          const flagged = await scan();
          assert.equal(flagged.status, 200);
          assert.ok(!flagged.data.items.some((i: { id: string }) => i.id === skillId));
          assert.ok(flagged.data.warnings.some((w: string) => w.includes("report") && w.includes("settings.json")));
          assert.ok(!JSON.stringify(flagged.data).includes(fixtureSecret));
          assert.equal((await pack(rulesId)).status, 200);
        }
        fs.writeFileSync(config, template);
        fs.writeFileSync(rules, 'password: "' + fixtureSecret + '"');
        assert.equal((await pack(rulesId)).status, 400);
        const clean = await pack(skillId);
        assert.equal(clean.status, 200);
        const saved = clean.data.bundle.items[0].files.find((f: { path: string }) => f.path === "settings.json");
        assert.equal(Buffer.from(saved.data, "base64").toString("utf8"), template);
      });
      await t.test("环境检查的 MCP 清单显示本项目的配置来源和失效路径", async () => {
        const project = fs.mkdtempSync(path.join(dir, "mcp-project-"));
        const configFile = path.join(project, ".mcp.json");
        const missing = path.join(project, "missing-helper.js");
        fs.writeFileSync(configFile, JSON.stringify({ mcpServers: {
          helper: { command: "node", args: [missing, "--private-argument"], env: { SAMPLE: "private-env-value" } },
          docs: { type: "http", url: "https://example.invalid/private-endpoint", headers: { Authorization: "private-header-value" } },
        } }));
        const response = await request("/api/environment/mcp-check", "POST", { folder: project });
        assert.equal(response.status, 200);
        const { services } = response.data;
        const helper = services.find((s: { name: string }) => s.name === "helper");
        assert.equal(helper.client, "Claude Code");
        assert.equal(helper.scope, "project");
        assert.equal(helper.configFile, configFile);
        assert.equal(helper.missingPaths, 1);
        assert.deepEqual(helper.missingPathNames, [missing]);
        assert.equal(services.find((s: { name: string }) => s.name === "docs").transport, "http");
        assert.doesNotMatch(JSON.stringify(response.data), /private-argument|private-env-value|private-endpoint|private-header-value/);
        const globalOnly = await request("/api/environment/mcp-check", "POST", { folder: null });
        assert.equal(globalOnly.status, 200);
        assert.ok(globalOnly.data.services.every((s: { scope: string }) => s.scope === "user"));
      });
      await t.test("协作台从提交和暂存区生成审查包，只导出勾选文件的 Git 快照", async () => {
        const folder = fs.mkdtempSync(path.join(dir, "handoff-project-"));
        const git = (...args: string[]) => execFileSync("git", ["-C", folder, ...args], {
          encoding: "utf8", windowsHide: true, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(dir, "fixture.gitconfig") },
        }).trim();
        git("init", "--quiet");
        const selected = "review me.txt", other = "unselected.txt";
        fs.writeFileSync(path.join(folder, selected), "committed-review-marker\n");
        fs.writeFileSync(path.join(folder, other), "unselected-content-marker\n");
        git("add", "--", selected, other);
        git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "fixture revision");
        const head = git("rev-parse", "HEAD");
        fs.writeFileSync(path.join(folder, selected), "staged-review-marker\n");
        git("add", "--", selected);
        fs.writeFileSync(path.join(folder, selected), "unstaged-review-marker\n");

        const inspect = await request("/api/handoff/inspect", "POST", { folder });
        assert.equal(inspect.status, 200, JSON.stringify(inspect.data));
        assert.equal(inspect.data.revision, head);
        assert.deepEqual(inspect.data.files.map((f: { path: string }) => f.path).sort(), [selected, other]);
        const task = { folder, paths: [selected], title: "Review the totals", focus: "Check the historical zeros", tests: "Ran the fixture tests locally" };
        const preview = (revision: string) => request("/api/handoff/preview", "POST", { ...task, revision });
        const committed = await preview(head);
        assert.equal(committed.status, 200, JSON.stringify(committed.data));
        assert.match(committed.data.filename, /\.md$/);
        for (const included of [task.title, task.focus, task.tests, selected, "+committed-review-marker"])
          assert.ok(committed.data.markdown.includes(included), included);
        for (const excluded of [other, "unselected-content-marker", "staged-review-marker", "unstaged-review-marker"])
          assert.ok(!committed.data.markdown.includes(excluded), excluded);

        const staged = await preview("staged");
        assert.equal(staged.status, 200, JSON.stringify(staged.data));
        assert.match(staged.data.markdown, /\+staged-review-marker/);
        assert.doesNotMatch(staged.data.markdown, /unstaged-review-marker|unselected-content-marker/);
      });
      await t.test("缓存读取占比的可核对输入在每日明细和用量报表中一致", async () => {
        for (const [url, field] of [["/api/usage", "days"], ["/api/usage/report", "rows"]]) {
          const { status, data } = await request(url + "?platform=codex&from=" + at.slice(0, 10));
          assert.equal(status, 200);
          assert.equal(data[field].length, 1);
          const { input, cached, total, cacheKnownRead, cacheKnownInput } = data[field][0];
          assert.deepEqual({ input, cached, total }, { input: 2150, cached: 1500, total: 2153 });
          assert.deepEqual({ cacheKnownRead, cacheKnownInput }, { cacheKnownRead: 1500, cacheKnownInput: 2100 });
        }
      });
      await t.test("我的 Skills 从真实文件夹预览并导入，再从项目目录读取随附文件", async () => {
        const folder = fs.mkdtempSync(path.join(dir, "skills-project-"));
        const sourceFolder = path.join(dir, "test-report");
        fs.mkdirSync(path.join(sourceFolder, "references"), { recursive: true });
        fs.writeFileSync(path.join(sourceFolder, "SKILL.md"), "---\nname: test-report\ndescription: Summarize test results\n---\n# Test reports");
        fs.writeFileSync(path.join(sourceFolder, "references", "example.md"), "Test report example");
        const scan = () => request("/api/skills/scan", "POST", { folder });
        const initial = await scan();
        assert.equal(initial.status, 200, JSON.stringify(initial.data));
        const root = initial.data.roots.find((r: any) => r.importable && r.agents.includes("claude-code") &&
          r.path === path.join(folder, ".claude", "skills"))?.path;
        assert.ok(root, "Claude Code project skills target");
        const rejected = await request("/api/skills/import/preview", "POST", { folder, sourceFolder, root: dir });
        assert.equal(rejected.status, 400);
        const preview = await request("/api/skills/import/preview", "POST", { folder, sourceFolder, root });
        assert.equal(preview.status, 200, JSON.stringify(preview.data));
        assert.equal(fs.existsSync(path.join(root, "test-report")), false);
        assert.equal((await request("/api/skills/import/apply", "POST", { token: preview.data.token })).status, 200);
        const refreshed = await scan();
        const installed = refreshed.data.skills.find((s: any) => s.name === "test-report");
        assert.ok(installed);
        const file = await request("/api/skills/preview", "POST", { folder, id: installed.id, file: "references/example.md" });
        assert.equal(file.status, 200);
        assert.equal(file.data.text, "Test report example");
        fs.writeFileSync(path.join(sourceFolder, "references", "example.md"), "Updated report");
        const change = await request("/api/skills/import/preview", "POST", { folder, sourceFolder, root });
        assert.equal(change.data.exists, true);
        assert.equal(change.data.changes.find((f: any) => f.path === "references/example.md")?.status, "modified");
        fs.writeFileSync(path.join(root, "test-report", "references", "example.md"), "Local edit");
        const stale = await request("/api/skills/import/apply", "POST", { token: change.data.token, overwrite: true });
        assert.equal(stale.status, 409);
        assert.equal(fs.readFileSync(path.join(root, "test-report", "references", "example.md"), "utf8"), "Local edit");
        const codexSkill = path.join(folder, ".agents", "skills", "test-report");
        fs.mkdirSync(codexSkill, { recursive: true });
        fs.copyFileSync(path.join(sourceFolder, "SKILL.md"), path.join(codexSkill, "SKILL.md"));
        const verification = await request("/api/skills/verify-codex", "POST", { folder });
        assert.equal(verification.status, 503, "test CLI is absent; discovery must not become a verified result");
        assert.match(verification.data.error, /找不到 CODEX_CLI_PATH 指定的 Codex 程序/);
        assert.equal(verification.data.statuses, undefined);
      });
      await t.test("项目指令通过本机鉴权接口保存、检测冲突和恢复；多客户端共用同一项目文件", async () => {
        const folder = fs.mkdtempSync(path.join(dir, "instructions-"));
        const file = path.join(folder, "AGENTS.md");
        fs.writeFileSync(file, "原规则\r\n");
        fs.writeFileSync(path.join(folder, "CLAUDE.md"), "@AGENTS.md\n");
        const open = await request("/api/instructions/open", "POST", { folder });
        assert.equal(open.status, 200, JSON.stringify(open.data));
        const opened = open.data.folder;
        const shared = open.data.files.filter((f: any) => f.scope === "project" && f.path === "AGENTS.md");
        assert.equal(shared.length, 1);
        const clientNames = open.data.clients.filter((c: any) => shared[0].agents.includes(c.id)).map((c: any) => c.label);
        for (const name of ["Codex", "Kimi", "DeepSeek"])
          assert.ok(clientNames.some((s: string) => s.includes(name)), name);
        assert.equal((await request("/api/instructions/projects")).data.folders[0], opened);
        const payload = { folder: opened, path: shared[0].path, revision: shared[0].revision, text: "新规则\r\n" };
        const url = "/api/instructions/save";
        assert.equal((await fetch(base + url, { method: "POST", body: JSON.stringify(payload) })).status, 401);
        assert.equal((await fetch(base + url, { method: "POST", headers: { ...headers, Origin: "https://example.invalid" }, body: JSON.stringify(payload) })).status, 403);
        const saved = await request(url, "POST", payload);
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        assert.equal(fs.readFileSync(file, "utf8"), payload.text);
        assert.equal((await request(url, "POST", { ...payload, text: "过期草稿" })).status, 409);
        const restored = await request("/api/instructions/restore", "POST", {
          folder: opened, path: shared[0].path, revision: saved.data.revision, backupId: saved.data.backups[0].id,
        });
        assert.equal(restored.status, 200, JSON.stringify(restored.data));
        assert.equal(fs.readFileSync(file, "utf8"), "原规则\r\n");
      });
      const local = (await request("/api/sources")).data.sources[0];
      const check = (sourceId: string) => request("/api/environment/source-check", "POST", { sourceId });
      const inspected = await check(local.id);
      assert.equal(inspected.status, 200);
      assert.equal(inspected.data.sessions, "found");
      assert.equal(inspected.data.latest, at);
      assert.equal(inspected.data.cli.status, "missing");
      assert.equal(JSON.stringify(inspected.data).includes("Sensitive private prompt"), false);
      assert.equal((await check(source)).status, 404);
      const machine = await request("/api/environment/source-check", "POST", {});
      assert.equal(machine.status, 200);
      assert.equal(machine.data.sourceId, null);
      assert.equal(machine.data.cli.status, "missing");
      assert.equal(machine.data.hooks.status, "off");
      assert.equal("directory" in machine.data || "latest" in machine.data, false);
      const second = path.join(dir, "empty-source");
      fs.mkdirSync(second);
      const other = await request("/api/sources", "POST", { path: second, label: "Empty" });
      const empty = await check(other.data.id);
      assert.equal(empty.data.sourceId, other.data.id);
      assert.equal(empty.data.latest, null);
      assert.equal(empty.data.sessions, "missing");
      fs.mkdirSync(path.join(dir, "claude-home", "projects", "local"), { recursive: true });
      fs.writeFileSync(path.join(dir, "claude-home", "projects", "local", "local.jsonl"), "");
      const addedClaude = await request("/api/sources", "POST", { kind: "claude-code", path: "" });
      assert.equal(addedClaude.status, 201);
      const claude = await check(addedClaude.data.id);
      assert.equal(claude.data.platform, "claude-code");
      assert.equal(claude.data.sessions, "found");
      assert.equal(claude.data.archived, null);
      assert.equal(claude.data.indexedSessions, 0);
      assert.equal(claude.data.cli.status, "missing");
      assert.equal("hooks" in claude.data, false);
      assert.deepEqual((await request("/api/environment/codex-doctor", "POST")).data, { state: "missing" });
      assert.equal((await fetch(base + "/api/overview")).status, 401);
      assert.equal(
        (
          await fetch(base + "/api/overview", {
            headers: { ...headers, Origin: "https://malicious.example" },
          })
        ).status,
        403,
      );
      assert.equal(
        (await fetch(base + "/?launch=" + key, { redirect: "manual" })).status,
        302,
      );
      const exported = await request("/api/export");
      const widgetLaunch = await fetch(base + "/?launch=" + key + "&view=widget", { redirect: "manual" });
      assert.equal(widgetLaunch.status, 302);
      assert.equal(widgetLaunch.headers.get("location"), "/?view=widget");
      assert.ok(widgetLaunch.headers.get("set-cookie")?.includes("HttpOnly"));
      assert.equal((await fetch(base + "/?launch=wrong&view=widget", { redirect: "manual" })).status, 401);
      assert.equal((await fetch(base + "/?launch=" + key + "&view=https://evil.example", { redirect: "manual" })).headers.get("location"), "/");
      assert.equal(
        JSON.stringify(exported).includes("Sensitive private prompt"),
        false,
      );
      assert.equal(JSON.stringify(exported).includes("private-project"), false);
      const original = (await request("/api/settings")).data;
      const save = (body: unknown) => request("/api/settings", "POST", body);
      const simultaneous = await Promise.all([12, 20].map(quotaThreshold => save({
        notifications: { ...original.notifications, quotaThreshold },
        expected: { notifications: original.notifications },
      })));
      assert.deepEqual(simultaneous.map(result => result.status).sort(), [200, 409]);
      const winner = simultaneous.find(result => result.status === 200)!.data.notifications;
      assert.equal((await save({
        pollMs: 2000, notifications: original.notifications,
        expected: { pollMs: original.pollMs, notifications: original.notifications },
      })).status, 409);
      const afterConflict = (await request("/api/settings")).data;
      assert.deepEqual(afterConflict.notifications, winner);
      assert.equal(afterConflict.pollMs, original.pollMs);
      assert.equal((await save({ pollMs: 2000, expected: { pollMs: original.pollMs } })).status, 200);
      assert.equal((await save({ pollMs: 3000, expected: { hooksEnabled: false } })).status, 400);
      assert.equal((await save({ pollMs: original.pollMs, notifications: original.notifications })).status, 200);
      assert.equal((await request("/api/settings")).data.hooksEnabled, false);
      await request("/api/settings", "POST", { hooksEnabled: true });
      assert.equal((await request("/api/settings")).data.hooks.enabled, true);
      assert.equal(
        (await request("/api/settings")).data.hooks.status,
        "awaiting_event",
      );
      const hookFile = path.join(source, "hooks.json");
      assert.equal(
        JSON.parse(fs.readFileSync(hookFile, "utf8")).hooks.Stop[0].hooks[0]
          .type,
        "command",
      );
      await request("/api/settings", "POST", { hooksEnabled: false });
      assert.deepEqual(JSON.parse(fs.readFileSync(hookFile, "utf8")).hooks, {});
      assert.equal((await request("/api/settings")).data.hooks.status, "off");
      fs.writeFileSync(hookFile, "invalid-user-config");
      assert.equal(
        (await request("/api/settings", "POST", { hooksEnabled: true })).status,
        400,
      );
      assert.equal((await request("/api/settings")).data.hooksEnabled, false);
      assert.equal(fs.readFileSync(hookFile, "utf8"), "invalid-user-config");
      await request("/api/sessions/http-fixture/note", "POST", {
        notes: "fixture note",
        pinned: true,
      });
      assert.equal(
        (await request("/api/sessions/http-fixture")).data.notes,
        "fixture note",
      );
      const saved = await request("/api/backup", "POST", {});
      assert.equal(saved.status, 200);
      await request("/api/sessions/http-fixture", "DELETE");
      assert.equal((await request("/api/sessions/http-fixture")).status, 404);
      const restored = await request("/api/restore", "POST", {
        file: saved.data.file,
      });
      assert.equal(restored.status, 200, JSON.stringify(restored));
      await delay(300);
      assert.equal((await request("/api/sessions/http-fixture")).status, 404);
      assert.equal(
        (await request("/api/restore", "POST", { file: "../../source/file" }))
          .status,
        400,
      );
      assert.equal(
        fs.readFileSync(path.join(source, "sessions", "fixture.jsonl"), "utf8"),
        fixture.map((x) => JSON.stringify(x)).join("\n") + "\n",
      );
    } finally {
      child.kill();
      await new Promise<void>((r) => {
        if (child.exitCode !== null) r();
        else {
          child.once("exit", () => r());
          setTimeout(r, 3000).unref();
        }
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

for (const scenario of [
  { name: "older selection revision", savedRevision: 2, inFlight: false },
  { name: "newer selection revision", savedRevision: 40, inFlight: false },
  { name: "registration already in flight", savedRevision: 2, inFlight: true },
])
  test(
    `HTTP restore preserves selection monotonicity and clears connections: ${scenario.name}`,
    { timeout: 30000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-restore-drain-"));
      const source = path.join(dir, "source"),
        monitor = path.join(dir, "monitor");
      fs.mkdirSync(path.join(source, "sessions"), { recursive: true });
      let entered!: () => void, release!: () => void;
      const reached = new Promise<void>((r) => {
        entered = r;
      });
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const remote = http.createServer(async (req, res) => {
        if (req.url !== "/v1/self/register") {
          res.writeHead(404);
          res.end();
          return;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        entered();
        await gate;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            protocolVersion: 1,
            deviceId: "new-device",
            deviceToken: body.registrationToken,
            userId: "fixture-owner",
            workspaceId: "A",
            kind: "company",
          }),
        );
      });
      await new Promise<void>((r) => remote.listen(0, "127.0.0.1", r));
      const remoteUrl = `http://127.0.0.1:${(remote.address() as net.AddressInfo).port}`;
      const initial = new Store(monitor),
        initialSync = new SyncClient(initial);
      initial.setSetting("sourceConfigs", []);
      initial.setSetting("deviceId", "fixture-physical-device");
      initial.setSetting("environmentId", "fixture-environment");
      initialSync.addConnection({
        url: remoteUrl,
        protocolVersion: 1,
        deviceId: "old-device",
        deviceToken: "fixture-old-token",
        userId: "fixture-owner",
        workspaceId: "A",
      });
      initial.setSetting("activeHubSelectionRevision", scenario.savedRevision);
      const saved = await initial.backup();
      initial.setSetting("activeHubSelectionRevision", 7);
      if (scenario.inFlight)
        initial.setSetting("pendingRegistrations", {
          pending: {
            id: "pending",
            stage: "registering",
            url: remoteUrl,
            credential: "fixture-recovery",
            userId: "fixture-owner",
            workspaceId: "A",
            name: "A",
            registrationId: "fixture-registration",
            registrationToken: "fixture-device-proof",
            createdAt: new Date().toISOString(),
          },
        });
      initial.close();
      const socket = net.createServer();
      await new Promise<void>((r) => socket.listen(0, "127.0.0.1", r));
      const port = (socket.address() as net.AddressInfo).port;
      await new Promise<void>((r) => socket.close(() => r()));
      const key = "fixture-restore-token";
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "server/index.ts"],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            AIWM_DATA_DIR: monitor,
            CODEX_HOME: source,
            AIWM_QUOTA_DISABLED: "1",
            AIWM_PORT: String(port),
            AIWM_LAUNCH_TOKEN: key,
          },
          stdio: "ignore",
          windowsHide: true,
        },
      );
      const request = async (route: string, method = "GET", body?: any) => {
        const response = await fetch(`http://127.0.0.1:${port}${route}`, {
          method,
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, data: await response.json() };
      };
      try {
        let ready = false;
        for (let i = 0; i < 100; i++) {
          try {
            ready = (await request("/api/sharing")).status === 200;
            if (ready) break;
          } catch {}
          await delay(50);
        }
        assert.equal(ready, true);
        let registration: Promise<any> | undefined;
        if (scenario.inFlight) {
          registration = request("/api/connections/resume", "POST", {
            pendingId: "pending",
          });
          await Promise.race([
            reached,
            registration.then((result) => {
              throw Error(
                `registration did not reach held service: ${JSON.stringify(result)}`,
              );
            }),
          ]);
        }
        const restore = request("/api/restore", "POST", { file: saved });
        const finishedBeforeRelease = scenario.inFlight
          ? await Promise.race([
              restore.then(() => true),
              delay(150).then(() => false),
            ])
          : false;
        if (scenario.inFlight) {
          assert.equal(
            (await request("/api/sharing")).status,
            503,
            "new reads are gated during restore",
          );
          assert.equal(
            (
              await request("/api/connections/resume", "POST", {
                pendingId: "pending",
              })
            ).status,
            503,
            "new writes cannot extend the maintenance drain",
          );
        }
        release();
        if (registration) {
          const result = await registration;
          assert.equal(result.data.ok, true, JSON.stringify(result));
        }
        const result = await restore;
        assert.equal(result.status, 200, JSON.stringify(result));
        const sharing = await request("/api/sharing");
        const after = await request("/api/backup", "POST", {});
        assert.equal(after.status, 200, JSON.stringify(after));
        const snapshot = new DatabaseSync(
          path.join(monitor, "backups", after.data.file),
          { readOnly: true },
        );
        let revision: number;
        try {
          revision = JSON.parse(
            (
              snapshot
                .prepare(
                  "SELECT value FROM settings WHERE key='activeHubSelectionRevision'",
                )
                .get() as any
            ).value,
          );
        } finally {
          snapshot.close();
        }
        assert.deepEqual(
          {
            finishedBeforeRelease,
            connections: sharing.data.connections.length,
            pair: sharing.data.pair,
            revision,
          },
          {
            finishedBeforeRelease: false,
            connections: 0,
            pair: null,
            revision:
              Math.max(scenario.savedRevision, scenario.inFlight ? 8 : 7) + 1,
          },
          "restore must drain earlier writers, clear every connection, and advance the greater selection revision",
        );
        assert.deepEqual(
          (await request("/api/connections/pending")).data.items,
          [],
        );
      } finally {
        release();
        child.kill();
        if (child.exitCode === null)
          await new Promise<void>((r) => child.once("exit", () => r()));
        await new Promise<void>((r) => remote.close(() => r()));
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
