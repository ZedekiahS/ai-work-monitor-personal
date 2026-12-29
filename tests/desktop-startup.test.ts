import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import vm from "node:vm";
import test from "node:test";

const source = fs.readFileSync(
  new URL("../desktop/main.cjs", import.meta.url),
  "utf8",
);
const redirected =
  "C:\\Users\\tester\\AppData\\Local\\Packages\\sandbox.{12345678-1234-1234-1234-123456789abc}\\AC";
type Fault = "spawn" | "exit" | "credentials" | "silent" | "none";
type LoginItem = { name: string; scope: string; enabled: boolean; args?: string[] };
type LoginMenu = { checked: boolean; click(item: { checked: boolean }): void };

async function runStartup(
  options: {
    localAppData?: string;
    packaged?: boolean;
    platform?: string;
    fault?: Fault;
    ownsLock?: boolean;
    portOccupied?: boolean;
    requestedPort?: number;
    reportedPort?: number;
    slowDatabase?: boolean;
    secondInstance?: boolean;
    minimized?: boolean;
    widgetDefault?: boolean;
    widgetSecond?: boolean;
    petVisible?: boolean;
    widgetPage?: string;
    activate?: boolean;
    outsideApplications?: boolean;
    moveChoice?: 0 | 1;
    shellPath?: string;
    login?: { openAtLogin: boolean; launchItems?: LoginItem[]; status?: string; wasOpenedAtLogin?: boolean };
    loginHidden?: boolean;
    appSettings?: boolean;
    prefs?: Record<string, unknown>;
    closeChoice?: number;
    notification?: boolean;
    widgetVisible?: boolean;
    loginFault?: "read" | "write" | "ignored";
  } = {},
) {
  const actions: string[] = [];
  const openedPages: string[] = [];
  const openedOrigins: string[] = [];
  const requestOrigins: string[] = [];
  let widgetBase: string | undefined, preferredPort: string | undefined;
  let collectorCommand: string | undefined, collectorEnv: Record<string, string> = {};
  const mac = options.platform === "darwin";
  const resources = mac ? "/Applications/AI Work Monitor.app/Contents/Resources" : "C:\\Product\\resources";
  const hostPath = mac ? path.posix : path.win32;
  let monitorContents: unknown;
  let loginItem: ((event: { sender: unknown; trusted: boolean }, value?: unknown, silent?: boolean) =>
    Promise<{ enabled: boolean; note?: string; silent?: boolean } | null>) | undefined;
  const handles = new Map<string, Function>();
  let mainWindow: Window | undefined;
  let windowOptions: any;
  let loginMenu: LoginMenu | undefined;
  const loginWrites: boolean[] = [];
  const login = options.login ?? { openAtLogin: false, launchItems: [] };
  let pickDirectory: ((event: { sender: unknown; trusted: boolean }) => Promise<string | null>) | undefined;
  let openLink: ((request: { url: string }) => { action: string }) | undefined;
  const externalLinks: string[] = [];
  let sendActivity: (() => void) | undefined;
  const sent: unknown[] = [];
  let pollNotifications: (() => Promise<void>) | undefined;
  let openFromWidget: ((page: string) => Promise<void>) | undefined;
  const errors: { title: string; message: string }[] = [];
  const writes: { file: string; value: string }[] = [];
  let readyRegistrations = 0;
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    exitCode: null as number | null,
    signalCode: null as string | null,
    send: (message: unknown, callback?: (error: unknown) => void) => {
      sent.push(message);
      callback?.(null);
    },
  });
  const app = Object.assign(new EventEmitter(), {
    isPackaged: options.packaged ?? true,
    getVersion: () => "0.2.6",
    setAppUserModelId() {},
    setPath() {},
    requestSingleInstanceLock: () => options.ownsLock ?? true,
    getAppPath: () => hostPath.join(resources, "app"),
    getPath: (key: string) => mac
      ? (key === "home" ? "/Users/tester" : "/Users/tester/Library/Application Support/ai-work-monitor")
      : "C:\\Users\\tester\\AppData\\Roaming\\ai-work-monitor",
    getLoginItemSettings() {
      if (options.loginFault === "read") throw Error("read failure");
      return login;
    },
    isInApplicationsFolder: () => !options.outsideApplications,
    moveToApplicationsFolder: () => { actions.push("move-to-applications"); return true; },
    setLoginItemSettings({ openAtLogin, args }: { openAtLogin: boolean; args?: string[] }) {
      loginWrites.push(openAtLogin);
      if (options.loginFault === "write") throw Error("write failure");
      if (options.loginFault === "ignored") return;
      login.openAtLogin = openAtLogin;
      if (!mac) login.launchItems = openAtLogin
        ? [{ name: "local.ai.work.monitor", scope: "user", enabled: true, args }] : [];
    },
    quit: () => actions.push("quit"),
    whenReady: () => ({
      then(callback: () => Promise<void>) {
        readyRegistrations++;
        startup = Promise.resolve().then(callback);
        return startup;
      },
    }),
  });
  let startup: Promise<void> = Promise.resolve();
  class Window extends EventEmitter {
    webContents = { setWindowOpenHandler(handler: NonNullable<typeof openLink>) { openLink = handler; }, on() {},
      getURL: () => "http://127.0.0.1:4318/" + openedPages.at(-1),
      setZoomFactor: (factor: number) => actions.push("zoom:" + factor),
      send(channel: string) { actions.push(channel); } };
    constructor(opts: unknown) {
      super();
      mainWindow = this;
      windowOptions = opts;
      monitorContents = this.webContents;
      actions.push("window:new");
    }
    async loadURL(url: string) {
      openedPages.push(new URL(url).hash);
      openedOrigins.push(new URL(url).origin);
      actions.push("window:load");
    }
    show() {
      actions.push("window:show");
    }
    hide() { actions.push("window:hide"); }
    setBounds(bounds: { width: number; height: number }) { actions.push("bounds:" + bounds.width + "x" + bounds.height); }
    getBounds() { return { width: windowOptions.width, height: windowOptions.height + 1 }; }
    maximize() { actions.push("window:maximize"); }
    isMaximized() { return false; }
    isDestroyed() { return false; }
    getNormalBounds() { return { x: 100, y: 80, width: 1080, height: 720 }; }
    focus() {
      actions.push("window:focus");
    }
    isMinimized() {
      return options.minimized ?? false;
    }
    restore() {
      actions.push("window:restore");
    }
  }
  class Tray extends EventEmitter {
    constructor() {
      super();
      actions.push("tray:new");
    }
    setToolTip() {}
    setContextMenu(menu: { items: (LoginMenu & { id: string })[] }) {
      loginMenu = menu.items.find(item => item.id === "login-item");
    }
  }
  const mockedFs = {
    mkdirSync: () => actions.push("fs:mkdir"),
    existsSync: (file: string) => file.endsWith("app-preferences.json") ? !!options.prefs :
      options.fault === "credentials" && file.endsWith("credential-key.dpapi"),
    renameSync() {},
    readFileSync: (file: string) => {
      if (file.endsWith("app-preferences.json")) return JSON.stringify(options.prefs);
      actions.push("fs:read");
      return Buffer.from("PRIVATE_CIPHERTEXT_DO_NOT_LOG");
    },
    writeFileSync: (file: string, value: unknown) =>
      writes.push({ file, value: String(value) }),
    appendFileSync: (file: string, value: unknown) =>
      writes.push({ file, value: String(value) }),
    unlinkSync: () => actions.push("fs:unlink"),
  };
  const context = {
    require(name: string) {
      if (name === "./app-updater.cjs") return {
        createAppUpdater: () => ({
          started: () => actions.push("update:ready"),
          stop: () => actions.push("update:stop"),
          handle: (action: string) => actions.push("update:" + action),
        }),
      };
      if (name === "./app-preferences.cjs") {
        const mod = { exports: {} };
        vm.runInNewContext(fs.readFileSync(new URL("../desktop/app-preferences.cjs", import.meta.url), "utf8"),
          { module: mod, require: context.require });
        return mod.exports;
      }
      if (name === "./app-storage.cjs") return {
        createAppStorage: () => (action: string) => actions.push("storage:" + action),
      };
      if (name === "./widget.cjs") return {
        createWidget: ({ showMonitor, base }: { showMonitor: (page: string) => Promise<void>; base: string }) => {
          openFromWidget = showMonitor;
          widgetBase = base;
          return { state: () => ({ visible: options.widgetVisible }), show: async () => { actions.push("widget:show"); }, close() {},
            setPresentation: (on: boolean) => actions.push("widget:present:" + on),
            trusted: (event: { trusted: boolean }) => event.trusted };
        },
      };
      if (name === "./pet.cjs") return {
        createPet: () => ({ state: () => ({ visible: options.petVisible ?? false }), show: async () => { actions.push("pet:show"); },
          setPresentation: (on: boolean) => actions.push("pet:present:" + on) }),
      };
      if (name === "electron")
        return {
          app,
          screen: {
            getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
            getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }),
          },
          session: { defaultSession: {} },
          BrowserWindow: Window,
          Tray,
          Menu: { buildFromTemplate: (items: unknown) => Object.assign(new EventEmitter(), { items }) },
          nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
          Notification: { isSupported: () => false },
          powerMonitor: { getSystemIdleTime: () => 7 },
          shell: { openExternal(url: string) { externalLinks.push(url); } },
          ipcMain: { handle(channel: string, handler: NonNullable<typeof pickDirectory>) {
            handles.set(channel, handler);
            if (channel === "aiwm-pick-directory") pickDirectory = handler;
            if (channel === "aiwm-login-item") loginItem = handler as unknown as typeof loginItem;
          } },
          dialog: {
            showMessageBoxSync: () => options.closeChoice ?? 2,
            showOpenDialog: async () => ({ canceled: false, filePaths: ["C:\\demo"] }),
            showErrorBox: (title: string, message: string) =>
              errors.push({ title, message }),
            showMessageBox: async () => { actions.push("dialog:move"); return { response: options.moveChoice ?? 1 }; },
          },
          safeStorage: {
            isAsyncEncryptionAvailable: async () => true,
            decryptStringAsync: async () => {
              throw new Error("PRIVATE_CREDENTIAL_ERROR_DO_NOT_LOG");
            },
            encryptStringAsync: async () => Buffer.from("sealed"),
          },
        };
      if (name === "node:child_process")
        return {
          execFile: (_file: string, _args: string[], _options: unknown, callback: (error: unknown, stdout: string) => void) => {
            actions.push("login-shell");
            queueMicrotask(() => callback(null, "noise\n__AIWM_PATH__" + (options.shellPath ?? "") + "__AIWM_PATH__"));
          },
          spawn: (exe: string, _args: string[], { env }: { env: Record<string, string> }) => {
            actions.push("spawn");
            collectorCommand = exe;
            collectorEnv = env;
            preferredPort = env.AIWM_PORT;
            queueMicrotask(() => {
              if (options.fault === "spawn") {
                child.emit("error", Object.assign(new Error("PRIVATE_SPAWN_COMMAND_DO_NOT_LOG"), { code: "EACCES" }));
                return;
              }
              if (options.slowDatabase) child.emit("message", { type: "database-preparing" });
              if (options.fault === "exit") {
                child.exitCode = 7;
                child.connected = false;
                child.emit("exit", 7, null);
                return;
              }
              if (options.fault === "credentials") {
                child.emit("message", { type: "credential-key-request" });
                return;
              }
              const bound = () => {
                if (options.fault === "silent") return;
                actions.push("collector:listening");
                const port = options.reportedPort ?? (options.portOccupied ? 53001 : Number(env.AIWM_PORT));
                child.emit("message", { type: "listening", port });
              };
              if (options.slowDatabase) {
                // Stand in for a migration lasting past the original deadline.
                setImmediate(() => {
                  child.emit("message", { type: "database-ready" });
                  bound();
                });
              } else bound();
            });
            return child;
          },
        };
      if (name === "node:fs") return mockedFs;
      if (name === "node:path") return hostPath;
      if (name === "node:crypto") return crypto;
      throw new Error("Unexpected import " + name);
    },
    process: {
      argv: options.loginHidden ? ["--aiwm-login-hidden"] : options.appSettings ? ["--app-settings"] : [],
      platform: options.platform ?? "win32",
      resourcesPath: resources,
      execPath: mac ? "/Applications/AI Work Monitor.app/Contents/MacOS/AI Work Monitor" : "C:\\Product\\Monitor.exe",
      env: {
        ...(mac && { PATH: "/custom/bin:/usr/bin:/bin:/usr/local/bin" }),
        LOCALAPPDATA:
          options.localAppData ?? "C:\\Users\\tester\\AppData\\Local",
        PRIVATE_ENV_DO_NOT_LOG: "PRIVATE_SECRET_DO_NOT_LOG",
        AIWM_PORT: options.requestedPort?.toString(),
        AIWM_DEFAULT_VIEW: options.widgetDefault ? "widget" : "monitor",
      },
    },
    __dirname: hostPath.join(resources, "app", "desktop"),
    Buffer,
    URL,
    AbortSignal,
    Date,
    console,
    setTimeout: (callback: () => void) => setImmediate(callback),
    clearTimeout: clearImmediate,
    setInterval: (callback: () => Promise<void>, ms: number) => {
      if (ms === 15000) sendActivity = callback;
      else pollNotifications = callback;
      return { unref() {} };
    },
    async fetch(url: string) {
      actions.push("fetch");
      requestOrigins.push(new URL(url).origin);
      return {
        ok: !options.fault || options.fault === "none",
        json: async () => ({ items: options.notification ? [{ id: 42 }] : [] }),
      };
    },
  };
  vm.runInNewContext(source, context, { filename: "desktop/main.cjs" });
  // main.cjs handles rejected startup promises in its own catch; let that run
  // before inspecting the outcome instead of treating it as a harness error.
  await startup.catch(() => {});
  await Promise.resolve();
  if (options.secondInstance) app.emit("second-instance", {}, [], "", { view: options.widgetSecond ? "widget" : "monitor" });
  if (options.activate) app.emit("activate");
  if (options.widgetPage) await openFromWidget?.(options.widgetPage);
  if (!options.notification) await pollNotifications?.();
  sendActivity?.();
  return { sent, actions, openedPages, openedOrigins, requestOrigins, preferredPort, widgetBase, errors, writes, readyRegistrations,
    monitorContents, pickDirectory, openLink, externalLinks, collectorCommand, collectorEnv,
    loginItem, loginWrites, loginMenu, handles, mainWindow, windowOptions, pollNotifications };
}

test("login preference changes only on explicit action, mirrors tray and rejects other frames", async () => {
  const { loginItem, loginWrites, loginMenu, monitorContents, actions } = await runStartup({ secondInstance: true });
  assert.ok(loginItem && loginMenu);
  const event = { sender: monitorContents, trusted: true };
  assert.equal((await loginItem(event))?.enabled, false);
  await assert.rejects(loginItem({ sender: {}, trusted: true }, true));
  await assert.rejects(loginItem({ ...event, trusted: false }, true));
  for (const value of ["true", 1, null, { path: "other" }]) await assert.rejects(loginItem(event, value));
  assert.deepEqual(loginWrites, []);
  assert.equal((await loginItem(event, true))?.enabled, true);
  assert.equal(loginMenu.checked, true);
  assert.equal((await loginItem(event, false))?.enabled, false);
  assert.equal(loginMenu.checked, false);
  loginMenu.checked = true;
  loginMenu.click(loginMenu);
  assert.ok(actions.includes("aiwm-login-item-changed"));
  assert.equal((await loginItem(event))?.enabled, true);
  assert.deepEqual(loginWrites, [true, false, true]);
});

test("Windows respects a disabled startup entry and distinguishes other enabled entries", async () => {
  const ours = { name: "local.ai.work.monitor", scope: "user", enabled: false };
  const login = { openAtLogin: true, launchItems: [ours, { ...ours, scope: "machine", enabled: true }] };
  const { loginItem, loginMenu, monitorContents, loginWrites } = await runStartup({ login });
  assert.ok(loginItem && loginMenu);
  const event = { sender: monitorContents, trusted: true };
  assert.equal(loginMenu.checked, false);
  const state = await loginItem(event);
  assert.equal(state?.enabled, false);
  assert.match(state?.note ?? "", /其他/);
  ours.enabled = true;
  assert.equal((await loginItem(event))?.enabled, true);
  assert.equal(loginMenu.checked, true);
  assert.deepEqual(loginWrites, []);
});

test("startup remains usable on login-item errors and the tray never claims a failed write", async () => {
  for (const loginFault of ["read", "ignored", "write"] as const) {
    const r = await runStartup({ loginFault });
    assert.ok(r.loginItem && r.loginMenu);
    assert.deepEqual(r.errors, []);
    assert.ok(r.actions.includes("window:load"));
    const event = { sender: r.monitorContents, trusted: true };
    await assert.rejects(r.loginItem(event, true));
    if (loginFault === "read") assert.deepEqual(r.loginWrites, []);
    else {
      r.loginMenu.checked = true;
      r.loginMenu.click(r.loginMenu);
      assert.equal(r.loginMenu.checked, false);
      assert.equal(r.errors.length, 1);
    }
  }
});

test("macOS reports required approval and uninstalled builds cannot register themselves", async () => {
  const mac = await runStartup({ platform: "darwin", login: { openAtLogin: false, status: "requires-approval" } });
  assert.match((await mac.loginItem!({ sender: mac.monitorContents, trusted: true }))?.note ?? "", /系统设置/);
  for (const options of [{ packaged: false }, { platform: "darwin", outsideApplications: true }, { platform: "linux" }]) {
    const r = await runStartup(options);
    const event = { sender: r.monitorContents, trusted: true };
    assert.equal(await r.loginItem!(event), null);
    await assert.rejects(r.loginItem!(event, true));
    assert.deepEqual(r.loginWrites, []);
  }
});

test("packaged macOS uses its embedded Node, Finder search paths, and restores the monitor from the Dock", async () => {
  const result = await runStartup({ platform: "darwin", activate: true,
    shellPath: "/Users/tester/.nvm/versions/node/v24.1.0/bin:relative:/usr/bin" });
  assert.deepEqual(result.errors, []);
  assert.equal(result.collectorCommand, "/Applications/AI Work Monitor.app/Contents/MacOS/AI Work Monitor");
  assert.equal(result.collectorEnv.ELECTRON_RUN_AS_NODE, "1");
  assert.deepEqual(result.collectorEnv.PATH.split(":"), ["/custom/bin", "/usr/bin", "/bin", "/usr/local/bin",
    "/Users/tester/.nvm/versions/node/v24.1.0/bin", "/Users/tester/.local/bin", "/opt/homebrew/bin", "/Users/tester/.volta/bin"]);
  assert.equal(result.collectorEnv.AIWM_TRANSIENT_INSTALL, undefined);
  assert.ok(!result.actions.includes("dialog:move"));
  assert.equal(result.actions.filter(a => a === "window:new").length, 1);
  assert.ok(result.actions.includes("window:focus"));
  const windows = await runStartup();
  assert.equal(windows.collectorCommand, "C:\\Product\\resources\\runtime\\node.exe");
  assert.equal(windows.collectorEnv.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(windows.collectorEnv.AIWM_UPDATE_CHECK, "1");
  assert.equal((await runStartup({ packaged: false })).collectorEnv.AIWM_UPDATE_CHECK, "0");
  const failed = await runStartup({ platform: "darwin", fault: "spawn" });
  assert.match(failed.errors[0].message, /访达/);
});

test("the desktop app sends the system idle time to the collector", async () => {
  const { sent } = await runStartup();
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ type: "activity", idleSeconds: 7 }]);
});

test("macOS outside Applications offers a move and marks the install transient when declined", async () => {
  const declined = await runStartup({ platform: "darwin", outsideApplications: true, moveChoice: 1 });
  assert.deepEqual(declined.errors, []);
  assert.ok(declined.actions.includes("dialog:move"));
  assert.equal(declined.collectorEnv.AIWM_TRANSIENT_INSTALL, "1");
  const moved = await runStartup({ platform: "darwin", outsideApplications: true, moveChoice: 0 });
  assert.ok(moved.actions.includes("move-to-applications"));
  assert.ok(!moved.actions.includes("spawn"));
  const dev = await runStartup({ platform: "darwin", packaged: false, outsideApplications: true });
  assert.ok(!dev.actions.includes("dialog:move") && !dev.actions.includes("login-shell"));
});

test("macOS explains a refused Keychain prompt instead of the generic startup failure", async () => {
  const mac = await runStartup({ platform: "darwin", fault: "credentials" });
  assert.equal(mac.errors.length, 1);
  assert.match(mac.errors[0].message, /始终允许/);
  assert.doesNotMatch(mac.errors[0].message, /PRIVATE/);
  const windows = await runStartup({ fault: "credentials" });
  assert.doesNotMatch(windows.errors[0].message, /钥匙串/);
});

test("Skills folder picker accepts only the trusted main window and discovery opens the directory homepage", async () => {
  const { monitorContents, pickDirectory, openLink, externalLinks } = await runStartup();
  assert.ok(pickDirectory && openLink && monitorContents);
  assert.equal(await pickDirectory({ sender: monitorContents, trusted: true }), "C:\\demo");
  await assert.rejects(pickDirectory({ sender: {}, trusted: true }));
  await assert.rejects(pickDirectory({ sender: monitorContents, trusted: false }));
  for (const url of ["https://skills.sh/", "https://skills.sh.example/", "https://skills.sh/unrelated"]) {
    assert.equal(openLink({ url }).action, "deny");
  }
  assert.deepEqual(externalLinks, ["https://skills.sh/"]);
});

test("desktop starts at My Tools and a widget shortcut opens the requested Monitor page", async () => {
  const normal = await runStartup({ secondInstance: true, widgetPage: "overview" });
  assert.deepEqual(normal.openedPages, ["#home", "#overview"]);
  const floating = await runStartup({ widgetDefault: true, widgetPage: "live" });
  assert.deepEqual(floating.openedPages, ["#live"]);
});

for (const portOccupied of [false, true]) {
  test(`duplicate launch with ${portOccupied ? "occupied" : "free"} port quits without scheduling startup or touching collector data`, async () => {
    const result = await runStartup({ ownsLock: false, portOccupied });
    assert.deepEqual(result.actions, ["quit"]);
    assert.equal(result.readyRegistrations, 0);
    assert.equal(result.writes.length, 0);
    assert.equal(result.errors.length, 0);
  });
}

test("standalone widget starts only the shared collector and floating window; Monitor reuses it", async () => {
  const result = await runStartup({ widgetDefault: true, secondInstance: true });
  assert.equal(result.actions.filter(v => v === 'spawn').length, 1);
  assert.equal(result.actions.filter(v => v === 'widget:show').length, 1);
  assert.equal(result.actions.filter(v => v === 'window:new').length, 1, 'Monitor window is created only when second instance requests it');
});
test("widget request to running Monitor opens widget without another collector", async () => {
  const result = await runStartup({ secondInstance: true, widgetSecond: true });
  assert.equal(result.actions.filter(v => v === 'spawn').length, 1);
  assert.equal(result.actions.filter(v => v === 'window:new').length, 1);
  assert.equal(result.actions.filter(v => v === 'widget:show').length, 1);
});

test("desktop and widget always use the port announced by the shared collector", async () => {
  for (const requestedPort of [undefined, 4321]) {
    for (const portOccupied of [false, true]) {
      const result = await runStartup({ requestedPort, portOccupied, widgetDefault: true, secondInstance: true, widgetPage: "overview" });
      const origin = "http://127.0.0.1:" + (portOccupied ? 53001 : requestedPort ?? 4318);
      assert.equal(result.preferredPort, String(requestedPort ?? 4318));
      assert.equal(result.widgetBase, origin);
      assert.deepEqual(result.openedOrigins, [origin, origin]);
      assert.deepEqual(result.requestOrigins, [origin]);
      assert.equal(result.actions.filter(a => a === "spawn").length, 1);
    }
  }
});

test("no launch credential is sent before a valid bound port arrives", async () => {
  for (const options of [{ fault: "silent" as const }, { reportedPort: 0 }, { reportedPort: 65536 }]) {
    const result = await runStartup(options);
    assert.deepEqual(result.openedOrigins, []);
    assert.deepEqual(result.requestOrigins, []);
    assert.equal(result.errors.length, 1);
    assert.match(result.writes[0].value, options.fault ? /COLLECTOR_READY_TIMEOUT/ : /LOCAL_PORT_UNAVAILABLE/);
  }
});

test("a slow history upgrade does not exhaust the port deadline, but a silent collector still times out after it", async () => {
  const upgraded = await runStartup({ slowDatabase: true, portOccupied: true });
  assert.deepEqual(upgraded.errors, []);
  assert.deepEqual(upgraded.openedOrigins, ["http://127.0.0.1:53001"]);
  const silent = await runStartup({ slowDatabase: true, fault: "silent" });
  assert.deepEqual(silent.openedOrigins, []);
  assert.match(silent.writes[0].value, /COLLECTOR_READY_TIMEOUT/);
});

for (const minimized of [false, true]) {
  test(`existing ${minimized ? "minimized" : "visible"} window receives second-instance and regains focus`, async () => {
    const result = await runStartup({ secondInstance: true, minimized });
    assert.equal(result.readyRegistrations, 1);
    assert.equal(result.actions.filter((v) => v === "spawn").length, 1);
    assert.equal(result.actions.filter((v) => v === "window:new").length, 1);
    assert.equal(result.actions.filter((v) => v === "tray:new").length, 1);
    assert.deepEqual(
      result.actions.filter((v) =>
        ["window:restore", "window:show", "window:focus"].includes(v),
      ),
      minimized
        ? ["window:restore", "window:show", "window:focus"]
        : ["window:show", "window:focus"],
    );
    assert.equal(result.errors.length, 0);
  });
}

test("packaged Windows sandbox entry stops before any port, data or collector operation", async () => {
  const result = await runStartup({ localAppData: redirected });
  assert.deepEqual(
    result.actions,
    ["quit"],
    "must not open a port, create data, spawn or load a window",
  );
  assert.equal(result.writes.length, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].message, /隔离/);
  assert.match(result.errors[0].message, /开始菜单|桌面|文件资源管理器/);
  assert.match(result.errors[0].message, /保留/);
});

test("ordinary user, other packages, development and non-Windows entries retain normal ready flow", async () => {
  for (const options of [
    {},
    {
      localAppData:
        "C:\\Users\\tester\\AppData\\Local\\Packages\\Microsoft.Example\\AC",
    },
    {
      localAppData:
        "C:\\Users\\tester\\AppData\\Local\\Packages\\sandbox.demo\\LocalCache",
    },
    { localAppData: redirected, packaged: false },
    { localAppData: redirected, platform: "darwin" },
  ]) {
    const result = await runStartup(options);
    assert.equal(result.errors.length, 0, JSON.stringify(options));
    assert.ok(result.actions.includes("collector:listening"));
    assert.ok(result.actions.includes("spawn"));
    assert.ok(result.actions.includes("window:load"));
  }
});

for (const [fault, code] of [
  ["spawn", "COLLECTOR_SPAWN_EACCES"],
  ["exit", "COLLECTOR_EXIT"],
  ["credentials", "CREDENTIAL_DECRYPT_FAILED"],
] as const) {
  test(`startup ${fault} failure gives a customer action and keeps a safe code only in diagnostics`, async () => {
    const result = await runStartup({ fault, slowDatabase: true });
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0].message, /本机监控服务未能启动.*联系支持/);
    assert.doesNotMatch(result.errors[0].message, new RegExp(code));
    assert.ok(!result.actions.includes("window:load"));
    const diagnostics = result.writes
      .filter((v) => v.file.endsWith("desktop-startup.log"))
      .map((v) => v.value)
      .join("\n");
    assert.match(diagnostics, new RegExp(code));
    assert.doesNotMatch(
      diagnostics + result.errors[0].message,
      /PRIVATE_|Bearer|AIWM_LAUNCH_TOKEN|credential-key\.dpapi/,
    );
    assert.ok(
      result.actions.filter((v) => v === "fetch").length < 150,
      "failures must not wait for the entire generic timeout",
    );
  });
}

test("pets left on the desktop come back with the app, and stay away otherwise", async () => {
  assert.ok((await runStartup({ petVisible: true })).actions.includes("pet:show"));
  assert.ok(!(await runStartup()).actions.includes("pet:show"));
});

test("a silent login suppresses all windows but a manual launch always opens the monitor", async () => {
  const visible = { petVisible: true, widgetVisible: true };
  for (const login of [{ loginHidden: true },
    { platform: "darwin", login: { openAtLogin: true, wasOpenedAtLogin: true } }]) {
    const silent = await runStartup({ ...visible, ...login });
    assert.ok(silent.actions.includes("tray:new"));
    assert.ok(!silent.actions.some(s => /^(window|pet|widget):/.test(s)));
    assert.deepEqual(silent.loginWrites, []);
    const later = await runStartup({ ...visible, ...login, secondInstance: true });
    assert.deepEqual(later.openedPages, ["#home"]);
    assert.equal(later.actions.filter(a => a === "spawn").length, 1);
  }
  const old = await runStartup({ ...visible, login: { openAtLogin: true, launchItems: [
    { name: "local.ai.work.monitor", scope: "user", enabled: true, args: [] },
  ] } });
  const event = { sender: old.monitorContents, trusted: true };
  assert.equal((await old.loginItem!(event))?.silent, false);
  assert.deepEqual(old.loginWrites, []);
  assert.equal((await old.loginItem!(event, true, true))?.silent, true);
  assert.equal((await old.loginItem!(event, true, false))?.silent, false);
  await old.loginItem!(event, false);
  await assert.rejects(old.loginItem!(event, true, true));
  assert.deepEqual(old.loginWrites, [true, true, false]);
  assert.equal((await old.loginItem!(event, true))?.silent, true);
  const normal = await runStartup({ ...visible, prefs: { restorePet: false, restoreWidget: false } });
  assert.deepEqual(normal.openedPages, ["#home"]);
  assert.ok(!normal.actions.includes("pet:show") && !normal.actions.includes("widget:show"));
});

test("desktop restores only a page id, clamps detached displays and scopes zoom to the monitor", async () => {
  const prefs = { startPage: "last", lastPage: "space", zoom: 125,
    placement: { bounds: { x: -2500, y: 750, width: 1100, height: 900 }, maximized: true } };
  const r = await runStartup({ prefs });
  assert.deepEqual(r.openedPages, ["#space"]);
  assert.equal(r.windowOptions.x, 0);
  assert.equal(r.windowOptions.y, 0);
  assert.equal(r.windowOptions.height, 800);
  assert.deepEqual(r.actions.filter(a => a.startsWith("bounds:")), ["bounds:1100x800", "bounds:1100x799"]);
  assert.equal(r.windowOptions.webPreferences.zoomMode, "isolated");
  assert.equal(r.windowOptions.webPreferences.zoomFactor, 1.25);
  assert.ok(r.actions.includes("window:maximize"));
  const bad = await runStartup({ prefs: { ...prefs, lastPage: "live?session=secret", rememberWindow: false } });
  assert.deepEqual(bad.openedPages, ["#home"]);
  assert.equal(bad.windowOptions.x, undefined);
  assert.ok(!bad.actions.includes("window:maximize"));
  assert.deepEqual((await runStartup({ prefs: { ...prefs, hiddenTools: ["space"] } })).openedPages, ["#home"]);
  assert.deepEqual((await runStartup({ prefs: { startPage: "overview" } })).openedPages, ["#overview"]);
  const once = await runStartup({ prefs: { startPage: "overview" }, appSettings: true });
  assert.deepEqual(once.openedPages, ["#app-settings"]);
  assert.deepEqual(once.writes, []);
});

test("close actions ask, cancel, quit or keep monitoring, saving no sensitive URL parameters", async () => {
  for (const [closeAction, closeChoice, expected] of [
    ["tray", 1, "window:hide"], ["quit", 0, "quit"], ["ask", 0, "window:hide"],
    ["ask", 1, "quit"], ["ask", 2, "cancel"],
  ] as const) {
    const r = await runStartup({ closeChoice, prefs: { closeAction, startPage: "last" },
      widgetPage: "live?session=private" });
    let prevented = false;
    r.mainWindow!.emit("close", { preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(r.actions.includes("window:hide"), expected === "window:hide");
    assert.equal(r.actions.includes("quit"), expected === "quit");
    if (expected === "window:hide") {
      const value = r.writes.at(-1)!.value;
      assert.equal(JSON.parse(value).lastPage, "live");
      assert.equal(JSON.parse(value).placement.bounds.width, 1080);
      assert.doesNotMatch(value, /private/);
    }
  }
});

test("only the installed main window can start an update, never a preview, transient DMG or overlay", async () => {
  for (const platform of ["win32", "darwin"] as const) {
    const r = await runStartup({ platform });
    const update = r.handles.get("aiwm-update")!;
    assert.ok(r.actions.includes("update:ready"));
    await assert.rejects(update({ sender: {}, trusted: true }, "start", "0.2.7"));
    await assert.rejects(update({ sender: r.monitorContents, trusted: false }, "start", "0.2.7"));
    assert.ok(!r.actions.includes("update:start"));
    await update({ sender: r.monitorContents, trusted: true }, "start", "0.2.7");
    assert.ok(r.actions.includes("update:start"));
  }
  for (const options of [{ packaged: false }, { platform: "darwin", outsideApplications: true }, { platform: "linux" }])
    assert.ok(!(await runStartup(options)).handles.has("aiwm-update"));
});

test("only main window controls storage, zoom and presentation, pending notifications are not acknowledged", async () => {
  const r = await runStartup({ notification: true });
  const patch = r.handles.get("aiwm-app-preferences")!;
  const storage = r.handles.get("aiwm-app-storage")!;
  const event = { sender: r.monitorContents, trusted: true };
  for (const other of [{ ...event, trusted: false }, { ...event, sender: {} }]) {
    await assert.rejects(patch(other, { zoom: 150 }));
    await assert.rejects(storage(other, "clearCache"));
  }
  assert.ok(!r.actions.some(v => v.startsWith("storage:")));
  await storage(event, "summary");
  assert.ok(r.actions.includes("storage:summary"));
  for (const value of [{ zoom: 0 }, { closeAction: 1 }, { startPage: "live?session=x" }, { rememberWindow: 1 },
    { hiddenTools: ["space", "space"] }, { toolOrder: [1] }, { loginItem: true }, { presentation: "yes" }])
    await assert.rejects(patch(event, value));
  assert.deepEqual(r.writes, []);
  assert.equal((await patch(event, { zoom: 110 })).zoom, 110);
  assert.ok(r.actions.includes("zoom:1.1"));
  const count = r.writes.length;
  assert.equal((await patch(event, { presentation: true })).presentation, true);
  assert.ok(r.actions.includes("widget:present:true") && r.actions.includes("pet:present:true"));
  await r.pollNotifications!();
  assert.ok(r.requestOrigins.length < 2);
  assert.equal((await patch(event, { presentation: false })).presentation, false);
  assert.ok(r.actions.includes("widget:present:false") && r.actions.includes("pet:present:false"));
  assert.equal(r.writes.length, count);
  const before = r.requestOrigins.length;
  await r.pollNotifications!();
  assert.equal(r.requestOrigins.length - before, 2);
  assert.deepEqual(r.loginWrites, []);
});
