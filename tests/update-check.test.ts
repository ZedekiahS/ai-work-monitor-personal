import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { UpdateChecker } from "../collector/update-checker.js";
import { Store } from "../core/store.js";
import { fetchLatestRelease, isNewer, parseRelease, type Release } from "../core/update-check.js";

const base = "https://github.com/ZedekiahS/ai-work-monitor-personal/releases/";
const names = ["AI.Work.Monitor-0.3.0-mac-arm64.dmg", "AI.Work.Monitor-0.3.0-mac-x64.dmg", "AI.Work.Monitor.Setup.0.3.0.exe", "SHA256SUMS.txt"];
const github = {
  tag_name: "v0.3.0",
  html_url: base + "tag/v0.3.0",
  assets: names.map((name) => ({ name, browser_download_url: `${base}download/v0.3.0/${name}` })),
};

test("versions compare by number, and a prerelease comes before its release", () => {
  assert.ok(isNewer("0.2.10", "0.2.9"));
  assert.ok(isNewer("1.0.0", "0.9.9"));
  assert.ok(isNewer("0.3.0", "0.3.0-candidate.2"));
  for (const [a, b] of [["0.2.3", "0.2.3"], ["0.2.2", "0.2.3"], ["0.3.0-candidate.2", "0.3.0"], ["next", "0.1.0"]])
    assert.equal(isNewer(a, b), false, `${a} vs ${b}`);
});

test("each computer gets its own installer, otherwise the release page", () => {
  const link = (platform: string, arch: string, value: unknown = github) => parseRelease(value, platform, arch).downloadUrl;
  assert.equal(link("win32", "x64"), `${base}download/v0.3.0/${names[2]}`);
  assert.equal(link("darwin", "arm64"), `${base}download/v0.3.0/${names[0]}`);
  assert.equal(link("darwin", "x64"), `${base}download/v0.3.0/${names[1]}`);
  assert.equal(link("linux", "x64"), github.html_url);
  assert.equal(link("win32", "x64", { ...github, assets: [] }), github.html_url);
  assert.equal(link("win32", "x64", { ...github, assets: [{ name: names[2], browser_download_url: "https://example.com/x.exe" }] }), github.html_url);
  assert.throws(() => parseRelease({ ...github, html_url: "https://example.com/" }, "win32", "x64"), /地址/);
  assert.throws(() => parseRelease({ ...github, tag_name: "quota-window-v0.1.0" }, "win32", "x64"), /版本号/);
});

test("network and GitHub failures are explained", async () => {
  const using = (fetcher: () => Promise<Response>) => fetchLatestRelease(fetcher as typeof fetch, "win32", "x64");
  await assert.rejects(using(async () => { throw TypeError("fetch failed"); }), /无法连接 GitHub/);
  await assert.rejects(using(async () => new Response("", { status: 403 })), /限制/);
  await assert.rejects(using(async () => new Response("", { status: 500 })), /HTTP 500/);
  assert.equal((await using(async () => Response.json(github))).version, "0.3.0");
});

test("checks on start, retries sooner after a failure, and remembers a skipped version", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = mkdtempSync(join(tmpdir(), "aiwm-update-"));
  const store = new Store(join(dir, "monitor.sqlite"));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  let calls = 0, fail = true, version = "0.3.0";
  const lookup = async (): Promise<Release> => {
    calls++;
    if (fail) throw Error("离线");
    return { version, pageUrl: base, downloadUrl: base };
  };
  const checker = new UpdateChecker(store, "0.2.3", true, lookup, 1000, 100);
  checker.start();
  await settled();
  assert.deepEqual([calls, checker.status().error, checker.status().available], [1, "离线", false]);
  fail = false;
  t.mock.timers.tick(100);
  await settled();
  assert.deepEqual([calls, checker.status().error, checker.status().available], [2, null, true]);
  t.mock.timers.tick(999);
  await settled();
  assert.equal(calls, 2);

  assert.throws(() => checker.skip("0.2.9"), /已变化/);
  assert.equal(checker.skip("0.3.0").skipped, true);
  version = "0.3.1";
  t.mock.timers.tick(1);
  await settled();
  assert.deepEqual([calls, checker.status().skipped], [3, false]);

  assert.throws(() => checker.setEnabled("yes"), /布尔/);
  checker.setEnabled(false);
  t.mock.timers.tick(5000);
  await settled();
  assert.equal(calls, 3);
  await checker.check();
  assert.equal(calls, 4, "a manual check still works while automatic checks are off");
  checker.stop();

  // Settings survive a restart; a version run from source never looks.
  const restarted = new UpdateChecker(store, "0.3.1", true, lookup);
  assert.equal(restarted.status().enabled, false);
  assert.equal((await restarted.check()).available, false);
  const source = new UpdateChecker(store, "0.2.3", false, lookup);
  source.setEnabled(true);
  source.start();
  await settled();
  assert.equal(calls, 5);
  await assert.rejects(source.check(), /源码/);
});
