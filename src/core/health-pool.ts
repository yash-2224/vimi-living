import type { ProviderHealthTelemetry } from '../types.js';

const COOLDOWN_DURATIONS_MS = [30_000, 120_000, 600_000]; // 30s -> 2m -> 10m
const EWMA_ALPHA = 0.3;
const ROLLING_WINDOW = 20;

export class ProviderHealthPool {
  private readonly registry = new Map<string, ProviderHealthTelemetry>();

  private getOrCreate(id: string): ProviderHealthTelemetry {
    let entry = this.registry.get(id);
    if (!entry) {
      entry = {
        id,
        ewmaLatencyMs: 250,
        consecutiveFailures: 0,
        cooldownUntil: 0,
        geoBlocked: false,
        recentOutcomes: [],
        successRate: 1.0,
      };
      this.registry.set(id, entry);
    }
    return entry;
  }

  isAvailable(id: string, now = Date.now()): boolean {
    const entry = this.registry.get(id);
    if (!entry) return true;
    if (entry.geoBlocked) return false;
    return now >= entry.cooldownUntil;
  }

  recordSuccess(id: string, latencyMs: number): void {
    const entry = this.getOrCreate(id);
    entry.consecutiveFailures = 0;
    entry.cooldownUntil = 0;
    entry.lastError = undefined;
    entry.ewmaLatencyMs =
      entry.recentOutcomes.length === 0
        ? latencyMs
        : Math.round(EWMA_ALPHA * latencyMs + (1 - EWMA_ALPHA) * entry.ewmaLatencyMs);

    entry.recentOutcomes.push(true);
    if (entry.recentOutcomes.length > ROLLING_WINDOW) {
      entry.recentOutcomes.shift();
    }
    entry.successRate =
      entry.recentOutcomes.filter(Boolean).length / entry.recentOutcomes.length;
  }

  recordFailure(id: string, reason: string, options?: { geoBlocked?: boolean }): void {
    const entry = this.getOrCreate(id);
    entry.lastError = reason;
    if (options?.geoBlocked) {
      entry.geoBlocked = true;
    }

    entry.consecutiveFailures += 1;
    entry.recentOutcomes.push(false);
    if (entry.recentOutcomes.length > ROLLING_WINDOW) {
      entry.recentOutcomes.shift();
    }
    entry.successRate =
      entry.recentOutcomes.filter(Boolean).length / entry.recentOutcomes.length;

    // After 2 consecutive failures, place in exponential backoff cooldown (30s -> 2m -> 10m)
    if (entry.consecutiveFailures >= 2 && !entry.geoBlocked) {
      const tierIndex = Math.min(
        entry.consecutiveFailures - 2,
        COOLDOWN_DURATIONS_MS.length - 1
      );
      entry.cooldownUntil = Date.now() + COOLDOWN_DURATIONS_MS[tierIndex];
    }
  }

  rankIds(ids: string[]): string[] {
    const now = Date.now();
    const available = ids.filter((id) => this.isAvailable(id, now));
    // If all non-geoblocked are in cooldown, allow trying non-geoblocked ones anyway
    const pool =
      available.length > 0
        ? available
        : ids.filter((id) => !this.registry.get(id)?.geoBlocked);

    return [...pool].sort((a, b) => {
      const ta = this.getOrCreate(a);
      const tb = this.getOrCreate(b);
      // Higher successRate first, then lower ewmaLatencyMs
      if (Math.abs(tb.successRate - ta.successRate) > 0.05) {
        return tb.successRate - ta.successRate;
      }
      return ta.ewmaLatencyMs - tb.ewmaLatencyMs;
    });
  }

  getSnapshot(): ProviderHealthTelemetry[] {
    return Array.from(this.registry.values()).map((e) => ({
      ...e,
      recentOutcomes: [...e.recentOutcomes],
    }));
  }

  reset(): void {
    this.registry.clear();
  }
}

export const sharedHealthPool = new ProviderHealthPool();
