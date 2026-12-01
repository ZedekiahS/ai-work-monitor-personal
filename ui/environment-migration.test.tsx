import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { EnvironmentMigrationPage } from "./src/environment-migration";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const instruction = { id: "rules", kind: "instruction", scope: "project", root: "project", name: "AGENTS.md", agents: ["codex"], fileCount: 1, bytes: 12 };
const skill = { ...instruction, id: "skill", kind: "skill", scope: "user", root: ".agents/skills", name: "review" };
const mcp = { id: "svc", client: "Codex", scope: "user", name: "Sample MCP", transport: "stdio", requiresAuth: true, checkPaths: true };
const bundle = { format: "ai-work-environment", version: 1, items: [], mcp: [mcp] };
const preview = { token: "new-machine-token", warnings: [], items: [
  { ...instruction, status: "changed", destination: "/new/AGENTS.md", files: [{ path: "AGENTS.md", state: "changed", before: "local", after: "incoming" }] },
  { ...skill, status: "new", files: [{ path: "SKILL.md", state: "new", after: "skill" }] },
  { ...skill, id: "blocked", status: "blocked", name: "other", reason: "目标路径无法恢复", files: [] },
], mcp: [{ ...mcp, targetState: "matched", missingPaths: 12,
  missingPathNames: Array.from({ length: 10 }, (_, i) => `/target/mcp/server-${i}.js`) }] };

type Request = { url: string; body: Record<string, unknown> };
async function mount(t: TestContext, handle?: (req: Request) => Response | Promise<Response> | undefined) {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit = {}) => {
    const req = { url, body: JSON.parse(String(options.body ?? "{}")) };
    requests.push(req);
    const custom = handle?.(req);
    if (custom) return custom;
    if (url.endsWith("/projects")) return Response.json({ folders: ["/source"] });
    if (url.endsWith("/scan")) return Response.json({ items: [instruction, skill], mcp: [mcp], warnings: ["跳过一项"] });
    if (url.endsWith("/export")) return Response.json({ filename: "environment.json", bundle });
    if (url.endsWith("/preview")) return Response.json(preview);
    if (url.endsWith("/apply")) return Response.json({ restored: 2, unchanged: 0 });
    assert.fail(url);
  });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<EnvironmentMigrationPage/>); });
  t.after(() => act(async () => view.unmount()));
  const button = (name: string) => view.root.findAllByType("button").find(b => b.children.includes(name));
  const click = (name: string) => act(async () => {
    const b = button(name); assert.ok(b && !b.props.disabled, name); await b.props.onClick();
  });
  const boxes = () => view.root.findAllByType("input").filter(i => i.props.type === "checkbox");
  const check = (index: number) => act(async () => {
    const box = boxes()[index]; assert.ok(!box.props.disabled); box.props.onChange({ target: { checked: !box.props.checked } });
  });
  const setFolder = (value: string) => act(async () => {
    view.root.findByProps({ list: "migration-projects" }).props.onChange({ target: { value } });
  });
  const setFile = (file: Partial<File>) => act(async () => {
    view.root.findByProps({ type: "file" }).props.onChange({ currentTarget: { files: [file] } });
  });
  const read = () => JSON.stringify(view.toJSON());
  return { view, button, click, boxes, check, setFile, setFolder, requests, read };
}

test("scan and export include only explicitly checked assets and MCP names", async t => {
  const realFetch = globalThis.fetch;
  const anchor = { download: "", href: "", click: t.mock.fn() };
  Object.assign(globalThis, { document: { createElement: () => anchor } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  const h = await mount(t);
  await h.setFolder("/source");
  await h.click("扫描可备份项目");
  assert.match(h.read(), /跳过一项/);
  assert.ok(h.button("导出所选项（0）")?.props.disabled);
  assert.deepEqual(h.boxes().map(i => i.props.checked), [false, false, false]);
  await h.check(0); await h.check(2);
  await h.click("导出所选项（2）");
  assert.deepEqual(h.requests.at(-1)?.body, { folder: "/source", ids: ["rules"], mcpIds: ["svc"] });
  assert.equal(anchor.download, "environment.json");
  assert.deepEqual(await (await realFetch(anchor.href)).json(), bundle);
  await h.setFolder("/another");
  assert.equal(h.boxes().length, 0);
});

test("restore requires preview, explicit selection and fresh confirmation for changed selection", async t => {
  const h = await mount(t);
  await h.click("从备份恢复");
  assert.ok(h.button("预览恢复差异")?.props.disabled);
  await h.setFile(new File([JSON.stringify(bundle)], "portable.json"));
  await h.setFolder("/new");
  await h.click("预览恢复差异");
  assert.deepEqual(h.requests.at(-1)?.body, { folder: "/new", bundle });
  assert.match(h.read(), /本机已配置同名同类型服务/);
  const notes = h.view.root.findAllByType("small").map(el => el.children.join(""));
  assert.ok(notes.includes("本机有 12 个路径不存在"));
  assert.ok(notes.includes("另有 2 个缺失路径未列出"));
  const paths = h.view.root.findByProps({ "aria-label": "本机缺失的路径" });
  assert.deepEqual(paths.findAllByType("code").map(el => el.children.join("")), preview.mcp[0].missingPathNames);
  assert.match(h.read(), /检查登录状态/);
  await act(async () => {
    h.view.root.findAllByProps({ className: "migration-diff" })[0].props.onToggle({ currentTarget: { open: true } });
  });
  assert.deepEqual(h.view.root.findAllByType("pre").map(el => el.children.join("")), ["local", "incoming"]);
  assert.deepEqual(h.boxes().map(i => [i.props.checked, i.props.disabled]), [[false,false],[false,false],[false,true]]);
  await h.check(0);
  assert.ok(h.button("恢复所选项（1）")?.props.disabled);
  await h.check(3);
  assert.ok(!h.button("恢复所选项（1）")?.props.disabled);
  await h.check(1);
  assert.ok(h.button("恢复所选项（2）")?.props.disabled);
  await h.check(3);
  await h.click("恢复所选项（2）");
  assert.deepEqual(h.requests.at(-1)?.body, { token: "new-machine-token", ids: ["rules","skill"], overwrite: true });
  assert.match(h.read(), /已恢复 2 项/);
  assert.match(h.read(), /MCP 迁移清单/);
  assert.equal(h.boxes().length, 0);
});

test("changed destination discards late previews and malformed backup never reaches apply", async t => {
  let resolvePreview!: (r: Response) => void;
  const h = await mount(t, req => req.url.endsWith("/preview")
    ? new Promise<Response>(resolve => { resolvePreview = resolve; }) : undefined);
  await h.click("从备份恢复");
  await h.setFile(new File(["{"], "broken.json"));
  await h.click("预览恢复差异");
  assert.match(h.read(), /无法读取备份 JSON/);
  assert.ok(!h.requests.some(req => req.url.endsWith("/preview")));
  await h.setFile(new File([JSON.stringify(bundle)], "portable.json"));
  await act(async () => { void h.button("预览恢复差异")!.props.onClick(); });
  await h.setFolder("/new-destination");
  await act(async () => { resolvePreview(Response.json(preview)); });
  assert.doesNotMatch(h.read(), /核对恢复内容/);
  assert.equal(h.boxes().length, 0);
});
