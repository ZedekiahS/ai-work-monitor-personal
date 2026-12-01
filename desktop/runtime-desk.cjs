const { randomUUID } = require("node:crypto");
const { RuntimeManager } = require("./runtime-manager.cjs");

function createRuntimeDesk({ electron, runtime, stateRoot, mainWindow, trusted, makeManager = options => new RuntimeManager(options) }) {
  const { BrowserWindow, dialog, ipcMain, safeStorage } = electron;
  const windows = new Map();
  let closed = false, choosing = false;
  const closeWindow = id => {
    const win = windows.get(id);
    if (win && !win.isDestroyed()) win.destroy();
    windows.delete(id);
  };
  const manager = makeManager({ runtime, stateRoot, safeStorage, onUnavailable: closeWindow });
  const canControl = event => !closed && mainWindow() && event.sender === mainWindow().webContents && trusted(event);
  const handle = (name, callback) => ipcMain.handle("aiwm-runtime-" + name, async (event, id) => {
    if (!canControl(event)) throw Error("请从本机主窗口使用运行台。");
    return callback(event, id);
  });
  handle("list", () => manager.list());
  handle("start", async event => {
    if (choosing) return;
    choosing = true;
    try {
      const picked = await dialog.showOpenDialog(mainWindow(), {
        title: "选择 AI Work Monitor 源码或安装目录", properties: ["openDirectory"],
      });
      if (picked.canceled || !picked.filePaths.length || !canControl(event)) return;
      const target = await manager.prepare(picked.filePaths[0]);
      const answer = await dialog.showMessageBox(mainWindow(), {
        type: "question", title: "启动本地实例", message: "运行这个目录里的 AI Work Monitor？",
        detail: target.root + "\n\n将执行该版本的本机代码，并为此实例使用独立的 Monitor 数据目录。请选择你信任的构建。",
        buttons: ["取消", "启动实例"], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (answer.response === 1 && canControl(event)) await manager.start(target);
    } finally { choosing = false; }
  });
  handle("restart", async (_event, id) => { await manager.restart(id); });
  handle("stop", async (_event, id) => { await manager.stop(id); });
  handle("open", async (_event, id) => {
    const { base, url } = manager.openTarget(id);
    const previous = windows.get(id);
    if (previous && !previous.isDestroyed()) {
      if (previous.isMinimized()) previous.restore();
      previous.show();
      previous.focus();
      return;
    }
    // Loopback cookies are shared across ports. Each preview gets its own
    // memory-only session and no bridge to the host desktop.
    const win = new BrowserWindow({
      width: 1240, height: 820, autoHideMenuBar: true, title: "AI Work Monitor · 本地实例",
      webPreferences: { partition: "runtime-" + randomUUID(), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    windows.set(id, win);
    win.on("closed", () => { if (windows.get(id) === win) windows.delete(id); });
    const contents = win.webContents;
    const inPreview = address => { try { return new URL(address).origin === base; } catch { return false; } };
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event, address) => { if (!inPreview(address)) event.preventDefault(); });
    contents.session.setPermissionRequestHandler((_contents, _permission, done) => done(false));
    contents.session.webRequest.onBeforeRequest((details, done) => done({ cancel: !inPreview(details.url) }));
    try {
      await win.loadURL(url);
    } catch {
      if (!win.isDestroyed()) win.destroy();
      // Electron errors can include the authenticated launch URL.
      throw Error("实例窗口加载失败，请刷新状态后重试。");
    }
  });
  return {
    async close() {
      closed = true;
      for (const id of windows.keys()) closeWindow(id);
      await manager.close();
    },
  };
}
module.exports = { createRuntimeDesk };
