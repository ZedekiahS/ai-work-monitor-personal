interface HandoffChanges {
  project: string;
  revision: string;
  files: string[];
  diff: string;
}

function readNote(value: unknown, label: string, limit: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > limit) {
    throw Error(`${label}需为文本，最长 ${limit} 个字符。`);
  }
  return value.replace(/\r\n?/g, "\n").trim();
}

// A Markdown file in the diff can itself contain closing fences on context lines.
function fenced(text: string, language: string) {
  let width = 3;
  for (const match of text.matchAll(/^ {0,3}(~{3,})[ \t]*\r?$/gm)) {
    width = Math.max(width, match[1].length + 1);
  }
  const fence = "~".repeat(width);
  return fence + language + "\n" + text + (text.endsWith("\n") ? "" : "\n") + fence;
}

export function formatReviewPackage(changes: HandoffChanges, task: {
  title?: unknown; focus?: unknown; tests?: unknown;
}) {
  const title = readNote(task.title, "任务标题", 200).replace(/\n+/g, " ") || "代码改动审查";
  const focus = readNote(task.focus, "审查重点", 8000);
  const tests = readNote(task.tests, "测试记录", 16000);
  const staged = changes.revision === "staged";
  const source = staged ? "生成预览时的 Git 暂存区" : "Git 提交 " + changes.revision;
  const scope = [changes.project, source, "", ...changes.files].join("\n");
  const markdown = [
    "# " + title,
    "## 审查重点",
    focus || "请审查下面的改动，指出需要修复的问题及其对应文件。",
    "## 项目与选定文件",
    fenced(scope, "text"),
    "## 测试记录（手动填写）",
    tests ? fenced(tests, "text") : "未提供测试记录。",
    "## Git 差异",
    fenced(changes.diff, "diff"),
  ].join("\n\n") + "\n";
  return {
    markdown,
    filename: `review-${staged ? "staged" : changes.revision.slice(0, 12)}.md`,
    estimatedTokens: Math.ceil(Buffer.byteLength(markdown, "utf8") / 3),
  };
}
