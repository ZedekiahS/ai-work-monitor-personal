import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { ProcessesPage } from "./src/processes";
import type { ProcessReport } from "../server/process-usage";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const text = (node: ReactTestInstance | string): string => typeof node === "string" ? node : node.children.map(text).join("");
const MB = 1024 ** 2;
const process = (pid: number) => ({ pid, cpu: 1, memory: 100 * MB, startedAt: "2026-12-24T00:00:00Z" });
const report: ProcessReport = {
  sampledAt: "2026-12-24T01:00:00Z", platform: "win32", cores: 8, totalMemory: 16384 * MB, cpu: 5, memory: 1536 * MB,
  groups: [
    { id: "codex", cpu: 1, memory: 100 * MB, count: 1, entries: [{ name: "desktop", owner: "codex", copies: 1, cpu: 1, memory: 100 * MB, processes: [process(1)] }] },
    { id: "claude-code", cpu: 0, memory: 0, count: 0, entries: [] },
    { id: "mcp", cpu: 4, memory: 400 * MB, count: 4, entries: [
      { name: "playwright", owner: "codex", copies: 3, cpu: 3, memory: 300 * MB, processes: [2, 3, 4].map(process) },
      { name: "files", owner: null, copies: 1, cpu: 1, memory: 100 * MB, processes: [process(5)] }] },
  ],
  leftovers: [{ kind: "mcp", name: "files", pid: 5, count: 1, cpu: 1, memory: 100 * MB, startedAt: "2026-12-24T00:00:00Z" }],
};

test("电脑占用显示分组、重复的 MCP 和残留进程，暂停或窗口隐藏时不再读取", async t => {
  let tick = () => {}, timers = 0;
  const doc = { hidden: false };
  Object.assign(globalThis, { document: doc, window: { setInterval: (fn: () => void) => { tick = fn; return ++timers; }, clearInterval: () => { tick = () => {}; } } });
  const fetched = t.mock.method(globalThis, "fetch", async (url: string) => { assert.equal(url, "/api/processes"); return Response.json(report); });
  let app!: ReactTestRenderer;
  t.after(async () => {
    await act(async () => app.unmount());
    for (const key of ["window", "document"]) Reflect.deleteProperty(globalThis, key);
  });
  await act(async () => { app = create(<ProcessesPage/>); });
  const page = text(app.root);
  assert.match(page, /1\.5 GB占本机 16\.0 GB 的 9\.4%/);
  assert.match(page, /桌面应用/);
  assert.match(page, /由 Codex 启动 · 3 份 · 3 个进程重复开了 3 份/);
  assert.match(page, /启动它的程序已退出/);
  assert.match(page, /任务管理器/);
  assert.doesNotMatch(page, /Claude Code/);
  await act(async () => tick());
  assert.equal(fetched.mock.callCount(), 2);
  doc.hidden = true;
  await act(async () => tick());
  doc.hidden = false;
  await act(async () => app.root.findAllByType("button").find(b => text(b).includes("暂停自动刷新"))!.props.onClick());
  await act(async () => tick());
  assert.equal(fetched.mock.callCount(), 2);
});
