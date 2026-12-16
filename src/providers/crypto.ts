import { CACHE_TTLS, sharedCache } from '../core/cache.js';
import { formatCryptoEnvelope, formatErrorResponse } from '../core/formatter.js';
import { fetchWithGuard } from '../core/http.js';
import { raceProviders } from '../core/race.js';
import type { CryptoQuoteDto, ProviderConfig, RaceCandidate, VimiResponse } from '../types.js';

interface CryptoAssetMeta {
  symbol: string;
  binancePair: string;
  krakenPair: string;
  coingeckoId: string;
}

const CRYPTO_MAP: Record<string, CryptoAssetMeta> = {
  btc: { symbol: 'BTC', binancePair: 'BTCUSDT', krakenPair: 'XBTUSD', coingeckoId: 'bitcoin' },
  bitcoin: { symbol: 'BTC', binancePair: 'BTCUSDT', krakenPair: 'XBTUSD', coingeckoId: 'bitcoin' },
  eth: { symbol: 'ETH', binancePair: 'ETHUSDT', krakenPair: 'ETHUSD', coingeckoId: 'ethereum' },
  ethereum: { symbol: 'ETH', binancePair: 'ETHUSDT', krakenPair: 'ETHUSD', coingeckoId: 'ethereum' },
  sol: { symbol: 'SOL', binancePair: 'SOLUSDT', krakenPair: 'SOLUSD', coingeckoId: 'solana' },
  solana: { symbol: 'SOL', binancePair: 'SOLUSDT', krakenPair: 'SOLUSD', coingeckoId: 'solana' },
  xrp: { symbol: 'XRP', binancePair: 'XRPUSDT', krakenPair: 'XRPUSD', coingeckoId: 'ripple' },
  ripple: { symbol: 'XRP', binancePair: 'XRPUSDT', krakenPair: 'XRPUSD', coingeckoId: 'ripple' },
  doge: { symbol: 'DOGE', binancePair: 'DOGEUSDT', krakenPair: 'XDGUSD', coingeckoId: 'dogecoin' },
  dogecoin: { symbol: 'DOGE', binancePair: 'DOGEUSDT', krakenPair: 'XDGUSD', coingeckoId: 'dogecoin' },
  ada: { symbol: 'ADA', binancePair: 'ADAUSDT', krakenPair: 'ADAUSD', coingeckoId: 'cardano' },
  cardano: { symbol: 'ADA', binancePair: 'ADAUSDT', krakenPair: 'ADAUSD', coingeckoId: 'cardano' },
  bnb: { symbol: 'BNB', binancePair: 'BNBUSDT', krakenPair: 'BNBUSD', coingeckoId: 'binancecoin' },
  avax: { symbol: 'AVAX', binancePair: 'AVAXUSDT', krakenPair: 'AVAXUSD', coingeckoId: 'avalanche-2' },
  dot: { symbol: 'DOT', binancePair: 'DOTUSDT', krakenPair: 'DOTUSD', coingeckoId: 'polkadot' },
  ltc: { symbol: 'LTC', binancePair: 'LTCUSDT', krakenPair: 'LTCUSD', coingeckoId: 'litecoin' },
  link: { symbol: 'LINK', binancePair: 'LINKUSDT', krakenPair: 'LINKUSD', coingeckoId: 'chainlink' },
  sui: { symbol: 'SUI', binancePair: 'SUIUSDT', krakenPair: 'SUIUSD', coingeckoId: 'sui' },
  ton: { symbol: 'TON', binancePair: 'TONUSDT', krakenPair: 'TONUSD', coingeckoId: 'the-open-network' },
};

function normalizeCryptoQuery(raw: string): CryptoAssetMeta {
  const cleaned = raw
    .toLowerCase()
    .replace(/\b(current|live|latest|price|quote|rate|crypto|cryptocurrency|of|for|in|usd|usdt|what|is|the|today|now)\b/g, ' ')
    .replace(/[^a-z0-9]/g, ' ')
    .trim();

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    if (CRYPTO_MAP[tok]) return CRYPTO_MAP[tok];
    const stripped = tok.replace(/(usdt|usd)$/, '');
    if (stripped && CRYPTO_MAP[stripped]) return CRYPTO_MAP[stripped];
  }

  const guess = (tokens[0] ?? 'btc').toUpperCase().replace(/(USDT|USD)$/, '') || 'BTC';
  return {
    symbol: guess,
    binancePair: `${guess}USDT`,
    krakenPair: `${guess}USD`,
    coingeckoId: guess.toLowerCase(),
  };
}

export async function queryCrypto(
  rawQuery: string,
  config: ProviderConfig = {}
): Promise<VimiResponse<CryptoQuoteDto>> {
  const start = performance.now();
  const timeoutMs = config.timeoutMs ?? 3500;
  const meta = normalizeCryptoQuery(rawQuery);
  const cacheKey = `crypto:${meta.binancePair}`;

  if (!config.bypassCache) {
    const hit = sharedCache.get(cacheKey) as VimiResponse<CryptoQuoteDto> | undefined;
    if (hit) {
      return {
        ...hit,
        query: rawQuery,
        cached: true,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
      };
    }
  }

  const candidates: RaceCandidate<CryptoQuoteDto>[] = [
    {
      id: 'binance-public',
      name: 'Binance Public API',
      run: async (signal) => {
        const url = `https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(
          meta.binancePair
        )}`;
        const res = await fetchWithGuard(url, { signal, mode: 'api' });
        const d = JSON.parse(res.text) as {
          symbol?: string;
          lastPrice?: string;
          priceChangePercent?: string;
          highPrice?: string;
          lowPrice?: string;
          volume?: string;
          closeTime?: number;
        };
        const price = Number(d.lastPrice);
        if (!Number.isFinite(price)) {
          throw new Error(`Invalid Binance ticker payload for ${meta.binancePair}`);
        }
        const ts = d.closeTime ? new Date(d.closeTime).toISOString() : new Date().toISOString();
        return {
          sourceUrl: url,
          timestampUtc: ts,
          tier: 'LIVE_STRUCTURED',
          data: {
            pair: `${meta.symbol}/USDT`,
            baseAsset: meta.symbol,
            quoteAsset: 'USDT',
            price,
            change24hPercent: Number.isFinite(Number(d.priceChangePercent))
              ? Number(d.priceChangePercent)
              : undefined,
            high24h: Number.isFinite(Number(d.highPrice)) ? Number(d.highPrice) : undefined,
            low24h: Number.isFinite(Number(d.lowPrice)) ? Number(d.lowPrice) : undefined,
            volume24h: Number.isFinite(Number(d.volume)) ? Number(d.volume) : undefined,
            timestampUtc: ts,
          },
        };
      },
    },
    {
      id: 'kraken-public',
      name: 'Kraken Public API',
      run: async (signal) => {
        const url = `https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(
          meta.krakenPair
        )}`;
        const res = await fetchWithGuard(url, { signal, mode: 'api' });
        const json = JSON.parse(res.text) as {
          error?: string[];
          result?: Record<
            string,
            {
              c?: [string, string];
              h?: [string, string];
              l?: [string, string];
              v?: [string, string];
              o?: string;
            }
          >;
        };
        if (json.error && json.error.length > 0) {
          throw new Error(`Kraken error: ${json.error.join(', ')}`);
        }
        const firstKey = json.result ? Object.keys(json.result)[0] : undefined;
        const ticker = firstKey ? json.result![firstKey] : undefined;
        const price = ticker?.c?.[0] ? Number(ticker.c[0]) : NaN;
        if (!Number.isFinite(price)) {
          throw new Error(`Invalid Kraken ticker payload for ${meta.krakenPair}`);
        }
        const open = ticker?.o ? Number(ticker.o) : NaN;
        const changePct = Number.isFinite(open) && open > 0 ? ((price - open) / open) * 100 : undefined;
        const ts = new Date().toISOString();

        return {
          sourceUrl: url,
          timestampUtc: ts,
          tier: 'LIVE_STRUCTURED',
          data: {
            pair: `${meta.symbol}/USD`,
            baseAsset: meta.symbol,
            quoteAsset: 'USD',
            price,
            change24hPercent: changePct,
            high24h: ticker?.h?.[1] ? Number(ticker.h[1]) : undefined,
            low24h: ticker?.l?.[1] ? Number(ticker.l[1]) : undefined,
            volume24h: ticker?.v?.[1] ? Number(ticker.v[1]) : undefined,
            timestampUtc: ts,
          },
        };
      },
    },
    {
      id: 'coingecko-public',
      name: 'CoinGecko API',
      run: async (signal) => {
        const url = `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(
          meta.coingeckoId
        )}&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true&include_last_updated_at=true`;
        const res = await fetchWithGuard(url, { signal, mode: 'api' });
        const json = JSON.parse(res.text) as Record<
          string,
          {
            usd?: number;
            usd_24h_change?: number;
            usd_24h_vol?: number;
            last_updated_at?: number;
          }
        >;
        const entry = json[meta.coingeckoId];
        if (!entry || typeof entry.usd !== 'number') {
          throw new Error(`Invalid CoinGecko response for ${meta.coingeckoId}`);
        }
        const ts = entry.last_updated_at
          ? new Date(entry.last_updated_at * 1000).toISOString()
          : new Date().toISOString();

        return {
          sourceUrl: url,
          timestampUtc: ts,
          tier: 'LIVE_STRUCTURED',
          data: {
            pair: `${meta.symbol}/USD`,
            baseAsset: meta.symbol,
            quoteAsset: 'USD',
            price: entry.usd,
            change24hPercent: entry.usd_24h_change,
            volume24h: entry.usd_24h_vol,
            timestampUtc: ts,
          },
        };
      },
    },
  ];

  try {
    const winner = await raceProviders(candidates, { timeoutMs });
    const response = formatCryptoEnvelope(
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
    sharedCache.set(cacheKey, response, CACHE_TTLS.CRYPTO_STOCKS);
    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return formatErrorResponse(
      'vimi_crypto',
      rawQuery,
      msg.startsWith('NETWORK_UNAVAILABLE') ? 'NETWORK_UNAVAILABLE' : 'CRYPTO_LOOKUP_FAILED',
      msg,
      Math.max(1, Math.round(performance.now() - start))
    ) as VimiResponse<CryptoQuoteDto>;
  }
}
