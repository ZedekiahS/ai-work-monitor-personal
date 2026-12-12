import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { WasteView } from "./src/waste";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

function content(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(content).join("");
}

test("耗额度排行展开后显示原因，并能按需读取记录文件分析", async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(url);
    if (url.startsWith("/api/usage/waste/"))
      return Response.json({
        available: true, limitation: null,
        stats: { toolCalls: 40, failedCalls: 6, reads: 20, redundantReads: 9, compactions: 0 },
        hints: [{ code: "repeated_reads", severity: "medium", title: "反复读取没改动的文件", detail: "a.ts 多读 5 次" }],
      });
    return Response.json({
      total: 1000, sessionCount: 3,
      sessions: [
        { sessionId: "codex:1", title: "重构", project: "app", platform: "codex", model: "gpt", parentId: null, total: 800,
          responses: 9, maxInput: 200000, turns: 2, toolCalls: 40, lastAt: "",
          hints: [{ code: "long_context", severity: "high", title: "上下文过长", detail: "9 次请求超过 15 万" }] },
        { sessionId: "claude-code:2", title: "", project: "", platform: "claude-code", model: "", parentId: "p", total: 200,
          responses: 1, maxInput: 1, turns: 1, toolCalls: 0, lastAt: "", hints: [] },
      ],
    });
  });
  const opened: string[] = [];
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<WasteView query={new URLSearchParams("from=2026-12-01")} revision={0} onOpenSession={(id) => opened.push(id)} />);
  });
  try {
    assert.equal(urls[0], "/api/usage/waste?from=2026-12-01");
    const text = content(view.root);
    assert.match(text, /共 3 条会话用了/);
    assert.match(text, /上下文过长/);
    assert.match(text, /子任务/);
    const rows = view.root.findAll((n) => n.props.className === "waste-summary");
    await act(async () => rows[0].props.onClick());
    assert.match(content(view.root), /9 次请求超过 15 万/);
    const check = view.root.findAllByType("button").find((b) => content(b).includes("查看原因"))!;
    await act(async () => check.props.onClick());
    assert.equal(urls[1], "/api/usage/waste/codex%3A1");
    assert.match(content(view.root), /其中 9 次是重复读取/);
    assert.match(content(view.root), /a\.ts 多读 5 次/);
    await act(async () => view.root.findAllByType("button").find((b) => content(b).includes("打开会话详情"))!.props.onClick());
    assert.deepEqual(opened, ["codex:1"]);
  } finally {
    await act(async () => view.unmount());
  }
});
