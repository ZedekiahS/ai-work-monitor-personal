import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createPart, dimensions, partPrompt, perDimension } from "../core/model-test.js";
import { codexAsk, readEvents, type Ask } from "../server/model-test-codex.js";
import { runCode } from "../server/model-test-sandbox.js";
import { ModelTests } from "../server/model-test.js";
import { reply } from "./model-test-answers.js";

const temp = (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-model-test-check-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};
const usage = { input: 100, cached: 0, output: 50, reasoning: 40, total: 150 };
const file = (dir: string, id: string) => JSON.parse(fs.readFileSync(path.join(dir, "model-tests", id + ".json"), "utf8"));
const finished = async (tests: ModelTests, id: string) => {
  while (tests.list().runs.find((r) => r.id === id)?.active) await wait(5);
  return tests.list().runs.find((r) => r.id === id)!;
};

test("Codex 跑完一轮：逐项打分并存盘，同一套题能再用，同时只跑一次", async (t) => {
  const dir = temp(t);
  let most = 0, now = 0;
  const seen: { model: string; effort: string }[] = [];
  const ask: Ask = async ({ model, effort, prompt }) => {
    most = Math.max(most, ++now);
    seen.push({ model, effort });
    await wait(5);
    now--;
    if (prompt.includes("鹈鹕")) return { text: "<svg viewBox='0 0 9 9'></svg>", usage, usedTools: false };
    // Recognise the paper by its text, as the real run only passes the prompt on.
    const seed = file(dir, id).seed, part = dimensions.map((d) => createPart(seed, d.id)).find((p) => partPrompt(p) === prompt)!;
    return { text: reply(part), usage, usedTools: part.id === "spatial" };
  };
  const tests = new ModelTests(dir, ask, runCode());
  let { id } = tests.create({ product: "codex", model: "gpt-x", effort: "high", parts: ["drawing", "spatial", "coding", "reasoning", "honesty", "nonsense"] });
  assert.throws(() => tests.create({ product: "codex", model: "gpt-x", parts: ["coding"] }), /还有一次测试在进行/);
  const run = await finished(tests, id);
  assert.deepEqual(run.parts.map((p) => [p.id, p.state, p.right]), [
    ["reasoning", "done", 10], ["coding", "done", 10], ["honesty", "done", 10], ["spatial", "done", 10], ["drawing", "done", undefined]]);
  assert.equal(run.parts[3].usedTools, true);
  assert.equal("answer" in run.parts[0], false);
  assert.ok(most <= 3 && most > 1);
  assert.deepEqual(new Set(seen.map((s) => JSON.stringify(s))).size, 1);
  assert.match(tests.detail(id).parts[4].svg!, /^<svg xmlns=/);
  assert.equal(tests.measured("gpt-x", "high").length, 4);
  // A second model gets the same paper; the first stays as it was.
  const first = id;
  ({ id } = tests.create({ product: "codex", model: "gpt-y", parts: ["coding"], sameAs: first }));
  await finished(tests, id);
  assert.equal(file(dir, id).seed, file(dir, first).seed);
  assert.deepEqual(new ModelTests(dir, ask, runCode()).list().runs.map((r) => r.model).sort(), ["gpt-x", "gpt-y"]);
  await tests.remove(first);
  assert.deepEqual(fs.readdirSync(path.join(dir, "model-tests")), [id + ".json"]);
  assert.throws(() => tests.detail(first), /没有找到/);
});

test("中途停止、失败和平台退出后，都能只重跑没完成的", async (t) => {
  const dir = temp(t);
  let mode: "hang" | "fail" | "answer" = "hang";
  const asked: string[] = [];
  const ask: Ask = async ({ prompt, signal }) => {
    await wait(0);
    const part = dimensions.map((d) => createPart(file(dir, id).seed, d.id)).find((p) => partPrompt(p) === prompt)!;
    asked.push(part.id);
    if (mode === "fail" && part.id === "lookup") throw Error("额度用完了");
    if (mode === "fail" && part.id === "honesty") return { text: "我拒绝回答", usage, usedTools: false };
    if (mode === "hang") await wait(60_000, undefined, { signal });
    return { text: reply(part), usage, usedTools: false };
  };
  const tests = new ModelTests(dir, ask, runCode());
  const { id } = tests.create({ product: "codex", model: "gpt-x", parts: dimensions.map((d) => d.id) });
  await tests.stop("other");
  assert.equal(tests.list().runs[0].active, true);
  await tests.stop(id);
  assert.deepEqual(tests.list().runs[0].parts.map((p) => p.state), Array(6).fill("stopped"));
  assert.equal(asked.length, 3, "排队的不应再问");
  mode = "fail";
  tests.retry(id);
  let run = await finished(tests, id);
  assert.deepEqual(run.parts.filter((p) => p.state === "failed").map((p) => [p.id, p.error]), [["lookup", "额度用完了"], ["honesty", "回答里找不到【1】这样的题号，没法对答案"]]);
  assert.equal(tests.detail(id).parts[4].answer, "我拒绝回答");
  asked.length = 0;
  mode = "hang";
  tests.retry(id);
  while (asked.length < 2) await wait(5);
  // The process is gone without a chance to save.
  const reopened = new ModelTests(dir, ask, runCode());
  assert.deepEqual(reopened.list().runs[0].parts.map((p) => p.state), ["done", "done", "done", "stopped", "stopped", "done"]);
  assert.deepEqual(asked, ["lookup", "honesty"]);
  mode = "answer";
  reopened.retry(id);
  run = await finished(reopened, id);
  assert.ok(run.parts.every((p) => p.state === "done" && p.right === perDimension && !p.error));
  await tests.stop();
});

test("粘贴回答打分；读不懂的回答不影响已有分数", async (t) => {
  const dir = temp(t), tests = new ModelTests(dir, async () => assert.fail("不应调用 Codex"), runCode());
  const { id } = tests.create({ product: "claude", model: " Claude Opus ", parts: ["reasoning", "drawing"] });
  const prompt = tests.prompt(id, "reasoning"), part = createPart(file(dir, id).seed, "reasoning");
  assert.equal(prompt, partPrompt(part));
  assert.match(tests.prompt(id, "drawing"), /鹈鹕/);
  assert.equal((await tests.paste(id, "reasoning", reply(part))).parts[0].right, 10);
  await assert.rejects(tests.paste(id, "reasoning", "不知道"), /题号/);
  await assert.rejects(tests.paste(id, "drawing", "不会画"), /SVG/);
  await assert.rejects(tests.paste(id, "coding", "x"), /没有这一项/);
  const [run] = new ModelTests(dir, async () => assert.fail(), runCode()).list().runs;
  assert.deepEqual([run.model, run.parts[0].right, run.parts[1].state], ["Claude Opus", 10, "waiting"]);
  assert.deepEqual(tests.setChecks(id, ["beak", "wheels", "other"]).checks, ["wheels", "beak"]);
  for (const input of [{ product: "x", model: "m", parts: ["coding"] }, { product: "claude", model: " ", parts: ["coding"] },
    { product: "claude", model: "m", parts: [] }, { product: "codex", model: "a b --yolo", parts: ["coding"] }, null])
    assert.throws(() => tests.create(input));
});

test("题目版本变了以后，旧记录只能看，不能再用那套题", (t) => {
  const dir = temp(t), tests = new ModelTests(dir, async () => assert.fail(), runCode());
  const { id } = tests.create({ product: "other", model: "m", parts: ["reasoning"] });
  fs.writeFileSync(path.join(dir, "model-tests", id + ".json"), JSON.stringify({ ...file(dir, id), version: 0 }));
  fs.writeFileSync(path.join(dir, "model-tests", "broken.json"), "{");
  const later = new ModelTests(dir, async () => assert.fail(), runCode());
  assert.equal(later.list().runs.length, 1);
  assert.throws(() => later.create({ product: "other", model: "m", parts: ["reasoning"], sameAs: id }), /出题方式已经更新/);
  return assert.rejects(later.paste(id, "reasoning", "【1】1"), /出题方式已经更新/);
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
      say({ type: "error", message: "Reconnecting... 1/5" });
      if (prompt === "tool") say({ type: "item.completed", item: { type: "command_execution" } });
      say({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ args, prompt, cwd: process.cwd(), secret: process.env.AIWM_SECRET }) } });
      say({ type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 7, reasoning_output_tokens: 5 } });
    }`);
  return [process.execPath, script] as [string, string];
}
test("调用 Codex：只读、不留会话、关掉工具和 MCP，题目走标准输入", async (t) => {
  const dir = temp(t), command = fakeCodex(dir), signal = new AbortController().signal;
  process.env.AIWM_SECRET = "x";
  t.after(() => { delete process.env.AIWM_SECRET; });
  const ask = codexAsk(async () => ["files", "odd name"], command);
  const answer = await ask({ model: "gpt-x", effort: "high", prompt: "题目", signal });
  const { args, prompt, cwd, secret } = JSON.parse(answer.text);
  assert.deepEqual(args, ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-C", args[7], "-m", "gpt-x",
    "-c", 'model_reasoning_effort="high"', "-c", "features.hooks=false", "-c", "features.shell_tool=false", "-c", 'web_search="disabled"',
    "-c", "mcp_servers.files.enabled=false", "-"]);
  assert.equal(prompt, "题目");
  assert.equal(secret, undefined);
  assert.equal(path.basename(cwd), path.basename(args[7]));
  assert.equal(fs.existsSync(args[7]), false, "临时文件夹应已删除");
  assert.deepEqual([answer.usage, answer.usedTools], [{ input: 10, cached: 4, output: 7, reasoning: 5, total: 17 }, false]);
  assert.equal((await ask({ model: "m", effort: "", prompt: "tool", signal })).usedTools, true);
  await assert.rejects(ask({ model: "m", effort: "", prompt: "limit", signal }), /usage limit reached/);
  await assert.rejects(codexAsk(async () => [], command, 700)({ model: "m", effort: "", prompt: "hang", signal }), /没有答完/);
  const stop = new AbortController(), hanging = ask({ model: "m", effort: "", prompt: "hang", signal: stop.signal });
  setTimeout(() => stop.abort(), 300);
  await assert.rejects(hanging);
  await assert.rejects(codexAsk(async () => [], [path.join(dir, "missing")])({ model: "m", effort: "", prompt: "x", signal }), /找不到 Codex/);
  assert.equal(readEvents("not json\n{}\n").text, "");
});
