import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { AppStorage } from "./src/app-storage";
import type { AppStorageSummary } from "./src/desktop";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

async function mount(t: TestContext, storage?: (action: string) => Promise<AppStorageSummary>) {
  Object.assign(globalThis, { window: { aiwmDesktop: { storage } } });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<AppStorage />); });
  t.after(async () => {
    await act(async () => view.unmount());
    Reflect.deleteProperty(globalThis, "window");
  });
  const button = (label: string) => view.root.findAllByType("button").find(b => b.children.includes(label))!;
  const click = async (label: string) => act(async () => { await button(label).props.onClick(); });
  return { view, button, click };
}

test("storage is read-only until the clear dialog is confirmed, then shows the fresh total", async t => {
  const calls: string[] = [];
  const { view, click, button } = await mount(t, async action => {
    calls.push(action);
    return { items: [{ label: "监控数据库", bytes: 2048 }], cacheBytes: action === "clearCache" ? 0 : 1024 };
  });
  assert.match(JSON.stringify(view.toJSON()), /共 3 KiB/);
  await click("清理缓存");
  await click("取消");
  assert.deepEqual(calls, ["summary"]);
  await click("刷新");
  await click("打开数据目录");
  await click("清理缓存");
  await click("确认清理");
  assert.deepEqual(calls, ["summary", "summary", "open", "clearCache"]);
  assert.match(JSON.stringify(view.toJSON()), /共 2 KiB/);
  assert.equal(button("清理缓存").props.disabled, true);
});

test("a failed cache clear shows an error and keeps the last known size", async t => {
  const { view, click } = await mount(t, async action => {
    if (action === "clearCache") throw Error("denied");
    return { items: [], cacheBytes: 512 };
  });
  await click("清理缓存");
  await click("确认清理");
  assert.match(view.root.findByProps({ role: "alert" }).children.join(""), /失败/);
  assert.match(JSON.stringify(view.toJSON()), /512 B/);
});

test("browser or older builds do not expose desktop storage", async t => {
  const { view } = await mount(t);
  assert.equal(view.toJSON(), null);
});
