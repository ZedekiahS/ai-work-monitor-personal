// Asks one part of 「模型测试」 through the user's own Codex CLI, without tools, and
// leaves no session behind.
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { quotaCommandArgs, QuotaRpc } from "../collector/quota-wire.js";
import type { Usage } from "../core/model.js";
import { cliCommand } from "./environment.js";

export type Reply = { text: string; usage: Usage | null; usedTools: boolean };
export type Ask = (question: { model: string; effort: string; prompt: string; signal: AbortSignal }) => Promise<Reply>;
export type CodexModel = { id: string; name: string; isDefault: boolean; efforts: string[]; defaultEffort: string };
type Command = [string, ...string[]];

const timeout = 30 * 60_000, outputLimit = 8 * 1024 * 1024;
/** Ways to act on the computer or the web; a question must be answered by thinking. */
const unwanted = ["hooks", "shell_tool", "unified_exec", "code_mode_host"];
const childEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("AIWM_")));

/** Codex refuses to start when told to switch a feature it does not know. */
async function knownFeatures([command, ...prefix]: Command) {
  const text = await new Promise<string>((resolve) => {
    const child = execFile(command, [...prefix, "features", "list"], { encoding: "utf8", timeout: 15_000, windowsHide: true, env: childEnv() },
      (error, stdout) => resolve(error ? "" : stdout));
    child.stdin?.end();
  });
  return new Set(text.split(/\r?\n/).map((line) => line.trim().split(/\s+/)[0]));
}

/** What `codex exec --json` prints, one event per line. */
export function readEvents(output: string): Reply & { error: string | null } {
  let text = "", usage: Usage | null = null, error: string | null = null, usedTools = false;
  for (const line of output.split("\n")) {
    let event: any;
    try { event = JSON.parse(line); } catch { continue; }
    if (event?.type === "item.completed") {
      if (event.item?.type === "agent_message") text = String(event.item.text ?? "");
      else if (/command|tool|search|file_change/.test(String(event.item?.type))) usedTools = true;
    } else if (event?.type === "turn.completed" && event.usage) {
      const n = (key: string) => Number(event.usage[key]) || 0;
      usage = {
        input: n("input_tokens"), cached: n("cached_input_tokens"), output: n("output_tokens"),
        reasoning: n("reasoning_output_tokens"), total: n("input_tokens") + n("output_tokens"),
      };
    } else if (event?.type === "turn.failed" || event?.type === "error") {
      const message = event.error?.message ?? event.message;
      if (typeof message === "string") error = message;
    }
  }
  // A dropped connection that Codex recovered from is reported as an error too.
  return { text, usage, usedTools, error: usage ? null : error };
}

export function codexAsk(mcpServers: () => Promise<string[]>, selected?: Command, limit = timeout): Ask {
  return async ({ model, effort, prompt, signal }) => {
    const command = selected ?? await cliCommand("codex");
    const [known, servers] = await Promise.all([knownFeatures(command), mcpServers()]);
    const temp = await mkdtemp(path.join(os.tmpdir(), "aiwm-model-test-"));
    try {
      // Nothing is awaited from here until the listener below is in place.
      signal.throwIfAborted();
      const args = [
        "exec", "--json", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-C", temp, "-m", model,
        ...(effort ? ["-c", `model_reasoning_effort=${JSON.stringify(effort)}`] : []),
        ...unwanted.filter((name) => known.has(name)).flatMap((name) => ["-c", `features.${name}=false`]),
        "-c", 'web_search="disabled"',
        ...servers.filter((name) => /^[\w-]+$/.test(name)).flatMap((name) => ["-c", `mcp_servers.${name}.enabled=false`]),
        "-",
      ];
      const child = spawn(command[0], [...command.slice(1), ...args], { cwd: temp, env: childEnv(), windowsHide: true, stdio: "pipe" });
      let output = "", late = false;
      const kill = () => {
        // Codex installed through npm is a script that starts the real program.
        if (process.platform === "win32" && child.pid) execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => child.kill());
        else child.kill();
      };
      const timer = setTimeout(() => { late = true; kill(); }, limit);
      signal.addEventListener("abort", kill, { once: true });
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
        if (output.length > outputLimit) kill();
      });
      // Drained and dropped: it can hold paths and account details.
      child.stderr.resume();
      child.stdin.on("error", () => {});
      child.stdin.end(prompt);
      try {
        const [code] = await once(child, "close");
        signal.throwIfAborted();
        if (late) throw Error(`超过 ${Math.round(limit / 60_000)} 分钟没有答完，已停止`);
        const { error, ...reply } = readEvents(output);
        if (error) throw Error(`Codex 返回：${error.slice(0, 300)}`);
        if (code !== 0 || !reply.text) throw Error("Codex 没有返回回答，请先确认它能正常对话");
        return reply;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw Error("找不到 Codex 程序，请先安装 Codex");
        throw error;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", kill);
      }
    } finally {
      await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    }
  };
}

/** Models the signed-in Codex offers, with their reasoning levels. */
export async function codexModels(selected?: Command): Promise<CodexModel[]> {
  const temp = await mkdtemp(path.join(os.tmpdir(), "aiwm-model-list-"));
  try {
    const [command, ...prefix] = selected ?? await cliCommand("codex");
    const child = spawn(command, [...prefix, "-c", "sqlite_home=" + JSON.stringify(temp), "-c", "log_dir=" + JSON.stringify(temp), ...quotaCommandArgs],
      { cwd: temp, env: { ...childEnv(), CODEX_SQLITE_HOME: temp }, windowsHide: true, stdio: "pipe" });
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    const rpc = new QuotaRpc(child);
    try {
      await rpc.request("initialize", { clientInfo: { name: "ai_work_monitor_model_test", version: "1" }, capabilities: null }, 15_000);
      rpc.notify("initialized", {});
      const result: any = await rpc.request("model/list", { limit: 100 }, 20_000);
      return (Array.isArray(result?.data) ? result.data : []).flatMap((m: any): CodexModel[] =>
        typeof m?.model !== "string" || m.hidden ? [] : [{
          id: m.model, name: typeof m.displayName === "string" ? m.displayName : m.model, isDefault: m.isDefault === true,
          efforts: (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [])
            .map((e: any) => e?.reasoningEffort).filter((e: unknown) => typeof e === "string"),
          defaultEffort: typeof m.defaultReasoningEffort === "string" ? m.defaultReasoningEffort : "",
        }]);
    } finally {
      rpc.close();
      await closed;
    }
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}
