import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import type { UpdateStatus } from "../core/update-check";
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
