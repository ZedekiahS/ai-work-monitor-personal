// Lets the pets know when Claude Code waits for an approval, which its session
// logs never say. One Notification hook in the user's Claude settings does it;
// it is added and removed only when the user flips the switch.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { assertDurableInstall } from "../collector/hook-install.js";

const receiver = "claude-wait-receiver.mjs";
const matcher = "permission_prompt|elicitation_dialog|elicitation_url_dialog";
const keepFor = 24 * 3_600_000;

type Handler = { args?: unknown };
type Group = { hooks: Handler[] };
const isOurs = (handler: Handler) =>
  Array.isArray(handler?.args) &&
  handler.args.some((arg) => typeof arg === "string" && arg.split(/[\\/]/).at(-1) === receiver);

export class ClaudeWaits {
  private folder: string;
  private file: string;
  constructor(private dataDir: string, home = os.homedir(), env: NodeJS.ProcessEnv = process.env) {
    this.folder = path.join(path.resolve(dataDir), "claude-waits");
    this.file = path.join(path.resolve(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude")), "settings.json");
  }
  /** Last report per monitored session id. */
  read(now = Date.now()) {
    const waits = new Map<string, string>();
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.folder);
    } catch {}
    for (const name of names) {
      const file = path.join(this.folder, name);
      try {
        const at = fs.statSync(file).mtime;
        if (now - at.getTime() > keepFor) fs.unlinkSync(file);
        else waits.set("claude-code:" + name, at.toISOString());
      } catch {}
    }
    return waits;
  }
  private load() {
    let raw: string | null = null;
    try {
      const stat = fs.lstatSync(this.file);
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
        throw Error("Claude 的 settings.json 不是普通文件，未做修改");
      raw = fs.readFileSync(this.file, "utf8");
    } catch (error: any) {
      if (error.code !== "ENOENT") throw error;
    }
    let doc: any = {};
    if (raw?.trim())
      try {
        doc = JSON.parse(raw.replace(/^\uFEFF/, ""));
      } catch {
        throw Error("Claude 的 settings.json 不是有效的 JSON，未做修改");
      }
    const groups = doc?.hooks?.Notification;
    if (
      !doc || typeof doc !== "object" || Array.isArray(doc) ||
      (doc.hooks !== undefined && (!doc.hooks || typeof doc.hooks !== "object" || Array.isArray(doc.hooks))) ||
      (groups !== undefined && (!Array.isArray(groups) || groups.some((g: any) => !Array.isArray(g?.hooks))))
    )
      throw Error("Claude 的 settings.json 中钩子格式无法识别，未做修改");
    return { raw, doc, groups: (groups ?? []) as Group[] };
  }
  private group() {
    const args = [path.resolve("scripts", receiver), this.folder];
    // The Mac app's own runtime only acts as Node with this variable set.
    const mac = process.platform === "darwin" && !!process.versions.electron;
    return {
      matcher,
      hooks: [{
        type: "command",
        // With args, Claude Code starts the program directly, without a shell.
        command: mac ? "/usr/bin/env" : process.execPath,
        args: mac ? ["ELECTRON_RUN_AS_NODE=1", process.execPath, ...args] : args,
        async: true,
        timeout: 5,
      }],
    };
  }
  status() {
    let lastAt: string | null = null;
    for (const at of this.read().values()) if (!lastAt || at > lastAt) lastAt = at;
    try {
      const ours = this.load().groups.flatMap((g) => g.hooks).filter(isOurs);
      const wanted = JSON.stringify(this.group().hooks[0]);
      return {
        enabled: ours.length > 0,
        // The program moved, e.g. after a reinstall to another folder.
        outdated: ours.length > 0 && !ours.some((h) => JSON.stringify(h) === wanted),
        file: this.file, lastAt, error: null as string | null,
      };
    } catch (error) {
      return { enabled: false, outdated: false, file: this.file, lastAt, error: (error as Error).message };
    }
  }
  configure(enabled: boolean) {
    if (enabled) assertDurableInstall();
    const { raw, doc, groups } = this.load();
    const had = groups.some((g) => g.hooks.some(isOurs));
    if (!enabled && !had) return this.status();
    const others = groups.flatMap((g) => {
      const hooks = g.hooks.filter((h) => !isOurs(h));
      return hooks.length === g.hooks.length ? [g] : hooks.length ? [{ ...g, hooks }] : [];
    });
    const next = enabled ? [...others, this.group()] : others;
    if (next.length) doc.hooks = { ...doc.hooks, Notification: next };
    else {
      delete doc.hooks.Notification;
      if (!Object.keys(doc.hooks).length) delete doc.hooks;
    }
    if (raw !== null) {
      const backups = path.join(this.dataDir, "hook-backups");
      fs.mkdirSync(backups, { recursive: true });
      fs.writeFileSync(path.join(backups, `claude-settings-${Date.now()}-${randomUUID()}.json`), raw, { flag: "wx", mode: 0o600 });
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.aiwm-${randomUUID()}`;
    try {
      fs.writeFileSync(temp, JSON.stringify(doc, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      if ((fs.existsSync(this.file) ? fs.readFileSync(this.file, "utf8") : null) !== raw)
        throw Error("Claude 的设置刚被其他程序修改，未覆盖；请重试");
      fs.renameSync(temp, this.file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    return this.status();
  }
}
