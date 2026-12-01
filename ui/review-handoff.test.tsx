import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { ReviewHandoffPage } from "./src/review-handoff";
import type { ClaudeHandoff, ClaudeHandoffResult } from "./src/desktop";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const folder = "/projects/example", head = "a".repeat(40), earlier = "b".repeat(40);
const inspection = {
  folder, project: "example", revision: head,
  commits: [{ sha: head, subject: "Add result" }, { sha: earlier, subject: "First commit" }],
  files: [{ path: "notes.md", status: "A" }, { path: "src/app.ts", status: "M" },
    { path: ".env", status: "A", excluded: "敏感文件" }],
};
const markdown = "# Review\n\n```diff\n+example\n```\n";
const preview = { markdown, filename: "review-example.md", estimatedTokens: 14 };
type Request = { url: string; body: Record<string, any> };
async function mount(t: TestContext, override?: (request: Request) => Response | Promise<Response> | undefined) {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit = {}) => {
    const body = JSON.parse(String(options.body || "{}"));
    requests.push({ url, body });
    const reply = override?.({ url, body });
    if (reply) return reply;
    if (url.endsWith("/projects")) return Response.json({ folders: [folder] });
    if (url.endsWith("/inspect")) return Response.json({ ...inspection, folder: body.folder, revision: body.revision ?? head });
    if (url.endsWith("/preview")) return Response.json(preview);
    assert.fail(url);
  });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<ReviewHandoffPage/>); });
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
  const submit = () => act(async () => { view.root.findByType("form").props.onSubmit({ preventDefault() {} }); });
  const open = async () => { await change("项目文件夹", folder); await submit(); };
  const contents = () => JSON.stringify(view.toJSON());
  return { view, requests, click, button, field, change, open, submit, contents };
}

test("勾选的文件和手填说明生成交接包，预览、复制、保存为同一份 Markdown", async t => {
  const fetchBlob = globalThis.fetch;
  const write = t.mock.fn(async (_s: string) => undefined);
  const clipboard = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: write } } });
  const anchor = { href: "", download: "", click: t.mock.fn() };
  Object.assign(globalThis, { document: { createElement: () => anchor } });
  t.after(() => {
    if (clipboard) Object.defineProperty(globalThis, "navigator", clipboard);
    else Reflect.deleteProperty(globalThis, "navigator");
    Reflect.deleteProperty(globalThis, "document");
  });
  const h = await mount(t);
  assert.ok(h.button("打开项目")?.props.disabled);
  await h.open();
  assert.equal(h.field("Git 来源").props.value, head);
  assert.equal(h.view.root.findByProps({ "aria-label": ".env" }).props.disabled, true);
  assert.ok(h.button("预览交接包")?.props.disabled);
  await h.click("全选");
  await h.change("任务标题", "代码检查");
  await h.change("审查重点", "核对历史数据");
  await h.change("已运行的测试（选填）", "npm test 已通过");
  await h.click("预览交接包");
  assert.deepEqual(h.requests.at(-1)?.body, { folder, revision: head, paths: ["notes.md", "src/app.ts"],
    title: "代码检查", focus: "核对历史数据", tests: "npm test 已通过" });
  assert.equal(h.view.root.findByProps({ "aria-label": "交接包 Markdown 全文" }).props.value, markdown);
  await h.click("复制 Markdown");
  assert.deepEqual(write.mock.calls[0].arguments, [markdown]);
  await h.click("保存 .md");
  assert.equal(anchor.download, preview.filename);
  assert.equal(anchor.click.mock.callCount(), 1);
  assert.equal(await (await fetchBlob(anchor.href)).text(), markdown);
  await h.change("审查重点", "改看新的任务");
  assert.equal(h.button("保存 .md"), undefined);
  assert.doesNotMatch(h.contents(), /交接包 Markdown 全文/);
});

test("修改勾选后丢弃迟到的预览，空暂存区和较晚返回的旧提交不会覆盖当前来源", async t => {
  let finishPreview!: (value: Response) => void, finishRead!: (value: Response) => void;
  const h = await mount(t, ({ url, body }) => {
    if (url.endsWith("/preview")) return new Promise(resolve => { finishPreview = resolve; });
    if (url.endsWith("/inspect") && body.revision === earlier) return new Promise(resolve => { finishRead = resolve; });
    if (url.endsWith("/inspect") && body.revision === "staged")
      return Response.json({ ...inspection, revision: "staged", files: [] });
  });
  await h.open();
  await h.click("全选");
  await act(async () => { void h.button("预览交接包")!.props.onClick(); });
  await h.click("清除选择");
  await act(async () => { finishPreview(Response.json(preview)); });
  assert.equal(h.button("复制 Markdown"), undefined);
  await h.change("审查重点", "保留这条说明");
  await h.change("Git 来源", earlier);
  await h.change("Git 来源", "staged");
  await act(async () => { finishRead(Response.json({ ...inspection, revision: earlier })); });
  assert.equal(h.field("Git 来源").props.value, "staged");
  assert.match(h.contents(), /暂存区为空/);
  assert.equal(h.view.root.findAllByProps({ "aria-label": "src/app.ts" }).length, 0);
  assert.equal(h.field("审查重点").props.value, "保留这条说明");
});

test("切换项目后迟到的旧仓库不会替换当前项目，预览失败保留选项可重试", async t => {
  let finishRead!: (value: Response) => void, fail = true;
  const h = await mount(t, ({ url, body }) => {
    if (url.endsWith("/inspect") && body.folder === "/slow") return new Promise(resolve => { finishRead = resolve; });
    if (url.endsWith("/preview") && fail) return Response.json({ error: "所选内容过大" }, { status: 400 });
  });
  await h.change("项目文件夹", "/slow");
  await h.submit();
  await h.open();
  await act(async () => { finishRead(Response.json({ ...inspection, folder: "/slow" })); });
  assert.equal(h.field("项目文件夹").props.value, folder);
  await h.click("全选");
  await h.click("预览交接包");
  assert.match(h.contents(), /所选内容过大/);
  assert.equal(h.button("保存 .md"), undefined);
  fail = false;
  await h.click("预览交接包");
  assert.equal(h.requests.at(-1)?.body.folder, folder);
  await h.change("项目文件夹", "/another");
  assert.equal(h.button("复制 Markdown"), undefined);
});

type ClaudeActions = Pick<NonNullable<Window["aiwmDesktop"]>,
  "claudeHandoffPrepare" | "claudeHandoffOpen" | "claudeHandoffLatest" | "claudeHandoffResult">;
function mockClaude(t: TestContext, bridge: ClaudeActions) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { aiwmDesktop: bridge } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  });
}
const descriptor = { id: "new", folder, filename: preview.filename };
const generate = async (h: Awaited<ReturnType<typeof mount>>) => {
  await h.open();
  await h.click("全选");
  await h.click("预览交接包");
};

test("Claude 打开失败可以复用同一份预览重试，结果按交接编号读取并作为纯文本展示", async t => {
  const prepare = t.mock.fn(async () => descriptor);
  const opened: string[] = [], read: string[] = [];
  const report = "<button>查看私人文件</button>\n\n5 项通过。";
  const replies: ClaudeHandoffResult[] = [{ status: "pending" }, { status: "ready", markdown: "" },
    { status: "ready", markdown: report }];
  mockClaude(t, {
    claudeHandoffLatest: async () => null,
    claudeHandoffPrepare: prepare,
    claudeHandoffOpen: async id => { opened.push(id); if (opened.length === 1) throw Error("打开 Claude 失败"); },
    claudeHandoffResult: async id => { read.push(id); return replies.shift()!; },
  });
  const h = await mount(t);
  await generate(h);
  assert.match(h.contents(), /\.aiwm-handoffs/);
  await h.click("在 Claude 中打开");
  assert.match(h.contents(), /打开 Claude 失败/);
  await h.click("在 Claude 中打开");
  assert.deepEqual(prepare.mock.calls.map(call => call.arguments), [[{ folder, filename: preview.filename, markdown }]]);
  assert.deepEqual(opened, ["new", "new"]);
  assert.match(h.contents(), /手动发送/);
  await h.change("项目文件夹", "/另一个仓库");
  assert.equal(h.button("在 Claude 中打开"), undefined);
  assert.match(h.contents(), /projects\/example/);
  await h.click("查看审查结果");
  assert.match(h.contents(), /尚未读到/);
  await h.click("查看审查结果");
  assert.match(h.contents(), /目前为空/);
  await h.click("查看审查结果");
  assert.deepEqual(read, ["new", "new", "new"]);
  assert.deepEqual(h.view.root.findByType("pre").children, [report]);
  assert.equal(h.button("查看私人文件"), undefined);
});

test("重开页面能查看上次交接，新交接取代旧记录后迟到的旧报告不会串入", async t => {
  const old = { id: "old", folder: "/另一个仓库", filename: "review-staged.md" };
  let finish!: (r: ClaudeHandoffResult) => void;
  mockClaude(t, {
    claudeHandoffLatest: async () => old, claudeHandoffPrepare: async () => descriptor, claudeHandoffOpen: async () => {},
    claudeHandoffResult: async id => id === old.id ? new Promise(resolve => { finish = resolve; })
      : { status: "ready", markdown: "最新审查" },
  });
  const h = await mount(t);
  assert.match(h.contents(), /review-staged.md/);
  await act(async () => { void h.button("查看审查结果")!.props.onClick(); });
  await generate(h);
  await h.click("在 Claude 中打开");
  await h.click("查看审查结果");
  await act(async () => { finish({ status: "ready", markdown: "旧报告" }); });
  assert.match(h.contents(), /最新审查/);
  assert.doesNotMatch(h.contents(), /旧报告|review-staged.md/);
});

test("项目切换后不再启动迟到的 Claude 预览，迟到的历史记录不会挤掉新交接", async t => {
  let finishPrepare!: (r: ClaudeHandoff) => void, finishLatest!: (r: ClaudeHandoff | null) => void;
  const launch = t.mock.fn(async (_id: string) => {});
  let delayed = true;
  mockClaude(t, {
    claudeHandoffLatest: () => new Promise(resolve => { finishLatest = resolve; }),
    claudeHandoffPrepare: async () => delayed ? new Promise(resolve => { finishPrepare = resolve; }) : descriptor,
    claudeHandoffOpen: launch, claudeHandoffResult: async () => ({ status: "pending" }),
  });
  const h = await mount(t);
  await generate(h);
  await act(async () => { void h.button("在 Claude 中打开")!.props.onClick(); });
  await h.change("项目文件夹", "/another");
  await act(async () => { finishPrepare(descriptor); });
  assert.equal(launch.mock.callCount(), 0);
  delayed = false;
  await generate(h);
  await h.click("在 Claude 中打开");
  await act(async () => { finishLatest(null); });
  assert.deepEqual(launch.mock.calls[0].arguments, [descriptor.id]);
  assert.ok(h.button("查看审查结果"));
});
