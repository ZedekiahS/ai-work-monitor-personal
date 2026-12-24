import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { SessionSearchPage } from "./src/session-search";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

const content = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(content).join("");

test("typing waits for the input method, then shows excerpts, context and the session", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const urls: URL[] = [];
  let state = "building";
  t.mock.method(globalThis, "fetch", async (path: string) => {
    const url = new URL(path, "http://localhost");
    urls.push(url);
    const parts = [{ text: "刷新" }, { text: "缓存", hit: true }];
    if (url.pathname === "/api/search/context")
      return Response.json({ messages: [{ ref: "e0", role: "user", at: "", parts: [{ text: "前一句" }] }, { ref: "e1", role: "assistant", at: "", parts }] });
    const q = url.searchParams.get("q");
    return Response.json({
      items: q === "缓存" ? [{ session: { id: "cx", title: "修登录页", project: "app", updatedAt: "" }, hits: 2, excerpts: [{ ref: "e1", role: "assistant", at: "", parts }] }] : [],
      total: q === "缓存" ? 41 : 0, page: Number(url.searchParams.get("page")), pageSize: 20, searchable: true, index: { state, percent: 40 },
    });
  });
  const opened: string[] = [];
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<SessionSearchPage onSelect={(id) => opened.push(id)} />); });
  t.after(() => act(() => view.unmount()));
  const input = () => view.root.findByType("input");
  const button = (label: string) => view.root.findAllByType("button").find((b) => content(b).includes(label))!;
  const tick = (ms: number) => act(async () => t.mock.timers.tick(ms));
  assert.match(content(view.root), /按聊过的内容找会话/);
  assert.match(content(view.root), /建立索引（40%）/);
  await act(async () => { input().props.onCompositionStart(); });
  await act(async () => { input().props.onChange({ target: { value: "huan" } }); });
  await tick(400);
  assert.ok(urls.every((u) => u.searchParams.get("q") === ""));
  await act(async () => { input().props.onChange({ target: { value: "缓存" } }); input().props.onCompositionEnd(); });
  state = "ready";
  await tick(400);
  assert.match(content(view.root), /共 41 个会话/);
  assert.doesNotMatch(content(view.root), /建立索引/);
  assert.equal(content(view.root.findByType("mark")), "缓存");
  await act(async () => button("刷新缓存").props.onClick());
  assert.equal(urls.at(-1)!.searchParams.get("ref"), "e1");
  assert.match(content(view.root), /前一句/);
  await act(async () => button("修登录页").props.onClick());
  assert.deepEqual(opened, ["cx"]);
  await act(async () => button("下一页").props.onClick());
  assert.equal(urls.at(-1)!.searchParams.get("page"), "2");
  await act(async () => view.root.findAllByType("select")[0].props.onChange({ target: { value: "codex" } }));
  assert.equal(urls.at(-1)!.searchParams.get("platform"), "codex");
  assert.equal(urls.at(-1)!.searchParams.get("page"), "1");
  await act(async () => { input().props.onChange({ target: { value: "没有" } }); });
  await tick(400);
  assert.match(content(view.root), /没有找到聊过这些内容的会话/);
});

test("deleting a record refreshes results and leaves an emptied last page", async (t) => {
  let total = 21;
  t.mock.method(globalThis, "fetch", async (path: string) => {
    const page = Number(new URL(path, "http://localhost").searchParams.get("page"));
    const items = Array.from({ length: total }, (_, i) => ({ session: { id: `s${i}`, title: `会话${i}号`, updatedAt: "" }, hits: 1, excerpts: [] }));
    return Response.json({ items: items.slice((page - 1) * 20, page * 20), total, page, pageSize: 20, searchable: true, index: { state: "ready", percent: 100 } });
  });
  const page = (changes: number) => <SessionSearchPage initialQuery="缓存" onSelect={() => {}} changes={changes} />;
  let view!: ReactTestRenderer;
  await act(async () => { view = create(page(0)); });
  t.after(() => act(() => view.unmount()));
  await act(async () => view.root.findAllByType("button").find((b) => content(b).includes("下一页"))!.props.onClick());
  assert.match(content(view.root), /会话20号/);
  total = 20;
  await act(async () => { view.update(page(1)); });
  assert.doesNotMatch(content(view.root), /会话20号/);
  assert.match(content(view.root), /会话19号/);
  assert.match(content(view.root), /共 20 个会话/);
});
