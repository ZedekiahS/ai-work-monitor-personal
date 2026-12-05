import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { McpPage } from "./src/mcp";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const server = (name: string, enabled: boolean, extra = {}) => ({
  id: JSON.stringify(["codex", "user", name]), client: "codex", scope: "user", name, file: "/home/u/.codex/config.toml",
  transport: "stdio", enabled, canToggle: true, command: "npx", args: ["-y", name], env: [{ key: "TOKEN", value: "••••••", secret: true }],
  headers: [], masked: { command: "npx", env: { TOKEN: "••••••" } }, secrets: 1, revision: name + enabled, ...extra,
});
const file = { path: "/home/u/.codex/config.toml", client: "codex", scope: "user", exists: true, revision: "r", backups: [] };

async function harness(t: TestContext) {
  const requests: { url: string; body: Record<string, any> }[] = [];
  let enabled = true;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const body = options.body ? JSON.parse(String(options.body)) : {};
    requests.push({ url, body });
    if (url.endsWith("/projects")) return Response.json({ folders: [] });
    if (url.endsWith("/mcp/scan")) return Response.json({ folder: null, files: [file], servers: [server("docs", enabled), server("web", false)] });
    if (url.endsWith("/mcp/toggle")) { enabled = body.enabled; return Response.json(server("docs", enabled)); }
    if (url.endsWith("/mcp/reveal")) return Response.json({ id: body.id, config: { env: { TOKEN: "real-secret" } } });
    assert.fail(url);
  });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<McpPage/>); });
  t.after(() => act(() => view.unmount()));
  const text = () => JSON.stringify(view.toJSON());
  const button = (label: string) => view.root.findAllByType("button")
    .find(b => b.children.filter(c => typeof c === "string").join("").trim() === label)!;
  return { view, requests, text, button };
}

test("MCP page hides secrets until asked and toggles with the revision it showed", async t => {
  const { view, requests, text, button } = await harness(t);
  assert.ok(text().includes("docs"));
  assert.ok(!text().includes("real-secret"));
  await act(async () => { await button("显示完整配置（含密钥）").props.onClick(); });
  assert.ok(text().includes("real-secret"));
  const toggle = view.root.findAllByProps({ role: "switch" }).find(s => s.props["aria-label"] === "停用 docs")!;
  await act(async () => { await toggle.props.onChange(); });
  const sent = requests.find(r => r.url.endsWith("/mcp/toggle"))!;
  assert.deepEqual([sent.body.revision, sent.body.enabled], ["docstrue", false]);
  assert.ok(text().includes("已停用 docs"));
  assert.ok(!text().includes("real-secret"), "re-hidden after refresh");
});


test("the enabled filter leaves out servers whose state depends on an unopened project", async t => {
  const pending = server("ctx", true, { id: JSON.stringify(["claude-code", "user", "ctx"]), client: "claude-code", enabled: null, canToggle: false });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("/projects")) return Response.json({ folders: [] });
    if (url.endsWith("/mcp/scan")) return Response.json({ folder: null, files: [file], servers: [server("docs", true), server("web", false), pending] });
    assert.fail(url);
  });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<McpPage/>); });
  t.after(() => act(() => view.unmount()));
  const listed = () => view.root.findAllByProps({ className: "mcp-row" }).map(row => row.findByType("strong").children[0]);
  assert.deepEqual(listed(), ["docs", "web", "ctx"]);
  const status = view.root.findAllByType("select").find(s => s.findAllByType("option").some(o => o.props.value === "on"))!;
  await act(async () => { status.props.onChange({ target: { value: "on" } }); });
  assert.deepEqual(listed(), ["docs"]);
  await act(async () => { status.props.onChange({ target: { value: "off" } }); });
  assert.deepEqual(listed(), ["web"]);
});
