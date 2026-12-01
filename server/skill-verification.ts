import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { quotaCommandArgs, QuotaRpc, QuotaMethodNotFoundError, QuotaTimeoutError } from "../collector/quota-wire.js";
import { cliCommand } from "./environment.js";
import { SkillError, type SkillCollection } from "./skill-inventory.js";

export type SkillVerification = { statuses: Record<string, "enabled" | "disabled" | "unlisted"> };

export async function queryCodex(folder: string, selected?: [string, ...string[]]): Promise<unknown> {
  const temp = await mkdtemp(path.join(os.tmpdir(), "aiwm-skill-check-"));
  let stage: "launch" | "initialize" | "list" = "launch";
  try {
    const [command, ...prefix] = selected ?? await cliCommand("codex");
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("AIWM_")));
    const args = [...prefix, "-c", "sqlite_home=" + JSON.stringify(temp), "-c", "log_dir=" + JSON.stringify(temp), ...quotaCommandArgs];
    const child = spawn(command, args, { cwd: temp, env: { ...env, CODEX_SQLITE_HOME: temp }, windowsHide: true, stdio: "pipe" });
    const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
    const rpc = new QuotaRpc(child);
    try {
      // Capture the OS launch error before the shared RPC layer normalizes it.
      await once(child, "spawn");
      stage = "initialize";
      await rpc.request("initialize", { clientInfo: { name: "ai_work_monitor_skills", version: "1" }, capabilities: null }, 10_000);
      rpc.notify("initialized", {});
      stage = "list";
      return await rpc.request("skills/list", { cwds: [folder], forceReload: true }, 15_000);
    } finally {
      rpc.close();
      await closed; // On Windows SQLite files remain locked until the process has exited.
    }
  } catch (error) {
    if (stage === "launch") {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") throw new SkillError(process.env.CODEX_CLI_PATH
        ? "找不到 CODEX_CLI_PATH 指定的 Codex 程序。请检查路径并重启 Monitor。"
        : "找不到 Codex 程序。请安装 Codex 桌面端或 CLI，或通过 CODEX_CLI_PATH 指定可执行文件后重启 Monitor。", 503);
      if (code === "EACCES" || code === "EPERM")
        throw new SkillError("系统拒绝启动 Codex 程序。请检查当前用户是否有权运行它。", 503);
      throw new SkillError("Codex 程序启动失败。请检查可执行文件和本机安装。", 503);
    }
    if (error instanceof QuotaTimeoutError)
      throw new SkillError(stage === "initialize" ? "Codex 本机服务初始化超时，请稍后重试。" : "读取 Codex Skill 清单超时，请稍后重试。", 503);
    if (stage === "initialize") throw new SkillError("Codex 进程已启动，但本机服务初始化失败。请检查 Codex 版本与本机配置。", 503);
    if (error instanceof QuotaMethodNotFoundError)
      throw new SkillError("当前 Codex 版本不支持 skills/list。请更新 Codex 后重新核对。", 503);
    throw new SkillError("Codex 本机服务已启动，读取项目 Skill 清单失败。请重试并检查客户端状态。", 503);
  } finally { await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function catalogPath(value: unknown) {
  if (typeof value !== "string" || !path.isAbsolute(value)) throw incomplete();
  try { return fs.realpathSync.native(value); }
  catch { throw incomplete(); }
}

function incomplete() { return new SkillError("Codex 客户端返回的 Skill 清单不完整，无法核对本次结果。", 503); }

export async function verifyCodexSkills(collection: SkillCollection, query = queryCodex): Promise<SkillVerification> {
  if (!collection.folder) throw new SkillError("请先选择要核对的项目。");
  const result = await query(collection.folder);
  if (!record(result) || !Array.isArray(result.data) || result.data.length !== 1) throw incomplete();
  const entry: unknown = result.data[0];
  if (!record(entry) || catalogPath(entry.cwd) !== collection.folder ||
      !Array.isArray(entry.skills) || !Array.isArray(entry.errors) || entry.errors.length > 0) throw incomplete();

  const byPath = new Map<string, boolean>();
  for (const skill of entry.skills) {
    if (!record(skill) || typeof skill.enabled !== "boolean") throw incomplete();
    const manifest = catalogPath(skill.path);
    if (path.basename(manifest).toUpperCase() !== "SKILL.MD") throw incomplete();
    if (byPath.has(manifest) && byPath.get(manifest) !== skill.enabled) throw incomplete();
    byPath.set(manifest, skill.enabled);
  }
  const statuses: SkillVerification["statuses"] = {};
  for (const skill of collection.skills) {
    if (!skill.locations.some(location => location.agents.includes("codex"))) continue;
    const manifest = catalogPath(path.join(skill.path, "SKILL.md"));
    const enabled = byPath.get(manifest);
    statuses[skill.id] = enabled === undefined ? "unlisted" : enabled ? "enabled" : "disabled";
  }
  return { statuses };
}
