import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { MyTools, WorkspaceNav } from "./src/workspace";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

function text(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

test("home uses today's lower bound and full task counts, then clears them on connection loss", async t => {
  const win = Object.assign(new EventTarget(), { setInterval, clearInterval });
  const values = new Map<string, string>();
  const storage = { getItem: values.get.bind(values), setItem: values.set.bind(values) };
  Object.assign(globalThis, { window: win, localStorage: storage });
  const response = t.mock.method(globalThis, "fetch", async (path: string) => {
    assert.equal(path, "/api/overview");
    return Response.json({
      todayUsage: { total: 12000 }, todayUsageUncertain: true,
      states: { running: 7 },
      activity: { items: [], truncated: true, waitingCount: 4, failedCount: 1 },
      sources: [{ collectionEnabled: false, health: "missing" }, { health: "scanning" }],
    });
  });
  let app!: ReactTestRenderer;
  t.after(async () => {
    await act(async () => app.unmount());
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "localStorage");
  });
  await act(async () => { app = create(<MyTools monitor="history" />); });
  const space = app.root.findByProps({ href: "#space" });
  assert.equal(text(space.findByType("h3")), "空间清理");
  assert.match(text(space.findByType("p")), /只读/);
  const summary = () => app.root.findByProps({ className: "monitor-summary" });
  assert.match(text(summary()), /监控已启用/);
  assert.deepEqual(summary().findAllByType("strong").map(text), ["12K", "7", "5"]);
  assert.equal(summary().findByProps({ href: "#usage" }).props.title, "至少 12,000 Token");
  assert.equal(summary().findByProps({ href: "#history" }).props.className, "tool-card tool-monitor");
  await act(async () => app.root.findByProps({ "aria-label": "列表视图" }).props.onClick());
  assert.equal(values.get("aiwm-tools-view"), "list");
  response.mock.mockImplementation(async () => Response.error());
  await act(async () => { win.dispatchEvent(new Event("focus")); });
  assert.match(text(summary()), /连接中断/);
  assert.deepEqual(summary().findAllByType("strong").map(text), ["—", "—", "—"]);
});

test("quick jump respects hidden company space and IME composition, and opens task history", async t => {
  const win = new EventTarget();
  const location = new URL("http://localhost/#home");
  Object.assign(globalThis, { window: win, location, document: { querySelector: () => null } });
  let app!: ReactTestRenderer;
  t.after(async () => {
    await act(async () => app.unmount());
    for (const key of ["window", "location", "document"]) Reflect.deleteProperty(globalThis, key);
  });
  await act(async () => {
    app = create(<WorkspaceNav current="history" companyEnabled={false} collapsed={true} onToggle={() => {}} />);
  });
  assert.equal(app.root.findByProps({ "aria-current": "page" }).props.href, "#live");
  assert.equal(app.root.findByProps({ "aria-label": "空间清理" }).props.href, "#space");
  await act(async () => {
    const editing = Object.assign(new Event("keydown", { cancelable: true }), { key: "k", ctrlKey: true });
    Object.defineProperty(editing, "target", { value: { closest: (selector: string) => selector.includes("textarea") } });
    win.dispatchEvent(editing);
    assert.equal(editing.defaultPrevented, false);
  });
  assert.equal(app.root.findAllByProps({ role: "combobox" }).length, 0);
  await act(async () => {
    win.dispatchEvent(Object.assign(new Event("keydown"), { key: "k", metaKey: true }));
  });
  const search = app.root.findByProps({ role: "combobox" });
  const results = () => app.root.findAllByProps({ role: "option" }).map(text);
  assert.ok(!results().includes("公司空间"));
  await act(async () => search.props.onChange({ target: { value: "任务" } }));
  assert.deepEqual(results(), ["任务", "任务历史"]);
  const press = (key: string, isComposing = false) =>
    search.props.onKeyDown({ key, nativeEvent: { isComposing }, preventDefault() {} });
  await act(async () => press("ArrowDown"));
  press("Enter", true);
  assert.equal(location.hash, "#home");
  press("Enter");
  assert.equal(location.hash, "#history");
  await act(async () => search.props.onChange({ target: { value: "磁盘" } }));
  assert.deepEqual(results(), ["空间清理"]);
  press("Enter");
  assert.equal(location.hash, "#space");
  assert.equal(app.root.findByProps({ className: "rail-footer" }).findByProps({ "aria-label": "应用设置" }).props.href, "#app-settings");
  assert.equal(app.root.findByProps({ "aria-label": "AI Monitor" }).findByProps({ "aria-label": "监控设置" }).props.href, "#settings");
  for (const [value, title, hash] of [
    ["开机自启", "应用设置", "#app-settings"],
    ["演示模式", "应用设置", "#app-settings"],
    ["存储", "应用设置", "#app-settings"],
    ["监控设置", "监控设置", "#settings"],
    ["采集频率", "监控设置", "#settings"],
  ]) {
    await act(async () => app.root.findByType("dialog").props.onClose());
    await act(async () => {
      win.dispatchEvent(Object.assign(new Event("keydown"), { key: "k", ctrlKey: true }));
    });
    const input = app.root.findByProps({ role: "combobox" });
    await act(async () => input.props.onChange({ target: { value } }));
    assert.deepEqual(results(), [title]);
    location.hash = "#home";
    input.props.onKeyDown({ key: "Enter", nativeEvent: {}, preventDefault() {} });
    assert.equal(location.hash, hash);
  }
});
