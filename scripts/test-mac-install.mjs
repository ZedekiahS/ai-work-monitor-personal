// Exercise the installed renderer and its authenticated local API on an isolated macOS runner.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.platform, "darwin");
const executable = process.argv[2];
assert.ok(executable && path.isAbsolute(executable));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-installed-"));
const userData = path.join(temp, "desktop");
const source = path.join(temp, "codex");
fs.mkdirSync(path.join(source, "sessions"), { recursive: true });
const app = spawn(executable, ["--remote-debugging-port=0"], {
  env: {
    ...process.env, AIWM_USER_DATA_DIR: userData, AIWM_DATA_DIR: path.join(temp, "data"),
    CODEX_HOME: source, AIWM_PORT: "0", AIWM_QUOTA_DISABLED: "1",
  },
  stdio: "ignore",
});
async function waitFor(check, label) {
  for (let i = 0; i < 120; i++) {
    if (app.exitCode !== null || app.signalCode) throw Error("Desktop exited during " + label);
    const result = await check();
    if (result) return result;
    await delay(500);
  }
  throw Error("Timed out waiting for " + label);
}

let client;
try {
  const target = await waitFor(async () => {
    const portFile = path.join(userData, "DevToolsActivePort");
    if (!fs.existsSync(portFile)) return;
    const port = Number(fs.readFileSync(portFile, "utf8").split("\n")[0]);
    if (!port) return;
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
    return targets.find(t => t.type === "page" && t.url.startsWith("http://127.0.0.1:") && t.url.endsWith("#home"));
  }, "installed application window");
  client = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    client.addEventListener("open", resolve, { once: true });
    client.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  async function evaluate(expression) {
    const request = ++id;
    const result = new Promise((resolve, reject) => {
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
    });
    client.send(JSON.stringify({ id: request, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
    return result;
  }
  await waitFor(() => evaluate('document.querySelector("h1")?.textContent === "我的工具"'), "tools home");
  const links = await evaluate('Array.from(document.querySelectorAll(".tool-card"), a => a.hash)');
  for (const link of ["#overview", "#environment", "#instructions", "#skills", "#references", "#migration"]) {
    assert.ok(links.includes(link), "Missing tool " + link);
  }
  assert.ok(!links.includes("#handoff"));
  const statuses = await evaluate('Promise.all(["/api/overview","/api/usage","/api/sources"].map(async u => (await fetch(u)).status))');
  assert.deepEqual(statuses, [200, 200, 200]);
  await evaluate('document.querySelector(".tool-card[href=\'#references\']").click()');
  await waitFor(() => evaluate('document.querySelector("h1")?.textContent === "只读会话引用"'), "session reference setup");
  console.log("Installed app opened the tools home, authenticated three monitor endpoints and opened read-only session references.");
} finally {
  client?.close();
  app.kill("SIGTERM");
}
