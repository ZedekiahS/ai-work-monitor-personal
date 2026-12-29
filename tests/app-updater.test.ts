import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { installerAsset, latestReleaseUrl } from "../core/update-check.js";

const { createAppUpdater, download } = createRequire(import.meta.url)("../desktop/app-updater.cjs");
const version = "0.2.7";
const bytes = Buffer.from("signed release fixture");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const name = "AI.Work.Monitor.Setup.0.2.7.exe";
const base = "https://github.com/ZedekiahS/ai-work-monitor-personal/releases/download/v0.2.7/";
const asset = { name, size: bytes.length, state: "uploaded", digest: "sha256:" + sha256, browser_download_url: base + name };
const release = { tag_name: "v0.2.7", prerelease: false, draft: false, assets: [asset] };

test("only an exact, newer, published asset with a SHA-256 digest can be installed", async () => {
  const lookup = (data: any, platform = "win32", arch = "x64", current = "0.2.6") =>
    installerAsset(current, version, platform, arch, new AbortController().signal, (async (url: string) => {
      assert.equal(url, latestReleaseUrl);
      return Response.json(data);
    }) as typeof fetch);
  assert.deepEqual(await lookup(release), { url: base + name, size: bytes.length, sha256 });
  for (const arch of ["x64", "arm64"]) {
    const filename = "AI.Work.Monitor-0.2.7-mac-" + arch + ".dmg";
    const dmg = { ...asset, name: filename, browser_download_url: base + filename };
    assert.equal((await lookup({ ...release, assets: [asset, dmg] }, "darwin", arch)).url, base + filename);
    await assert.rejects(lookup(release, "darwin", arch));
  }
  for (const patch of [{ draft: true }, { prerelease: true }, { tag_name: "v0.2.8" }, { assets: [asset, asset] }])
    await assert.rejects(lookup({ ...release, ...patch }));
  for (const patch of [{ digest: undefined }, { state: "new" }, { size: -1 }, { digest: "sha256:123" },
    { browser_download_url: "https://other.example/" + name }, { browser_download_url: base + name + "?file=other" }])
    await assert.rejects(lookup({ ...release, assets: [{ ...asset, ...patch }] }));
  await assert.rejects(lookup(release, "linux"));
  await assert.rejects(lookup(release, "win32", "x64", version));
  await assert.rejects(lookup(release, "win32", "x64", "1.0.0"));
});

test("downloads follow GitHub asset redirects only", async t => {
  const signal = new AbortController().signal;
  let target = "https://release-assets.githubusercontent.com/path";
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(options.redirect, "manual");
    return url === target ? new Response(bytes) : Response.redirect(target);
  });
  assert.deepEqual(Buffer.from(await new Response(await download(base + name, signal)).arrayBuffer()), bytes);
  for (target of ["http://objects.githubusercontent.com/a", "https://example.org/a", "https://release-assets.githubusercontent.com.other.example/a"])
    await assert.rejects(download(base + name, signal), /地址/);
});

function fixture(t: TestContext, extra = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-updater-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const calls: string[] = [];
  let dir = "";
  const options = {
    userData, current: "0.2.6", platform: "win32", arch: "x64",
    confirm: async () => { calls.push("confirm"); return true; },
    lookup: async () => ({ url: base + name, sha256, size: bytes.length }),
    fetchBody: async () => Readable.from([bytes]),
    prepare: async (plan: any) => {
      calls.push("prepare");
      dir = plan.dir;
      assert.equal(plan.sha256, sha256);
      assert.deepEqual(fs.readFileSync(plan.file), bytes);
      return async () => calls.push("launch");
    },
    quit: () => calls.push("quit"),
    ...extra,
  };
  const { handle } = createAppUpdater(options);
  async function wait(phase: string) {
    let status;
    for (let i = 0; i < 200; i++) {
      status = await handle("status");
      if (status.phase === phase) return status;
      await delay(10);
    }
    assert.fail(JSON.stringify(status));
  }
  return { handle, wait, options, calls, dir: () => dir };
}

test("one confirmed handoff, receipt after restart, retains existing app storage", async t => {
  const f = fixture(t);
  const prefs = path.join(f.options.userData, "app-preferences.json");
  fs.writeFileSync(prefs, "keep");
  await assert.rejects(f.handle("start", { url: base + name }));
  await assert.rejects(f.handle("start", "../installer.exe"));
  await Promise.all([f.handle("start", version), f.handle("start", version)]);
  await f.wait("installing");
  assert.deepEqual(f.calls, ["confirm", "prepare", "launch", "quit"]);
  const next = createAppUpdater({ ...f.options, current: version });
  const receipt = path.join(f.dir(), "started");
  assert.equal(fs.existsSync(receipt), false);
  next.started();
  assert.equal(fs.readFileSync(receipt, "utf8"), version);
  assert.equal(fs.existsSync(path.join(f.dir(), "installer.exe")), false);
  assert.equal(fs.readFileSync(prefs, "utf8"), "keep");
});

test("failed handoff is visible on the next startup, even before the first update check", async t => {
  const f = fixture(t);
  await f.handle("start", version);
  await f.wait("installing");
  fs.writeFileSync(path.join(f.dir(), "failure.txt"), "安装未完成");
  const retry = createAppUpdater(f.options);
  assert.deepEqual(await retry.handle("status"), { phase: "failed", version, error: "安装未完成" });
  assert.equal(fs.existsSync(path.join(f.dir(), "started")), false);
});

test("rejected confirmation and cancelled downloads never start the installer", async t => {
  const refusal = fixture(t, { confirm: async () => false });
  assert.equal((await refusal.handle("start", version)).phase, "idle");
  assert.deepEqual(refusal.calls, []);
  const f = fixture(t, { fetchBody: async () => Readable.from((async function* () {
    yield bytes.subarray(0, 4); await delay(150); yield bytes.subarray(4);
  })()) });
  await f.handle("start", version);
  for (let i = 0; i < 100 && !(await f.handle("status")).received; i++) await delay(2);
  assert.equal((await f.handle("status")).received, 4);
  await f.handle("cancel");
  await f.wait("idle");
  assert.deepEqual(f.calls, ["confirm"]);
});

test("wrong size or digest, network failure and helper failure never quit; download can retry", async t => {
  for (const data of [Buffer.from("short"), Buffer.alloc(bytes.length), Buffer.alloc(bytes.length + 1), null]) {
    let retry = false;
    const f = fixture(t, { fetchBody: async () => {
      if (retry) return Readable.from([bytes]);
      if (!data) throw Error("fetch failed");
      return Readable.from([data]);
    } });
    await f.handle("start", version);
    assert.match((await f.wait("failed")).error, /校验|大小|不完整|GitHub/);
    assert.deepEqual(f.calls, ["confirm"]);
    retry = true;
    await f.handle("start", version);
    await f.wait("installing");
    assert.equal(f.calls.at(-1), "quit");
  }
  const f = fixture(t, { prepare: async () => async () => { throw Error("helper unavailable"); } });
  await f.handle("start", version);
  assert.equal((await f.wait("failed")).error, "helper unavailable");
  assert.deepEqual(f.calls, ["confirm"]);
  assert.equal(fs.existsSync(path.join(f.options.userData, "updates/pending.json")), false);
});
