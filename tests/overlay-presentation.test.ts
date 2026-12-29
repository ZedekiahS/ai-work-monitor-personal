import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { createWidget } = require("../desktop/widget.cjs");
const { createPet } = require("../desktop/pet.cjs");

function desktop(t: TestContext, wait?: Promise<void>) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-presentation-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const area = { x: 0, y: 0, width: 1440, height: 900 };
  const display = { bounds: area, workArea: area };
  const screen = Object.assign(new EventEmitter(), {
    getPrimaryDisplay: () => display, getDisplayNearestPoint: () => display,
  });
  const base = "http://127.0.0.1:4318";
  const monitor = { webContents: { mainFrame: { url: base + "/" }, send() {} } };
  const commands = new Map();
  const windows: Window[] = [];
  class Window extends EventEmitter {
    webContents = { mainFrame: { url: "" }, on() {}, setWindowOpenHandler() {}, send() {} };
    visible: boolean;
    destroyed = false;
    focused = 0;
    minimized = false;
    constructor(public bounds: typeof area & { show?: boolean }) {
      super();
      this.visible = bounds.show !== false;
      windows.push(this);
    }
    async loadURL(url: string) { this.webContents.mainFrame.url = url; await wait; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.visible = false; }
    isMinimized() { return this.minimized; }
    isVisible() { return this.visible; }
    setIgnoreMouseEvents() {}
    setOpacity() {}
    setAlwaysOnTop() {}
    getBounds() { return this.bounds; }
    setBounds(bounds: typeof area) { this.bounds = bounds; }
    showInactive() { this.visible = true; this.minimized = false; }
    show() { this.visible = true; }
    focus() { this.focused++; }
    hide() { this.visible = false; this.emit("blur"); }
  }
  const options = {
    base, userData, monitor: () => monitor, isQuitting: () => false,
    electron: { screen, BrowserWindow: Window, ipcMain: { handle: (name: string, fn: unknown) => commands.set(name, fn) } },
    reportError: (code: string) => assert.fail(code),
  };
  const command = (name: string, action: string, from: typeof monitor = monitor, value?: unknown) =>
    commands.get("aiwm-" + name)({ sender: from.webContents, senderFrame: from.webContents.mainFrame }, action, value);
  return { options, windows, command, visible: () => windows.map(w => w.visible) };
}

test("presentation suspends both pets, speech and the widget without rewriting preferences or taking focus", async t => {
  const { options, windows, command, visible } = desktop(t);
  const pet = createPet(options), widget = createWidget(options);
  await pet.show();
  await widget.show();
  const [codex, , bubble, floating] = windows;
  const say = () => command("pet", "say", bubble, { id: "codex", gap: 30 });
  await say();
  assert.deepEqual(visible(), [true, true, true, true]);
  const files = () => ["desktop-pet.json", "usage-widget.json"].map(name => fs.readFileSync(path.join(options.userData, name), "utf8"));
  const initial = files();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  codex.minimized = true;
  codex.emit("minimize");
  for (const overlay of [pet, widget]) {
    await overlay.setPresentation(true);
    await overlay.setPresentation(true);
    await overlay.show();
  }
  await say();
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  assert.deepEqual(visible(), [false, false, false, false]);
  for (const name of ["pet", "widget"]) {
    await assert.rejects(command(name, "show"), /演示模式/);
    await assert.rejects(command(name, "hide"), /演示模式/);
  }
  for (const overlay of [pet, widget]) await overlay.setPresentation(false);
  assert.deepEqual(visible(), [true, true, false, true]);
  assert.equal(floating.focused, 1);
  await say();
  assert.equal(bubble.visible, true);
  assert.deepEqual(files(), initial);
});

test("a silent startup or hidden overlay stays silent after presentation", async t => {
  const { options, windows, visible } = desktop(t);
  for (const name of ["desktop-pet.json", "usage-widget.json"])
    fs.writeFileSync(path.join(options.userData, name), '{"visible":true}');
  const overlays = [createPet(options), createWidget(options)];
  for (const overlay of overlays) {
    await overlay.setPresentation(true);
    await overlay.show();
    await overlay.setPresentation(false);
    assert.equal(overlay.state().visible, true);
  }
  assert.equal(windows.length, 0);
  for (const overlay of overlays) {
    await overlay.show();
    await overlay.hide();
    await overlay.setPresentation(true);
    await overlay.show();
    await overlay.setPresentation(false);
    assert.equal(overlay.state().visible, false);
  }
  assert.deepEqual(visible(), [false, false, false, false]);
});

test("enabling presentation while pages load blocks delayed show and further pet windows", async t => {
  const wait = Promise.withResolvers<void>();
  const { options, visible } = desktop(t, wait.promise);
  const pet = createPet(options), widget = createWidget(options);
  const loading = Promise.all([pet.show(), widget.show()]);
  await new Promise(setImmediate);
  await pet.setPresentation(true);
  await widget.setPresentation(true);
  wait.resolve();
  await loading;
  assert.deepEqual(visible(), [false, false]);
});

test("a tray-only launch offers to show the pets even when the last session left them visible", async t => {
  const { options, windows, command } = desktop(t);
  const file = path.join(options.userData, "desktop-pet.json");
  fs.writeFileSync(file, '{"visible":true}');
  createPet({ ...options, restoreVisible: false });
  assert.equal((await command("pet", "state")).visible, false);
  assert.equal(windows.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).visible, true);
  await command("pet", "show");
  assert.ok(windows.some(w => w.visible));
});
