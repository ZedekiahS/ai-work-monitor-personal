import fs from "node:fs";
import path from "node:path";
import { assertDurableInstall } from "../collector/hook-install.js";

export function sessionReferenceConfig(folder: unknown, root: string, database: string) {
  assertDurableInstall();
  if (typeof folder !== "string" || !path.isAbsolute(folder) || !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory())
    throw Error("请选择本机已有项目的完整目录。");
  const project = fs.realpathSync.native(folder);
  const entry = path.join(root, "dist", "server", "session-reference-mcp.js");
  if (!fs.existsSync(entry)) throw Error("会话引用服务尚未构建，请从源码目录运行 npm run build。");
  const command = process.execPath;
  const args = [entry, "--project", project, "--database", database];
  // Each MCP client starts a fresh process outside the desktop app's environment.
  const env = process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : undefined;
  return {
    project,
    codex: `[mcp_servers.aiwm_sessions]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}` +
      (env ? '\nenv = { ELECTRON_RUN_AS_NODE = "1" }' : ""),
    claude: JSON.stringify({ mcpServers: { aiwm_sessions: { type: "stdio", command, args, env } } }, null, 2),
  };
}
