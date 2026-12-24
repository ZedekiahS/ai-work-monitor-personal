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
    setAppUserModelId() {},
    setPath() {},
    requestSingleInstanceLock: () => options.ownsLock ?? true,
    getAppPath: () => hostPath.join(resources, "app"),
    getPath: (key: string) => mac
      ? (key === "home" ? "/Users/tester" : "/Users/tester/Library/Application Support/ai-work-monitor")
      : "C:\\Users\\tester\\AppData\\Roaming\\ai-work-monitor",
    getLoginItemSettings: () => ({ openAtLogin: false }),
    isInApplicationsFolder: () => !options.outsideApplications,
    moveToApplicationsFolder: () => { actions.push("move-to-applications"); return true; },
    setLoginItemSettings() {},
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
    webContents = { setWindowOpenHandler(handler: NonNullable<typeof openLink>) { openLink = handler; }, on() {} };
    constructor() {
      super();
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
    hide() {}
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
    setContextMenu() {}
  }
  const mockedFs = {
    mkdirSync: () => actions.push("fs:mkdir"),
    existsSync: (file: string) =>
      options.fault === "credentials" && file.endsWith("credential-key.dpapi"),
    readFileSync: () => {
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
      if (name === "./widget.cjs") return {
        createWidget: ({ showMonitor, base }: { showMonitor: (page: string) => Promise<void>; base: string }) => {
          openFromWidget = showMonitor;
          widgetBase = base;
          return { state: () => ({ visible: false }), show: async () => { actions.push("widget:show"); }, close() {},
            trusted: (event: { trusted: boolean }) => event.trusted };
        },
      };
      if (name === "./pet.cjs") return {
        createPet: () => ({ state: () => ({ visible: options.petVisible ?? false }), show: async () => { actions.push("pet:show"); } }),
      };
      if (name === "electron")
        return {
          app,
          BrowserWindow: Window,
          Tray,
          Menu: { buildFromTemplate: (items: unknown) => items },
          nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
          Notification: { isSupported: () => false },
          powerMonitor: { getSystemIdleTime: () => 7 },
          shell: { openExternal(url: string) { externalLinks.push(url); } },
          ipcMain: { handle(channel: string, handler: NonNullable<typeof pickDirectory>) {
            if (channel === "aiwm-pick-directory") pickDirectory = handler;
          } },
          dialog: {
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
        json: async () => ({ items: [] }),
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
  await pollNotifications?.();
  sendActivity?.();
  return { sent, actions, openedPages, openedOrigins, requestOrigins, preferredPort, widgetBase, errors, writes, readyRegistrations,
    monitorContents, pickDirectory, openLink, externalLinks, collectorCommand, collectorEnv };
}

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
