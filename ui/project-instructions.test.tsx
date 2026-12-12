import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { ProjectInstructionsPage } from "./src/project-instructions";
import { ProjectList } from "./src/project-list";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const clients = [
  { id: "codex", label: "Codex", defaultFile: "AGENTS.md" },
  { id: "claude", label: "Claude Code", defaultFile: "CLAUDE.md" },
  { id: "kimi", label: "Kimi Code", defaultFile: "AGENTS.md" },
  { id: "fixture", label: "测试客户端", defaultFile: "RULES.md" },
];
const previous = { id: "b1", createdAt: "2026-11-20T00:00:00Z" };
const file = (path: string, text: string, agents: string[]) => ({
  path, text, agents, scope: "project", writable: true, revision: "r1" as string | null,
  references: [] as string[], backups: [] as (typeof previous)[],
});
const startFiles = () => [
  file("AGENTS.md", "共同规则\r\n先验证", ["codex", "kimi"]),
  { ...file("AGENTS.override.md", "", ["codex"]), revision: null },
  { ...file("CLAUDE.md", "@AGENTS.md\n仅供 Claude 使用", ["claude"]), references: ["AGENTS.md"], backups: [previous] },
  { ...file("RULES.md", "", ["fixture"]), revision: null },
  { ...file("~/.codex/AGENTS.md", "全局样例", ["codex"]), scope: "global", writable: false },
];
const folders = ["C:\\work\\one", "C:\\work\\two"];
async function harness(t: TestContext, files = startFiles()) {
  const saved: { folder: string; path: string; revision: string | null; text?: string; backupId?: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (url.endsWith("/projects")) return Response.json({ folders });
    const body = JSON.parse(String(options.body));
    if (url.endsWith("/open")) return Response.json({ folder: body.folder, files, clients });
    const match = files.find(f => f.path === body.path)!;
    saved.push(body);
    if (body.revision !== match.revision) return Response.json({ error: "文件已被修改" }, { status: 409 });
    match.text = url.endsWith("/restore") ? "已恢复的原文" : body.text;
    match.revision = "written";
    return Response.json(match);
  });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<ProjectInstructionsPage initialFolder={folders[0]}/>); });
  t.after(() => act(() => view.unmount()));
  const button = (label: string, scope = view.root) => scope.findAllByType("button")
    .find(b => b.children.filter(child => typeof child === "string").join("").trim() === label)!;
  const editor = (path: string) => view.root.findByProps({ "aria-label": path + " 编辑区" });
  const area = (path: string) => editor(path).findByType("textarea");
  const edit = (path: string, value: string) => act(() => area(path).props.onChange({ target: { value } }));
  const click = (label: string, scope?: ReturnType<typeof editor>) => act(async () => { await button(label, scope).props.onClick(); });
  return { files, saved, view, editor, area, edit, click, button };
}

test("项目按名称显示，可搜索路径，同名项目和临时工作区仍按原目录打开", async t => {
  const scratch = "/Claude/scratch-workspaces/user/org/scratch-2026-12-01-2e255a";
  const roots = [scratch, "/work/example", "/other/example", "/work/scratch-2026-12-01-2e255a"];
  const names = { [roots[1]]: "历史年表", [roots[2]]: "历史年表" };
  const opened: string[] = [];
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<ProjectList folders={roots} directory={{ folders: roots, names }} busy={false}
      open={folder => { opened.push(folder); }}/>);
  });
  t.after(() => act(() => view.unmount()));
  const buttons = () => view.root.findAllByType("button");
  assert.deepEqual(buttons().slice(0, 2).map(b => b.findByType("strong").children.join("")), ["历史年表", "历史年表"]);
  assert.equal(buttons()[1].findByType("small").children.join(""), roots[2]);
  assert.equal(view.root.findByProps({ title: scratch }).parent?.props.open, false);
  const search = async (value: string) => act(() => view.root.findByType("input").props.onChange({ target: { value } }));
  await search("年表");
  assert.equal(buttons().length, 2);
  buttons()[1].props.onClick();
  await search("scratch-workspaces");
  assert.equal(buttons().length, 1);
  assert.equal(buttons()[0].parent?.props.open, true);
  buttons()[0].props.onClick();
  assert.deepEqual(opened, [roots[2], scratch]);
});

test("Claude 临时工作区显示会话标题和日期，仍留在临时工作区分组", async t => {
  const scratch = "/Claude/scratch-workspaces/user/org/scratch-2026-12-07-d01508";
  const roots = ["/work/example", scratch];
  const names = { [roots[0]]: "历史年表", [scratch]: "选校与申请策略" };
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<ProjectList folders={roots} directory={{ folders: roots, names }} busy={false} open={() => {}}/>);
  });
  t.after(() => act(() => view.unmount()));
  const item = view.root.findByProps({ title: scratch });
  assert.equal(item.findByType("strong").children.join(""), "选校与申请策略");
  assert.equal(item.findByType("small").children.join(""), "2026-12-07");
  assert.match(view.root.findAllByType("summary").map(s => s.children.join("")).join(), /Claude 临时工作区/);
  assert.equal(item.parent?.type, "details");
});

test("共享规则只出现一次，空项目默认并排比较不同客户端的主文件", async t => {
  const files = startFiles().map(f => ({ ...f, revision: null }));
  const h = await harness(t, files);
  assert.deepEqual(h.view.root.findAllByType("textarea").map(n => n.props["aria-label"]), ["AGENTS.md 内容", "CLAUDE.md 内容"]);
  assert.match(h.editor("AGENTS.md").findByType("label").findByType("span").children.join(""), /Codex.*Kimi Code/);
  const select = h.editor("CLAUDE.md").findByType("select");
  await act(() => select.props.onChange({ target: { value: "RULES.md" } }));
  assert.ok(h.area("RULES.md"));
  assert.equal(h.view.root.findAllByType("textarea").length, 2);
  assert.equal(h.saved.length, 0);
});

test("选区先进入预览，明确保存后才写入目标，保留引用和专属规则", async t => {
  const h = await harness(t);
  const area = h.area("AGENTS.md");
  await act(() => area.props.onSelect({ currentTarget: { selectionStart: 5, selectionEnd: 8 } }));
  await h.click("追加选区到 CLAUDE.md", h.editor("AGENTS.md"));
  assert.equal(h.saved.length, 0);
  await h.click("加入目标草稿");
  const draft = "@AGENTS.md\n仅供 Claude 使用\n\n先验证";
  assert.equal(h.area("CLAUDE.md").props.value, draft);
  assert.equal(h.saved.length, 0);
  await h.click("预览保存", h.editor("CLAUDE.md"));
  await h.click("确认保存");
  assert.deepEqual(h.saved, [{ folder: folders[0], path: "CLAUDE.md", revision: "r1", text: draft }]);
  assert.equal(h.area("AGENTS.md").props.value, "共同规则\n先验证");
});

test("外部修改后保留草稿，重读预览后使用最新版本；备份恢复需要确认", async t => {
  const h = await harness(t);
  await h.edit("CLAUDE.md", "本地草稿");
  const target = h.files.find(f => f.path === "CLAUDE.md")!;
  Object.assign(target, { revision: "r2", text: "外部更新" });
  await h.click("预览保存", h.editor("CLAUDE.md"));
  await h.click("确认保存");
  assert.equal(h.area("CLAUDE.md").props.value, "本地草稿");
  await h.click("重新读取并比较 CLAUDE.md");
  assert.match(JSON.stringify(h.view.toJSON()), /外部更新/);
  assert.equal(h.saved.length, 1);
  await h.click("确认保存");
  assert.equal(h.saved[1].revision, "r2");
  await h.click("恢复此版", h.editor("CLAUDE.md"));
  assert.equal(h.saved.length, 2);
  await h.click("确认恢复");
  assert.equal(h.saved[2].backupId, "b1");
  assert.equal(h.area("CLAUDE.md").props.value, "已恢复的原文");
});

test("切换项目后草稿与项目绑定，全局文件只读", async t => {
  const h = await harness(t);
  await h.edit("AGENTS.md", "项目一的草稿");
  const open = (folder: string) => act(async () => { await h.view.root.findByProps({ title: folder }).props.onClick(); });
  await open(folders[1]);
  assert.equal(h.area("AGENTS.md").props.value, "共同规则\n先验证");
  await open(folders[0]);
  assert.equal(h.area("AGENTS.md").props.value, "项目一的草稿");
  const global = h.view.root.findAllByType("details").find(d => d.findByType("summary").children.includes("全局指令 · 只读"))!;
  assert.equal(global.findByType("pre").children.join(""), "全局样例");
  assert.equal(global.findAllByType("textarea").length, 0);
  assert.equal(h.saved.length, 0);
});

test("分开高亮两处修改，中间未变的行保留为普通上下文；大文件显示有界区间", async t => {
  const files = startFiles();
  files[0].text = "标题\n原要求 A\n这行始终相同\n原要求 B\n结尾";
  const h = await harness(t, files);
  await h.edit("AGENTS.md", "标题\n新要求 A\n这行始终相同\n新要求 B\n结尾");
  await h.click("预览保存", h.editor("AGENTS.md"));
  const changes = h.view.root.findAllByProps({ "data-kind": "change" });
  assert.equal(changes.length, 2);
  assert.deepEqual(changes.flatMap(change => change.findAllByType("pre").map(n => n.children.join(""))),
    ["原要求 A", "新要求 A", "原要求 B", "新要求 B"]);
  assert.equal(h.view.root.findByProps({ className: "instruction-common" }).findByType("pre").children.join(""), "这行始终相同");
  const many = Array.from({ length: 800 }, (_, i) => "行 " + i);
  files[0].text = many.join("\n");
  await h.click("重新读取");
  await h.edit("AGENTS.md", many.reverse().join("\n"));
  await h.click("预览保存", h.editor("AGENTS.md"));
  const overview = h.view.root.findByProps({ "data-kind": "overview" });
  assert.equal(overview.findAllByType("pre").length, 2);
  assert.match(JSON.stringify(h.view.toJSON()), /包含未改动的行/);
});

test("全局指令需确认解锁后才能编辑，保存时带上解锁标记，可重新锁定", async t => {
  const files = startFiles();
  Object.assign(files[4], { unlockable: true });
  const h = await harness(t, files);
  const globals = () => h.view.root.findAllByType("details").find(d => d.findByType("summary").children.join("").startsWith("全局指令"))!;
  assert.equal(globals().findAllByType("textarea").length, 0);
  await h.click("解锁编辑", globals());
  assert.equal(globals().findAllByType("textarea").length, 0);
  assert.match(JSON.stringify(h.view.toJSON()), /所有项目/);
  await h.click("确认解锁");
  await h.edit("~/.codex/AGENTS.md", "新的全局规则");
  await h.click("预览保存", h.editor("~/.codex/AGENTS.md"));
  await h.click("确认保存");
  assert.deepEqual(h.saved, [{ folder: folders[0], path: "~/.codex/AGENTS.md", revision: "r1", text: "新的全局规则", unlockGlobal: true }]);
  await h.click("重新锁定", globals());
  assert.equal(globals().findAllByType("textarea").length, 0);
  assert.equal(globals().findByType("pre").children.join(""), "新的全局规则");
});

test("配置文件夹不存在的全局指令不提供解锁", async t => {
  const h = await harness(t);
  const globals = h.view.root.findAllByType("details").find(d => d.findByType("summary").children.join("").startsWith("全局指令"))!;
  assert.equal(globals.findAllByType("button").length, 0);
});
