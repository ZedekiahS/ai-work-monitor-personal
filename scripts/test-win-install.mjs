// Open the installed Windows app in isolation and check its window and authenticated local API.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.platform, "win32");
const executable = process.argv[2];
assert.ok(executable && path.isAbsolute(executable));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-installed-"));
const userData = path.join(temp, "desktop");
const source = path.join(temp, "codex");
fs.mkdirSync(path.join(source, "sessions"), { recursive: true });
const app = spawn(executable, ["--remote-debugging-port=0"], {
  env: { ...process.env, AIWM_USER_DATA_DIR: userData, AIWM_DATA_DIR: path.join(temp, "data"),
    CODEX_HOME: source, AIWM_PORT: "0", AIWM_QUOTA_DISABLED: "1", AIWM_PRICES_DISABLED: "1" },
  stdio: "ignore",
});
async function waitFor(check, label) {
  for (let i = 0; i < 120; i++) {
    if (app.exitCode !== null || app.signalCode) throw Error("Desktop exited during " + label);
    try { const result = await check(); if (result) return result; } catch {}
    await delay(500);
  }
  throw Error("Timed out waiting for " + label);
}
let client;
try {
  const target = await waitFor(async () => {
    const port = Number(fs.readFileSync(path.join(userData, "DevToolsActivePort"), "utf8").split("\n")[0]);
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
    return targets.find(t => t.type === "page" && t.url.startsWith("http://127.0.0.1:") && t.url.endsWith("#home"));
  }, "installed application window");
  client = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { client.onopen = resolve; client.onerror = reject; });
  let id = 0;
  const evaluate = expression => new Promise((resolve, reject) => {
    const request = ++id;
    const timer = setTimeout(() => reject(Error("Renderer did not reply")), 10000);
    const receive = ({ data }) => {
      const reply = JSON.parse(data);
      if (reply.id !== request) return;
      clearTimeout(timer);
      client.removeEventListener("message", receive);
      if (reply.error || reply.result?.exceptionDetails) reject(Error("Renderer evaluation failed"));
      else resolve(reply.result.result.value);
    };
    client.addEventListener("message", receive);
    client.send(JSON.stringify({ id: request, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
  });
  await waitFor(() => evaluate('document.querySelector("h1")?.textContent === "我的工具"'), "tools home");
  assert.equal(await evaluate('window.aiwmDesktop.update("status").then(s => s.phase)'), "idle");
  const statuses = await evaluate('Promise.all(["/api/overview","/api/usage","/api/sources"].map(async u => (await fetch(u)).status))');
  assert.deepEqual(statuses, [200, 200, 200]);
  assert.equal(await evaluate('fetch("/api/sources").then(r => r.json()).then(data => data.hostPlatform)'), "win32");
  console.log("Installed Windows app opened its tools home and authenticated its local APIs.");
} finally {
  client?.close();
  app.kill();
}
process.exit(0);
