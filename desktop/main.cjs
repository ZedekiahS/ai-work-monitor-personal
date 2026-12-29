const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  Notification,
  shell,
  safeStorage,
  dialog,
  ipcMain,
  powerMonitor,
  screen,
  session,
} = require("electron");
const { spawn, execFile } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { createWidget } = require("./widget.cjs");
const { createPet } = require("./pet.cjs");
const { createAppPreferences } = require("./app-preferences.cjs");
const { createAppStorage } = require("./app-storage.cjs");
const loginFlag = "--aiwm-login-hidden";
const requestedView =
  process.env.AIWM_DEFAULT_VIEW === "widget" ||
  process.argv?.includes("--widget")
    ? "widget"
    : "monitor";
let pendingView = requestedView,
  widget,
  openMonitor;
let win,
  tray,
  child,
  preferences,
  updater,
  secondLaunch = false,
  quitting = false;
function rememberWindow() {
  try {
    preferences?.remember(win);
  } catch {
    recordStartupFailure("WINDOW_STATE_SAVE_FAILED");
  }
}
const launchToken = crypto.randomBytes(32).toString("base64url");
let base = "";
let startupFailure = "",
  startupStage = "DESKTOP_STARTUP",
  collectorSpawnFailed = false;
function recordStartupFailure(code) {
  if (startupFailure) return;
  startupFailure = code;
  // Only internally selected codes are recorded. Never log child output,
  // environment values, commands, credential contents or exception messages.
  try {
    fs.appendFileSync(
      path.join(app.getPath("userData"), "desktop-startup.log"),
      `${new Date().toISOString()} ${code}\n`,
    );
  } catch {}
}
function showStartupFailure() {
  if (process.platform === "darwin" && startupFailure === "CREDENTIAL_DECRYPT_FAILED") {
    // Ad-hoc signed builds change identity on every release, so Keychain asks again after an upgrade.
    dialog.showErrorBox(
      "AI Work Monitor 无法读取钥匙串",
      "本产品用钥匙串里的密钥保护已保存的凭据，但这次没有获得读取权限。如果刚才在系统弹窗中点了「拒绝」，请从访达的「应用程序」重新打开本产品，在弹窗中输入 Mac 登录密码并选择「始终允许」。升级到新版本后系统可能会再询问一次。监控记录和 Codex 会话已保留。",
    );
    app.quit();
    return;
  }
  const entry = process.platform === "darwin"
    ? "访达的「应用程序」"
    : "Windows 开始菜单、桌面快捷方式或文件资源管理器";
  dialog.showErrorBox(
    "AI Work Monitor 未能启动",
    `本机监控服务未能启动。请关闭本产品后，从${entry}重新打开。若仍无法启动，请联系支持并保留启动日志。监控记录和 Codex 会话已保留。`,
  );
  app.quit();
}
// Ask the user's login shell for PATH once; give up quickly if a profile script blocks.
function loginShellPath() {
  const shell = process.env.SHELL && path.isAbsolute(process.env.SHELL) ? process.env.SHELL : "/bin/zsh";
  const mark = "__AIWM_PATH__";
  return new Promise((resolve) => {
    execFile(shell, ["-ilc", `printf '${mark}%s${mark}' "$PATH"`],
      { timeout: 3000, encoding: "utf8", env: { HOME: app.getPath("home"), USER: process.env.USER, SHELL: shell, TERM: "dumb" } },
      (_error, stdout) => {
        const found = new RegExp(mark + "(.*?)" + mark, "s").exec(String(stdout || ""))?.[1] || "";
        resolve(found.split(path.delimiter).filter((dir) => path.isAbsolute(dir)));
      });
  });
}
// Give Windows an explicit identity instead of inheriting the launcher/Electron identity.
const appId = "local.ai.work.monitor";
if (process.platform === "win32")
  app.setAppUserModelId(appId);
const appIcon = path.join(__dirname, "assets", process.platform === "win32" ? "icon.ico" : "icon.png");
if (process.env.AIWM_USER_DATA_DIR)
  app.setPath("userData", path.resolve(process.env.AIWM_USER_DATA_DIR));
else
  app.setPath("userData", path.join(app.getPath("appData"), "ai-work-monitor"));
const ownsSingleInstanceLock = app.requestSingleInstanceLock({
  view: requestedView,
});
if (!ownsSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, _argv, _cwd, data) => {
    if (_argv.includes(loginFlag)) return;
    secondLaunch = true;
    pendingView = data?.view === "widget" ? "widget" : "monitor";
    const opening = pendingView === "widget" ? widget?.show() : openMonitor?.();
    opening?.catch(() => recordStartupFailure("WINDOW_OPEN_FAILED"));
  });
}
// quit() does not stop evaluating this module. Only the lock owner may
// register the ready callback that opens ports and starts the collector.
const ready = ownsSingleInstanceLock ? app.whenReady() : null;
ready
  ?.then(async () => {
    // This narrow guard covers the observed Codex Windows sandbox launcher.
    // It is not a general AppContainer detector or a security boundary.
    if (
      app.isPackaged &&
      process.platform === "win32" &&
      /[\\/]Packages[\\/]sandbox\.[^\\/]+[\\/]AC[\\/]?$/i.test(
        process.env.LOCALAPPDATA || "",
      )
    ) {
      dialog.showErrorBox(
        "请从正常 Windows 入口打开 AI Work Monitor",
        "检测到隔离启动环境，它可能看到不同的本地数据。已停止启动并保留原数据。请从开始菜单、桌面快捷方式或文件资源管理器打开 AI Work Monitor；不会自动覆盖或迁移数据库。",
      );
      app.quit();
      return;
    }
    const root = app.isPackaged
      ? app.getAppPath()
      : path.resolve(__dirname, "..");
    const collectorEnv = { ...process.env };
    let runtime = process.env.AIWM_NODE_EXE || "node";
    if (process.platform === "darwin") {
      if (app.isPackaged && !app.isInApplicationsFolder()) {
        startupStage = "MOVE_TO_APPLICATIONS";
        // Paths outside Applications can be a read-only disk image or a
        // randomized App Translocation copy; hooks would point there later.
        const { response } = await dialog.showMessageBox({
          type: "warning",
          message: "请把 AI Work Monitor 移到「应用程序」",
          detail: "当前是从磁盘映像或下载目录运行的。移动后再开启 Codex Hook 或生成会话引用配置，路径才不会失效。",
          buttons: ["移到「应用程序」", "暂不移动"],
          defaultId: 0,
          cancelId: 1,
        });
        if (response === 0) {
          try {
            if (app.moveToApplicationsFolder()) return; // Electron relaunches the moved copy.
          } catch {
            dialog.showErrorBox("未能移动 AI Work Monitor", "请退出后在访达中把 AI Work Monitor 拖到「应用程序」，再从那里打开。");
          }
        }
        collectorEnv.AIWM_TRANSIENT_INSTALL = "1";
      }
      // Apps started from Finder don't inherit a login shell's PATH, which is
      // where nvm, volta, fnm and similar managers put codex and claude.
      startupStage = "DESKTOP_STARTUP";
      const home = app.getPath("home");
      const searchPath = (collectorEnv.PATH || "/usr/bin:/bin:/usr/sbin:/sbin").split(path.delimiter);
      collectorEnv.PATH = [...new Set([
        ...searchPath.filter(Boolean),
        ...(app.isPackaged ? await loginShellPath() : []),
        path.join(home, ".local", "bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        path.join(home, ".volta", "bin"),
      ])].join(path.delimiter);
      if (app.isPackaged) {
        runtime = process.execPath;
        collectorEnv.ELECTRON_RUN_AS_NODE = "1";
      }
    } else if (app.isPackaged) {
      runtime = path.join(process.resourcesPath, "runtime", "node.exe");
    }
    const data = process.env.AIWM_DATA_DIR
      ? path.resolve(process.env.AIWM_DATA_DIR)
      : app.isPackaged
        ? path.join(app.getPath("userData"), "data")
        : path.join(root, ".data");
    startupStage = "DATA_DIRECTORY_UNAVAILABLE";
    fs.mkdirSync(data, { recursive: true });
    startupStage = "COLLECTOR_SPAWN_FAILED";
    child = spawn(runtime, [path.join(root, "dist", "server", "index.js")], {
      cwd: root,
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: {
        ...collectorEnv,
        AIWM_DATA_DIR: data,
        AIWM_PORT: process.env.AIWM_PORT || "4318",
        AIWM_LAUNCH_TOKEN: launchToken,
        // Only an installed copy can be replaced by a downloaded installer.
        AIWM_UPDATE_CHECK: process.env.AIWM_UPDATE_CHECK || (app.isPackaged ? "1" : "0"),
        NODE_ENV: "production",
      },
    });
    // Only the spawned collector knows which loopback port it actually bound.
    const { promise: listening, resolve: finishStartup } = Promise.withResolvers();
    const startDeadline = () => setTimeout(() => finishStartup(null), 30000);
    let deadline = startDeadline();
    child.on("error", (error) => {
      collectorSpawnFailed = true;
      recordStartupFailure(
        error?.code === "EACCES"
          ? "COLLECTOR_SPAWN_EACCES"
          : error?.code === "ENOENT"
            ? "COLLECTOR_RUNTIME_MISSING"
            : "COLLECTOR_SPAWN_FAILED",
      );
      finishStartup(null);
    });
    child.on("exit", () => {
      if (!quitting) recordStartupFailure("COLLECTOR_EXIT");
      finishStartup(null);
    });
    child.on("message", async (message) => {
      if (message?.type === "database-preparing") {
        // Upgrading a large history can take longer than port binding.
        clearTimeout(deadline);
        return;
      }
      if (message?.type === "database-ready") {
        clearTimeout(deadline);
        deadline = startDeadline();
        return;
      }
      if (message?.type === "listening") {
        const port = message.port;
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          recordStartupFailure("LOCAL_PORT_UNAVAILABLE");
          finishStartup(null);
        } else finishStartup(port);
        return;
      }
      if (message?.type !== "credential-key-request") return;
      let credentialStage = "CREDENTIAL_STORAGE_UNAVAILABLE";
      try {
        if (!(await safeStorage.isAsyncEncryptionAvailable()))
          throw Error("storage-unavailable");
        const file = path.join(data, "credential-key.dpapi"),
          legacy = path.join(data, "credential-key.local");
        let encoded;
        if (fs.existsSync(file)) {
          credentialStage = "CREDENTIAL_DECRYPT_FAILED";
          const decoded = await safeStorage.decryptStringAsync(
            fs.readFileSync(file),
          );
          encoded = decoded.result;
          credentialStage = "CREDENTIAL_WRITE_FAILED";
          if (decoded.shouldReEncrypt)
            fs.writeFileSync(
              file,
              await safeStorage.encryptStringAsync(encoded),
            );
        } else {
          credentialStage = "CREDENTIAL_WRITE_FAILED";
          encoded = (
            fs.existsSync(legacy)
              ? fs.readFileSync(legacy)
              : crypto.randomBytes(32)
          ).toString("base64");
          const sealed = await safeStorage.encryptStringAsync(encoded);
          if ((await safeStorage.decryptStringAsync(sealed)).result !== encoded)
            throw Error("storage-roundtrip");
          fs.writeFileSync(file, sealed, { flag: "wx" });
          if (fs.existsSync(legacy)) fs.unlinkSync(legacy);
        }
        credentialStage = "CREDENTIAL_IPC_FAILED";
        if (child?.connected)
          child.send({ type: "credential-key", key: encoded }, (error) => {
            if (error) {
              recordStartupFailure("CREDENTIAL_IPC_FAILED");
              finishStartup(null);
            }
          });
      } catch {
        recordStartupFailure(credentialStage);
        finishStartup(null);
        if (child?.connected)
          child.send({ type: "credential-key", key: null }, () => {});
      }
    });
    const port = await listening;
    clearTimeout(deadline);
    if (quitting) return;
    if (!port || startupFailure) {
      if (!startupFailure) recordStartupFailure("COLLECTOR_READY_TIMEOUT");
      showStartupFailure();
      return;
    }
    base = `http://127.0.0.1:${port}`;
    const userData = app.getPath("userData");
    preferences = createAppPreferences(userData, recordStartupFailure);
    const storage = createAppStorage({ userData, data, shell, session: session.defaultSession });
    let presentation = false;
    openMonitor = async (page) => {
      if (win) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        if (page) await win.loadURL(base + "/#" + page);
        return;
      }
      const bounds = preferences.windowOptions(screen);
      win = new BrowserWindow({
        ...bounds,
        title: "AI Work Monitor",
        icon: appIcon,
        backgroundColor: "#0b1114",
        autoHideMenuBar: true,
        webPreferences: {
          preload: path.join(__dirname, "preload.cjs"),
          additionalArguments: updater ? ["--aiwm-installed-updates"] : [],
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          zoomMode: "isolated",
          zoomFactor: preferences.get().zoom / 100,
        },
      });
      win.webContents.setWindowOpenHandler(({ url }) => {
        if (
          url === "https://skills.sh/" ||
          /^https:\/\/(github\.com|learn\.chatgpt\.com|developers\.openai\.com|artificialanalysis\.ai|arena\.ai|marginlab\.ai|pelicanscore\.com|www\.modeltool\.cn|modeldial\.com|xqy2006\.github\.io|huggingface\.co|creativecommons\.org)\//.test(
            url,
          )
        )
          void shell.openExternal(url);
        return { action: "deny" };
      });
      win.webContents.on("will-navigate", (event, url) => {
        if (new URL(url).origin !== base) event.preventDefault();
      });
      if (process.platform === "win32" && bounds.x !== undefined) {
        // At 125% scaling Chromium expands constructor bounds by the frame.
        // Apply the saved outer rectangle, compensating for DIP rounding once.
        const { x, y, width, height } = bounds;
        win.setBounds({ x, y, width, height });
        const actual = win.getBounds();
        if (actual.width > width || actual.height > height) {
          win.setBounds({ x, y, width: width - Number(actual.width > width),
            height: height - Number(actual.height > height) });
        }
      }
      if (preferences.maximized()) win.maximize();
      win.on("close", (event) => {
        if (quitting) return;
        event.preventDefault();
        let action = preferences.get().closeAction;
        if (action === "ask") {
          const choice = dialog.showMessageBoxSync(win, {
            type: "question", message: "关闭 AI Work Monitor？",
            buttons: ["收进托盘，继续监控", "退出并停止监控", "取消"],
            defaultId: 0, cancelId: 2, noLink: true,
          });
          if (choice === 2) return;
          action = choice === 1 ? "quit" : "tray";
        }
        if (action === "quit") app.quit();
        else {
          rememberWindow();
          win.hide();
        }
      });
      await win.loadURL(base + "/?launch=" + launchToken + "#" + (page || preferences.startPage()));
    };
    const supportsLogin = app.isPackaged && (process.platform === "win32" ||
      (process.platform === "darwin" && collectorEnv.AIWM_TRANSIENT_INSTALL !== "1"));
    if (supportsLogin) {
      const { createAppUpdater } = require("./app-updater.cjs");
      updater = createAppUpdater({
        userData, current: app.getVersion(), quit: () => app.quit(),
        confirm: async version => {
          const { response } = await dialog.showMessageBox(win, {
            type: "question", message: "更新到 v" + version + "？",
            detail: "请先保存未完成的工作。下载并校验成功后，应用将自动退出、安装并重新启动。",
            buttons: ["更新并重启", "取消"], defaultId: 0, cancelId: 1,
          });
          return response === 0 && !quitting;
        },
      });
      ipcMain.handle("aiwm-update", async (event, action, version) => {
        if (quitting || !win || event.sender !== win.webContents || !widget.trusted(event))
          throw Error("请在本机主窗口中更新应用。");
        return updater.handle(action, version);
      });
    }
    let silent = process.platform === "win32" && process.argv?.includes(loginFlag);
    if (supportsLogin && process.platform === "darwin") {
      try {
        silent = preferences.getSilentLogin() && app.getLoginItemSettings().wasOpenedAtLogin;
      } catch {
        recordStartupFailure("LOGIN_ITEM_READ_FAILED");
      }
    }
    const restoreOverlays = !silent || secondLaunch;
    widget = createWidget({
      electron: require("electron"),
      base,
      launchToken,
      userData: app.getPath("userData"),
      icon: appIcon,
      monitor: () => win,
      showMonitor: openMonitor,
      isQuitting: () => quitting,
      reportError: recordStartupFailure,
    });
    const pet = createPet({
      electron: require("electron"),
      restoreVisible: restoreOverlays && preferences.get().restorePet,
      base,
      launchToken,
      userData: app.getPath("userData"),
      skinFolder: path.join(data, "pets"),
      icon: appIcon,
      monitor: () => win,
      showMonitor: openMonitor,
      isQuitting: () => quitting,
      reportError: recordStartupFailure,
    });
    const showPet = () => pet.show().catch(() => recordStartupFailure("PET_OPEN_FAILED"));
    // Only the installed app may own the user's login entry. Never register
    // electron.exe or a transient macOS disk-image path during development.
    let loginMenu;
    function readLoginItem() {
      const settings = app.getLoginItemSettings();
      let enabled = settings.openAtLogin;
      let silent = preferences.getSilentLogin();
      let note = "";
      if (process.platform === "win32") {
        // openAtLogin alone does not account for Task Manager disabling an entry.
        const own = settings.launchItems.find(item =>
          item.scope === "user" && item.name.toLowerCase() === appId);
        enabled = own?.enabled ?? false;
        silent = own?.args?.includes(loginFlag) ?? false;
        if (settings.launchItems.some(item => item !== own && item.enabled))
          note = "Windows 还有其他启动项会打开本应用，请在系统启动应用中核对。";
        else if (own && !enabled)
          note = "已在 Windows 启动应用中禁用。";
      } else if (settings.status === "requires-approval") {
        note = "请在 macOS 系统设置的「登录项」中允许本应用。";
      }
      if (loginMenu) loginMenu.checked = enabled;
      return { enabled, note, silent };
    }
    function loginItem(value, silent) {
      if (!supportsLogin) {
        if (value === undefined) return null;
        throw Error("请在安装版中设置开机自启。");
      }
      if (value !== undefined && typeof value !== "boolean") throw Error("开机自启参数无效。");
      if (silent !== undefined && (typeof silent !== "boolean" || value !== true))
        throw Error("登录方式无效。");
      const current = readLoginItem();
      if (value === undefined || (current.enabled === value &&
          (silent === undefined || silent === current.silent))) return current;
      // A stale "silent" change must not re-enable a login item disabled by Windows.
      if (silent !== undefined && !current.enabled) throw Error("开机自启已关闭。");
      if (process.platform === "win32") {
        app.setLoginItemSettings({ openAtLogin: value, args: value && silent !== false ? [loginFlag] : [] });
      } else if (silent !== undefined) preferences.setSilentLogin(silent);
      else app.setLoginItemSettings({ openAtLogin: value });
      const result = readLoginItem();
      if (result.enabled !== value || (silent !== undefined && silent !== result.silent))
        throw Error(result.note || "开机自启更改未生效，请检查系统设置。");
      return result;
    }
    ipcMain.handle("aiwm-login-item", async (event, value, silent) => {
      if (!win || event.sender !== win.webContents || !widget.trusted(event))
        throw Error("请在本机主窗口中设置开机自启。");
      return loginItem(value, silent);
    });
    ipcMain.handle("aiwm-app-storage", async (event, action) => {
      if (!win || event.sender !== win.webContents || !widget.trusted(event))
        throw Error("请在本机主窗口中管理存储。");
      return storage(action);
    });
    ipcMain.handle("aiwm-pick-directory", async (event) => {
      if (!win || event.sender !== win.webContents || !widget.trusted(event))
        throw Error("请从本机主窗口选择文件夹。");
      const result = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
      return result.canceled ? null : result.filePaths[0] ?? null;
    });
    const trayIconSize = process.platform === "darwin" ? 18 : 32;
    const icon = nativeImage
      .createFromPath(path.join(__dirname, "assets", "icon.png"))
      .resize({ width: trayIconSize, height: trayIconSize });
    tray = new Tray(icon);
    tray.setToolTip("AI Work Monitor");
    const menu = Menu.buildFromTemplate([
        {
          label: "打开主窗口",
          click: () =>
            openMonitor().catch(() =>
              recordStartupFailure("WINDOW_OPEN_FAILED"),
            ),
        },
        {
          id: "show-widget", label: "显示用量浮窗",
          click: () =>
            widget
              .show()
              .catch(() => recordStartupFailure("WIDGET_OPEN_FAILED")),
        },
        {
          id: "show-pet", label: "显示桌宠",
          click: showPet,
        },
        ...(supportsLogin ? [{
          id: "login-item",
          label: "开机自启",
          type: "checkbox",
          click: (item) => {
            try {
              loginItem(item.checked);
            } catch {
              dialog.showErrorBox("开机自启更改未生效", "请在应用设置中核对开机自启状态。");
            }
            win?.webContents.send("aiwm-login-item-changed");
          },
        }] : []),
        {
          id: "presentation", label: "演示模式", type: "checkbox",
          click: item => changePresentation(item.checked).catch(() => {
            item.checked = presentation;
            dialog.showErrorBox("无法切换演示模式", "请打开应用设置重试。");
          }),
        },
        { type: "separator" },
        {
          label: "退出并停止本产品采集",
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ]);
    const snapshot = () => ({ ...preferences.get(), presentation });
    let switching = false;
    async function changePresentation(value) {
      if (typeof value !== "boolean" || switching) throw Error("演示模式切换失败。");
      if (value === presentation) return;
      switching = true;
      const control = menu.items.find(item => item.id === "presentation");
      control.enabled = false;
      try {
        await Promise.all([widget.setPresentation(value), pet.setPresentation(value)]);
        presentation = value;
        control.checked = value;
        for (const item of menu.items) {
          if (item.id === "show-pet" || item.id === "show-widget") item.enabled = !value;
        }
        win?.webContents.send("aiwm-preferences-changed", snapshot());
      } catch (error) {
        await Promise.allSettled([widget.setPresentation(presentation), pet.setPresentation(presentation)]);
        throw error;
      } finally {
        switching = false;
        control.enabled = true;
      }
    }
    ipcMain.handle("aiwm-app-preferences", async (event, patch) => {
      if (!win || event.sender !== win.webContents || !widget.trusted(event))
        throw Error("请在本机主窗口中管理应用设置。");
      if (patch !== undefined) {
        if (patch && Object.hasOwn(patch, "presentation") && Object.keys(patch).length === 1)
          await changePresentation(patch.presentation);
        else {
          preferences.update(patch);
          if (patch.zoom !== undefined) win.webContents.setZoomFactor(patch.zoom / 100);
        }
      }
      return snapshot();
    });
    loginMenu = menu.items.find(item => item.id === "login-item");
    if (loginMenu) {
      const refreshLoginMenu = () => {
        try {
          readLoginItem();
          loginMenu.enabled = true;
        } catch {
          loginMenu.enabled = false;
          recordStartupFailure("LOGIN_ITEM_READ_FAILED");
        }
      };
      refreshLoginMenu();
      menu.on("menu-will-show", refreshLoginMenu);
    }
    tray.setContextMenu(menu);
    if (pendingView === "widget") await widget.show();
    else if (restoreOverlays) {
      await openMonitor(process.argv?.includes("--app-settings") ? "app-settings" : undefined);
      if (preferences.get().restoreWidget && widget.state().visible) await widget.show();
    }
    if (restoreOverlays && preferences.get().restorePet && pet.state().visible) await showPet();
    updater?.started();
    const showDefaultWindow = () =>
      (requestedView === "widget" ? widget.show() : openMonitor()).catch(() =>
        recordStartupFailure("WINDOW_OPEN_FAILED"),
      );
    tray.on("double-click", showDefaultWindow);
    if (process.platform === "darwin") app.on("activate", showDefaultWindow);
    // Seconds since the last keyboard or mouse input, for rest reminders. Only
    // this number is read; the collector decides whether to use it.
    setInterval(() => {
      try {
        if (child?.connected)
          child.send({ type: "activity", idleSeconds: powerMonitor.getSystemIdleTime() }, () => {});
      } catch {}
    }, 15000).unref();
    const shown = new Set();
    setInterval(async () => {
      if (presentation || switching) return;
      try {
        const r = await fetch(base + "/api/notifications", {
          headers: { Authorization: "Bearer " + launchToken },
          signal: AbortSignal.timeout(1000),
        });
        if (!r.ok || presentation || switching) return;
        const { items } = await r.json();
        for (const item of items) {
          if (presentation || switching) return;
          if (shown.has(item.id)) continue;
          shown.add(item.id);
          if (Notification.isSupported()) {
            new Notification({ title: item.title, body: item.body }).show();
          }
          await fetch(
            base + "/api/notifications/" + encodeURIComponent(item.id) + "/ack",
            {
              method: "POST",
              headers: {
                Authorization: "Bearer " + launchToken,
                "Content-Type": "application/json",
              },
              body: "{}",
            },
          );
        }
      } catch {}
    }, 3000).unref();
  })
  .catch(() => {
    recordStartupFailure(startupStage);
    showStartupFailure();
  });
let collectorStopping = false;
app.on("before-quit", (event) => {
  quitting = true;
  updater?.stop();
  rememberWindow();
  widget?.close();
  if (
    child &&
    !collectorSpawnFailed &&
    child.exitCode === null &&
    child.signalCode === null
  ) {
    event.preventDefault();
    if (collectorStopping) return;
    collectorStopping = true;
    child.once("exit", () => {
      child = null;
      app.quit();
    });
    if (child.connected) child.send({ type: "shutdown" });
  }
});
app.on("window-all-closed", () => {});
