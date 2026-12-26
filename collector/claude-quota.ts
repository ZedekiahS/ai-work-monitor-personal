// Claude plan quota as the Claude desktop app itself records it. The app polls
// the official plan usage (only while its tray usage view was opened in the
// last 24 hours) and appends samples to plan-usage-history.json in its own data
// folder: { version, samples: [{ t: ms, org, u: { fh: used % of the 5-hour
// window, sd: used % of the 7-day window } }] }. This reads that file only; it
// never reads the app's sign-in or calls any network endpoint. The file carries
// no reset times, so forecasts stay "unknown".
import fs from "node:fs";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { hash, type Quota } from "../core/model.js";
import { Store } from "../core/store.js";

const file = "plan-usage-history.json";
const windows = { fh: "300", sd: "10080" } as const;

/** Only numeric percentages cross the process boundary. No clipboard or input events. */
export function readClaudeMeters(): Promise<unknown> {
  const reader = fileURLToPath(new URL("./claude-meter.exe", import.meta.url));
  return new Promise((resolve, reject) => {
    execFile(reader, [], { windowsHide: true, timeout: 6000, maxBuffer: 256, encoding: "utf8" }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
    });
  });
}

function displayedQuotas(raw: unknown): Quota[] {
  if (!raw || typeof raw !== "object") return [];
  const sourceId = "claude-desktop-meter", observedAt = new Date().toISOString();
  return Object.entries(windows).flatMap(([key, window]) => {
    const used = (raw as Record<string, unknown>)[key];
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) return [];
    return [{ id: sourceId + ":" + window, sourceId, window, accountId: null, pool: "claude-code",
      remainingPercent: 100 - used, observedAt, resetsAt: null, freshness: "fresh" }];
  });
}

/** Data folders of installed Claude desktop apps, newest layout first. */
export function claudeDesktopDataDirs(
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): string[] {
  const dirs: string[] = [];
  if (env.LOCALAPPDATA) {
    // MSIX install: %LOCALAPPDATA%\Claude-Data\claude_<publisher id>
    const root = path.join(env.LOCALAPPDATA, "Claude-Data");
    try {
      for (const name of fs.readdirSync(root))
        if (name.startsWith("claude_")) dirs.push(path.join(root, name));
    } catch {
      /* not installed this way */
    }
  }
  if (env.APPDATA) dirs.push(path.join(env.APPDATA, "Claude"));
  if (process.platform === "darwin")
    dirs.push(path.join(home, "Library", "Application Support", "Claude"));
  return dirs;
}

export function claudeQuotaSnapshots(raw: string): Quota[] {
  const parsed = JSON.parse(raw);
  const samples: unknown[] = Array.isArray(parsed?.samples) ? parsed.samples : [];
  const quotas: Quota[] = [];
  for (const s of samples.slice(-5000) as any[]) {
    if (
      !Number.isFinite(s?.t) ||
      typeof s?.org !== "string" ||
      !s.org ||
      !s.u ||
      typeof s.u !== "object"
    )
      continue;
    const observedAt = new Date(s.t).toISOString();
    const accountId = "claude:" + hash(s.org);
    for (const [key, window] of Object.entries(windows)) {
      const used = s.u[key];
      if (typeof used !== "number" || !Number.isFinite(used)) continue;
      quotas.push({
        id: "quota:" + hash(["claude-desktop", s.org, s.t, key].join(":")),
        accountId,
        identityEvidence: "confirmed",
        pool: "claude-code",
        window,
        remainingPercent: Math.max(0, Math.min(100, 100 - used)),
        resetsAt: null,
        observedAt,
        freshness: "fresh",
        sourceId: "claude-desktop-plan-usage",
      });
    }
  }
  return quotas;
}

/** Imports new samples whenever one of the history files changes. */
export class ClaudeQuotaImporter {
  private pending?: Promise<void>;
  private retry?: ReturnType<typeof setTimeout>;
  private timer: ReturnType<typeof setInterval> | undefined;
  private seen = new Map<string, number>();
  constructor(
    private store: Store,
    private changed: () => void = () => {},
    private dirs: () => string[] = () => claudeDesktopDataDirs(),
    private meters?: () => Promise<unknown>,
    private displayChanged: () => void = () => {},
  ) {}
  start(intervalMs = 60_000) {
    this.stop();
    this.poll();
    this.timer = setInterval(this.poll, intervalMs);
  }
  private poll = () => { void this.refresh().catch(() => console.warn("Claude 额度采集失败，将在下次轮询重试")); };
  /** Clicking Monitor can close the Claude popover. Give the user time to reopen it. */
  followUp() {
    clearTimeout(this.retry);
    if (!this.store.claudeMeters.some(q => q.window === "300") ||
        this.store.claudeMeters.some(q => q.window === "10080")) return false;
    this.retry = setTimeout(this.poll, 12_000);
    return true;
  }
  stop() {
    clearInterval(this.timer);
    clearTimeout(this.retry);
    this.timer = undefined;
    this.pending = undefined;
    this.store.claudeMeters = [];
  }
  async refresh() {
    if (this.pending) return this.pending;
    this.tick();
    if (!this.meters || this.store.quotas(false).some(q => q.pool === "claude-code" && q.freshness === "fresh")) {
      this.store.claudeMeters = [];
      return;
    }
    const pending = this.meters().then(displayedQuotas, () => {
      console.warn("Claude 用量面板读取失败，本次不显示面板额度");
      return [];
    }).then(next => {
      if (this.pending !== pending) return; // paused for maintenance or shutdown
      const previous = this.store.claudeMeters;
      this.store.claudeMeters = next;
      if (previous.length || next.length) this.displayChanged();
    }).finally(() => { if (this.pending === pending) this.pending = undefined; });
    this.pending = pending;
    return pending;
  }
  tick() {
    let added = 0;
    for (const dir of this.dirs()) {
      const target = path.join(dir, file);
      let mtime: number;
      try {
        const stat = fs.statSync(target);
        if (stat.size > 16 * 1024 * 1024) continue;
        mtime = stat.mtimeMs;
      } catch {
        continue;
      }
      if (this.seen.get(target) === mtime) continue;
      let quotas: Quota[];
      try {
        quotas = claudeQuotaSnapshots(fs.readFileSync(target, "utf8"));
      } catch {
        // Mid-write or an unknown format: retry on the next change or tick.
        continue;
      }
      this.store.transaction(() => {
        for (const accountId of new Set(quotas.map((q) => q.accountId!)))
          this.store.db
            .prepare("INSERT OR IGNORE INTO accounts VALUES(?,?,?,?)")
            .run(
              accountId,
              "Claude 账号 " + accountId.slice(-6),
              "claude-code",
              "claude_desktop_org",
            );
        for (const q of quotas) if (this.store.addQuota(q)) added++;
      });
      this.seen.set(target, mtime);
    }
    if (added) this.changed();
  }
}
