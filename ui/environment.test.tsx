import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { EnvironmentPage } from "./src/environment";
import type { Source } from "./src/api";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const source = (id: string): Source => ({
  id,
  label: id,
  kind: "manual",
  environmentId: id,
  pathLabel: id,
  health: "unknown",
  lastScanAt: null,
  errorCount: 0,
  capabilities: {},
});
const report = (id: string, version: string) =>
  Response.json({
    sourceId: id,
    checkedAt: "2026-01-01",
    latest: null,
    directory: "readable",
    sessions: "found",
    archived: "missing",
    cli: { status: "available", version },
    hooks: { status: "off" },
  });

test("Claude environment reports the indexed count with an optional CLI and hides Codex-specific actions", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    sourceId: "claude", platform: "claude-code", checkedAt: "2026-11-27", latest: null,
    indexedSessions: 3, directory: "readable", sessions: "found", archived: null,
    cli: { status: "missing", version: null },
  }));
  let r!: ReactTestRenderer;
  await act(() => { r = create(<EnvironmentPage initialSourceId="claude"
    sources={[{ ...source("claude"), kind: "claude-code" }]} onSourceSettings={() => {}} />); });
  t.after(() => act(() => r.unmount()));
  await act(async () => { await r.root.findAllByType("button").find(b => b.children.includes("检查来源"))!.props.onClick(); });
  const text = JSON.stringify(r.toJSON());
  assert.match(text, /已采集会话/);
  assert.match(text, /桌面端已有的 Claude Code 日志仍可采集/);
  assert.doesNotMatch(text, /运行 Codex 诊断|本机 Monitor Hooks|已归档会话/);
});

test("all sources requires an explicit choice when two sources are enabled", async (t) => {
  const checked: string[] = [];
  const settings: string[] = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/environment/source-check");
    const { sourceId } = JSON.parse(init.body);
    checked.push(sourceId);
    return report(sourceId, "1.0.0");
  });
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(
      <EnvironmentPage
        sources={[source("A"), source("B")]}
        initialSourceId=""
        onSourceSettings={(id: string) => settings.push(id)}
      />,
    );
  });
  t.after(() => act(() => r.unmount()));
  const select = () => r.root.findByType("select");
  const button = (label: string) =>
    r.root.findAllByType("button").find((b) => b.children.includes(label));
  assert.equal(select().props.value, "");
  assert.equal(button("检查来源")?.props.disabled ?? true, true);
  assert.deepEqual(checked, []);
  await act(() => select().props.onChange({ target: { value: "B" } }));
  await act(async () => {
    await button("检查来源")!.props.onClick();
  });
  await act(() => {
    button("来源设置")!.props.onClick();
  });
  assert.deepEqual(checked, ["B"]);
  assert.deepEqual(settings, ["B"]);
});

test("one active source is selected on entry; an unavailable selection is never replaced", async (t) => {
  const a = source("A");
  const b = source("B");
  const show = (initialSourceId: string, sources: Source[]) => (
    <EnvironmentPage
      initialSourceId={initialSourceId}
      sources={sources}
      onSourceSettings={() => {}}
    />
  );
  let r!: ReactTestRenderer;
  await act(() => {
    r = create(show("", [{ ...a, collectionEnabled: false }, b]));
  });
  t.after(() => act(() => r.unmount()));
  const select = () => r.root.findByType("select");
  assert.equal(select().props.value, "B");
  await act(() => r.update(show("", [a])));
  assert.equal(select().props.value, "B");
  assert.match(
    select().findByProps({ value: "B", disabled: true }).children.join(""),
    /停用或移除/,
  );
  assert.ok(
    !r.root
      .findAllByType("button")
      .some((button) => button.children.includes("检查来源")),
  );
  await act(() => r.update(show("missing", [a])));
  assert.equal(select().props.value, "missing");
  await act(() => select().props.onChange({ target: { value: "A" } }));
  assert.equal(select().props.value, "A");
});

test("source checks run on demand and a late result cannot replace a different source", async (t) => {
  const requested: string[] = [];
  let finish!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/environment/source-check");
    const id = JSON.parse(init.body).sourceId;
    requested.push(id);
    return id === "A"
      ? new Promise<Response>((resolve) => {
          finish = resolve;
        })
      : report(id, "B-version");
  });
  let r!: ReactTestRenderer;
  let returned = 0;
  await act(async () => {
    r = create(
      <EnvironmentPage
        initialSourceId="A"
        sources={[source("A"), source("B")]}
        onSourceSettings={() => {}}
        onReturn={() => {
          returned++;
        }}
      />,
    );
  });
  t.after(() => act(() => r.unmount()));
  const button = (name: string) =>
    r.root.findAllByType("button").find((b) => b.children.includes(name))!;
  assert.deepEqual(requested, []);
  await act(async () => {
    void button("检查来源").props.onClick();
  });
  await act(() =>
    r.root.findByType("select").props.onChange({ target: { value: "B" } }),
  );
  await act(async () => {
    await button("检查来源").props.onClick();
  });
  await act(async () => {
    finish(report("A", "A-version"));
  });
  assert.deepEqual(requested, ["A", "B"]);
  assert.match(JSON.stringify(r.toJSON()), /B-version/);
  assert.doesNotMatch(JSON.stringify(r.toJSON()), /A-version/);
  await act(() => button("返回 Monitor 任务").props.onClick());
  assert.equal(returned, 1);
});

test("without active sources the local check reads only CLI and Hooks on demand", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/environment/source-check");
    assert.deepEqual(JSON.parse(init.body), {});
    calls++;
    return Response.json({
      sourceId: null,
      checkedAt: "2026-01-01",
      cli: { status: "available", version: "0.117.2" },
      hooks: { status: "off", lastEvent: null },
    });
  });
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(
      <EnvironmentPage
        sources={[{ ...source("old"), collectionEnabled: false }]}
        initialSourceId="old"
        onSourceSettings={() => {}}
      />,
    );
  });
  t.after(() => act(() => r.unmount()));
  assert.equal(calls, 0);
  const button = r.root
    .findAllByType("button")
    .find((b) => b.children.includes("检查本机"))!;
  await act(async () => {
    await button.props.onClick();
  });
  assert.equal(calls, 1);
  const text = JSON.stringify(r.toJSON());
  assert.match(text, /0\.117\.2/);
  assert.match(text, /本机 Monitor Hooks/);
  assert.doesNotMatch(text, /该来源的最新会话活动/);
});

test("MCP scans on expansion, groups declarations by client and reports only the returned local findings", async t => {
  const folders: (string | null)[] = [];
  const rows = [
    { client: "Codex", scope: "user", name: "docs", transport: "stdio", configFile: "user/config.toml", missingPaths: 0, missingPathNames: [], uncheckedPaths: 0 },
    { client: "Claude Code", scope: "project", name: "docs", transport: "http", configFile: "project/.mcp.json", missingPaths: 2, missingPathNames: ["project/missing.mjs"], uncheckedPaths: 1 },
  ];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "/api/environment/projects") return Response.json({ folders: [] });
    assert.equal(url, "/api/environment/mcp-check");
    const { folder } = JSON.parse(init.body);
    folders.push(folder);
    return Response.json({ services: folder ? rows : rows.slice(0, 1), warnings: folder ? ["Kimi 配置未能完整读取"] : [] });
  });
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { aiwmDesktop: { pickDirectory: async () => "project" } } });
  t.after(() => { if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow); else Reflect.deleteProperty(globalThis, "window"); });
  let r!: ReactTestRenderer;
  await act(async () => { r = create(<EnvironmentPage sources={[]} initialSourceId="" onSourceSettings={() => {}}/>); });
  t.after(() => act(() => r.unmount()));
  const button = (label: string) => r.root.findAllByType("button").find(b => b.children.includes(label))!;
  const text = () => JSON.stringify(r.toJSON());
  assert.deepEqual(folders, []);
  await act(async () => { button("查看配置").props.onClick(); });
  assert.deepEqual(folders, [null]);
  assert.match(text(), /user\/config\.toml/);
  await act(async () => { await button("选择文件夹").props.onClick(); });
  assert.doesNotMatch(text(), /user\/config\.toml/);
  await act(async () => { await button("扫描 MCP 配置").props.onClick(); });
  assert.deepEqual(folders, [null, "project"]);
  const byClient = (name: string) => r.root.findByProps({ "aria-label": name });
  assert.equal(byClient("Codex").findByType("strong").children.join(""), "docs");
  assert.equal(byClient("Claude Code").findByType("strong").children.join(""), "docs");
  assert.match(text(), /项目级/);
  assert.match(text(), /project\/\.mcp\.json/);
  assert.match(text(), /project\/missing\.mjs/);
  assert.match(text(), /个缺失路径未列出/);
  assert.match(text(), /个网络或设备路径/);
  assert.match(text(), /Kimi 配置未能完整读取/);
});

test("changing the MCP folder or collapsing the panel discards pending scans", async t => {
  const responses: ((value: Response) => void)[] = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === "/api/environment/projects") return Response.json({ folders: [] });
    assert.equal(url, "/api/environment/mcp-check");
    return new Promise<Response>(resolve => responses.push(resolve));
  });
  let r!: ReactTestRenderer;
  await act(async () => { r = create(<EnvironmentPage sources={[]} initialSourceId="" onSourceSettings={() => {}}/>); });
  t.after(() => act(() => r.unmount()));
  const button = (label: string) => r.root.findAllByType("button").find(b => b.children.includes(label))!;
  await act(() => button("查看配置").props.onClick());
  await act(() => r.root.findByProps({ placeholder: "项目文件夹的完整路径" }).props.onChange({ target: { value: "project" } }));
  await act(() => { void button("扫描 MCP 配置").props.onClick(); });
  await act(async () => responses[1](Response.json({ services: [], warnings: ["当前路径的提示"] })));
  await act(async () => responses[0](Response.json({ error: "过期路径的错误" }, { status: 400 })));
  assert.match(JSON.stringify(r.toJSON()), /当前路径的提示/);
  assert.doesNotMatch(JSON.stringify(r.toJSON()), /过期路径的错误/);
  await act(() => { void button("扫描 MCP 配置").props.onClick(); });
  await act(() => button("收起配置").props.onClick());
  await act(() => button("查看配置").props.onClick());
  await act(async () => responses[2](Response.json({ services: [], warnings: ["收起之前的提示"] })));
  assert.doesNotMatch(JSON.stringify(r.toJSON()), /收起之前的提示/);
  await act(async () => responses[3](Response.json({ services: [], warnings: [] })));
  assert.match(JSON.stringify(r.toJSON()), /已读取的配置中没有找到 MCP 服务/);
});
