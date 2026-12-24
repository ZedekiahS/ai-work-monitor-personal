import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { parsePosixSample, parseTopMemory, parseWindowsSample, sampleProcesses, type ProcessRow } from "../server/process-sampler.js";
import { programLabel, summarize, type KnownMcp } from "../server/process-usage.js";

const MB = 1024 ** 2, start = Date.UTC(2026, 11, 24);
const row = (pid: number, ppid: number, exe: string, command = exe, extra: Partial<ProcessRow> = {}): ProcessRow =>
  ({ pid, ppid, exe, command, startedAt: start + pid, cpuMs: 0, memory: 10 * MB, ...extra });
const report = (rows: ProcessRow[], { platform = "win32" as NodeJS.Platform, known = [] as KnownMcp[], seen = new Map(), before = null as ProcessRow[] | null } = {}) =>
  summarize({ at: start + 100_000, rows }, before && { at: start + 90_000, rows: before },
    { known, self: 9999, platform, cores: 4, totalMemory: 1000 * MB, seen });
const pids = (result: ReturnType<typeof report>) => Object.fromEntries(result.groups.map(g =>
  [g.id, g.entries.flatMap(e => e.processes.map(p => p.pid)).sort((a, b) => a - b)]).filter(([, ids]) => ids.length));

const node = "C:\\Program Files\\nodejs\\node.exe";
const codexApp = "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1.2.0_x64__2p2nqsd0c76g0\\app\\";
const claudeApp = "C:\\Users\\me\\AppData\\Local\\AnthropicClaude\\app-1.2.3\\claude.exe";

test("Windows：按进程树区分桌面版、CLI、MCP 和命令，忽略无关进程与自身检测", () => {
  const result = report([
    row(10, 1, "C:\\Windows\\explorer.exe"),
    row(20, 10, codexApp + "Codex.exe"),
    row(21, 20, codexApp + "Codex.exe", `"${codexApp}Codex.exe" --type=renderer`),
    row(22, 20, codexApp + "resources\\codex.exe", "codex.exe app-server"),
    row(23, 22, "C:\\Windows\\System32\\cmd.exe", 'cmd.exe /d /s /c "npx.cmd" -y @playwright/mcp@latest'),
    row(24, 23, node, `"${node}" "C:\\npm\\node_modules\\npm\\bin\\npx-cli.js" -y @playwright/mcp@latest`),
    row(25, 24, "C:\\ms-playwright\\chrome.exe"),
    row(26, 22, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "powershell -Command npm test"),
    row(27, 26, node, `"${node}" C:\\app\\test.js`),
    row(30, 10, claudeApp),
    row(31, 30, "C:\\Users\\me\\AppData\\Roaming\\Claude\\claude-code\\2.1.0\\claude.exe"),
    row(40, 10, "C:\\Users\\me\\.local\\bin\\claude.exe", "claude"),
    row(50, 10, node, `"${node}" C:\\work\\server.js`),
    row(9999, 10, node, "node dist/server/index.js"),
    row(10001, 9999, "C:\\codex\\codex.exe", "codex.exe app-server"),
  ]);
  assert.deepEqual(pids(result), { codex: [20, 21, 22], "claude-desktop": [30], "claude-code": [31, 40], mcp: [23, 24, 25], commands: [26, 27] });
  const [service] = result.groups.find(g => g.id === "mcp")!.entries;
  assert.deepEqual([service.name, service.owner, service.copies], ["@playwright/mcp", "codex", 1]);
  assert.equal(result.groups[0].entries.find(e => e.name === "desktop")!.copies, 2);
  assert.deepEqual(result.leftovers, []);
  assert.equal(result.memory, 11 * 10 * MB);
});

test("启动者退出后的 MCP、无界面 CLI 和曾见过的命令算残留，被复用的 PID 不算父进程", () => {
  const seen = new Map();
  const mcp = `"${node}" C:\\n\\node_modules\\@playwright\\mcp\\cli.js`;
  const rows = [
    row(10, 1, "C:\\Windows\\explorer.exe"),
    row(22, 10, "C:\\bin\\codex.exe", "codex.exe app-server"),
    row(30, 22, node, mcp),
    row(31, 30, "C:\\chrome.exe"),
    row(32, 22, node, `"${node}" C:\\app\\dev.js`),
  ];
  assert.deepEqual(report(rows, { seen }).leftovers, []);
  // An unrelated program now has the exited codex's id.
  const reused = row(22, 10, "C:\\Windows\\notepad.exe", "notepad", { startedAt: start + 50_000 });
  const later = report([rows[0], reused, ...rows.slice(2), row(60, 7, "C:\\bin\\codex.exe", "codex app-server"),
    row(61, 7, claudeApp)], { seen });
  assert.deepEqual(later.leftovers.map(l => [l.kind, l.pid, l.count, l.name]).sort((a, b) => Number(a[1]) - Number(b[1])),
    [["mcp", 30, 2, "@playwright/mcp"], ["command", 32, 1, "dev.js"], ["tool", 60, 1, "codex"]]);
  // Without that history an unnamed command cannot be tied to an AI tool.
  assert.deepEqual(report([rows[0], rows[4]]).leftovers, []);
});

test("macOS：识别新版 ChatGPT 中的 Codex、launchd 收养的进程和其他程序的 MCP", () => {
  const app = "/Applications/ChatGPT.app/Contents/";
  const rows = [
    row(1, 0, "/sbin/launchd"),
    row(20, 1, app + "MacOS/ChatGPT"),
    row(21, 20, app + "Resources/codex", app + "Resources/codex app-server"),
    ...[30, 31, 32].map(pid => row(pid, 21, "node", "npm exec @playwright/mcp@latest")),
    row(40, 1, "/Applications/Cursor.app/Contents/MacOS/Cursor"),
    row(41, 40, "/usr/local/bin/node", "/usr/local/bin/node /x/github-mcp.js"),
    row(50, 1, "/usr/local/bin/node", "node /x/node_modules/some-mcp/index.js"),
    row(60, 1, "/Users/me/.local/share/claude/versions/2.1.9", "claude -p hi"),
    row(61, 1, "/Users/me/.local/share/claude/versions/2.1.9", "claude daemon run"),
  ];
  const result = report(rows, { platform: "darwin" });
  assert.deepEqual(pids(result), { codex: [20, 21], "claude-code": [60, 61], mcp: [30, 31, 32, 41, 50] });
  const services = result.groups.find(g => g.id === "mcp")!.entries;
  assert.deepEqual(services.map(e => [e.name, e.owner, e.copies]),
    [["@playwright/mcp", "codex", 3], ["github-mcp.js", "cursor", 1], ["some-mcp", null, 1]]);
  assert.deepEqual(result.leftovers.map(l => l.pid).sort(), [50, 60]);
  // The classic ChatGPT app has no codex binary.
  assert.deepEqual(pids(report([rows[0], rows[1]], { platform: "darwin" })), {});
});

test("配置中的 MCP 用配置名显示，参数不符或只是读取该文件的命令不匹配", () => {
  const known: KnownMcp[] = [
    { client: "claude-code", name: "docs-cc", command: "node", args: ["C:\\srv\\docs.js", "••••••"] },
    { client: "codex", name: "docs", command: "node", args: ["C:\\srv\\docs.js", "••••••"] },
  ];
  const result = report([
    row(22, 1, "C:\\bin\\codex.exe"),
    row(30, 22, node, `"${node}" C:\\srv\\docs.js sk-secret`),
    row(31, 22, node, `"${node}" C:\\srv\\other.js`),
    row(32, 22, "C:\\bin\\cat.exe", "cat C:\\srv\\docs.js C:\\node_modules\\node"),
  ], { known });
  assert.deepEqual(result.groups.find(g => g.id === "mcp")!.entries.map(e => [e.name, e.processes[0].pid]), [["docs", 30]]);
});

test("名称不泄露命令行中的密钥、网址和内联脚本", () => {
  const label = (command: string, exe = "node") => programLabel(row(1, 0, exe, command));
  assert.equal(label("node --api-key abc123 /x/run.js"), "run.js");
  assert.equal(label("node https://u:p@host/x"), "node");
  assert.equal(label("node -e secret()"), "node");
  assert.equal(label("npx sk-abcdef", "npx"), "npx");
  assert.equal(label("/bin/zsh -c 'curl -H \"Authorization: Bearer abc\"'", "/bin/zsh"), "zsh");
  assert.equal(label("/bin/bash -c source /x/env.sh && eval ls", "/bin/bash"), "bash");
  for (const inline of ["echo sk-abcdef", "echo x/sk-abcdef", "./a.sh sk-abcdef", "U0stYWJjZGVm"]) {
    assert.equal(label(`/bin/bash -lc "${inline}"`, "/bin/bash"), "bash");
    assert.equal(label(`powershell.exe -EncodedCommand "${inline}"`, "powershell.exe"), "powershell");
  }
  assert.equal(label('cmd.exe /d /s /c "npx.cmd" -y @playwright/mcp@latest', "cmd.exe"), "@playwright/mcp");
  assert.equal(label("bash /srv/run.sh sk-abcdef", "bash"), "run.sh");
  assert.equal(label("node /srv/files/dist/index.js"), "files/index.js");
  assert.equal(label("uvx mcp-server-git@1.2", "uvx"), "mcp-server-git");
});

test("CPU 按两次读数的差值除以整机核心数，新进程从启动算起", () => {
  const codex = (pid: number, cpuMs: number, startedAt = start) => row(pid, 1, "C:\\bin\\codex.exe", "codex", { cpuMs, startedAt });
  const result = report([codex(1000, 30_000), codex(1001, 4000, start + 95_000), codex(1002, 4000)], { before: [codex(1000, 10_000)] });
  const cpu = Object.fromEntries(result.groups[0].entries[0].processes.map(p => [p.pid, p.cpu]));
  assert.deepEqual(cpu, { 1000: 50, 1001: 10, 1002: 0 });
});

test("解析 ps、top 和 PowerShell 的输出", () => {
  const { rows } = parsePosixSample(0,
    "  12     1  2048  1-02:03:04.50 Thu Dec 24 01:02:03 2026 /Applications/My App.app/x --flag 值\n",
    "   12 /Applications/My App.app/x\n", parseTopMemory("PID  MEM\n12   35M+\n"));
  assert.deepEqual(rows, [{ pid: 12, ppid: 1, exe: "/Applications/My App.app/x", command: "/Applications/My App.app/x --flag 值",
    startedAt: Date.parse("Thu Dec 24 01:02:03 2026"), cpuMs: 93_784_500, memory: 35 * MB }]);
  assert.deepEqual(parseWindowsSample('{"rows":[{"p":4,"q":0,"e":"System","c":"","s":null,"t":5,"m":9}],"at":7}'),
    { at: 7, rows: [{ pid: 4, ppid: 0, exe: "System", command: "", startedAt: null, cpuMs: 5, memory: 9 }] });
});

test("在当前系统上能读到真实进程的路径、参数、启动时间、CPU 和内存", { timeout: 90_000 }, async t => {
  const busy = spawn(process.execPath, ["-e", "setInterval(() => { const end = Date.now() + 80; while (Date.now() < end); }, 100)", "aiwm-标记"],
    { stdio: "ignore", windowsHide: true });
  t.after(() => busy.kill());
  const spawned = Date.now();
  await new Promise(resolve => setTimeout(resolve, 1500));
  const first = await sampleProcesses(false);
  await new Promise(resolve => setTimeout(resolve, 2500));
  const second = await sampleProcesses();
  const [a, b] = [first, second].map(sample => sample.rows.find(r => r.pid === busy.pid)!);
  assert.equal(b.ppid, process.pid);
  assert.match(b.exe, /node/i);
  assert.match(b.command, /aiwm-标记/);
  assert.ok(Math.abs(b.startedAt! - spawned) < 5000, `startedAt ${b.startedAt} vs ${spawned}`);
  assert.ok(b.memory > 5 * MB && b.memory < 1024 * MB, `memory ${b.memory}`);
  const used = (b.cpuMs - a.cpuMs) / (second.at - first.at);
  assert.ok(used > 0.1 && used < 1.5, `cpu share of one core: ${used}`);
  // Prove the memory figure came from the system tool's own measure, not the fallback.
  if (process.platform === "darwin") assert.equal(b.memory % MB, 0);
  if (process.platform === "win32") assert.ok(b.memory < a.memory, `private ${b.memory}, working set ${a.memory}`);
});
