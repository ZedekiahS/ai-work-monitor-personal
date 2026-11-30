import { spawn } from "node:child_process";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { quotaCommandArgs, QuotaRpc, QuotaTimeoutError } from "../collector/quota-wire.js";
import { cliCommand } from "./environment.js";
import { SkillError, type SkillCollection } from "./skill-inventory.js";

export type SkillVerification = { statuses: Record<string, "enabled" | "disabled" | "unlisted"> };

async function queryCodex(folder: string): Promise<unknown> {
  const [command, ...prefix] = cliCommand("codex");
  const temp = await mkdtemp(path.join(os.tmpdir(), "aiwm-skill-check-"));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("AIWM_")));
    const args = [...prefix, "-c", "sqlite_home=" + JSON.stringify(temp), "-c", "log_dir=" + JSON.stringify(temp), ...quotaCommandArgs];
    const child = spawn(command, args, { cwd: temp, env: { ...env, CODEX_SQLITE_HOME: temp }, windowsHide: true, stdio: "pipe" });
    const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
    const rpc = new QuotaRpc(child);
    try {
      await rpc.request("initialize", { clientInfo: { name: "ai_work_monitor_skills", version: "1" }, capabilities: null }, 10_000);
      rpc.notify("initialized", {});
      return await rpc.request("skills/list", { cwds: [folder], forceReload: true }, 15_000);
    } finally {
      rpc.close();
      await closed; // On Windows SQLite files remain locked until the process has exited.
    }
  } catch (error) {
    throw new SkillError(error instanceof QuotaTimeoutError ? "Codex 客户端核对超时，请稍后重试。" :
      "无法读取 Codex 客户端的 Skill 清单，请确认本机 CLI 可运行并支持 skills/list。", 503);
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
