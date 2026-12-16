import type { RaceCandidate, RaceResult } from '../types.js';
import { ProviderHealthPool, sharedHealthPool } from './health-pool.js';

export class ProviderHttpError extends Error {
  readonly status: number;
  readonly geoBlocked: boolean;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ProviderHttpError';
    this.status = status;
    this.geoBlocked = status === 451;
  }
}

export interface RaceOptions<T> {
  timeoutMs?: number;
  healthPool?: ProviderHealthPool;
  validate?: (data: T) => boolean;
}

export function isNonEmptyResult(data: unknown): boolean {
  if (data === null || data === undefined) return false;
  if (Array.isArray(data)) return data.length > 0;
  if (typeof data === 'string') return data.trim().length > 0;
  if (typeof data === 'object') return Object.keys(data).length > 0;
  return true;
}

export async function raceProviders<T>(
  candidates: RaceCandidate<T>[],
  options: RaceOptions<T> = {}
): Promise<RaceResult<T>> {
  const timeoutMs = options.timeoutMs ?? 2500;
  const pool = options.healthPool ?? sharedHealthPool;
  const validate = options.validate ?? isNonEmptyResult;

  if (candidates.length === 0) {
    throw new Error('NETWORK_UNAVAILABLE: No provider candidates supplied');
  }

  const rankedIds = pool.rankIds(candidates.map((c) => c.id));
  const candidateMap = new Map(candidates.map((c) => [c.id, c]));
  const activeCandidates =
    rankedIds.length > 0
      ? rankedIds.map((id) => candidateMap.get(id)!).filter(Boolean)
      : candidates;

  const controllers = new Map<string, AbortController>();
  let winnerId: string | null = null;

  const promises = activeCandidates.map(async (candidate) => {
    const controller = new AbortController();
    controllers.set(candidate.id, controller);
    const start = performance.now();
    const timer = setTimeout(() => controller.abort(new Error('TIMEOUT')), timeoutMs);

    try {
      const outcome = await candidate.run(controller.signal);
      if (!validate(outcome.data)) {
        throw new Error(`EMPTY_OR_INVALID_RESPONSE from ${candidate.id}`);
      }

      const latencyMs = Math.max(1, Math.round(performance.now() - start));
      winnerId = candidate.id;
      pool.recordSuccess(candidate.id, latencyMs);

      return {
        providerId: candidate.id,
        providerName: candidate.name,
        data: outcome.data,
        latencyMs,
        sourceUrl: outcome.sourceUrl,
        timestampUtc: outcome.timestampUtc ?? new Date().toISOString(),
        tier: outcome.tier,
      } satisfies RaceResult<T>;
    } catch (err) {
      // Do not penalize candidates that were intentionally aborted because another provider won
      if (winnerId !== null && winnerId !== candidate.id && controller.signal.aborted) {
        throw err;
      }

      const msg = err instanceof Error ? err.message : String(err);
      const isGeoBlocked =
        (err instanceof ProviderHttpError && err.geoBlocked) ||
        /\b451\b/.test(msg);

      pool.recordFailure(candidate.id, msg, { geoBlocked: isGeoBlocked });
      throw err;
    } finally {
      clearTimeout(timer);
    }
  });

  try {
    const winner = await Promise.any(promises);
    for (const [id, ctrl] of controllers.entries()) {
      if (id !== winner.providerId && !ctrl.signal.aborted) {
        ctrl.abort(new Error('RACE_LOST'));
      }
    }
    return winner;
  } catch (aggErr) {
    for (const ctrl of controllers.values()) {
      if (!ctrl.signal.aborted) {
        ctrl.abort(new Error('ALL_FAILED'));
      }
    }
    const reasons =
      aggErr instanceof AggregateError
        ? aggErr.errors.map((e) => (e instanceof Error ? e.message : String(e))).join('; ')
        : String(aggErr);
    throw new Error(`NETWORK_UNAVAILABLE: All providers failed (${reasons})`);
  }
}
