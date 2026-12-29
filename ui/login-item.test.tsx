import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { AppSettingsPage } from "./src/app-settings";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

const switchProps = { role: "switch", "aria-label": "开机自启" };

async function mount(t: TestContext, desktop?: {
  loginItem?(enabled?: boolean): Promise<{ enabled: boolean; note?: string } | null>;
  onLoginItemChange?(callback: () => void): () => void;
}) {
  const win = Object.assign(new EventTarget(), { aiwmDesktop: desktop });
  Object.assign(globalThis, { window: win });
  const requests = t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === "/api/settings") return Response.json({
      hooksEnabled: false, hooks: { status: "disabled", preview: {}, explanation: "" },
      pollMs: 1500, staleMs: 15000, notifications: { enabled: false }, backups: [],
    });
    if (url === "/api/sources") return Response.json({ sources: [] });
    if (url === "/api/update") return Response.json({ supported: false });
    throw Error("unexpected request " + url);
  });
  const errors: string[] = [];
  let view!: ReactTestRenderer;
  t.after(async () => {
    if (view) await act(async () => view.unmount());
    Reflect.deleteProperty(globalThis, "window");
    assert.ok(requests.mock.calls.every(c => !c.arguments[1]?.method || c.arguments[1].method === "GET"),
      "login preferences must never be saved via the monitor API");
  });
  await act(async () => {
    view = create(<AppSettingsPage />);
  });
  const toggle = () => view.root.findByProps(switchProps);
  const change = async (checked: boolean) => {
    const target = { checked };
    await act(async () => { await toggle().props.onChange({ target, currentTarget: target }); });
  };
  return { win, view, errors, toggle, change };
}

test("application settings reads startup on open and only writes booleans after a user change", async t => {
  let enabled = true;
  const calls: (boolean | undefined)[] = [];
  const { view, toggle, change } = await mount(t, {
    async loginItem(value) {
      calls.push(value);
      if (value !== undefined) enabled = value;
      return { enabled };
    },
  });
  assert.deepEqual(calls, [undefined]);
  assert.deepEqual(view.root.findByType("h1").children, ["应用设置"]);
  assert.equal(toggle().type, "input");
  assert.equal(toggle().props.checked, true);
  for (const details of view.root.findAllByType("details"))
    assert.equal(details.findAllByProps(switchProps).length, 0, "startup should be visible without expanding advanced settings");
  await change(false);
  assert.equal(toggle().props.checked, false);
  await change(true);
  assert.equal(toggle().props.checked, true);
  assert.deepEqual(calls.filter(v => v !== undefined), [false, true]);
});

test("failed login change shows an error and preserves the system value", async t => {
  const writes: boolean[] = [];
  const { view, errors, change, toggle } = await mount(t, {
    async loginItem(value) {
      if (value === undefined) return { enabled: true };
      writes.push(value);
      throw Error("无法修改开机自启");
    },
  });
  await change(false);
  assert.deepEqual(writes, [false]);
  assert.equal(toggle().props.checked, true);
  assert.ok(errors.length || view.root.findAllByProps({ role: "alert" }).length,
    "the user should see that the change failed");
});

test("focus and tray changes refresh the system value without writing it", async t => {
  let enabled = false;
  const listeners = new Set<() => void>();
  const writes: boolean[] = [];
  const { win, toggle } = await mount(t, {
    async loginItem(value) {
      if (value !== undefined) writes.push(value);
      return { enabled };
    },
    onLoginItemChange(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  });
  assert.equal(toggle().props.checked, false);
  enabled = true;
  await act(async () => { win.dispatchEvent(new Event("focus")); });
  assert.equal(toggle().props.checked, true);
  enabled = false;
  await act(async () => { for (const notify of listeners) notify(); });
  assert.equal(toggle().props.checked, false);
  assert.deepEqual(writes, []);
});

test("a browser without the desktop bridge has no startup switch", async t => {
  const { view } = await mount(t);
  assert.equal(view.root.findAllByProps(switchProps).length, 0);
});

test("unsupported desktop environments hide the startup switch after a read", async t => {
  const calls: (boolean | undefined)[] = [];
  const { view } = await mount(t, {
    async loginItem(value) { calls.push(value); return null; },
  });
  assert.deepEqual(calls, [undefined]);
  assert.equal(view.root.findAllByProps(switchProps).length, 0);
});
