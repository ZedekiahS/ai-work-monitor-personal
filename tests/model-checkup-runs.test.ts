import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { ModelCheckups } from "../server/model-checkup.js";
import { codexAsk, readEvents, servedModels, type Ask, type Reply } from "../server/model-test-codex.js";

const temp = (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-model-checkup-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};
const usage = { input: 100, cached: 0, output: 50, reasoning: 40, total: 150 };
const reply = (text: string, extra: Partial<Reply> = {}): Reply => ({ text, usage, usedTools: false, rerouted: null, served: ["gpt-x"], ...extra });
const finished = async (checkups: ModelCheckups, id: string) => {
  while (checkups.list().find((r) => r.id === id)?.active) await wait(5);
  return checkups.list().find((r) => r.id === id)!;
};

test("体检跑完存盘：最多同时问 3 次，同时只有一次体检，列表不带原文", async (t) => {
  const dir = temp(t), seen = new Set<string>();
  let most = 0, now = 0;
  const ask: Ask = async ({ model, effort, prompt }) => {
    most = Math.max(most, ++now);
    seen.add(`${model} ${effort}`);
    await wait(5);
    now--;
    if (prompt.includes("鹈鹕")) return reply("<svg viewBox='0 0 9 9'></svg>");
    return prompt.includes("西瓜味") ? reply("21") : reply("1, 2, 3", { usedTools: true });
  };
  const checkups = new ModelCheckups(dir, ask), { id } = checkups.create({ model: "gpt-x", effort: "high", drawing: true });
  assert.throws(() => checkups.create({ model: "gpt-x" }), /还有一次体检在进行/);
  const run = await finished(checkups, id);
  assert.equal(run.answers.length, 9);
  assert.ok(run.answers.every((a) => a.state === "done" && !("text" in a) && !("prompt" in a)));
  assert.ok(run.finishedAt! >= run.createdAt);
  assert.deepEqual(run.review.candy, { right: 5, of: 5 });
  assert.ok(most > 1 && most <= 3);
  assert.deepEqual([...seen], ["gpt-x high"]);
  assert.match(checkups.detail(id).answers[8].svg!, /^<svg xmlns=/);
  assert.equal(checkups.measured("gpt-x", "high").length, 8);
  const reopened = new ModelCheckups(dir, ask);
  assert.deepEqual(reopened.list().map((r) => r.id), [id]);
  await reopened.remove(id);
  assert.deepEqual(fs.readdirSync(path.join(dir, "model-checkups")), []);
  assert.throws(() => reopened.detail(id), /没有找到/);
  for (const input of [null, {}, { model: "a b --yolo" }, { model: "m", effort: 'x"' }]) assert.throws(() => checkups.create(input), /不正确/);
});

test("停止、失败和平台退出后，只补问没完成的，题目不变", async (t) => {
  const dir = temp(t), asked: string[] = [];
  let mode: "hang" | "fail" | "answer" = "hang";
  const ask: Ask = async ({ prompt, signal }) => {
    asked.push(prompt);
    await wait(0);
    if (mode === "hang") await wait(60_000, undefined, { signal });
    if (mode === "fail" && !prompt.includes("西瓜味")) throw Error("额度用完了");
    return reply("21");
  };
  const checkups = new ModelCheckups(dir, ask), { id } = checkups.create({ model: "gpt-x" });
  await checkups.stop("other");
  assert.equal(checkups.list()[0].active, true);
  await checkups.stop(id);
  assert.equal(asked.length, 3, "排队的不应再问");
  assert.ok(checkups.list()[0].answers.every((a) => a.state === "stopped"));
  assert.equal(checkups.list()[0].review.level, "unfinished");
  mode = "fail";
  checkups.retry(id);
  assert.deepEqual((await finished(checkups, id)).answers.slice(5).map((a) => [a.state, a.error]), Array(3).fill(["failed", "额度用完了"]));
  mode = "hang";
  asked.length = 0;
  checkups.retry(id);
  while (asked.length < 3) await wait(5);
  // The process is gone without a chance to save.
  fs.writeFileSync(path.join(dir, "model-checkups", "broken.json"), "{");
  const reopened = new ModelCheckups(dir, ask), before = [...asked];
  assert.deepEqual(reopened.list()[0].answers.map((a) => a.state), [...Array(5).fill("done"), ...Array(3).fill("stopped")]);
  mode = "answer";
  asked.length = 0;
  reopened.retry(id);
  assert.ok((await finished(reopened, id)).answers.every((a) => a.state === "done" && !a.error));
  assert.deepEqual(asked, before);
  await checkups.stop();
});

/** Stands in for the Codex program and reports how it was called. */
function fakeCodex(dir: string) {
  const script = path.join(dir, "codex.mjs");
  fs.writeFileSync(script, `
    const args = process.argv.slice(2), say = (e) => console.log(JSON.stringify(e));
    if (args[0] === "features") { console.log("hooks   stable  true\\nshell_tool  stable  true"); process.exit(0); }
    let prompt = ""; for await (const chunk of process.stdin) prompt += chunk;
    if (prompt === "hang") setInterval(() => {}, 1000);
    else if (prompt === "limit") { say({ type: "error", message: "usage limit reached" }); say({ type: "turn.failed", error: { message: "usage limit reached" } }); process.exitCode = 1; }
    else {
      console.error("2026-12-25T00:00:00Z TRACE codex_api::sse::responses: SSE event: " + JSON.stringify({ type: "response.created", response: { id: "r", model: "gpt-served" } }));
      say({ type: "error", message: "Reconnecting... 1/5" });
      if (prompt === "tool") say({ type: "item.completed", item: { type: "command_execution" } });
      if (prompt === "swap") say({ type: "item.completed", item: { type: "error", message: "model rerouted: gpt-x -> gpt-y (HighRiskCyberActivity)" } });
      say({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ args, prompt, cwd: process.cwd(), secret: process.env.AIWM_SECRET, log: process.env.RUST_LOG }) } });
      say({ type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 7, reasoning_output_tokens: 5 } });
    }`);
  return [process.execPath, script] as [string, string];
}
test("调用 Codex：只读、不留会话、关掉工具和 MCP，读出换模型提示和返回的模型名", async (t) => {
  const dir = temp(t), command = fakeCodex(dir), signal = new AbortController().signal;
  process.env.AIWM_SECRET = "x";
  t.after(() => { delete process.env.AIWM_SECRET; });
  const ask = codexAsk(async () => ["files", "odd name"], command);
  const answer = await ask({ model: "gpt-x", effort: "high", prompt: "题目", signal });
  const { args, prompt, cwd, secret, log } = JSON.parse(answer.text);
  assert.deepEqual(args, ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-C", args[7], "-m", "gpt-x",
    "-c", 'model_reasoning_effort="high"', "-c", "features.hooks=false", "-c", "features.shell_tool=false", "-c", 'web_search="disabled"',
    "-c", "mcp_servers.files.enabled=false", "-"]);
  assert.equal(prompt, "题目");
  assert.equal(secret, undefined);
  assert.match(log, /^off,/);
  assert.equal(path.basename(cwd), path.basename(args[7]));
  assert.equal(fs.existsSync(args[7]), false, "临时文件夹应已删除");
  assert.deepEqual([answer.usage, answer.usedTools, answer.rerouted, answer.served], [{ input: 10, cached: 4, output: 7, reasoning: 5, total: 17 }, false, null, ["gpt-served"]]);
  assert.equal((await ask({ model: "m", effort: "", prompt: "tool", signal })).usedTools, true);
  assert.deepEqual((await ask({ model: "m", effort: "", prompt: "swap", signal })).rerouted, { from: "gpt-x", to: "gpt-y", reason: "HighRiskCyberActivity" });
  await assert.rejects(ask({ model: "m", effort: "", prompt: "limit", signal }), /usage limit reached/);
  await assert.rejects(codexAsk(async () => [], command, 700)({ model: "m", effort: "", prompt: "hang", signal }), /没有答完/);
  const stop = new AbortController(), hanging = ask({ model: "m", effort: "", prompt: "hang", signal: stop.signal });
  setTimeout(() => stop.abort(), 300);
  await assert.rejects(hanging);
  await assert.rejects(codexAsk(async () => [], [path.join(dir, "missing")])({ model: "m", effort: "", prompt: "x", signal }), /找不到 Codex/);
  assert.equal(readEvents("not json\n{}\n").text, "");
});

test("只从日志里取服务返回的模型名，断开的行和别的内容都不影响", async () => {
  const log = new PassThrough(), served = servedModels(log), event = (type: string, model: string) => JSON.stringify({ type, response: { model, instructions: '"model":"gpt-fake"' } });
  const line = `2026 TRACE tungstenite::protocol: Received message ${event("response.created", "gpt-a")}\n`;
  log.write(line.slice(0, 80));
  log.write(line.slice(80));
  log.write(`TRACE x: Received message ${JSON.stringify({ type: "response.output_text.delta", delta: '{"model":"gpt-fake"}' })}\n`);
  log.write(`TRACE x: Sending ${event("response.created", "gpt-sent")}\nTRACE x: SSE event: {"model" broken\nAuthorization: Bearer secret\n`);
  log.end(`TRACE x: SSE event: ${event("response.completed", "gpt-b")}`);
  await wait(10);
  assert.deepEqual(served.names(), ["gpt-a", "gpt-b"]);
});
