import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { App } from "./src/main";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

test("app settings save immediately, isolate monitor settings and restore the workspace after presenting", async t => {
  const initial = {
    startPage: "home", zoom: 100, closeAction: "tray", rememberWindow: true,
    restoreWidget: true, restorePet: true, toolOrder: [], hiddenTools: [], presentation: false,
  };
  const prefs = { ...initial };
  const writes: any[] = [];
  let tray: ((next: typeof prefs) => void) | undefined;
  const logins: unknown[] = [];
  const desktop = {
    async preferences(patch?: Partial<typeof prefs>) {
      if (patch) {
        writes.push(patch);
        Object.assign(prefs, patch);
      }
      return { ...prefs };
    },
    onPreferencesChange(cb: typeof tray) { tray = cb; return () => { tray = undefined; }; },
    async loginItem(value?: boolean, silent?: boolean) {
      if (value !== undefined) logins.push([value, silent]);
      return { enabled: true, silent: silent ?? false };
    },
    async storage() { return { items: [], cacheBytes: 0 }; },
  };
  const win = Object.assign(new EventTarget(), { aiwmDesktop: desktop, scrollTo() {} });
  const location = new URL("http://localhost/#app-settings");
  const globals = {
    window: win, location, localStorage: { getItem: () => null },
    document: { title: "", getElementById: () => null }, EventSource: class { close() {} },
    fetch: async (input: string, init?: RequestInit) => {
      assert.ok(!init?.method || init.method === "GET");
      if (input === "/api/overview") return Response.json({
        states: { running: 7 }, activity: { waitingCount: 2, failedCount: 1, items: [{ title: "PRIVATE_TITLE" }] },
        accounts: [{ name: "PRIVATE_USER" }],
      });
      if (input === "/api/settings") return Response.json({
        hooksEnabled: false, hooks: { status: "disabled" }, pollMs: 1500, staleMs: 15000,
        notifications: { enabled: false }, backups: [],
      });
      return Response.json({ supported: false, sources: [], accounts: [], items: [] });
    },
  };
  Object.assign(globalThis, globals);
  let app!: ReactTestRenderer;
  t.after(async () => {
    if (app) await act(async () => app.unmount());
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
  });
  await act(async () => { app = create(<App />); });
  const titled = (value: string) => app.root.findByProps({ "aria-label": value });
  const go = async (hash: string) => act(async () => {
    location.hash = hash;
    win.dispatchEvent(new Event("hashchange"));
  });
  assert.equal(app.root.findByType("h1").children[0], "应用设置");
  assert.deepEqual(writes, []);
  assert.deepEqual(logins, []);
  for (const [name, value] of [["启动页面", "last"], ["关闭主窗口时", "ask"], ["界面缩放", "125"], ["登录时", "tray"]]) {
    await act(async () => titled(name).props.onChange({ target: { value } }));
  }
  await act(async () => titled("记住窗口大小和位置").props.onChange({ currentTarget: { checked: false } }));
  assert.deepEqual(writes, [{ startPage: "last" }, { closeAction: "ask" }, { zoom: 125 }, { rememberWindow: false }]);
  assert.deepEqual(logins, [[true, true]]);
  await act(async () => tray!({ ...prefs, presentation: true }));
  const screen = titled("演示模式");
  assert.deepEqual(screen.findAllByType("dd").map(item => item.children.join("")), ["7", "2", "1"]);
  assert.doesNotMatch(JSON.stringify(app.toJSON()), /PRIVATE_/);
  assert.equal(app.root.findByProps({ inert: true }).props.hidden, true);
  await act(async () => screen.findByType("button").props.onClick());
  assert.equal(app.root.findAllByProps({ inert: true }).length, 0);
  assert.equal(titled("界面缩放").props.value, 125);
  await go("#app-settings?section=updates");
  assert.ok(app.root.findAllByType("h2").some(h => h.children.includes("版本更新")));
  await go("#settings");
  assert.equal(app.root.findByType("h1").children[0], "监控设置");
  assert.equal(app.root.findAllByProps({ "aria-label": "开机自启" }).length, 0);
  assert.ok(!app.root.findAllByType("h2").some(h => h.children.includes("版本更新")));
  assert.ok(app.root.findAllByType("h2").some(h => h.children.includes("通知与免打扰")));
});
