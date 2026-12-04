import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { SessionReferencesPage } from "./src/session-references";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const folder = "/projects/example";
type Request = { url: string; body: Record<string, any> };
async function mount(t: TestContext, override?: (request: Request) => Response | Promise<Response> | undefined) {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit = {}) => {
    const body = JSON.parse(String(options.body || "{}"));
    requests.push({ url, body });
    const reply = override?.({ url, body });
    if (reply) return reply;
    if (url.endsWith("/projects")) return Response.json({ folders: [folder] });
    assert.fail(url);
  });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<SessionReferencesPage/>); });
  t.after(() => act(async () => view.unmount()));
  const button = (label: string) => view.root.findAllByType("button").find(b => b.children.includes(label));
  const click = (label: string) => act(async () => {
    const b = button(label);
    assert.ok(b && !b.props.disabled, label);
    await b.props.onClick();
  });
  const field = (label: string) => view.root.findAllByType("label").find(l => l.children.includes(label))!
    .find(n => ["input", "select", "textarea"].includes(String(n.type)));
  const change = (name: string, value: string) => act(async () => {
    field(name).props.onChange({ target: { value } });
  });
  const contents = () => JSON.stringify(view.toJSON());
  return { view, requests, click, button, field, change, contents };
}

test("当前项目的两个客户端都能取得引用配置，换项目后清除旧路径", async t => {
  const h = await mount(t, ({ url, body }) => url.endsWith("/session-references/config")
    ? Response.json({ project: body.folder, codex: "TOML cfg", claude: "JSON cfg" }) : undefined);
  assert.ok(h.button("配置只读会话引用")?.props.disabled);
  await h.change("项目文件夹", folder);
  await h.click("配置只读会话引用");
  assert.equal(h.requests.at(-1)?.body.folder, folder);
  const snippet = () => h.view.root.findByProps({ "aria-label": "会话引用配置" }).props.value;
  assert.equal(snippet(), "TOML cfg");
  await h.change("客户端", "claude");
  assert.equal(snippet(), "JSON cfg");
  await h.change("项目文件夹", "/another");
  assert.ok(h.button("配置只读会话引用"));
  assert.doesNotMatch(h.contents(), /JSON cfg/);
});
