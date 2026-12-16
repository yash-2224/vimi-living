import { CACHE_TTLS, sharedCache } from '../core/cache.js';
import { formatErrorResponse, formatFxEnvelope } from '../core/formatter.js';
import { fetchWithGuard } from '../core/http.js';
import { raceProviders } from '../core/race.js';
import type { FxRateDto, ProviderConfig, RaceCandidate, VimiResponse } from '../types.js';

function parseFxQuery(raw: string): { base: string; target: string; amount: number } {
  const amountMatch = raw.match(/\b(\d+(?:\.\d+)?)\b/);
  const amount = amountMatch ? Number(amountMatch[1]) : 1;

  const pairMatch = raw.match(/\b([a-zA-Z]{3})\s*(?:to|in|->|\/|vs|-)\s*([a-zA-Z]{3})\b/i);
  if (pairMatch) {
    return {
      base: pairMatch[1].toUpperCase(),
      target: pairMatch[2].toUpperCase(),
      amount: Number.isFinite(amount) && amount > 0 ? amount : 1,
    };
  }

  const codes = raw.toUpperCase().match(/\b[A-Z]{3}\b/g)?.filter(
    (c) => !['THE', 'FOR', 'AND', 'GET', 'HOW', 'NOW', 'FX'].includes(c)
  );
  if (codes && codes.length >= 2) {
    return {
      base: codes[0],
      target: codes[1],
      amount: Number.isFinite(amount) && amount > 0 ? amount : 1,
    };
  }

  return {
    base: codes?.[0] ?? 'USD',
    target: codes?.[0] === 'INR' ? 'USD' : 'INR',
    amount: Number.isFinite(amount) && amount > 0 ? amount : 1,
  };
}

export async function queryFx(
  rawQuery: string,
  config: ProviderConfig = {}
): Promise<VimiResponse<FxRateDto>> {
  const start = performance.now();
  const timeoutMs = config.timeoutMs ?? 3500;
  const { base, target, amount } = parseFxQuery(rawQuery);
  const cacheKey = `fx:${base}:${target}:${amount}`;

  if (!config.bypassCache) {
    const hit = sharedCache.get(cacheKey) as VimiResponse<FxRateDto> | undefined;
    if (hit) {
      return {
        ...hit,
        query: rawQuery,
        cached: true,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
      };
    }
  }

  if (base === target) {
    const now = new Date().toISOString();
    const dto: FxRateDto = {
      base,
      target,
      amount,
      rate: 1,
      convertedAmount: amount,
      date: now.slice(0, 10),
      timestampUtc: now,
    };
    return formatFxEnvelope(
      rawQuery,
      dto,
      {
        sourceUrl: 'https://api.frankfurter.app/latest',
        timestampUtc: now,
        provider: 'Identity Parity',
        tier: 'LIVE_STRUCTURED',
      },
      1,
      false
    );
  }

  const candidates: RaceCandidate<FxRateDto>[] = [
    {
      id: 'frankfurter-ecb',
      name: 'Frankfurter API (ECB)',
      run: async (signal) => {
        const url = `https://api.frankfurter.app/latest?from=${encodeURIComponent(
          base
        )}&to=${encodeURIComponent(target)}`;
        const res = await fetchWithGuard(url, { signal, mode: 'api' });
        const json = JSON.parse(res.text) as {
          amount?: number;
          base?: string;
          date?: string;
          rates?: Record<string, number>;
        };
        const rate = json.rates?.[target];
        if (typeof rate !== 'number') {
          throw new Error(`Frankfurter does not support ${base}->${target}`);
        }
        const ts = new Date().toISOString();
        return {
          sourceUrl: url,
          timestampUtc: ts,
          tier: 'LIVE_STRUCTURED',
          data: {
            base,
            target,
            amount,
            rate,
            convertedAmount: amount * rate,
            date: json.date ?? ts.slice(0, 10),
            timestampUtc: ts,
          },
        };
      },
    },
    {
      id: 'open-er-api',
      name: 'Open ER API',
      run: async (signal) => {
        const url = `https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`;
        const res = await fetchWithGuard(url, { signal, mode: 'api' });
        const json = JSON.parse(res.text) as {
          result?: string;
          time_last_update_unix?: number;
          rates?: Record<string, number>;
        };
        const rate = json.rates?.[target];
        if (json.result !== 'success' || typeof rate !== 'number') {
          throw new Error(`Open ER API failed for ${base}->${target}`);
        }
        const ts = json.time_last_update_unix
          ? new Date(json.time_last_update_unix * 1000).toISOString()
          : new Date().toISOString();

        return {
          sourceUrl: url,
          timestampUtc: ts,
          tier: 'LIVE_STRUCTURED',
          data: {
            base,
            target,
            amount,
            rate,
            convertedAmount: amount * rate,
            date: ts.slice(0, 10),
            timestampUtc: ts,
          },
        };
      },
    },
  ];

  try {
    const winner = await raceProviders(candidates, { timeoutMs });
    const response = formatFxEnvelope(
      rawQuery,
      winner.data,
      {
        sourceUrl: winner.sourceUrl,
        timestampUtc: winner.timestampUtc,
        provider: winner.providerName,
        tier: winner.tier,
      },
      Math.max(1, Math.round(performance.now() - start)),
      false
    );
    sharedCache.set(cacheKey, response, CACHE_TTLS.WEATHER_FX);
    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return formatErrorResponse(
      'vimi_fx',
      rawQuery,
      msg.startsWith('NETWORK_UNAVAILABLE') ? 'NETWORK_UNAVAILABLE' : 'FX_LOOKUP_FAILED',
      msg,
      Math.max(1, Math.round(performance.now() - start))
    ) as VimiResponse<FxRateDto>;
  }
}
