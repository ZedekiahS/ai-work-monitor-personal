import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const maxDiff = 512 * 1024;
const maxMetadata = 1024 * 1024;
const shaPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export type HandoffCommit = { sha: string; subject: string };
export type HandoffFile = { path: string; status: string; excluded?: string };

function decode(bytes: Buffer): string {
  try { return utf8.decode(bytes); }
  catch { throw Error("改动包含无法用 UTF-8 读取的文本或文件名。"); }
}

async function git(cwd: string, args: string[], maxBuffer = maxMetadata, optionalHead = false) {
  // A Monitor started from a Git hook can inherit GIT_DIR or GIT_INDEX_FILE
  // pointing to a different project. Always use the repository the user picked.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  try {
    const { stdout } = await exec("git", ["--no-pager", "--no-optional-locks", "--literal-pathspecs",
      "-c", "core.fsmonitor=false", "-c", "core.quotePath=false", "-C", cwd, ...args], {
      windowsHide: true, encoding: "buffer", maxBuffer, timeout: 15000,
      env: { ...env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1" },
    });
    return stdout;
  } catch (e) {
    const error = e as { code?: string | number; killed?: boolean; stderr?: Buffer };
    if (optionalHead && error.code === 1) return Buffer.alloc(0);
    if (error.code === "ENOENT") throw Error("未找到 Git，请安装 Git 并重新启动平台。");
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      throw Error("所选改动过大，请缩小文件范围或选择较小的提交。");
    if (error.killed) throw Error("读取 Git 改动超时，请缩小范围后重试。");
    const detail = error.stderr?.toString("utf8").trim().slice(0, 400);
    throw Error(detail ? `无法读取 Git 仓库：${detail}` : "无法读取 Git 仓库，请检查所选项目和提交。");
  }
}

export async function repository(folder: unknown) {
  if (typeof folder !== "string" || !path.isAbsolute(folder)) throw Error("请选择 Git 仓库根目录的完整路径。");
  const dir = await realpath(folder);
  if (!(await stat(dir)).isDirectory()) throw Error("请选择 Git 仓库根目录。");
  const top = decode(await git(dir, ["rev-parse", "--show-toplevel"])).replace(/\r?\n$/, "");
  if (path.relative(dir, top) !== "") throw Error("请选择 Git 仓库根目录，而非项目的子目录。");
  return dir;
}

async function commitsFor(dir: string): Promise<HandoffCommit[]> {
  const head = decode(await git(dir, ["rev-parse", "--verify", "--quiet", "HEAD"], maxMetadata, true)).trim();
  if (!head) return [];
  const fields = decode(await git(dir, ["log", "-25", "-z", "--no-show-signature", "--format=%H%x00%s", head])).split("\0");
  const commits: HandoffCommit[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) commits.push({ sha: fields[i], subject: fields[i + 1] });
  return commits;
}

async function diffCommand(dir: string, revision: unknown, withPatch: boolean, files: string[] = []) {
  const options = ["--raw", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color",
    "--ignore-submodules=none", "--submodule=short", "--no-relative"];
  if (withPatch) options.push("--patch", "--unified=3", "--src-prefix=a/", "--dst-prefix=b/");
  if (revision === "staged") return git(dir, ["diff", "--cached", ...options, "--", ...files], maxMetadata + maxDiff);
  if (typeof revision !== "string" || !shaPattern.test(revision)) throw Error("请选择一个完整的提交 ID 或暂存区。");
  if (decode(await git(dir, ["cat-file", "-t", revision])).trim() !== "commit") throw Error("所选 Git 对象不是提交。");
  return git(dir, ["diff-tree", "--no-commit-id", "-r", "--root", "--diff-merges=first-parent",
    ...options, revision, "--", ...files], maxMetadata + maxDiff);
}

function excludedPath(file: string) {
  const parts = file.toLowerCase().split("/");
  if (parts.some(p => [".ssh", ".aws", ".gnupg"].includes(p)) ||
      /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.?netrc|\.git-credentials|credentials(?:\..*)?|id_(?:rsa|ed25519|ecdsa|dsa))$|\.(?:pem|key|p12|pfx|jks|keystore)$/i.test(parts.at(-1)!))
    return "可能包含凭据或私钥";
  if (parts.slice(0, -1).some(p => ["node_modules", "dist", "coverage", "target", ".next", ".cache", "__pycache__"].includes(p)))
    return "依赖目录或构建产物";
}

function parseDiff(bytes: Buffer, withPatch: boolean) {
  // --raw --numstat -z gives status/path pairs, then one stat per path. With
  // --patch, a second NUL separates this metadata from the actual patch.
  const boundary = withPatch ? bytes.indexOf(Buffer.from([0, 0])) : -1;
  if (withPatch && bytes.length && boundary < 0) throw Error("无法读取完整的 Git 差异。");
  const end = boundary < 0 ? bytes.length : boundary;
  if (end > maxMetadata) throw Error("改动清单过大，请选择较小的提交。");
  const records = decode(bytes.subarray(0, end)).split("\0");
  const files = new Map<string, HandoffFile>();
  let i = 0;
  while (records[i]?.startsWith(":")) {
    const [before, after, , , status] = records[i++].slice(1).split(" ");
    const file = records[i++];
    const excluded = excludedPath(file) ?? (status === "U" ? "尚未解决的合并冲突" :
      [before, after].some(mode => mode === "120000" || mode === "160000") ? "符号链接或子模块" : undefined);
    files.set(file, { path: file, status, ...(excluded && { excluded }) });
  }
  for (; records[i]; i++) {
    if (!records[i].startsWith("-\t-\t")) continue;
    const entry = files.get(records[i].slice(4));
    if (entry && !entry.excluded) entry.excluded = "二进制文件";
  }
  const patch = boundary < 0 ? Buffer.alloc(0) : bytes.subarray(boundary + 2);
  if (patch.length > maxDiff) throw Error("所选差异超过 512 KiB，请减少勾选的文件。");
  return { files: [...files.values()], patch };
}

export async function inspectHandoff(folder: unknown, revision?: unknown) {
  const dir = await repository(folder);
  const commits = await commitsFor(dir);
  const selected = revision === undefined ? commits[0]?.sha ?? "staged" : revision;
  const { files } = parseDiff(await diffCommand(dir, selected, false), false);
  return { folder: dir, project: path.basename(dir), revision: selected as string, commits, files };
}

export async function readHandoffDiff(folder: unknown, revision: unknown, paths: unknown) {
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > 64 ||
      !paths.every((p): p is string => typeof p === "string" && p.length > 0 && !p.includes("\0")))
    throw Error("请选择 1 至 64 个改动文件。");
  if (paths.join(" ").length > 16000) throw Error("所选文件路径过长，请减少勾选的文件。");
  const selected = new Set<string>(paths);
  if (selected.size !== paths.length) throw Error("请勿重复选择同一个文件。");
  for (const file of selected) {
    if (file.split("/").some(part => !part || part === "." || part === "..") || path.isAbsolute(file) || excludedPath(file))
      throw Error("所选文件包含不支持的路径或敏感文件。");
  }
  const dir = await repository(folder);
  const { files, patch } = parseDiff(await diffCommand(dir, revision, true, paths), true);
  // Validate the names from the same Git invocation as the patch. Even with
  // literal pathspecs, naming a directory also matches its descendants.
  if (files.length !== selected.size || files.some(f => !selected.has(f.path)))
    throw Error("所选文件不在当前改动清单中，请刷新后重选。");
  const excluded = files.find(f => f.excluded);
  if (excluded) throw Error(`无法包含 ${excluded.path}：${excluded.excluded}。`);
  if (patch.includes(0)) throw Error("差异包含二进制内容，请取消选择对应文件。");
  return { project: path.basename(dir), revision: revision as string, files: files.map(f => f.path), diff: decode(patch) };
}
