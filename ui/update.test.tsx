import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import type { UpdateStatus } from "../core/update-check";
import type { DesktopUpdate } from "./src/desktop";
import { UpdateBanner, UpdateSettingsPanel } from "./src/update";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const text = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
const page = "https://github.com/ZedekiahS/ai-work-monitor-personal/releases/tag/v0.3.0";
const download = "https://github.com/ZedekiahS/ai-work-monitor-personal/releases/download/v0.3.0/AI.Work.Monitor.Setup.0.3.0.exe";
const available: UpdateStatus = {
  supported: true, enabled: true, current: "0.2.3", available: true, skipped: false,
  latest: { version: "0.3.0", pageUrl: page, downloadUrl: download },
  checkedAt: "2026-12-23T00:00:00.000Z", error: null,
};

test("the banner links to the installer, and skipping updates the banner and settings together", async (t) => {
  let status = available;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, options?: RequestInit) => {
    calls.push(path + (options?.body ?? ""));
    if (path === "/api/update/skip") status = { ...status, skipped: true };
    return Response.json(status);
  });
  let app!: ReactTestRenderer;
  const render = async () => {
    await act(async () => { app = create(<><UpdateBanner /><UpdateSettingsPanel notify={() => {}} /></>); });
  };
  t.after(() => act(async () => app.unmount()));
  const banner = () => app.root.findAllByProps({ className: "update-banner" });
  await render();
  assert.match(text(banner()[0]), /有新版本 v0\.3\.0.*当前是 v0\.2\.3/);
  assert.deepEqual(banner()[0].findAllByType("a").map((a) => a.props.href), [download, page]);
  const skip = banner()[0].findAllByType("button").find((b) => /跳过/.test(text(b)))!;
  await act(async () => skip.props.onClick());
  assert.equal(calls.at(-1), '/api/update/skip{"version":"0.3.0"}');
  assert.equal(banner().length, 0);
  assert.match(text(app.root), /有新版本 v0\.3\.0（已跳过/);

  // Dismissing for now is not saved, so the next launch shows it again.
  await act(async () => app.unmount());
  status = available;
  await render();
  await act(async () => banner()[0].findByProps({ "aria-label": "稍后再说" }).props.onClick());
  assert.equal(banner().length, 0);
  await act(async () => app.unmount());
  await render();
  assert.equal(banner().length, 1);

  for (const hidden of [{ ...available, enabled: false }, { ...available, available: false }]) {
    await act(async () => app.unmount());
    status = hidden;
    await render();
    assert.equal(banner().length, 0);
  }
});

async function desktop(t: TestContext, update: NonNullable<Window["aiwmDesktop"]>["update"], status = available) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(globalThis, "fetch", async () => Response.json(status));
  Object.assign(globalThis, { window: { aiwmDesktop: { update } } });
  let app!: ReactTestRenderer;
  t.after(async () => {
    await act(async () => app.unmount());
    Reflect.deleteProperty(globalThis, "window");
  });
  await act(async () => { app = create(<><UpdateBanner /><UpdateSettingsPanel notify={() => {}} /></>); });
  const buttons = (label: string) => app.root.findAllByType("button").filter(b => text(b).trim() === label);
  return {
    app, buttons,
    click: (label: string, index = 0) => act(async () => buttons(label)[index].props.onClick()),
    tick: () => act(async () => t.mock.timers.tick(500)),
  };
}

test("横幅和应用设置共用一个下载任务，校验与重启阶段不再接受取消或重复更新", async t => {
  const calls: unknown[] = [];
  let state: DesktopUpdate = { phase: "idle" };
  const { app, buttons, click, tick } = await desktop(t, async (action, version) => {
    calls.push([action, version]);
    if (action === "start") state = { phase: "downloading", received: 250, total: 1000, version };
    return state;
  });
  assert.deepEqual(calls, [["status", undefined]]);
  assert.equal(buttons("立即更新").length, 2);
  assert.match(text(app.root), /自动重启，请先保存工作/);
  await click("立即更新", 1);
  assert.deepEqual(calls.at(-1), ["start", "0.3.0"]);
  assert.equal(buttons("立即更新").length, 0);
  assert.equal(buttons("取消下载").length, 2);
  assert.equal(buttons("立即检查")[0].props.disabled, true);
  assert.deepEqual(app.root.findAllByType("progress").map(p => p.props.value), [0.25, 0.25]);
  assert.match(text(app.root), /正在下载 v0\.3\.0.*25%/);
  state = { phase: "verifying" };
  await tick();
  assert.equal(calls.length, 3);
  assert.match(text(app.root), /正在校验/);
  assert.equal(buttons("取消下载").length, 0);
  state = { phase: "installing" };
  await tick();
  assert.match(text(app.root), /即将自动重启/);
  assert.equal(buttons("跳过此版本").length, 0);
});

test("中途回到应用显示已有下载，取消后忽略在途的旧进度并停止轮询", async t => {
  const stale = Promise.withResolvers<DesktopUpdate>();
  let polls = 0;
  const { app, click, tick, buttons } = await desktop(t, async action => {
    if (action === "cancel") return { phase: "idle" };
    if (++polls === 1) return { phase: "downloading", received: 1024 };
    return stale.promise;
  }, { ...available, skipped: true });
  assert.match(text(app.root), /正在下载1 KiB/);
  await tick();
  await click("取消下载");
  await act(async () => stale.resolve({ phase: "verifying" }));
  await tick();
  assert.equal(polls, 2);
  assert.equal(buttons("立即更新").length, 1);
  assert.doesNotMatch(text(app.root), /正在下载|正在校验/);
});

test("更新失败保留手动下载，重试后取消原生确认回到待更新状态", async t => {
  let starts = 0;
  const { app, click, buttons } = await desktop(t, async action => {
    if (action === "start" && ++starts === 1) return { phase: "failed", error: "安装包校验失败" };
    return { phase: "idle" };
  });
  await click("立即更新");
  assert.match(text(app.root), /安装包校验失败/);
  const manual = app.root.findAllByType("a").filter(a => text(a) === "手动下载");
  assert.deepEqual(manual.map(a => a.props.href), [download, download]);
  assert.equal(buttons("重试更新").length, 2);
  await click("重试更新");
  assert.equal(buttons("立即更新").length, 2);
  assert.doesNotMatch(text(app.root), /更新失败/);
});

test("启动时上次覆盖失败可见，尚未检测到新版也能打开更新设置", async t => {
  const { app, buttons } = await desktop(t, async () => ({ phase: "failed", error: "应用目录不可写" }),
    { ...available, enabled: false, available: false, latest: null, checkedAt: null });
  assert.match(text(app.root), /应用目录不可写/);
  assert.equal(buttons("立即更新").length, 0);
  assert.equal(app.root.findByType("a").props.href, "#app-settings?section=updates");
});

test("版本缺少本机安装包时只提供发布页", async t => {
  const { app, buttons } = await desktop(t, async () => ({ phase: "idle" }),
    { ...available, latest: { ...available.latest!, downloadUrl: page } });
  assert.equal(buttons("立即更新").length, 0);
  assert.deepEqual(app.root.findAllByType("a").map(a => a.props.href), [page, page]);
});
