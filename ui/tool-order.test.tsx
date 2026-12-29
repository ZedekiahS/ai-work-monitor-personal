import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { AppPreferencesProvider } from "./src/app-preferences";
import { MyTools, ToolOrderSettings, WorkspaceNav, tools } from "./src/workspace";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const defaults = tools.map(tool => "#" + tool.id);
const key = "aiwm-app-preferences";

async function mount(t: TestContext, initial: string) {
  const values = new Map([[key, initial]]);
  const localStorage = { getItem: (id: string) => values.get(id) ?? null, setItem: values.set.bind(values) };
  const win = Object.assign(new EventTarget(), { setInterval, clearInterval, localStorage });
  Object.assign(globalThis, { window: win, localStorage, location: new URL("http://localhost/#app-settings"),
    document: { querySelector: () => null } });
  t.mock.method(globalThis, "fetch", async () => Response.json({ states: {}, sources: [] }));
  let app!: ReactTestRenderer;
  t.after(async () => {
    if (app) await act(async () => app.unmount());
    for (const name of ["window", "localStorage", "location", "document"]) Reflect.deleteProperty(globalThis, name);
  });
  const start = async () => {
    if (app) await act(async () => app.unmount());
    await act(async () => {
      app = create(<AppPreferencesProvider>
        <WorkspaceNav current="app-settings" companyEnabled={false} collapsed={false} onToggle={() => {}}/>
        <MyTools monitor=""/>
        <ToolOrderSettings/>
      </AppPreferencesProvider>);
    });
  };
  await start();
  const links = (node: ReactTestInstance) => node.findAllByType("a").map(a => a.props.href);
  return {
    win, start, storage: localStorage,
    find: (props: Record<string, unknown>) => app.root.findByProps(props),
    assertLists(expected: string[]) {
      const groups = app.root.findAllByProps({ role: "group", "aria-label": "管理工具" });
      const grids = app.root.findAllByProps({ className: "tool-cards" });
      assert.deepEqual(groups.flatMap(links), expected);
      assert.deepEqual(grids.flatMap(links), expected);
      assert.equal(app.root.findByProps({ "aria-current": "page" }).props.href, "#app-settings");
    },
  };
}

test("tool changes update home and sidebar, survive remount, and reset without changing other settings", async t => {
  const others = defaults.filter(link => !["#pet", "#space", "#environment", "#instructions"].includes(link));
  const { find, start, assertLists, storage } = await mount(t, JSON.stringify({
    toolOrder: ["pet", "retired", "environment", "space", "instructions"], hiddenTools: ["space"],
  }));
  assertLists(["#pet", "#environment", "#instructions", ...others]);
  assert.equal(find({ "aria-label": "上移桌宠" }).props["aria-disabled"], true);
  await act(async () => find({ "aria-label": "下移桌宠" }).props.onClick());
  await act(async () => find({ "aria-label": "显示空间清理" }).props.onChange({ currentTarget: { checked: true } }));
  assertLists(["#environment", "#pet", "#space", "#instructions", ...others]);

  const rows = () => find({ "aria-label": "工具顺序" }).findAllByType("li");
  const dataTransfer = { setData() {}, dropEffect: "" };
  await act(async () => rows()[1].findByProps({ draggable: true }).props.onDragStart({ dataTransfer }));
  await act(async () => rows()[3].props.onDragOver({ dataTransfer, preventDefault() {} }));
  assert.equal(dataTransfer.dropEffect, "move");
  assert.equal(rows()[3].props["data-insert"], "after");
  await act(async () => rows()[3].props.onDrop({ preventDefault() {} }));
  await act(async () => find({ "aria-label": "显示项目指令" }).props.onChange({ currentTarget: { checked: false } }));
  const edited = ["#environment", "#space", "#pet", ...others];
  assertLists(edited);
  await start();
  assertLists(edited);
  storage.setItem("aiwm-rail", "compact");
  await act(async () => find({ "aria-label": "工具管理" }).findByProps({ className: "text-button" }).props.onClick());
  assertLists(defaults);
  assert.equal(storage.getItem("aiwm-rail"), "compact");
  assert.deepEqual(JSON.parse(storage.getItem(key)!), { toolOrder: [], hiddenTools: [] });
});

test("desktop uses only the preferences bridge and restoring tools leaves startup and zoom alone", async t => {
  const { win, find, start, assertLists, storage } = await mount(t, "{}");
  const prefs = { startPage: "overview", zoom: 125, hiddenTools: ["space"], toolOrder: ["space", "pet"] };
  const writes: unknown[] = [];
  Object.assign(win, { aiwmDesktop: {
    async preferences(patch?: Record<string, unknown>) {
      if (patch) { writes.push(patch); Object.assign(prefs, patch); }
      return { ...prefs };
    },
  }});
  await start();
  assertLists(["#pet", ...defaults.filter(link => link !== "#space" && link !== "#pet")]);
  await act(async () => find({ "aria-label": "工具管理" }).findByProps({ className: "text-button" }).props.onClick());
  assertLists(defaults);
  assert.deepEqual(writes, [{ toolOrder: [], hiddenTools: [] }]);
  assert.equal(prefs.startPage, "overview");
  assert.equal(prefs.zoom, 125);
  assert.equal(storage.getItem(key), "{}");
});

test("hiding all tools leaves search and the customization link usable", async t => {
  const { win, find, assertLists } = await mount(t, JSON.stringify({ hiddenTools: tools.map(tool => tool.id) }));
  assertLists([]);
  assert.ok(find({ href: "#app-settings?section=tools" }));
  await act(async () => { win.dispatchEvent(Object.assign(new Event("keydown"), { key: "k", ctrlKey: true })); });
  const search = find({ role: "combobox" });
  await act(async () => search.props.onChange({ target: { value: "空间清理" } }));
  search.props.onKeyDown({ key: "Enter", nativeEvent: {}, preventDefault() {} });
  assert.equal(location.hash, "#space");
  assertLists([]);
});

test("damaged tool preferences show all tools and a failed write cannot hide them", async t => {
  const { find, storage, assertLists } = await mount(t, "{broken");
  assertLists(defaults);
  t.mock.method(storage, "setItem", () => { throw Error("write failed"); });
  await act(async () => find({ "aria-label": "显示桌宠" }).props.onChange({ currentTarget: { checked: false } }));
  assertLists(defaults);
  assert.equal(find({ "aria-label": "显示桌宠" }).props.checked, true);
  assert.ok(find({ role: "alert" }));
});
