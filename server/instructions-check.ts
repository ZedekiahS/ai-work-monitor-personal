// Read-only comparison of the instruction files Codex and Claude Code load at a
// project root. File locations follow the agent table of ruler (MIT,
// intellectronica): Codex reads AGENTS.md, Claude Code reads CLAUDE.md or
// .claude/CLAUDE.md and can import another file with an "@path" line.
// Nothing here writes, renames or creates files.
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

const maxBytes = 1024 * 1024;
export type InstructionFinding = {
  level: "ok" | "info" | "warning";
  title: string;
  detail: string;
};
type FileInfo = { name: string; text: string; real: string } | null;

async function readInstruction(dir: string, name: string): Promise<FileInfo> {
  const full = path.join(dir, name);
  try {
    const info = await stat(full);
    if (!info.isFile()) return null;
    if (info.size > maxBytes) throw Error(`${name} 超过 1 MB，未读取`);
    return { name, text: await readFile(full, "utf8"), real: await realpath(full) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/\s+/g, " "))
    .filter((l) => l && !/^[-*_=#\s]+$/.test(l));
const headings = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => /^#{1,6}\s+(.+?)\s*#*$/.exec(l.trim())?.[1])
    .filter((h): h is string => !!h);
/** Whether CLAUDE.md pulls AGENTS.md in through a Claude Code import line. */
const importsAgents = (text: string) =>
  /(^|\s)@(\.\/)?AGENTS\.md(\s|$)/im.test(text);

export async function checkInstructions(folder: string) {
  if (typeof folder !== "string" || !path.isAbsolute(folder))
    throw Error("请选择或填写项目文件夹的完整路径");
  const dir = path.resolve(folder);
  try {
    if (!(await stat(dir)).isDirectory()) throw Error();
  } catch {
    throw Error("找不到这个文件夹，或没有读取权限");
  }
  const agents = await readInstruction(dir, "AGENTS.md");
  const claude =
    (await readInstruction(dir, "CLAUDE.md")) ??
    (await readInstruction(dir, ".claude/CLAUDE.md"));
  const findings: InstructionFinding[] = [];
  const add = (level: InstructionFinding["level"], title: string, detail: string) =>
    findings.push({ level, title, detail });
  if (!agents && !claude)
    add(
      "info",
      "没有找到指令文件",
      "根目录下没有 AGENTS.md 或 CLAUDE.md。两个工具都会按默认方式工作；如需项目规则，可以只写一份 AGENTS.md，再让 CLAUDE.md 引用它。",
    );
  else if (agents && !claude)
    add(
      "warning",
      "只有 AGENTS.md",
      "Codex 会读取 AGENTS.md，Claude Code 默认读取 CLAUDE.md。如果希望 Claude Code 遵守同一套规则，可以新建 CLAUDE.md，内容写一行 @AGENTS.md 来引用它。",
    );
  else if (!agents && claude)
    add(
      "warning",
      `只有 ${claude.name}`,
      `Claude Code 会读取 ${claude.name}，Codex 只读取 AGENTS.md。如果希望 Codex 遵守同一套规则，可以把内容放进 AGENTS.md，再在 ${claude.name} 里写 @AGENTS.md 引用它。`,
    );
  else if (agents && claude) {
    if (agents.real === claude.real)
      add("ok", "两个文件指向同一份内容", `${claude.name} 和 AGENTS.md 是同一个文件（链接），两个工具读到的规则相同。`);
    else if (importsAgents(claude.text)) {
      const own = lines(claude.text).filter((l) => !/^@(\.\/)?AGENTS\.md$/i.test(l));
      add(
        "ok",
        `${claude.name} 引用了 AGENTS.md`,
        own.length
          ? `Claude Code 会读取 AGENTS.md 的全部内容，另外还有 ${own.length} 行只对 Claude Code 生效的补充。Codex 读不到这些补充，请确认它们确实只该给 Claude Code。`
          : "两个工具读到的规则相同。",
      );
    } else {
      const a = new Set(lines(agents.text)),
        c = new Set(lines(claude.text));
      const shared = [...a].filter((l) => c.has(l)).length;
      const similarity = Math.round((shared / Math.max(1, Math.max(a.size, c.size))) * 100);
      if (shared === a.size && shared === c.size)
        add("ok", "两份文件内容一致", "AGENTS.md 和 " + claude.name + " 的有效内容相同。以后修改时需要两边同步；也可以改成让 " + claude.name + " 只写一行 @AGENTS.md。");
      else {
        const ha = headings(agents.text),
          hc = headings(claude.text);
        const onlyA = ha.filter((h) => !hc.includes(h)),
          onlyC = hc.filter((h) => !ha.includes(h));
        add(
          "warning",
          `两份文件内容不一致（相同的行约 ${similarity}%）`,
          [
            onlyA.length ? `只在 AGENTS.md 中的章节：${onlyA.slice(0, 8).join("、")}${onlyA.length > 8 ? " 等" : ""}。` : "",
            onlyC.length ? `只在 ${claude.name} 中的章节：${onlyC.slice(0, 8).join("、")}${onlyC.length > 8 ? " 等" : ""}。` : "",
            `Codex 和 Claude Code 会按不同的规则工作。建议保留一份为准，另一份用 @AGENTS.md 引用或删去重复内容。本检查不会修改任何文件。`,
          ]
            .filter(Boolean)
            .join(""),
        );
      }
    }
  }
  return {
    folder: dir,
    files: {
      agents: agents ? { name: agents.name, lines: lines(agents.text).length } : null,
      claude: claude ? { name: claude.name, lines: lines(claude.text).length } : null,
    },
    findings,
  };
}
