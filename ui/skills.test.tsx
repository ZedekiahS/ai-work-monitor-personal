import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { SkillsPage } from "./src/skills";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const project = "/projects/notes", source = "/downloads/review";
const clients = [{ id: "codex", label: "Codex" }, { id: "kimi-code", label: "Kimi Code CLI" },
  { id: "claude-code", label: "Claude Code" }];
const sharedRoot = { path: "/home/user/.agents/skills", agents: ["codex", "kimi-code"], scope: "global", importable: false };
const projectRoot = { path: project + "/.claude/skills", agents: ["claude-code"], scope: "project", importable: true };
const skill = (id: string, root: typeof sharedRoot) => ({
  id, name: "review", path: root.path + "/review", locations: [{ ...root, path: root.path + "/review" }],
});
type Request = { url: string; body: Record<string, any> };
async function harness(t: TestContext, intercept?: (request: Request) => Response | Promise<Response> | undefined) {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const body = options.body ? JSON.parse(String(options.body)) : {};
    requests.push({ url, body });
    const custom = intercept?.({ url, body });
    if (custom) return custom;
    if (url.endsWith("/projects")) return Response.json({ folders: [project] });
    if (url.endsWith("/scan")) {
      const roots = body.folder ? [sharedRoot, projectRoot] : [sharedRoot];
      return Response.json({ folder: body.folder ?? null, clients, roots, issues: [],
        skills: roots.map(root => skill(root.scope, root)) });
    }
    if (url.endsWith("/import/preview")) return Response.json({
      name: "review", token: "verified", destination: projectRoot.path + "/review", exists: true,
      changes: [{ path: "SKILL.md", status: "modified", before: "旧指令", after: "新指令" },
        { path: "old.txt", status: "removed", before: "过期附件" }],
    });
    if (url.endsWith("/import/apply")) return Response.json({ destination: projectRoot.path + "/review" });
    if (url.endsWith("/preview")) return Response.json({ files: ["SKILL.md", "scripts/run.py", "assets/logo.png"],
      file: body.file, text: body.file === "assets/logo.png" ? null : body.id + "/" + body.file,
      issue: body.file === "assets/logo.png" ? "二进制文件不能预览" : undefined });
    assert.fail(url);
  });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<SkillsPage/>); });
  t.after(() => act(() => view.unmount()));
  const button = (label: string) => view.root.findAllByType("button")
    .find(b => b.children.filter(child => typeof child === "string").join("").trim() === label);
  const click = (label: string) => act(async () => { const b = button(label); assert.ok(b && !b.props.disabled, label); await b.props.onClick(); });
  const field = (name: string) => view.root.findAllByType("label").find(label => label.children.includes(name))!;
  const change = (name: string, value: string) => act(async () => {
    const input = field(name).findByType(name === "客户端" || name === "预览文件" || name === "导入到" ? "select" : "input");
    input.props.onChange({ target: { value } });
  });
  const submit = (section: string) => act(async () => {
    await view.root.findByProps({ "aria-label": section }).findByType("form").props.onSubmit({ preventDefault() {} });
  });
  const open = async () => { await change("项目文件夹", project); await submit("项目范围"); };
  const compare = async () => {
    await open();
    await click("导入本地 Skill");
    await change("来源文件夹", source);
    await change("导入到", projectRoot.path);
    await submit("导入本地 Skill");
  };
  const rendered = () => JSON.stringify(view.toJSON());
  return { requests, view, button, click, change, field, submit, open, compare, rendered };
}

test("按客户端筛选共享 Skill，区分项目和用户级同名版本，预览附件和二进制状态", async t => {
  const h = await harness(t);
  assert.deepEqual(h.requests.find(r => r.url.endsWith("/scan"))?.body, {});
  assert.equal(h.button("导入本地 Skill")?.props.disabled, true);
  assert.equal(h.view.root.findAllByProps({ "aria-current": "true" }).length, 1);
  assert.match(h.rendered(), /Codex · Kimi Code CLI/);
  await h.open();
  assert.equal(h.view.root.findByProps({ className: "skills-list" }).findAllByType("button").length, 2);
  await h.change("客户端", "claude-code");
  assert.equal(h.view.root.findByProps({ className: "skills-list" }).findAllByType("button").length, 1);
  assert.equal(h.view.root.findByProps({ "aria-label": "SKILL.md" }).children.join(""), "project/SKILL.md");
  await h.change("预览文件", "scripts/run.py");
  assert.equal(h.view.root.findByProps({ "aria-label": "scripts/run.py" }).children.join(""), "project/scripts/run.py");
  await h.change("预览文件", "assets/logo.png");
  assert.match(h.rendered(), /二进制文件不能预览/);
  assert.equal(h.view.root.findAllByType("pre").length, 0);
  await h.change("搜索", "无匹配");
  assert.match(h.rendered(), /没有匹配的 Skill/);
  assert.equal(h.view.root.findAllByProps({ "aria-label": "Skill 文件预览" }).length, 0);
  assert.ok(h.view.root.findByProps({ href: "https://skills.sh/" }));
});

test("导入前显示修改与移除，重新选择来源使预览作废，确认后刷新当前项目", async t => {
  const h = await harness(t);
  await h.compare();
  assert.deepEqual(h.requests.at(-1)?.body, { sourceFolder: source, folder: project, root: projectRoot.path });
  const changed = h.view.root.findAllByProps({ className: "skills-change" })[0];
  await act(() => changed.props.onToggle({ currentTarget: { open: true } }));
  assert.match(h.rendered(), /旧指令/);
  assert.match(h.rendered(), /新指令/);
  assert.match(h.rendered(), /移除/);
  assert.equal(h.requests.filter(r => r.url.endsWith("/apply")).length, 0);
  await h.change("来源文件夹", source + "-2");
  assert.equal(h.button("确认覆盖并导入"), undefined);
  await h.submit("导入本地 Skill");
  await h.click("确认覆盖并导入");
  assert.deepEqual(h.requests.find(r => r.url.endsWith("/apply"))?.body, { token: "verified", overwrite: true });
  assert.deepEqual(h.requests.filter(r => r.url.endsWith("/scan")).at(-1)?.body, { folder: project });
  assert.match(h.rendered(), /已导入到/);
});

test("选定项目中创建新 Skill 无需覆盖已有文件，目录内容一致时无需再写入", async t => {
  let exists = true;
  const h = await harness(t, ({ url }) => {
    if (url.endsWith("/import/preview")) return Response.json({ name: "review", token: "new-folder",
      destination: projectRoot.path + "/review", exists, changes: [{ path: "SKILL.md", status: exists ? "unchanged" : "added" }] });
  });
  await h.compare();
  assert.match(h.rendered(), /无需写入/);
  assert.equal(h.button("确认覆盖并导入"), undefined);
  exists = false;
  await h.submit("导入本地 Skill");
  await h.click("确认导入");
  assert.deepEqual(h.requests.find(r => r.url.endsWith("/apply"))?.body, { token: "new-folder", overwrite: false });
});

test("覆盖时发现外部修改后要求重新预览，保留来源与目标", async t => {
  const h = await harness(t, ({ url }) => url.endsWith("/apply")
    ? Response.json({ error: "预览后目录发生变化" }, { status: 409 }) : undefined);
  await h.compare();
  await h.click("确认覆盖并导入");
  assert.match(h.rendered(), /预览后目录发生变化/);
  assert.equal(h.button("确认覆盖并导入"), undefined);
  assert.equal(h.field("来源文件夹").findByType("input").props.value, source);
  assert.equal(h.field("导入到").findByType("select").props.value, projectRoot.path);
});

test("切换文件时迟到的读取结果不会覆盖当前预览", async t => {
  let finish!: (value: Response) => void;
  const h = await harness(t, ({ url, body }) => {
    if (url.endsWith("/preview") && body.file === "scripts/run.py") return new Promise(resolve => { finish = resolve; });
  });
  await h.change("预览文件", "scripts/run.py");
  await h.change("预览文件", "SKILL.md");
  await act(async () => { finish(Response.json({ files: ["scripts/run.py"], file: "scripts/run.py", text: "过时内容" })); });
  assert.doesNotMatch(h.rendered(), /过时内容/);
  assert.equal(h.view.root.findByProps({ "aria-label": "SKILL.md" }).children.join(""), "global/SKILL.md");
});

test("主动核对展示 Codex 的结果，共用目录中的其他客户端保持未验证", async t => {
  let status = "enabled";
  const h = await harness(t, ({ url }) => url.endsWith("/verify-codex")
    ? Response.json({ statuses: { global: status } }) : undefined);
  await h.open();
  assert.ok(!h.requests.some(r => r.url.endsWith("/verify-codex")));
  await h.click("用 Codex 核对");
  assert.deepEqual(h.requests.at(-1)?.body, { folder: project });
  assert.match(h.rendered(), /Codex 已确认在此项目启用/);
  assert.match(h.rendered(), /其他客户端仅确认目录发现/);
  status = "disabled";
  await h.click("用 Codex 核对");
  assert.match(h.rendered(), /在此项目停用/);
  await h.click("刷新");
  assert.doesNotMatch(h.rendered(), /在此项目停用/);
});
