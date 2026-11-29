// Read-only comparison of the instruction files Codex and Claude Code load at a
// project root. File locations follow the agent table of ruler (MIT,
// intellectronica): Codex reads AGENTS.md, Claude Code reads CLAUDE.md or
// .claude/CLAUDE.md and can import another file with an "@path" line.
// Nothing here writes, renames or creates files.
import { readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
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
/** "@path" imports outside code spans and fences; "\ " escapes a space. */
function importPaths(text: string) {
  const out: string[] = [];
  let fence = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    for (const m of raw.replace(/`[^`]*`/g, "").matchAll(/(?:^|\s)@((?:\\ |\S)+)/g))
      out.push(m[1].replace(/\\ /g, " "));
  }
  return out;
}
/**
 * Whether a Claude Code instruction file reaches AGENTS.md through imports.
 * Claude Code resolves a relative import against the importing file and
 * follows imports up to four hops.
 */
async function importsFile(file: string, text: string, target: string, depth = 1): Promise<boolean> {
  if (depth > 4) return false;
  for (const p of importPaths(text)) {
    const full = path.resolve(
      path.dirname(file),
      /^~[\\/]/.test(p) ? path.join(os.homedir(), p.slice(2)) : p,
    );
    let real: string;
    try {
      real = await realpath(full);
    } catch {
      continue;
    }
    if (real === target) return true;
    try {
      const info = await stat(real);
      if (info.isFile() && info.size <= maxBytes && (await importsFile(real, await readFile(real, "utf8"), target, depth + 1)))
        return true;
    } catch {}
  }
  return false;
}
/** Lines grouped under their nearest heading, to tell moved rules apart. */
const sectioned = (text: string) => {
  let heading = "";
  const out = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const h = /^#{1,6}\s+(.+?)\s*#*$/.exec(raw.trim())?.[1];
    if (h) heading = h;
    else for (const l of lines(raw)) out.add(heading + "\u0000" + l);
  }
  return out;
};
/** CLAUDE.md or CLAUDE.local.md in this folder or any folder above it. */
async function claudeAbove(dir: string) {
  for (let d = dir; ; ) {
    for (const name of ["CLAUDE.md", "CLAUDE.local.md"])
      try {
        if ((await stat(path.join(d, name))).isFile()) return path.join(d, name);
      } catch {}
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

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
  else if (agents && !claude) {
    // Claude Code v2.1.277+ reads AGENTS.md itself, but only when no CLAUDE.md
    // or CLAUDE.local.md exists here or in any folder above.
    const blocking = await claudeAbove(dir);
    if (blocking)
      add(
        "warning",
        "只有 AGENTS.md，但上级目录有 Claude 指令文件",
        `上级的 ${blocking} 存在时，Claude Code 只读 CLAUDE.md，不会读这里的 AGENTS.md。如果希望 Claude Code 也遵守它，可以在这里新建 CLAUDE.md，写一行 @AGENTS.md。`,
      );
    else
      add(
        "info",
        "只有 AGENTS.md",
        "Codex 会读取它。Claude Code v2.1.277 及以上在没有 CLAUDE.md 时也会直接读取 AGENTS.md，两个工具规则相同。更早版本的 Claude Code 只读 CLAUDE.md，需要的话可以加一个只写 @AGENTS.md 的 CLAUDE.md。",
      );
  }
  else if (!agents && claude)
    add(
      "warning",
      `只有 ${claude.name}`,
      `Claude Code 会读取 ${claude.name}，Codex 只读取 AGENTS.md。如果希望 Codex 遵守同一套规则，可以把内容放进 AGENTS.md，再在 ${claude.name} 里写 @AGENTS.md 引用它。`,
    );
  else if (agents && claude) {
    if (agents.real === claude.real)
      add("ok", "两个文件指向同一份内容", `${claude.name} 和 AGENTS.md 是同一个文件（链接），两个工具读到的规则相同。`);
    else if (await importsFile(path.join(dir, claude.name), claude.text, agents.real)) {
      // Lines that are only imports are not instructions of their own.
      const own = lines(claude.text).filter((l) => !/^(@(\\ |\S)+\s*)+$/.test(l));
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
      const sa = sectioned(agents.text),
        sc = sectioned(claude.text);
      const sameSections = sa.size === sc.size && [...sa].every((l) => sc.has(l));
      if (shared === a.size && shared === c.size && !sameSections)
        add(
          "warning",
          "规则相同，但放在不同章节下",
          `AGENTS.md 和 ${claude.name} 的行相同，但有的规则所在章节不一样，可能改变它的适用范围。建议核对后保持一致，或让 ${claude.name} 只写一行 @AGENTS.md。本检查不会修改任何文件。`,
        );
      else if (shared === a.size && shared === c.size)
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
