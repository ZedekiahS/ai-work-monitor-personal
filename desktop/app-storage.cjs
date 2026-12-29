const fs = require("node:fs/promises");
const path = require("node:path");

// The data directory may be supplied by the launcher. Limit recursive scans to
// our own trees, never Chromium's profile or projects named in batch manifests.
async function inventory(data) {
  const monitor = { label: "监控数据库", bytes: 0 };
  const search = { label: "会话搜索索引", bytes: 0 };
  const backups = { label: "历史与配置备份", bytes: 0 };
  const pets = { label: "桌宠形象", bytes: 0 };
  const quarantine = { label: "隔离目录", bytes: 0, note: "仅含数据目录内的隔离记录和文件" };
  const other = { label: "其他应用数据", bytes: 0 };
  const linked = new Set();
  async function count(file, group, tree = false) {
    try {
      const stat = await fs.lstat(file, { bigint: true });
      if (stat.isFile()) {
        if (stat.nlink > 1n) {
          const id = stat.dev + ":" + stat.ino;
          if (linked.has(id)) return;
          linked.add(id);
        }
        group.bytes += Number(stat.size);
      } else if (tree && stat.isDirectory()) {
        for await (const entry of await fs.opendir(file))
          await count(path.join(file, entry.name), group, true);
      }
    } catch (error) {
      // In particular, WAL sidecars may disappear during a checkpoint.
      if (error.code !== "ENOENT") throw error;
    }
  }
  for (const name of await fs.readdir(data)) {
    const file = path.join(data, name);
    if (/^monitor\.sqlite(?:-wal|-shm|-journal)?$/.test(name)) await count(file, monitor);
    else if (/^search\.sqlite(?:-wal|-shm|-journal)?$/.test(name)) await count(file, search);
    else if (["backups", "instruction-backups", "mcp-backups", "hook-backups", "history-recovery"].includes(name))
      await count(file, backups, true);
    else if (name === "pets") await count(file, pets, true);
    else if (name === "space-quarantine") await count(file, quarantine, true);
    else await count(file, other, ["model-checkups", "claude-waits", "diagnostic-probe-home", "protocol-schema"].includes(name));
  }
  return [monitor, search, backups, pets, quarantine, other];
}

function createAppStorage({ data, shell, session }) {
  return async function storage(action) {
    if (action === "open") {
      if (await shell.openPath(data)) throw Error("无法打开应用数据目录。");
    } else if (action === "clearCache") {
      // HTTP cache only. Do not clear storage, cookies, indexes, or any files
      // managed by the collector or by Space Cleanup.
      await session.clearCache();
    } else if (action !== "summary") {
      throw Error("未知的存储操作。");
    }
    const [items, cacheBytes] = await Promise.all([inventory(data), session.getCacheSize()]);
    return { items, cacheBytes };
  };
}

module.exports = { createAppStorage };
