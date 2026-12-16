export const CACHE_TTLS = {
  CRYPTO_STOCKS: 15_000, // 15 seconds
  NEWS: 180_000, // 3 minutes
  WEATHER_FX: 600_000, // 10 minutes
  WEB_SEARCH: 300_000, // 5 minutes
  TECH_RELEASES: 300_000, // 5 minutes
  ENCYCLOPEDIA_ACADEMIC: 3_600_000, // 60 minutes
  WEB_READ: 300_000, // 5 minutes
} as const;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class BoundedTTLCache<T = unknown> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;

    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }

    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number): void {
    if (ttlMs <= 0) return;

    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  size(): number {
    return this.store.size;
  }
}

export interface ETagEntry<T = unknown> {
  etag: string;
  data: T;
  timestampUtc: string;
}

export const sharedCache = new BoundedTTLCache<unknown>(800);
export const githubETagCache = new BoundedTTLCache<ETagEntry<unknown>>(200);
