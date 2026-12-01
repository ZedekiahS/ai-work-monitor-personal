import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { RuntimeInfo } from "../core/runtime-info.js";

function commitId(value: unknown): string | null {
  return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)
    ? value.toLowerCase() : null;
}

function sourceRevision(root: string) {
  const gitDir = path.join(root, ".git");
  if (!fs.existsSync(gitDir)) return { commit: null, branch: null };
  // Resolve this exact repository (including linked worktrees), independently
  // of the launcher's working directory or an inherited Git hook environment.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const git = spawnSync("git", ["--no-optional-locks", "--git-dir", gitDir, "rev-parse", "HEAD", "--symbolic-full-name", "HEAD"], {
    env: { ...env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" }, windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"], timeout: 1500, maxBuffer: 8192, encoding: "utf8",
  });
  if (git.status !== 0) return { commit: null, branch: null };
  const [hash, ref] = git.stdout.trimEnd().split(/\r?\n/);
  const commit = commitId(hash);
  return { commit, branch: commit && ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null };
}

function buildRevision(root: string) {
  const file = path.join(root, "dist", "core", "build-info.json");
  try {
    const stat = fs.lstatSync(file);
    if (stat.isFile() && stat.size <= 4096) {
      const info = JSON.parse(fs.readFileSync(file, "utf8"));
      const buildCommit = commitId(info?.commit);
      if (buildCommit && (typeof info.dirty === "boolean" || info.dirty === null))
        return { buildCommit, buildDirty: info.dirty as boolean | null };
    }
  } catch { /* Older builds may lack provenance. Service startup still works. */ }
  return { buildCommit: null, buildDirty: null };
}

export function captureRuntimeStart(root: string, kindHint?: string, compiled = true): Omit<RuntimeInfo, "port"> {
  const startedAt = new Date().toISOString();
  root = path.resolve(root);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  if (typeof pkg.version !== "string" || !pkg.version) throw Error("无法读取应用版本号。");
  const resources = path.dirname(root);
  const installedLayout = path.basename(root).toLowerCase() === "app" && path.basename(resources).toLowerCase() === "resources" &&
    fs.existsSync(path.join(resources, "runtime", "node.exe"));
  const kind = installedLayout || kindHint === "installed" ? "installed" : "source";
  const build = compiled ? buildRevision(root) : { buildCommit: null, buildDirty: null };
  const revision = kind === "source" ? sourceRevision(root) : { commit: build.buildCommit ?? commitId(pkg.gitHead), branch: null };
  return { kind, version: pkg.version, root, startedAt, ...revision, ...build };
}
