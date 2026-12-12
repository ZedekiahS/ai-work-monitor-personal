// Claude plan quota as the Claude desktop app itself records it. The app polls
// the official plan usage (only while its tray usage view was opened in the
// last 24 hours) and appends samples to plan-usage-history.json in its own data
// folder: { version, samples: [{ t: ms, org, u: { fh: used % of the 5-hour
// window, sd: used % of the 7-day window } }] }. This reads that file only; it
// never reads the app's sign-in or calls any network endpoint. The file carries
// no reset times, so forecasts stay "unknown".
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hash, type Quota } from "../core/model.js";
import { Store } from "../core/store.js";

const file = "plan-usage-history.json";
const windows = { fh: "300", sd: "10080" } as const;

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
  private timer: ReturnType<typeof setInterval> | undefined;
  private seen = new Map<string, number>();
  constructor(
    private store: Store,
    private changed: () => void = () => {},
    private dirs: () => string[] = () => claudeDesktopDataDirs(),
  ) {}
  start(intervalMs = 60_000) {
    this.stop();
    this.tick();
    this.timer = setInterval(() => this.tick(), intervalMs);
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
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
