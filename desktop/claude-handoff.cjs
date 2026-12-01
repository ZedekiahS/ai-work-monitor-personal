const { createHash, randomUUID } = require("node:crypto");
const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");

const namespace = ".aiwm-handoffs";
const resultFile = "claude-review.md";
const maxBytes = 1024 * 1024;
const validId = value => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const validName = value => typeof value === "string" && /^review-(?:staged|[0-9a-f]{12})\.md$/.test(value);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const describe = ({ id, folder, filename }) => ({ id, folder, filename });
const missing = error => error?.code === "ENOENT";

async function checkDirectory(dir) {
  if (!(await fs.lstat(dir)).isDirectory() || path.relative(dir, await fs.realpath(dir)) !== "")
    throw Error("交接目录指向链接或已被替换。");
}

async function readFile(file, limit, optional = false) {
  let stat;
  try { stat = await fs.lstat(file, { bigint: true }); }
  catch (error) { if (optional && missing(error)) return null; throw error; }
  if (!stat.isFile() || stat.nlink !== 1n) throw Error("交接文件必须是普通文件，不能是链接。");
  if (stat.size > limit) throw Error("交接文件过大，无法读取。");
  const fd = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const matches = info => info.dev === stat.dev && info.ino === stat.ino && info.nlink === 1n &&
      info.isFile() && info.size === stat.size && info.ctimeNs === stat.ctimeNs;
    if (!matches(await fd.stat({ bigint: true }))) throw Error("交接文件已改变，请重试。");
    const bytes = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await fd.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw Error("交接文件正在写入，请稍后重试。");
      offset += bytesRead;
    }
    if (!matches(await fd.stat({ bigint: true })) || !matches(await fs.lstat(file, { bigint: true })))
      throw Error("交接文件正在写入，请稍后重试。");
    return bytes;
  } finally { await fd.close(); }
}

function createClaudeHandoff({ stateRoot, openExternal,
  repository = async folder => (await import("../dist/server/review-handoff.js")).repository(folder) }) {
  async function load(id) {
    if (!validId(id)) throw Error("无效的交接记录。");
    await checkDirectory(stateRoot);
    const bytes = await readFile(path.join(stateRoot, id + ".json"), 64 * 1024);
    const record = JSON.parse(bytes.toString("utf8"));
    if (record.id !== id || !validName(record.filename) || typeof record.folder !== "string" ||
        !path.isAbsolute(record.folder) || !/^[0-9a-f]{64}$/.test(record.checksum))
      throw Error("无法识别本机交接记录。");
    return record;
  }

  async function location(id) {
    const record = await load(id);
    const dir = path.join(record.folder, namespace, id);
    await checkDirectory(dir);
    return { record, dir };
  }

  return {
    async prepare({ folder, filename, markdown }) {
      if (!validName(filename) || typeof markdown !== "string" || !markdown.trim() ||
          Buffer.byteLength(markdown, "utf8") > maxBytes)
        throw Error("请先生成有效的交接包预览。");
      const root = await repository(folder);
      const id = randomUUID(), record = { id, folder: root, filename, checksum: digest(markdown) };
      const parent = path.join(root, namespace), dir = path.join(parent, id);
      await fs.mkdir(stateRoot, { recursive: true, mode: 0o700 });
      await checkDirectory(stateRoot);
      await fs.mkdir(parent, { recursive: true, mode: 0o700 });
      await checkDirectory(parent);
      await fs.mkdir(dir, { mode: 0o700 });
      await checkDirectory(dir);
      // Ignore only this new review, including its private .gitignore.
      await fs.writeFile(path.join(dir, ".gitignore"), "*\n", { flag: "wx", mode: 0o600 });
      await fs.writeFile(path.join(dir, filename), markdown, { flag: "wx", mode: 0o600 });
      await fs.writeFile(path.join(stateRoot, id + ".json"), JSON.stringify(record), { flag: "wx", mode: 0o600 });
      const pointer = path.join(stateRoot, id + ".latest");
      await fs.writeFile(pointer, id, { flag: "wx", mode: 0o600 });
      await fs.rename(pointer, path.join(stateRoot, "latest"));
      return describe(record);
    },
    async latest() {
      let id;
      try {
        await checkDirectory(stateRoot);
        id = await readFile(path.join(stateRoot, "latest"), 36, true);
      } catch (error) { if (missing(error)) return null; throw error; }
      return id ? describe(await load(id.toString("utf8"))) : null;
    },
    async open(id) {
      const { record, dir } = await location(id);
      const bytes = await readFile(path.join(dir, record.filename), maxBytes);
      if (digest(bytes) !== record.checksum) throw Error("交接包已被改动，请重新生成预览。");
      const existing = await readFile(path.join(dir, resultFile), maxBytes, true);
      if (existing && existing.toString("utf8").trim())
        throw Error("本次交接已有结果文件，请查看审查结果。");
      const relative = namespace + "/" + id + "/";
      const link = new URL("claude://code/new");
      link.searchParams.set("folder", record.folder);
      link.searchParams.set("q", "请读取当前项目中的 " + relative + record.filename +
        "，按交接包的审查重点检查所选 Git 差异。请用中文说明结论、依据及实际运行的测试，" +
        "并把同一份审查结果保存到当前项目的 " + relative + resultFile + "。若已有审查结果，请保留原文。");
      try { await openExternal(link.href); }
      catch { throw Error("无法打开 Claude 桌面端，请确认已安装 Claude 后重试。"); }
    },
    async result(id) {
      const { dir } = await location(id);
      const bytes = await readFile(path.join(dir, resultFile), maxBytes, true);
      if (!bytes) return { status: "pending" };
      let markdown;
      try { markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { throw Error("审查结果不是有效的 UTF-8 文本。"); }
      if (markdown.includes("\0")) throw Error("审查结果不是 Markdown 文本。");
      return markdown.trim() ? { status: "ready", markdown } : { status: "pending" };
    },
  };
}

module.exports = { createClaudeHandoff };
