import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";

const { createRuntimeDesk } = createRequire(import.meta.url)("../desktop/runtime-desk.cjs");

test("only the host can run a confirmed directory or open an isolated preview of an owned instance", async () => {
  const handlers = new Map<string, (...args: any[]) => Promise<any>>();
  const owner = { webContents: {} };
  const event = { sender: owner.webContents, trusted: true };
  const calls: string[] = [];
  const previews: Preview[] = [];
  let unavailable!: (id: string) => void;
  let consent = false;
  class Preview extends EventEmitter {
    dead = false;
    url = "";
    options: any;
    request!: (request: { url: string }, done: (answer: { cancel: boolean }) => void) => void;
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {},
      session: {
        setPermissionRequestHandler() {},
        webRequest: { onBeforeRequest: (listener: Preview["request"]) => { this.request = listener; } },
      },
    });
    constructor(options: any) { super(); this.options = options; previews.push(this); }
    async loadURL(url: string) { this.url = url; }
    isDestroyed() { return this.dead; }
    destroy() { this.dead = true; this.emit("closed"); }
    isMinimized() { return false; }
    focus() { calls.push("focus"); }
    show() {}
  }
  const target = { root: "demo", id: "local" };
  const manager = {
    prepare: () => target, start: () => { calls.push("start"); },
    list: () => [target],
    openTarget: (id: string) => {
      if (id !== target.id) throw Error("unknown instance");
      return { base: "http://127.0.0.1:4500", url: "http://127.0.0.1:4500/?launch=fixture" };
    },
    restart: () => { calls.push("restart"); unavailable("local"); },
    stop: () => { calls.push("stop"); unavailable("local"); }, close: async () => { calls.push("close"); },
  };
  const desk = createRuntimeDesk({
    mainWindow: () => owner, trusted: (e: typeof event) => e.trusted,
    makeManager: (opts: {onUnavailable: typeof unavailable}) => { unavailable = opts.onUnavailable; return manager; },
    electron: {
      BrowserWindow: Preview, ipcMain: { handle: (key: string, fn: any) => handlers.set(key, fn) },
      dialog: {
        showOpenDialog: async () => ({ filePaths: ["demo"] }),
        showMessageBox: async () => ({ response: consent ? 1 : 0 }),
      },
    },
  });
  const invoke = (name: string, e = event, id = "local") => handlers.get("aiwm-runtime-" + name)!(e, id);
  for (const name of ["list", "start", "open", "restart", "stop"]) {
    await assert.rejects(invoke(name, { sender: {}, trusted: true }));
    await assert.rejects(invoke(name, { ...event, trusted: false }));
  }
  await invoke("start");
  assert.deepEqual(calls, []);
  consent = true;
  await invoke("start");
  assert.deepEqual(calls, ["start"]);
  assert.deepEqual(await invoke("list"), [target]);
  await assert.rejects(invoke("open", event, "unknown"));
  await invoke("open");
  const [first] = previews;
  assert.ok(first.url.endsWith("launch=fixture"));
  assert.ok(!first.options.webPreferences.partition.startsWith("persist:"));
  assert.equal(first.options.webPreferences.preload, undefined);
  assert.equal(first.options.webPreferences.nodeIntegration, false);
  first.request({ url: "http://127.0.0.1:4500/app.js" }, result => assert.equal(result.cancel, false));
  first.request({ url: "http://127.0.0.1:4501/api/runtime/self" }, result => assert.equal(result.cancel, true));
  await invoke("open");
  assert.equal(previews.length, 1);
  await invoke("restart");
  assert.equal(first.dead, true);
  await invoke("open");
  assert.notEqual(previews[1].options.webPreferences.partition, first.options.webPreferences.partition);
  await invoke("stop");
  assert.equal(previews[1].dead, true);
  await desk.close();
  await assert.rejects(invoke("start"), /主窗口/);
});
