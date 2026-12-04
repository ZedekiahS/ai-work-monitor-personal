import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  configureHooks,
  hookConfiguration,
  installationStatus,
} from "../collector/hook-install.js";
import { sessionReferenceConfig } from "../server/session-reference-config.js";

test("an external macOS hook explicitly starts the bundled Electron binary in Node mode", () => {
  const plain = hookConfiguration(os.tmpdir(), false).hooks.Stop[0].hooks[0].command;
  const bundled = hookConfiguration(os.tmpdir(), true).hooks.Stop[0].hooks[0];
  assert.equal(bundled.command, "/usr/bin/env ELECTRON_RUN_AS_NODE=1 " + plain);
  assert.equal(bundled.commandWindows, plain);
});

test("a macOS copy running outside Applications refuses to write hooks or reference configs, but can still turn hooks off", () => {
  const f = fixture();
  process.env.AIWM_TRANSIENT_INSTALL = "1";
  try {
    assert.throws(() => configureHooks(f.data, true, f.home), /应用程序/);
    assert.equal(fs.existsSync(f.file), false);
    assert.throws(() => sessionReferenceConfig(f.root, f.root, path.join(f.root, "db")), /应用程序/);
    assert.deepEqual(configureHooks(f.data, false, f.home), { configured: false, cleanupError: null });
  } finally {
    delete process.env.AIWM_TRANSIENT_INSTALL;
    f.clean();
  }
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-toggle-"));
  const data = path.join(root, "data"),
    home = path.join(root, "codex");
  fs.mkdirSync(data);
  fs.mkdirSync(home);
  return {
    root,
    data,
    home,
    file: path.join(home, "hooks.json"),
    clean: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
test("one switch merges idempotently, preserves unrelated handlers, backs up exact input and removes only owned entries", () => {
  const f = fixture();
  try {
    const other = { type: "command", command: "echo other" };
    const original = {
      description: "user config",
      hooks: { Stop: [{ matcher: "*", hooks: [other] }] },
    };
    const bytes = JSON.stringify(original, null, 4);
    fs.writeFileSync(f.file, bytes);
    assert.equal(installationStatus(f.data, false).status, "off");
    configureHooks(f.data, true, f.home);
    const first = fs.readFileSync(f.file, "utf8");
    configureHooks(f.data, true, f.home);
    assert.equal(fs.readFileSync(f.file, "utf8"), first);
    assert.equal(installationStatus(f.data, true).status, "awaiting_event");
    assert.equal(
      installationStatus(
        f.data,
        true,
        new Date(Date.now() + 1000).toISOString(),
      ).status,
      "observed",
    );
    const backup = fs.readdirSync(path.join(f.data, "hook-backups"))[0];
    assert.equal(
      fs.readFileSync(path.join(f.data, "hook-backups", backup), "utf8"),
      bytes,
    );
    // A different program can add a handler to our group without losing its work on disable.
    const mixed = JSON.parse(first);
    mixed.hooks.Stop[1].hooks.push(other);
    fs.writeFileSync(f.file, JSON.stringify(mixed));
    configureHooks(f.data, false, f.home);
    const after = JSON.parse(fs.readFileSync(f.file, "utf8"));
    assert.equal(after.description, original.description);
    assert.deepEqual(
      after.hooks.Stop.map((g: any) => g.hooks),
      [[other], [other]],
    );
    assert.deepEqual(Object.keys(after.hooks), ["Stop"]);
    assert.equal(
      JSON.parse(
        fs.readFileSync(path.join(f.data, "hook-enabled.json"), "utf8"),
      ).enabled,
      false,
    );
  } finally {
    f.clean();
  }
});
test("malformed or concurrently locked config is not overwritten or falsely enabled", () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.file, "{broken");
    assert.throws(() => configureHooks(f.data, true, f.home));
    assert.equal(fs.readFileSync(f.file, "utf8"), "{broken");
    assert.equal(installationStatus(f.data, true).status, "needs_setup");
    fs.writeFileSync(f.file, "{}");
    fs.writeFileSync(f.file + ".aiwm.lock", "owned by another writer");
    assert.throws(() => configureHooks(f.data, true, f.home));
    assert.equal(fs.readFileSync(f.file, "utf8"), "{}");
    assert.equal(
      fs.readFileSync(f.file + ".aiwm.lock", "utf8"),
      "owned by another writer",
    );
  } finally {
    f.clean();
  }
});
test("modified owned handler is preserved on disable; a cached callback becomes inert", () => {
  const f = fixture();
  try {
    configureHooks(f.data, true, f.home);
    const doc = JSON.parse(fs.readFileSync(f.file, "utf8"));
    doc.hooks.Stop[0].hooks[0].timeout = 3;
    fs.writeFileSync(f.file, JSON.stringify(doc));
    const result = configureHooks(f.data, false, f.home);
    assert.ok(result.cleanupError);
    assert.equal(
      JSON.parse(fs.readFileSync(f.file, "utf8")).hooks.Stop[0].hooks[0]
        .timeout,
      3,
    );
    const callback = spawnSync(
      process.execPath,
      ["scripts/hook-receiver.mjs", f.data],
      {
        input: JSON.stringify({ session_id: "x", hook_event_name: "Stop" }),
        encoding: "utf8",
        timeout: 2500,
        windowsHide: true,
      },
    );
    assert.equal(callback.status, 0);
    assert.equal(callback.stdout, "");
    assert.equal(fs.existsSync(path.join(f.data, "hook-queue.jsonl")), false);
  } finally {
    f.clean();
  }
});
