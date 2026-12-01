import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// git archive substitutes this in release source trees, which have no .git directory.
const archiveCommit = "$Format:%H$";
const root = fileURLToPath(new URL("../", import.meta.url));
const fullHash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
let commit = fullHash.test(archiveCommit) ? archiveCommit : null;
let dirty = null;
if (fs.existsSync(path.join(root, ".git"))) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const git = (...args) => execFileSync("git", ["--no-optional-locks", ...args], {
    cwd: root, env: { ...env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
    encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"], timeout: 5000,
  }).trim();
  try {
    if (fs.realpathSync.native(git("rev-parse", "--show-toplevel")) === fs.realpathSync.native(root)) {
      const head = git("rev-parse", "--verify", "HEAD");
      if (fullHash.test(head)) {
        commit = head;
        dirty = git("status", "--porcelain", "--untracked-files=normal").length > 0;
      }
    }
  } catch { /* Git metadata is optional for standalone source copies. */ }
}
const dir = path.join(root, "dist", "core");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "build-info.json"), JSON.stringify({ commit, dirty }) + "\n");
