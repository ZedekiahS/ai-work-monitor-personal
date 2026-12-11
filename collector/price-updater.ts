// Keeps the automatic price list fresh: on start when it is over a day old,
// then checked every few hours. A failed download keeps the cached list.
import type { Store } from "../core/store.js";
import { catalogMaxAgeMs, fetchCatalog } from "../core/price-catalog.js";

export class PriceUpdater {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | null = null;
  constructor(
    private store: Store,
    private changed: () => void,
    private fetcher: typeof fetch = fetch,
  ) {}
  start(intervalMs = 6 * 60 * 60 * 1000) {
    void this.refreshIfStale();
    this.timer = setInterval(() => void this.refreshIfStale(), intervalMs);
    this.timer.unref?.();
  }
  stop() {
    clearInterval(this.timer);
  }
  /** True when automatic prices are on and the cached list is missing or a day old. */
  stale(now = Date.now()) {
    const status = this.store.priceCatalogStatus();
    if (!status.enabled) return false;
    // After a failure, wait an hour before the next automatic try.
    if (status.lastError && status.lastAttemptAt && now - Date.parse(status.lastAttemptAt) < 60 * 60 * 1000) return false;
    return !status.fetchedAt || now - Date.parse(status.fetchedAt) >= catalogMaxAgeMs;
  }
  async refreshIfStale() {
    if (this.stale()) await this.refresh().catch(() => {});
  }
  /** Download now; one download at a time. Throws the download error. */
  refresh() {
    this.running ??= (async () => {
      const at = new Date().toISOString();
      try {
        const catalog = await fetchCatalog(this.fetcher);
        this.store.setSetting("priceCatalog", catalog);
        this.store.setSetting("priceCatalogAttempt", { at, error: null });
      } catch (error) {
        this.store.setSetting("priceCatalogAttempt", { at, error: (error as Error).message });
        throw error;
      } finally {
        this.running = null;
        this.changed();
      }
    })();
    return this.running;
  }
}
