import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createClaudeHandoff } from "../desktop/claude-handoff.cjs";
import { readHandoffDiff, repository } from "../server/review-handoff.js";
import { formatReviewPackage } from "../server/review-package.js";

function setup(t: TestContext) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-claude-handoff-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const folder = path.join(temp, "项目 & review"), stateRoot = path.join(temp, "state");
  fs.mkdirSync(folder);
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, ...args], {
    encoding: "utf8", windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(folder, ".git", "fixture.gitconfig") },
  }).trimEnd();
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  const launches: URL[] = [];
  const launch = async (url: string) => { launches.push(new URL(url)); };
  const service = (openExternal = launch) => createClaudeHandoff({ stateRoot, repository, openExternal });
  const preview = { folder, filename: "review-staged.md", markdown: "# 单次审查\n" };
  const inReview = (id: string, filename: string) => path.join(folder, ".aiwm-handoffs", id, filename);
  return { folder, stateRoot, temp, git, launches, service, preview, inReview };
}

test("opens the exact staged preview in a manually sent Claude session and reloads the matching result", async t => {
  const { folder, git, launches, service, preview, inReview } = setup(t);
  assert.equal(await service().latest(), null);
  fs.writeFileSync(path.join(folder, "change.md"), "reviewed index content\n");
  git("add", "change.md");
  const snapshot = formatReviewPackage(await readHandoffDiff(folder, "staged", ["change.md"]), {});
  fs.writeFileSync(path.join(folder, "change.md"), "a newer staged change\n");
  git("add", "change.md");
  const first = await service().prepare({ folder, ...snapshot });
  assert.deepEqual(await service().latest(), first);
  assert.equal(launches.length, 0);
  const saved = fs.readFileSync(inReview(first.id, first.filename), "utf8");
  assert.equal(saved, snapshot.markdown);
  assert.match(saved, /reviewed index content/);
  assert.doesNotMatch(saved, /newer staged/);
  assert.equal(git("status", "--short", "--untracked-files=all"), "A  change.md");
  await service().open(first.id);
  assert.equal(launches.length, 1);
  const [link] = launches;
  assert.equal(link.protocol, "claude:");
  assert.equal(link.hostname, "code");
  assert.equal(link.pathname, "/new");
  assert.deepEqual([...link.searchParams.keys()].sort(), ["folder", "q"]);
  assert.equal(link.searchParams.get("folder"), fs.realpathSync.native(folder));
  const prompt = link.searchParams.get("q")!;
  assert.ok(prompt.includes(".aiwm-handoffs/" + first.id + "/" + first.filename));
  assert.ok(prompt.includes(".aiwm-handoffs/" + first.id + "/claude-review.md"));
  assert.doesNotMatch(prompt, /reviewed index content/);
  assert.deepEqual(await service().result(first.id), { status: "pending" });
  const second = await service().prepare(preview);
  assert.notEqual(second.id, first.id);
  assert.deepEqual(await service().latest(), second);
  const answer = "# 审查完成\n\n1 项通过。\n";
  fs.writeFileSync(inReview(first.id, "claude-review.md"), "\uFEFF" + answer);
  assert.deepEqual(await service().result(first.id), { status: "ready", markdown: answer });
  assert.deepEqual(await service().result(second.id), { status: "pending" });
  await assert.rejects(service().open(first.id), /已有结果/);
  assert.equal(launches.length, 1);
});

test("validates repository, review id and filename and retains the prepared review after a launch failure", async t => {
  const { service, preview, temp, inReview } = setup(t);
  const broken = service(async () => { throw Error("No handler"); });
  await assert.rejects(broken.prepare({ ...preview, folder: temp }));
  await assert.rejects(broken.prepare({ ...preview, filename: "../unrelated.md" }), /有效/);
  await assert.rejects(broken.result("../../outside"), /无效/);
  await assert.rejects(broken.open(null), /无效/);
  const handoff = await broken.prepare(preview);
  await assert.rejects(broken.open(handoff.id), /Claude 桌面端/);
  assert.deepEqual(await service().latest(), handoff);
  await service().open(handoff.id);
  fs.writeFileSync(inReview(handoff.id, handoff.filename), "modified after preview");
  await assert.rejects(service().open(handoff.id), /已被改动/);
});

test("refuses linked directories and unrelated, linked or oversized result files", async t => {
  const { folder, temp, service, preview, inReview } = setup(t);
  const elsewhere = path.join(temp, "outside");
  fs.mkdirSync(elsewhere);
  const namespace = path.join(folder, ".aiwm-handoffs");
  const linkDir = (target: string, dest: string) => fs.symlinkSync(target, dest, "junction");
  linkDir(elsewhere, namespace);
  await assert.rejects(service().prepare(preview), /链接/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  fs.unlinkSync(namespace);
  const handoff = await service().prepare(preview);
  const out = inReview(handoff.id, "claude-review.md");
  const privateFile = path.join(elsewhere, "unrelated.md");
  fs.writeFileSync(privateFile, "not from the review");
  fs.linkSync(privateFile, out);
  await assert.rejects(service().result(handoff.id), /链接/);
  await assert.rejects(service().open(handoff.id), /链接/);
  fs.unlinkSync(out);
  fs.writeFileSync(out, Buffer.alloc(1024 * 1024 + 1, 0x41));
  await assert.rejects(service().result(handoff.id), /过大/);
  fs.writeFileSync(out, Buffer.from([0xff]));
  await assert.rejects(service().result(handoff.id), /UTF-8/);
  fs.writeFileSync(out, "");
  assert.deepEqual(await service().result(handoff.id), { status: "pending" });
  await service().open(handoff.id);
  fs.renameSync(namespace, path.join(folder, "saved"));
  fs.mkdirSync(path.join(elsewhere, handoff.id));
  fs.writeFileSync(path.join(elsewhere, handoff.id, "claude-review.md"), "wrong review");
  linkDir(elsewhere, namespace);
  await assert.rejects(service().result(handoff.id), /链接/);
});
