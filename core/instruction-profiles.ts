import path from "node:path";

/** Candidate instruction files in the selected directory and user configuration. */
export interface InstructionProfile {
  id: string;
  label: string;
  projectFiles: readonly string[];
  globalFiles: readonly string[];
  globalRootOverrides: Readonly<Record<string, string>>;
  note: string;
}

// File discovery belongs to the client that starts the session. For example,
// DeepSeek documents both Codex and Claude Code as clients for its API.
// https://api-docs.deepseek.com/quick_start/agent_integrations/codex/
// https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/
export const instructionProfiles: readonly InstructionProfile[] = [
  {
    id: "codex",
    label: "Codex",
    // https://learn.chatgpt.com/docs/agent-configuration/agents-md
    projectFiles: ["AGENTS.md", "AGENTS.override.md"],
    globalFiles: [".codex/AGENTS.md", ".codex/AGENTS.override.md"],
    globalRootOverrides: { ".codex": "CODEX_HOME" },
    note: "同一目录内优先读取非空的 AGENTS.override.md，其次读取 AGENTS.md。通过 Codex 使用 DeepSeek 时也适用。",
  },
  {
    id: "claude-code",
    label: "Claude Code",
    // https://code.claude.com/docs/en/memory
    projectFiles: ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", ".claude/AGENTS.md"],
    globalFiles: [".claude/CLAUDE.md"],
    globalRootOverrides: { ".claude": "CLAUDE_CONFIG_DIR" },
    note: "CLAUDE.md 可用 @路径 引用共享文件。支持 AGENTS.md 的版本在默认配置下，仅当本目录和上级都没有 Claude 项目指令时才读取 AGENTS.md。通过 Claude Code 使用 DeepSeek 时也适用。",
  },
  {
    id: "kimi-code",
    label: "Kimi Code CLI",
    // https://moonshotai.github.io/kimi-code/en/customization/agents
    // https://github.com/MoonshotAI/kimi-code/blob/main/packages/agent-core-v2/src/agent/profile/context.ts
    projectFiles: ["AGENTS.md", ".kimi-code/AGENTS.md", "agents.md"],
    globalFiles: [".kimi-code/AGENTS.md", ".agents/AGENTS.md", ".agents/agents.md"],
    globalRootOverrides: { ".kimi-code": "KIMI_CODE_HOME" },
    note: "每层读取 .kimi-code/AGENTS.md，再读取 AGENTS.md。区分大小写的目录中，大写文件缺失或为空时尝试 agents.md。用户级 .agents 始终位于主目录。",
  },
  {
    id: "deepseek-harness",
    label: "DeepSeek Harness",
    // https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/context/agent-instructions/README.md
    projectFiles: ["AGENTS.md", "CLAUDE.md", "AGENTS.local.md", "CLAUDE.local.md"],
    globalFiles: [".dsh/AGENTS.md", ".agents/AGENTS.md"],
    globalRootOverrides: { ".dsh": "DSH_HOME", ".agents": "DSH_AGENTS_HOME" },
    note: "默认按 AGENTS.md、CLAUDE.md 的顺序读取，再加载 AGENTS.local.md 和 CLAUDE.local.md。同一目录中内容相同的规则只读一份。用户级规则先读 .dsh，再读 .agents。客户端可调整这些约定。",
  },
];

export function resolveGlobalInstructionPath(file: string, home: string, env: NodeJS.ProcessEnv, profile: InstructionProfile): string {
  if (!profile.globalFiles.includes(file)) throw Error("未登记的用户指令文件");
  const [directory, ...rest] = file.split("/");
  const variable = profile.globalRootOverrides[directory];
  const override = variable && env[variable];
  return override ? path.resolve(override, ...rest) : path.join(home, file);
}
