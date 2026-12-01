import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { RuntimeInfo } from "../core/runtime-info";
import type { RuntimeControls, RuntimeRow } from "./src/desktop";
import { RuntimePage } from "./src/runtime";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const self: RuntimeInfo = {
  kind: "source", version: "0.2.0-candidate.9", root: "C:/source", startedAt: "2026-12-01T16:10:00Z",
  port: 25252, branch: "main", commit: "a".repeat(40), buildCommit: "b".repeat(40), buildDirty: true,
};
const installed: RuntimeRow = {
  ...self, kind: "installed", id: "preview", root: "C:/installed", port: 25253,
  branch: null, commit: null, buildCommit: null, buildDirty: null, state: "running",
};

async function mount(t: TestContext, controls?: RuntimeControls) {
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "/api/runtime/self");
    return Response.json(self);
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { aiwmDesktop: controls } });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<RuntimePage/>); });
  t.after(() => act(async () => view.unmount()));
  const read = () => JSON.stringify(view.toJSON());
  const button = (label: string) => view.root.findAllByType("button").find(b => b.children.includes(label));
  async function click(label: string) {
    const target = button(label);
    assert.ok(target && !target.props.disabled, label);
    await act(async () => { await target.props.onClick(); });
  }
  return { view, button, click, read };
}

test("browser shows the current runtime with its separate build and checkout, without process controls", async t => {
  const screen = await mount(t);
  const contents = screen.read();
  for (const value of ["当前实例", "源码版", self.root, self.version, "25252", self.branch!, self.commit!, self.buildCommit!,
    "构建时含未提交改动", "工具箱桌面主窗口"]) assert.ok(contents.includes(value), value);
  assert.equal(screen.view.root.findByType("a").props.href, "#overview");
  for (const label of ["启动实例", "重启", "停止"]) assert.equal(screen.button(label), undefined);
});

test("desktop sends only managed row IDs and refreshes their state after native actions", async t => {
  let rows: RuntimeRow[] = [];
  const calls: string[] = [];
  const controls: RuntimeControls = {
    async runtimeList() { return rows; },
    async runtimeStart() { calls.push("start"); rows = [installed]; },
    async runtimeOpen(id) { calls.push("open " + id); },
    async runtimeStop(id) { calls.push("stop " + id); rows = [{...installed, state: "stopped", port: null}]; },
    async runtimeRestart(id) { calls.push("restart " + id); rows = [installed]; },
  };
  const h = await mount(t, controls);
  assert.match(h.read(), /尚未启动预览实例/);
  await h.click("启动实例");
  assert.match(h.read(), /安装版/);
  assert.match(h.read(), /未记录/);
  await h.click("打开");
  await h.click("重启");
  await h.click("停止");
  assert.match(h.read(), /已停止/);
  assert.equal(h.button("打开"), undefined);
  assert.equal(h.button("停止"), undefined);
  await h.click("再次启动");
  assert.deepEqual(calls, ["start", "open preview", "restart preview", "stop preview", "restart preview"]);
});

test("late refresh cannot restore stale controls and failed operations keep an actionable error", async t => {
  let reads = 0;
  let resolve!: (rows: RuntimeRow[]) => void;
  const h = await mount(t, {
    async runtimeList() {
      if (++reads === 1) return new Promise<RuntimeRow[]>(r => { resolve = r; });
      return [{ ...installed, state: "failed", port: null, error: "服务启动失败" }];
    },
    async runtimeStart() {}, async runtimeStop() {}, async runtimeOpen() {},
    async runtimeRestart() { throw Error("请先构建源码目录"); },
  });
  await h.click("刷新");
  await act(async () => resolve([installed]));
  assert.match(h.read(), /服务启动失败/);
  assert.equal(h.button("打开"), undefined);
  await h.click("再次启动");
  assert.match(h.read(), /请先构建源码目录/);
  assert.ok(!h.button("再次启动")?.props.disabled);
});
