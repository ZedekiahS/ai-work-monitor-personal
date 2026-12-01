import fs from "node:fs";
import path from "node:path";

export function sessionReferenceConfig(folder: unknown, root: string, database: string) {
  if (typeof folder !== "string" || !path.isAbsolute(folder) || !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory())
    throw Error("请选择本机已有项目的完整目录。");
  const project = fs.realpathSync.native(folder);
  const entry = path.join(root, "dist", "server", "session-reference-mcp.js");
  if (!fs.existsSync(entry)) throw Error("会话引用服务尚未构建，请从源码目录运行 npm run build。");
  const command = process.execPath;
  const args = [entry, "--project", project, "--database", database];
  return {
    project,
    codex: `[mcp_servers.aiwm_sessions]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}`,
    claude: JSON.stringify({ mcpServers: { aiwm_sessions: { type: "stdio", command, args } } }, null, 2),
  };
}
