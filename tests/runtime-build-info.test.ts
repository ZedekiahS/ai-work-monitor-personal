import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("a build records its own checkout or archive, including local changes and unknown origins", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-build-origin-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "source");
  fs.mkdirSync(path.join(source, "scripts"), { recursive: true });
  const scriptPath = "scripts/write-build-info.mjs";
  fs.copyFileSync(new URL("../" + scriptPath, import.meta.url), path.join(source, scriptPath));
  fs.copyFileSync(new URL("../.gitattributes", import.meta.url), path.join(source, ".gitattributes"));
  fs.writeFileSync(path.join(source, ".gitignore"), "dist/\n");
  const run = (bin: string, args: string[], cwd = source) =>
    execFileSync(bin, args, { cwd, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const stamp = (root: string) => {
    run(process.execPath, [path.join(root, scriptPath)], dir);
    return JSON.parse(fs.readFileSync(path.join(root, "dist/core/build-info.json"), "utf8"));
  };
  run("git", ["init", "-q"]);
  run("git", ["add", "."]);
  run("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false", "commit", "-qm", "fixture"]);
  const commit = run("git", ["rev-parse", "HEAD"]).trim();
  assert.deepEqual(stamp(source), { commit, dirty: false });
  fs.writeFileSync(path.join(source, "pending.txt"), "uncommitted");
  assert.deepEqual(stamp(source), { commit, dirty: true });
  const archive = path.join(dir, "snapshot.tar");
  const extracted = path.join(source, "extracted");
  fs.mkdirSync(extracted);
  run("git", ["archive", "--format=tar", "-o", archive, "HEAD"]);
  run("tar", ["-xf", archive, "-C", extracted]);
  assert.deepEqual(stamp(extracted), { commit, dirty: null });
  fs.copyFileSync(path.join(source, scriptPath), path.join(extracted, scriptPath));
  assert.deepEqual(stamp(extracted), { commit: null, dirty: null });
});
