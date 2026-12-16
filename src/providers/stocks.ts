import { CACHE_TTLS, sharedCache } from '../core/cache.js';
import { formatErrorResponse, formatStockEnvelope } from '../core/formatter.js';
import { fetchWithGuard } from '../core/http.js';
import { ProviderHttpError, raceProviders } from '../core/race.js';
import type { ProviderConfig, RaceCandidate, StockQuoteDto, VimiResponse } from '../types.js';

const WELL_KNOWN_STOCKS: Record<string, string> = {
  'nifty': '^NSEI',
  'nifty 50': '^NSEI',
  'nifty50': '^NSEI',
  'sensex': '^BSESN',
  'bse sensex': '^BSESN',
  'bank nifty': '^NSEBANK',
  'banknifty': '^NSEBANK',
  'sp500': '^GSPC',
  's&p 500': '^GSPC',
  's&p500': '^GSPC',
  'nasdaq': '^IXIC',
  'dow jones': '^DJI',
  'dow': '^DJI',
  'reliance': 'RELIANCE.NS',
  'tcs': 'TCS.NS',
  'infosys': 'INFY.NS',
  'infy': 'INFY.NS',
  'hdfc': 'HDFCBANK.NS',
  'hdfc bank': 'HDFCBANK.NS',
  'icici': 'ICICIBANK.NS',
  'sbi': 'SBIN.NS',
  'tatamotors': 'TATAMOTORS.NS',
  'tata motors': 'TATAMOTORS.NS',
  'apple': 'AAPL',
  'microsoft': 'MSFT',
  'google': 'GOOGL',
  'alphabet': 'GOOGL',
  'amazon': 'AMZN',
  'nvidia': 'NVDA',
  'tesla': 'TSLA',
  'meta': 'META',
  'netflix': 'NFLX',
};

function cleanStockQuery(raw: string): string {
  return raw
    .replace(/\b(current|live|latest|stock|share|price|quote|of|for|what|is|the|today|now)\b/gi, ' ')
    .replace(/[?!,]+/g, ' ')
    .replace(/\s+\./g, ' ')
    .replace(/\.+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function resolveTickerSymbol(rawQuery: string, signal?: AbortSignal): Promise<string> {
  const cleaned = cleanStockQuery(rawQuery);
  const lower = cleaned.toLowerCase();

  if (WELL_KNOWN_STOCKS[lower]) {
    return WELL_KNOWN_STOCKS[lower];
  }

  // Already looks like an explicit ticker (AAPL, RELIANCE.NS, ^NSEI, BRK-B)
  if (/^(\^[A-Z0-9]+|[A-Z0-9.-]{1,12}(\.[A-Z]{1,4})?)$/.test(cleaned)) {
    return cleaned.toUpperCase();
  }

  // Auto-resolve ambiguous company/ticker via Yahoo Finance search endpoint
  try {
    const searchUrl = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
      cleaned || rawQuery
    )}&quotesCount=3&newsCount=0`;
    const res = await fetchWithGuard(searchUrl, { signal, mode: 'api' });
    const parsed = JSON.parse(res.text) as {
      quotes?: Array<{ symbol?: string; quoteType?: string }>;
    };
    const best = parsed.quotes?.find((q) => q.symbol);
    if (best?.symbol) return best.symbol;
  } catch {
    // Fall back to uppercased cleaned token
  }

  return (cleaned || rawQuery).toUpperCase().replace(/\s+/g, '');
}

function toStooqSymbol(yahooSymbol: string): string {
  if (yahooSymbol.startsWith('^')) {
    if (yahooSymbol === '^GSPC') return '^spx';
    if (yahooSymbol === '^DJI') return '^dji';
    if (yahooSymbol === '^IXIC') return '^ixic';
    return yahooSymbol.toLowerCase();
  }
  if (!yahooSymbol.includes('.')) {
    return `${yahooSymbol.toLowerCase()}.us`;
  }
  return yahooSymbol.toLowerCase();
}

let yfInstancePromise: Promise<{ quote: (sym: string) => Promise<Record<string, unknown>> }> | null =
  null;

async function getYahooFinanceClient() {
  if (!yfInstancePromise) {
    yfInstancePromise = (async () => {
      const origLog = console.log;
      const origInfo = console.info;
      const origWarn = console.warn;
      console.log = () => {};
      console.info = () => {};
      console.warn = () => {};
      try {
        const mod = await import('yahoo-finance2');
        const yf = mod.default as unknown as {
          suppressNotices?: (arr: string[]) => void;
          setGlobalConfig?: (cfg: Record<string, unknown>) => void;
          quote: (sym: string) => Promise<Record<string, unknown>>;
        };
        yf.suppressNotices?.(['yahooSurvey']);
        yf.setGlobalConfig?.({
          logger: {
            info: () => {},
            warn: () => {},
            error: () => {},
            debug: () => {},
            dir: () => {},
          },
        });
        return yf;
      } finally {
        console.log = origLog;
        console.info = origInfo;
        console.warn = origWarn;
      }
    })();
  }
  return yfInstancePromise;
}

export async function queryStocks(
  rawQuery: string,
  config: ProviderConfig = {}
): Promise<VimiResponse<StockQuoteDto>> {
  const start = performance.now();
  const timeoutMs = config.timeoutMs ?? 2500;
  const cacheKey = `stocks:${rawQuery.trim().toLowerCase()}`;

  if (!config.bypassCache) {
    const hit = sharedCache.get(cacheKey) as VimiResponse<StockQuoteDto> | undefined;
    if (hit) {
      return {
        ...hit,
        cached: true,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
      };
    }
  }

  try {
    const symbol = await resolveTickerSymbol(rawQuery);
    const stooqSym = toStooqSymbol(symbol);

    const candidates: RaceCandidate<StockQuoteDto>[] = [
      {
        id: 'yahoo-chart-rest',
        name: 'Yahoo Finance Chart API',
        run: async (signal) => {
          const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
            symbol
          )}?interval=1d&range=1d`;
          const res = await fetchWithGuard(url, { signal, mode: 'api' });
          const json = JSON.parse(res.text) as {
            chart?: {
              result?: Array<{
                meta?: {
                  symbol?: string;
                  shortName?: string;
                  longName?: string;
                  currency?: string;
                  regularMarketPrice?: number;
                  chartPreviousClose?: number;
                  previousClose?: number;
                  regularMarketDayHigh?: number;
                  regularMarketDayLow?: number;
                  regularMarketVolume?: number;
                  regularMarketTime?: number;
                  marketState?: string;
                };
              }>;
            };
          };
          const meta = json.chart?.result?.[0]?.meta;
          if (!meta || typeof meta.regularMarketPrice !== 'number') {
            throw new Error(`Invalid Yahoo chart payload for ${symbol}`);
          }
          const prevClose = meta.previousClose ?? meta.chartPreviousClose ?? meta.regularMarketPrice;
          const change = meta.regularMarketPrice - prevClose;
          const changePercent = prevClose ? (change / prevClose) * 100 : 0;
          const ts = meta.regularMarketTime
            ? new Date(meta.regularMarketTime * 1000).toISOString()
            : new Date().toISOString();

          return {
            sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(meta.symbol ?? symbol)}`,
            timestampUtc: ts,
            tier: 'LIVE_STRUCTURED',
            data: {
              symbol: meta.symbol ?? symbol,
              name: meta.shortName ?? meta.longName ?? symbol,
              price: meta.regularMarketPrice,
              currency: meta.currency ?? 'USD',
              change,
              changePercent,
              dayHigh: meta.regularMarketDayHigh,
              dayLow: meta.regularMarketDayLow,
              volume: meta.regularMarketVolume,
              marketState: meta.marketState,
              exchangeTimestamp: ts,
            },
          };
        },
      },
      {
        id: 'yahoo-finance2',
        name: 'Yahoo Finance (yahoo-finance2)',
        run: async () => {
          const yf = await getYahooFinanceClient();
          const q = await yf.quote(symbol);
          const price = Number(q.regularMarketPrice);
          if (!Number.isFinite(price)) {
            throw new Error(`No quote price from yahoo-finance2 for ${symbol}`);
          }
          const change = Number(q.regularMarketChange ?? 0);
          const changePercent = Number(q.regularMarketChangePercent ?? 0);
          const marketTime =
            q.regularMarketTime instanceof Date
              ? q.regularMarketTime.toISOString()
              : new Date().toISOString();

          return {
            sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`,
            timestampUtc: marketTime,
            tier: 'LIVE_STRUCTURED',
            data: {
              symbol: String(q.symbol ?? symbol),
              name: String(q.shortName ?? q.longName ?? symbol),
              price,
              currency: String(q.currency ?? 'USD'),
              change,
              changePercent,
              dayHigh: typeof q.regularMarketDayHigh === 'number' ? q.regularMarketDayHigh : undefined,
              dayLow: typeof q.regularMarketDayLow === 'number' ? q.regularMarketDayLow : undefined,
              volume: typeof q.regularMarketVolume === 'number' ? q.regularMarketVolume : undefined,
              marketState: typeof q.marketState === 'string' ? q.marketState : undefined,
              exchangeTimestamp: marketTime,
            },
          };
        },
      },
      {
        id: 'stooq-csv',
        name: 'Stooq CSV',
        run: async (signal) => {
          const url = `https://stooq.com/q/l/?s=${encodeURIComponent(stooqSym)}&f=sd2t2ohlcv&h&e=csv`;
          const res = await fetchWithGuard(url, { signal, mode: 'api' });
          const lines = res.text.trim().split(/\r?\n/);
          if (lines.length < 2) {
            throw new ProviderHttpError('Empty Stooq CSV', 502);
          }
          const cols = lines[1].split(',');
          // Symbol,Date,Time,Open,High,Low,Close,Volume
          const close = Number(cols[6]);
          const open = Number(cols[3]);
          if (!Number.isFinite(close) || cols[6] === 'N/D') {
            throw new Error(`Stooq returned N/D for ${stooqSym}`);
          }
          const change = Number.isFinite(open) ? close - open : 0;
          const changePercent = Number.isFinite(open) && open > 0 ? (change / open) * 100 : 0;
          const ts =
            cols[1] && cols[2] && cols[1] !== 'N/D'
              ? `${cols[1]}T${cols[2]}Z`
              : new Date().toISOString();

          return {
            sourceUrl: `https://stooq.com/q/?s=${encodeURIComponent(stooqSym)}`,
            timestampUtc: ts,
            tier: 'LIVE_STRUCTURED',
            data: {
              symbol: symbol,
              name: symbol,
              price: close,
              currency: symbol.endsWith('.NS') || symbol.endsWith('.BO') ? 'INR' : 'USD',
              change,
              changePercent,
              dayHigh: Number.isFinite(Number(cols[4])) ? Number(cols[4]) : undefined,
              dayLow: Number.isFinite(Number(cols[5])) ? Number(cols[5]) : undefined,
              volume: Number.isFinite(Number(cols[7])) ? Number(cols[7]) : undefined,
              exchangeTimestamp: ts,
            },
          };
        },
      },
    ];

    const winner = await raceProviders(candidates, { timeoutMs });
    const response = formatStockEnvelope(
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
      'vimi_stocks',
      rawQuery,
      msg.startsWith('NETWORK_UNAVAILABLE') ? 'NETWORK_UNAVAILABLE' : 'STOCK_LOOKUP_FAILED',
      msg,
      Math.max(1, Math.round(performance.now() - start))
    ) as VimiResponse<StockQuoteDto>;
  }
}
