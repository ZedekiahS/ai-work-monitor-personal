import React from "react";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { setTimeout as delay } from "node:timers/promises";
import { SpaceCleanupPage } from "./src/space-cleanup";
import { spaceMoveLimit, type SpaceBatch, type SpaceHistoryEntry, type SpaceProject, type SpaceResult, type SpaceScan, type SpaceImageScan } from "../core/space-cleanup";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const text = (v: ReactTestInstance | string): string => typeof v === "string" ? v : v.children.map(text).join("");
const projects: SpaceProject[] = ["甲", "乙"].map(name => ({
  name, folder: "/projects/" + name, activity: [{ provider: "claude-code", sessions: 2, lastActive: "2026-02-01" }],
}));
function result(project: SpaceProject): SpaceResult {
  return { ...project, files: 3, bytes: 3072, checkedWrites: true, warnings: [],
    skipped: { projects: 0, errors: 0, links: 0, private: 0, duplicates: 0 },
    items: [
      { path: "work/test.log", kind: "log", reason: "log", bytes: 1024, modified: 1, origin: "日志路径与格式" },
      { path: ".vite/info.json", kind: "cache", reason: "cache", bytes: 1024, modified: 2, origin: "Vite", writer: "codex" },
    ],
    protected: [{ kind: "database", reason: "database", bytes: 1024, count: 1,
      examples: [{ path: "db.sqlite", bytes: 1024, kind: "database", reason: "database", modified: 3, origin: "数据库" }] }],
  };
}
const completed: SpaceScan = { id: "snapshot", state: "done", total: 2, completed: 2, files: 6, started: 100, results: projects.map(result) };

const batch: SpaceBatch = { id: "batch-test", created: 200, count: 2, bytes: 2048, moved: 2, restored: 0, conflicts: 0,
  state: "quarantined", projects: ["乙", "甲"], samples: ["/projects/甲/work/test.log"], locations: ["/isolation/batch-test"], errors: [] };
const preview = () => ({ id: batch.id, challenge: "永久删除 2 项", token: "token", expires: Date.now() + 60000,
  count: 2, bytes: 2048, samples: ["/projects/乙/work/example.log"] });
const deleted: SpaceBatch = { ...batch, state: "deleted", moved: 0, deleted: 2, deletedBytes: 2048 };

async function mount(t: TestContext, initial: SpaceScan | null, history: SpaceHistoryEntry[] = [], move?: () => Response | Promise<Response>,
  images?: () => SpaceImageScan | null, purgePreview?: () => Response) {
  const sent: { path: string; data: any }[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    if (path === "/api/space/status") return Response.json(initial);
    if (path === "/api/space/projects") return Response.json({ projects });
    if (path === "/api/space/quarantine" && !init.body) return Response.json(history);
    if (path === "/api/space/images" && !init.body) return Response.json(images?.() ?? null);
    sent.push({ path, data: JSON.parse(String(init.body)) });
    if (path === "/api/space/purge/preview") return purgePreview?.() ?? Response.json(preview());
    if (path === "/api/space/quarantine" || path === "/api/space/restore" || path === "/api/space/purge") return move?.() ?? Response.json(batch);
    return Response.json(completed);
  });
  let app!: ReactTestRenderer;
  await act(async () => { app = create(<SpaceCleanupPage />); });
  await act(async () => { await delay(12); });
  t.after(async () => { await act(async () => app.unmount()); });
  const field = (label: string) => app.root.findByProps({ "aria-label": label });
  const button = (name: string) => app.root.findAllByType("button").find(b => text(b).trim().startsWith(name))!;
  const click = (name: string) => act(async () => {
    const b = button(name);
    assert.ok(b && !b.props.disabled, name);
    await b.props.onClick();
  });
  const check = (label: string) => act(async () => field(label).props.onChange({target: {checked: true}}));
  const typePhrase = (value: string) => act(async () => field("永久删除确认文字").props.onChange({target: {value}}));
  return { app, sent, field, click, check, button, typePhrase };
}

test("打开页面不启动扫描，用户手动选择多个项目，写入核对默认关闭", async t => {
  const { sent, click, check, button } = await mount(t, null);
  assert.ok(button("开始扫描").props.disabled);
  await check("甲"); await check("乙");
  assert.equal(sent.length, 0);
  await click("开始扫描");
  assert.deepEqual(sent, [{ path: "/api/space/scan", data: { folders: projects.map(p => p.folder), checkWrites: false } }]);
});

test("预览区分同名文件、项目活动和写入凭据，保护项不可选，操作不产生变更请求", async t => {
  const { app, sent, click, check, field } = await mount(t, completed);
  assert.match(text(app.root), /6 KiB/);
  await click("按批次确认");
  await check("选择 /projects/甲/work/test.log");
  assert.equal(field("选择 /projects/乙/work/test.log").props.checked, false);
  await click("test.log");
  assert.match(text(app.root), /项目活动.*Claude Code/);
  assert.doesNotMatch(text(app.root), /Claude Code 有写入记录/);
  await click("建议清理");
  assert.match(text(app.root), /Codex 有写入记录/);
  await click("默认保护");
  assert.equal(app.root.findAllByProps({type:"checkbox"}).length, 0);
  await click("数据库");
  assert.match(text(app.root), /db\.sqlite/);
  await click("已选");
  assert.equal(app.root.findAllByProps({type:"checkbox"}).length, 1);
  assert.ok(field("选择 /projects/甲/work/test.log").props.checked);
  await click("清空选择");
  await click("乙");
  assert.equal(app.root.findAllByProps({type:"checkbox"}).length, 1);
  assert.equal(sent.length, 0);
});

test("重开进行中的扫描只查询状态，停止请求限定原扫描编号", async t => {
  const { sent, click } = await mount(t, { ...completed, state: "running", results: [], completed: 0 });
  await click("停止");
  assert.deepEqual(sent, [{ path: "/api/space/cancel", data: { id: "snapshot" } }]);
});

test("按项目和批次折叠，筛选后只勾选匹配文件，支持展开、追加和单项预览", async t => {
  const p = result(projects[0]);
  p.items = Array.from({ length: 24 }, (_, n) => ({ ...p.items[0], path: "work/qa/check-" + n + ".log", batch: "work/qa" }));
  p.files = 25;
  p.bytes = 25 * 1024;
  const { app, sent, click, check, field, button } = await mount(t, { ...completed, files: p.files, results: [p] });
  assert.match(text(button("按批次确认")), /24 KiB/);
  assert.equal(app.root.findAllByProps({ className: "sp-filename" }).length, 1);
  await click("qa");
  assert.equal(app.root.findAllByProps({ type: "checkbox" }).length, 21);
  await click("再看 4 个文件");
  await check("选择 /projects/甲/work/qa/check-23.log");
  assert.match(text(button("已选")), /1 项.*1 KiB/);
  await click("清空选择");
  await act(async () => field("搜索文件或项目").props.onChange({ target: { value: "check-1" } }));
  await check("选择批次 /projects/甲/work/qa");
  await click("已选");
  assert.match(text(app.root), /已选 11 项.*11 KiB/);
  await click("qa");
  assert.match(text(app.root), /check-19\.log/);
  assert.doesNotMatch(text(app.root), /check-23\.log/);
  assert.equal(sent.length, 0);
});

test("已核实的副本标明保留件，异常目录单列且不可勾选", async t => {
  const p = result(projects[0]);
  p.items[0] = { ...p.items[0], path: "work/verify/setup.exe", keep: "assets/setup.exe", kind: "package", reason: "duplicate" };
  p.anomalies = [{ path: "_test-output/soak", origin: "压力测试", bytes: 2 ** 30, modified: 600, count: 24000,
    children: [{ path: "_test-output/soak/full-run", count: 20000, bytes: 2 ** 29 }],
    examples: [{ ...p.items[1], path: "_test-output/soak/evidence.log", writer: undefined }] }];
  p.bytes += 2 ** 30;
  p.files += 24000;
  const { app, click, sent, button } = await mount(t, { ...completed, results: [p], files: p.files });
  await click("setup.exe");
  assert.match(text(app.root), /保留.*assets\/setup.exe/);
  assert.match(text(button("建议清理")), /2 KiB/);
  assert.match(text(button("异常空间占用")), /1 GiB/);
  assert.match(text(button("默认保护")), /1 KiB/);
  await click("异常空间占用");
  await click("soak");
  assert.match(text(app.root), /24,000 个文件/);
  assert.match(text(app.root), /压力测试/);
  assert.match(text(app.root), /full-run.*20,000 个文件.*512 MiB/);
  assert.match(text(app.root), /evidence\.log/);
  assert.equal(app.root.findAllByProps({ type: "checkbox" }).length, 0);
  assert.equal(sent.length, 0);
});

test("停止的扫描可查看已完成的项目，不能提交隔离", async t => {
  const { check, button, sent } = await mount(t, { ...completed, state: "cancelled", completed: 1, results: [completed.results[0]] });
  await check("选择 /projects/甲/.vite/info.json");
  assert.equal(button("移入隔离区"), undefined);
  assert.equal(sent.length, 0);
});

test("跨项目排序及筛选后仍按原始下标隔离，取消不提交，提交时锁定操作并使旧预览失效", async t => {
  const larger = result(projects[1]);
  larger.items.unshift({ ...larger.items[1], path: ".vite/other.json" });
  larger.bytes += 1024;
  larger.files++;
  const response = Promise.withResolvers<Response>();
  const { app, sent, click, check, field, button } = await mount(t, { ...completed, results: [result(projects[0]), larger] },
    [], () => response.promise);
  await act(async () => field("搜索文件或项目").props.onChange({ target: { value: "info.json" } }));
  await check("选择 /projects/乙/.vite/info.json");
  await click("按批次确认");
  await check("选择 /projects/甲/work/test.log");
  await click("乙");
  await click("移入隔离区");
  const dialog = text(app.root.findByType("dialog"));
  assert.match(dialog, /隔离 2 个文件（2 KiB）/);
  assert.match(dialog, /甲、乙|乙、甲/);
  assert.match(dialog, /同一磁盘.*不会释放空间.*不会覆盖/);
  await click("取消");
  assert.deepEqual(sent, []);
  await click("移入隔离区");
  await click("确认隔离");
  assert.deepEqual(sent, [{ path: "/api/space/quarantine", data: {
    scanId: completed.id, selection: [{ project: 0, files: [0] }, { project: 1, files: [2] }], confirm: true,
  } }]);
  assert.match(text(app.root), /正在核对并隔离/);
  assert.equal(button("确认隔离"), undefined);
  assert.ok(button("隔离记录").props.disabled);
  await act(async () => response.resolve(Response.json(batch)));
  assert.match(text(app.root), /隔离中 2 项/);
  assert.doesNotMatch(text(app.root), /清理预览|确认永久删除/);
  assert.ok(button("永久删除"));
  assert.equal(sent.length, 1);
  assert.equal(button("开始扫描").props.disabled, false);
});

test("没有扫描结果也可从历史恢复，冲突保留并允许继续恢复，完整恢复后不可重复提交", async t => {
  const responses: SpaceBatch[] = [
    { ...batch, moved: 1, restored: 1, conflicts: 1, state: "partial", errors: ["test.log 已存在"] },
    { ...batch, moved: 0, restored: 2, state: "restored" },
  ];
  const { app, sent, button, click } = await mount(t, null, [batch], () => Response.json(responses.shift()));
  await click("隔离记录");
  assert.match(text(app.root), /隔离目录.*\/isolation\/batch-test/);
  assert.match(text(app.root), /文件示例.*test\.log/);
  await click("恢复到原位置");
  assert.match(text(app.root.findByType("dialog")), /恢复 2 个文件.*不会覆盖/);
  await click("取消");
  assert.deepEqual(sent, []);
  await click("恢复到原位置");
  await click("确认恢复");
  const request = { path: "/api/space/restore", data: { id: batch.id, confirm: true } };
  assert.deepEqual(sent, [request]);
  assert.match(text(app.root), /隔离中 1 项.*已恢复 1 项.*1 项冲突.*test\.log 已存在/);
  await click("恢复到原位置");
  assert.match(text(app.root.findByType("dialog")), /恢复 1 个文件/);
  await click("确认恢复");
  assert.deepEqual(sent, [request, request]);
  assert.match(text(app.root), /已恢复 2 项/);
  assert.doesNotMatch(text(app.root), /冲突|永久删除/);
  assert.equal(button("恢复到原位置"), undefined);
});

test("永久删除只对当前批次预览，严格核对输入，取消清空，回车和重复点击无法误提交", async t => {
  const response = Promise.withResolvers<Response>();
  let attempt = 0;
  const { app, sent, button, click, field, typePhrase } = await mount(t, null, [batch], () => response.promise,
    undefined, () => Response.json({ ...preview(), token: "token-" + ++attempt }));
  await click("隔离记录");
  await click("永久删除");
  const query = { path: "/api/space/purge/preview", data: { id: batch.id } };
  assert.deepEqual(sent, [query]);
  const dialog = text(app.root.findByType("dialog"));
  assert.match(dialog, /乙、甲.*2 个文件（2 KiB）.*无法恢复.*example\.log.*永久删除 2 项/);
  assert.doesNotMatch(dialog, /test\.log/);
  for (const phrase of ["", "永久删除 1 项", "永久删除 2 项 "]) {
    await typePhrase(phrase);
    assert.equal(button("确认永久删除").props.disabled, true);
    await act(async () => button("确认永久删除").props.onClick());
  }
  await typePhrase(preview().challenge);
  assert.equal(button("确认永久删除").props.disabled, false);
  await click("取消");
  assert.equal(app.root.findAllByType("dialog").length, 0);
  assert.deepEqual(sent, [query]);
  await click("永久删除");
  assert.equal(field("永久删除确认文字").props.value, "");
  await typePhrase(preview().challenge);
  const confirm = button("确认永久删除");
  let prevented = false;
  confirm.props.onKeyDown({ key: "Enter", preventDefault() { prevented = true; } });
  assert.ok(prevented);
  assert.deepEqual(sent, [query, query]);
  await act(async () => { confirm.props.onClick(); confirm.props.onClick(); });
  assert.match(text(app.root), /正在永久删除隔离文件/);
  assert.deepEqual(sent, [query, query, { path: "/api/space/purge", data: {
    id: batch.id, token: "token-2", phrase: preview().challenge, confirm: true,
  } }]);
  await act(async () => response.resolve(Response.json(deleted)));
  assert.match(text(app.root), /已永久删除 2 项（2 KiB）/);
  assert.equal(button("永久删除"), undefined);
  assert.equal(button("恢复到原位置"), undefined);
});

test("永久删除预览失败、批次变更或确认过期时停止，重新核对后响应中断只读回历史", async t => {
  const responses = [
    Response.json({ error: "保留件已变化" }, { status: 409 }),
    Response.json({ ...preview(), count: 1 }),
    Response.json({ ...preview(), expires: Date.now() - 1 }),
    Response.json(preview()),
  ];
  const history = [batch];
  const { app, sent, click, button, typePhrase } = await mount(t, null, history, async () => {
    history[0] = deleted;
    throw Error("offline");
  }, undefined, () => responses.shift()!);
  await click("隔离记录");
  for (const message of [/保留件已变化/, /隔离项已变化/]) {
    await click("永久删除");
    assert.match(text(app.root), message);
    assert.equal(app.root.findAllByType("dialog").length, 0);
  }
  await click("永久删除");
  assert.match(text(app.root.findByType("dialog")), /确认已过期/);
  await typePhrase(preview().challenge);
  assert.ok(button("确认永久删除").props.disabled);
  await click("取消");
  assert.ok(sent.every(s => s.path === "/api/space/purge/preview"));
  await click("永久删除");
  await typePhrase(preview().challenge);
  await click("确认永久删除");
  assert.match(text(app.root), /请核对隔离记录.*已永久删除 2 项/);
  assert.equal(button("永久删除"), undefined);
  assert.equal(sent.filter(s => s.path === "/api/space/purge").length, 1);
});

test("异常批次展示原因且无操作按钮，正常批次保留恢复和删除入口", async t => {
  const { app, click } = await mount(t, null, [
    batch, { id: "broken", state: "unavailable", error: "隔离清单校验失败" },
  ]);
  await click("隔离记录");
  assert.match(text(app.root), /无法读取批次 broken.*隔离清单校验失败/);
  for (const label of ["恢复到原位置", "永久删除"]) {
    assert.equal(app.root.findAllByType("button").filter(b => text(b).trim() === label).length, 1);
  }
});

test("禁止删除的隔离记录保留恢复入口，只有明确允许的部分批次能重试剩余文件", async t => {
  const partial: SpaceBatch = { ...batch, state: "partial", count: 3, bytes: 3072, moved: 1, restored: 1,
    deleted: 1, deletedBytes: 1024, errors: ["读取失败"] };
  const { app, click, sent, button } = await mount(t, null, [
    { ...batch, id: "old", canPurge: false, errors: ["缺少保留件信息"] },
    { ...partial, id: "blocked" },
    { ...partial, canPurge: true },
  ], undefined, undefined, () => Response.json({ ...preview(), count: 1, bytes: 1024, challenge: "永久删除 1 项" }));
  await click("隔离记录");
  assert.match(text(app.root), /缺少保留件信息.*隔离中 1 项.*已恢复 1 项.*已永久删除 1 项.*读取失败/);
  assert.equal(app.root.findAllByType("button").filter(b => text(b).trim() === "恢复到原位置").length, 3);
  assert.equal(app.root.findAllByType("button").filter(b => text(b).trim() === "永久删除").length, 1);
  await click("永久删除");
  assert.deepEqual(sent, [{ path: "/api/space/purge/preview", data: { id: partial.id } }]);
  assert.match(text(app.root.findByType("dialog")), /1 个文件（1 KiB）.*永久删除 1 项/);
  await act(async () => app.root.findByType("dialog").props.onCancel());
  assert.equal(button("确认永久删除"), undefined);
  assert.equal(sent.length, 1);
});

test("操作响应中断后重新读取隔离记录，不保留失效的勾选、不重复执行", async t => {
  const { app, sent, check, click } = await mount(t, completed, [batch], async () => { throw Error("offline"); });
  await check("选择 /projects/甲/.vite/info.json");
  await click("移入隔离区");
  await click("确认隔离");
  assert.equal(sent.length, 1);
  assert.match(text(app.root), /请核对隔离记录.*隔离中 2 项/);
  assert.doesNotMatch(text(app.root), /清理预览|确认隔离/);
});

test("超过单批上限无法提交", async t => {
  const p = result(projects[0]);
  p.items = Array.from({ length: spaceMoveLimit + 1 }, (_, n) => ({ ...p.items[0], path: "work/" + n + ".log" }));
  const { app, check, button, sent } = await mount(t, { ...completed, results: [p] });
  await check("选择批次 /projects/甲/work");
  assert.ok(button("移入隔离区").props.disabled);
  assert.match(text(app.root), /每次最多隔离 50,000 个文件/);
  assert.deepEqual(sent, []);
});

const imageScan: SpaceImageScan = {
  id: "photos", started: 200, state: "done", completed: 2, total: 2, warnings: [],
  batches: ["inc1", "inc2"].map(name => ({
    project: "甲", folder: "/projects/甲", name, path: "recovery/" + name, keep: "soak/keep",
    count: 38560, bytes: 5054136320, extra: 7, skipped: 4, inbox: 19280, archive: 19280,
    samples: ["inbox/123.png", "photo-archive/789.png"],
  })),
};

test("打开重复图片页不启动核对，切换保留原预览选择，主动核对只传空对象", async t => {
  let scan: SpaceImageScan | null = null;
  const { app, sent, field, click, check, button } = await mount(t, completed, [], undefined, () => scan);
  await check("选择 /projects/甲/.vite/info.json");
  await click("重复图片");
  assert.ok(button("核对重复图片"));
  await click("返回项目扫描");
  assert.equal(field("选择 /projects/甲/.vite/info.json").props.checked, true);
  await click("重复图片");
  assert.deepEqual(sent, []);
  scan = imageScan;
  await click("核对重复图片");
  assert.deepEqual(sent, [{ path: "/api/space/images", data: {} }]);
  assert.match(text(app.root), /9\.41 GiB.*2 批.*77,120 张.*14新增保留.*8跳过.*保留基线.*\/projects\/甲\/soak\/keep/);
  await click("inc2");
  assert.match(text(app.root), /recovery\/inc2.*SHA-256.*inbox 19,280.*photo-archive 19,280.*123\.png/);
});

test("仅确认的图片批次按原下标提交，隔离后排除已隔离批次，恢复后重新获取核对结果", async t => {
  const scan = structuredClone(imageScan);
  scan.batches[0].quarantineId = "existing";
  const { app, sent, click, button } = await mount(t, null, [], () => {
    const b = scan.batches[1];
    if (b.quarantineId) {
      delete b.quarantineId;
      return Response.json({ ...batch, count: b.count, bytes: b.bytes, moved: 0, restored: b.count, state: "restored" });
    }
    b.quarantineId = batch.id;
    return Response.json({ ...batch, count: b.count, bytes: b.bytes, moved: b.count });
  }, () => scan);
  await click("重复图片");
  assert.match(text(app.root), /4\.71 GiB.*1 批.*38,560 张/);
  assert.equal(app.root.findAllByProps({ "aria-label": "隔离批次 inc1" }).length, 0);
  await click("隔离本批");
  assert.match(text(app.root.findByType("dialog")), /inc2.*38,560.*基线.*非重复文件.*重跑测试.*不会释放空间/);
  await click("取消");
  assert.deepEqual(sent, []);
  await click("隔离本批");
  await click("确认隔离");
  assert.deepEqual(sent, [{ path: "/api/space/quarantine", data: { imageScanId: "photos", batch: 1, confirm: true } }]);
  assert.match(text(app.root), /隔离中 38,560 项.*0 批.*0 张/);
  assert.equal(button("隔离本批"), undefined);
  await click("恢复到原位置");
  await click("确认恢复");
  assert.deepEqual(sent[1], { path: "/api/space/restore", data: { id: batch.id, confirm: true } });
  assert.match(text(app.root), /已恢复 38,560 项.*1 批.*38,560 张/);
  assert.ok(button("隔离本批"));
});

test("永久删除后刷新图片记录，已删除项不计入可隔离汇总，其他批次仍能按原下标操作", async t => {
  const scan = structuredClone(imageScan);
  Object.assign(scan.batches[0], { quarantineId: batch.id, count: batch.count, bytes: batch.bytes });
  const { app, click, sent, typePhrase } = await mount(t, null, [batch], () => {
    delete scan.batches[0].quarantineId;
    scan.batches[0].deleted = true;
    return Response.json(deleted);
  }, () => scan);
  await click("重复图片");
  await click("隔离记录");
  await click("永久删除");
  await typePhrase(preview().challenge);
  await click("确认永久删除");
  assert.match(text(app.root), /4\.71 GiB.*1 批.*38,560 张.*inc1.*已永久删除.*inc2/);
  assert.equal(app.root.findAllByProps({ "aria-label": "隔离批次 inc1" }).length, 0);
  await click("隔离本批");
  await click("确认隔离");
  assert.deepEqual(sent.at(-1), { path: "/api/space/quarantine", data: { imageScanId: "photos", batch: 1, confirm: true } });
});

test("进行中的图片核对可继续查看进度，只能按当前编号停止，中止后不提供隔离", async t => {
  const scan = { ...imageScan, state: "running", completed: 1, current: "inc2" } as SpaceImageScan;
  const { app, sent, click, button } = await mount(t, null, [], undefined, () => scan);
  await click("重复图片");
  assert.match(text(app.root), /已核对 1 \/ 2 批.*inc2/);
  assert.equal(button("隔离本批"), undefined);
  scan.state = "cancelled";
  await click("停止核对");
  assert.deepEqual(sent, [{ path: "/api/space/cancel", data: { id: "photos" } }]);
  assert.match(text(app.root), /已停止核对/);
  assert.equal(button("隔离本批"), undefined);
});

test("无重复图片及超出单批上限时均不可隔离", async t => {
  const scan = structuredClone(imageScan);
  scan.batches[0].count = 0;
  scan.batches[1].count = spaceMoveLimit + 1;
  const { app, click, sent, button } = await mount(t, null, [], undefined, () => scan);
  await click("重复图片");
  assert.deepEqual(sent, []);
  assert.match(text(app.root), /0 批.*0 张.*无重复项.*超出单批上限/);
  assert.equal(button("隔离本批"), undefined);
});

test("项目全选可以清空，搜索后仅全选匹配项目，仍需手动开始扫描", async t => {
  const { field, button, click, sent } = await mount(t, null);
  await click("全选项目");
  assert.ok(field("甲").props.checked && field("乙").props.checked);
  await click("清空选择");
  assert.ok(button("开始扫描").props.disabled);
  await act(async () => field("搜索项目或路径").props.onChange({ target: { value: "乙" } }));
  await click("全选匹配项目");
  assert.deepEqual(sent, []);
  await click("开始扫描");
  assert.deepEqual(sent, [{ path: "/api/space/scan", data: { folders: [projects[1].folder], checkWrites: false } }]);
});

test("一键清理只预览建议项，取消不留勾选，确认只隔离缓存和已核实副本", async t => {
  const p = result(projects[1]);
  p.items.push({ ...p.items[0], path: "work/copy.exe", kind: "package", reason: "duplicate", keep: "assets/copy.exe" },
    { ...p.items[1], path: ".vite/new.json", reason: "recent" });
  p.bytes += 2048;
  p.files += 2;
  const { app, click, button, sent } = await mount(t, { ...completed, results: [result(projects[0]), p] });
  await click("一键清理");
  assert.match(text(app.root.findByType("dialog")), /隔离 3 个文件（3 KiB）/);
  await click("取消");
  assert.match(text(button("已选")), /已选 0 项/);
  assert.deepEqual(sent, []);
  await click("一键清理");
  assert.equal(sent.length, 0);
  await click("确认隔离");
  assert.deepEqual(sent, [{ path: "/api/space/quarantine", data: {
    scanId: completed.id, selection: [{ project: 0, files: [1] }, { project: 1, files: [1, 2] }], confirm: true,
  } }]);
});

test("一键清理按项目、关键词、类型、单文件大小和距扫描时间过滤，保留原始下标", async t => {
  const day = 86400000, started = 100 * day, mib = 1024 ** 2;
  const results = projects.map(project => {
    const p = result(project);
    const cache = { ...p.items[1], bytes: mib, modified: started - 35 * day, batch: "work/build" };
    p.items = [
      { ...cache, path: "work/build/match-small", bytes: mib - 1 },
      { ...cache, path: "work/build/other" },
      { ...cache, path: "work/build/match-target" },
      { ...cache, path: "work/build/match-copy", kind: "package", reason: "duplicate", keep: "assets/copy" },
      { ...cache, path: "work/build/match-new", modified: started - 10 * day },
    ];
    p.bytes = p.items.reduce((sum, f) => sum + f.bytes, 1024);
    p.files = p.items.length + 1;
    return p;
  });
  const { app, click, field, sent } = await mount(t, { ...completed, started, results });
  await click("乙");
  for (const [label, value] of [["文件类型", "cache"], ["文件大小", String(mib)], ["最后修改", "30"], ["搜索文件或项目", "match"]])
    await act(async () => field(label).props.onChange({ target: { value } }));
  await click("一键清理");
  assert.match(text(app.root.findByType("dialog")), /隔离 1 个文件（1 MiB）/);
  await click("确认隔离");
  assert.deepEqual(sent, [{ path: "/api/space/quarantine", data: {
    scanId: completed.id, selection: [{ project: 1, files: [2] }], confirm: true,
  } }]);
});

test("全选筛选结果覆盖下一页，取消全选保留其他分类的手选，提交时排除不匹配项", async t => {
  const p = result(projects[1]);
  const extra = Array.from({ length: 42 }, (_, n) => ({ ...p.items[0], path: "work/" + n + "/match.log" }));
  p.items.push(...extra);
  p.files += extra.length;
  p.bytes += extra.length * 1024;
  const { button, field, click, check, sent } = await mount(t, { ...completed, results: [result(projects[0]), p] });
  await check("选择 /projects/甲/.vite/info.json");
  assert.equal(button("一键清理"), undefined);
  await click("按批次确认");
  await act(async () => field("搜索文件或项目").props.onChange({ target: { value: "match.log" } }));
  await click("全选筛选结果");
  assert.match(text(button("已选")), /43 项.*43 KiB/);
  await click("取消全选");
  assert.match(text(button("已选")), /1 项.*1 KiB/);
  await click("全选筛选结果");
  await click("移入隔离区");
  assert.deepEqual(sent, []);
  await click("确认隔离");
  assert.deepEqual(sent, [{ path: "/api/space/quarantine", data: {
    scanId: completed.id, selection: [{ project: 0, files: [1] }, { project: 1, files: extra.map((_, i) => i + 2) }], confirm: true,
  } }]);
});

test("非建议分类和没有匹配项的预览不能一键清理", async t => {
  const p = result(projects[0]);
  p.anomalies = [{ path: "_test-output", origin: "测试输出", bytes: 2 ** 30, modified: 600, count: 1, examples: [] }];
  p.bytes += 2 ** 30;
  p.files++;
  const { click, field, button, sent } = await mount(t, { ...completed, results: [p] });
  for (const scope of ["按批次确认", "默认保护", "异常空间占用"]) {
    await click(scope);
    assert.ok(!button("一键清理") || button("一键清理").props.disabled);
  }
  await click("建议清理");
  await act(async () => field("搜索文件或项目").props.onChange({ target: { value: "missing.txt" } }));
  assert.ok(!button("一键清理") || button("一键清理").props.disabled);
  assert.deepEqual(sent, []);
});

test("停止扫描后不可通过快捷操作隔离", async t => {
  const { button, sent } = await mount(t, { ...completed, state: "cancelled", completed: 1, results: [completed.results[0]] });
  assert.ok(!button("一键清理") || button("一键清理").props.disabled);
  assert.deepEqual(sent, []);
});

test("建议项超过单批上限时禁止一键清理，不截断为前五万项", async t => {
  const p = result(projects[0]);
  p.items = Array.from({ length: spaceMoveLimit + 1 }, (_, n) => ({ ...p.items[1], path: ".vite/" + n + ".json" }));
  p.files = p.items.length + 1;
  p.bytes = p.files * 1024;
  const { button, sent } = await mount(t, { ...completed, results: [p] });
  assert.ok(!button("一键清理") || button("一键清理").props.disabled);
  assert.deepEqual(sent, []);
});

test("带筛选切换项目后保留条件，调整排序不会扩大一键清理范围", async t => {
  const p = result(projects[1]);
  p.items.push({ ...p.items[1], path: ".vite/other.js", modified: 30 });
  p.files++;
  p.bytes += 1024;
  const { app, click, field, sent } = await mount(t, { ...completed, results: [result(projects[0]), p] });
  await act(async () => field("搜索文件或项目").props.onChange({ target: { value: "info.json" } }));
  await click("乙");
  assert.equal(field("搜索文件或项目").props.value, "info.json");
  await act(async () => field("排列顺序").props.onChange({ target: { value: "newest" } }));
  await click("一键清理");
  assert.match(text(app.root.findByType("dialog")), /隔离 1 个文件（1 KiB）/);
  await click("取消");
  await click("重置筛选");
  await click("一键清理");
  assert.match(text(app.root.findByType("dialog")), /隔离 2 个文件（2 KiB）/);
  await click("确认隔离");
  assert.deepEqual(sent[0].data.selection, [{ project: 1, files: [1, 2] }]);
});
