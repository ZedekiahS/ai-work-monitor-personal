import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { resolveMacSystemAlias } from "../core/macos-path.js";

test("only exact Darwin system aliases are expanded, with no resolution of user path components", t => {
  const read = t.mock.method(fs, "readlinkSync", (root: string) => {
    assert.ok(["/tmp", "/var"].includes(root));
    return root === "/tmp" ? "private/tmp" : "/private/var";
  });
  assert.equal(resolveMacSystemAlias("/tmp/shortcut/dir", "darwin"), "/private/tmp/shortcut/dir");
  assert.equal(resolveMacSystemAlias("/var", "darwin"), "/private/var");
  assert.equal(resolveMacSystemAlias("/various/path", "darwin"), "/various/path");
  assert.equal(resolveMacSystemAlias("/home/user/tmp", "darwin"), "/home/user/tmp");
  assert.equal(resolveMacSystemAlias("/tmp/dir", "linux"), "/tmp/dir");
  assert.equal(read.mock.callCount(), 2);
  read.mock.mockImplementation(() => "/private/custom");
  assert.equal(resolveMacSystemAlias("/tmp/dir", "darwin"), "/tmp/dir");
});
