// Looks for a newer desktop release on every start and every few hours after.
// The desktop process handles downloads and installation after user confirmation.
import type { Store } from "../core/store.js";
import { fetchLatestRelease, isNewer, type Release, type UpdateStatus } from "../core/update-check.js";

type Preference = { enabled: boolean; skipped: string | null };

export class UpdateChecker {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private started = false;
  private running: Promise<void> | null = null;
  private latest: Release | null = null;
  private checkedAt: string | null = null;
  private error: string | null = null;
  constructor(
    private store: Store,
    private current: string,
    private supported: boolean,
    private lookup: () => Promise<Release> = fetchLatestRelease,
    private intervalMs = 6 * 60 * 60 * 1000,
    // The app may start at login, before the network is up.
    private retryMs = 10 * 60 * 1000,
  ) {}
  private preference(): Preference {
    return { enabled: true, skipped: null, ...this.store.getSetting<Partial<Preference>>("updateCheck", {}) };
  }
  start() {
    this.started = true;
    void this.tick();
  }
  stop() {
    this.started = false;
    clearTimeout(this.timer);
  }
  private async tick() {
    clearTimeout(this.timer);
    if (!this.started || !this.supported || !this.preference().enabled) return;
    await this.check();
    if (!this.started) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), this.error ? this.retryMs : this.intervalMs);
    this.timer.unref?.();
  }
  /** Look now; one lookup at a time. A failure is kept in the status and the last result stays. */
  async check() {
    if (!this.supported) throw Error("从源码运行时不检查更新");
    this.running ??= (async () => {
      try {
        this.latest = await this.lookup();
        this.checkedAt = new Date().toISOString();
        this.error = null;
      } catch (error) {
        this.error = (error as Error).message;
      } finally {
        this.running = null;
      }
    })();
    await this.running;
    return this.status();
  }
  setEnabled(enabled: unknown) {
    if (typeof enabled !== "boolean") throw Error("更新检查开关必须为布尔值");
    this.store.setSetting("updateCheck", { ...this.preference(), enabled });
    void this.tick();
    return this.status();
  }
  skip(version: unknown) {
    if (!this.latest || version !== this.latest.version) throw Error("最新版本已变化，请重新检查");
    this.store.setSetting("updateCheck", { ...this.preference(), skipped: version });
    return this.status();
  }
  status(): UpdateStatus {
    const { enabled, skipped } = this.preference();
    return {
      supported: this.supported,
      enabled,
      current: this.current,
      latest: this.latest,
      available: !!this.latest && isNewer(this.latest.version, this.current),
      skipped: !!this.latest && this.latest.version === skipped,
      checkedAt: this.checkedAt,
      error: this.error,
    };
  }
}
