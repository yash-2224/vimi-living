import { sharedCache, CACHE_TTLS } from './core/cache.js';
import { sharedHealthPool } from './core/health-pool.js';
import { classifyIntent } from './core/router.js';
import { queryAcademic } from './providers/academic.js';
import { queryCrypto } from './providers/crypto.js';
import { queryFx } from './providers/fx.js';
import { queryNews } from './providers/news.js';
import { readWebPage } from './providers/reader.js';
import { queryStocks } from './providers/stocks.js';
import { queryTechReleases } from './providers/tech.js';
import { queryWeather } from './providers/weather.js';
import { queryWeb } from './providers/web.js';
import { executeVimiTool, getOpenAITools, VIMI_TOOL_DEFINITIONS } from './transports/tool-registry.js';
import type { ProviderConfig } from './types.js';

export const vimi = {
  stocks: (query: string, config?: ProviderConfig) => queryStocks(query, config),
  crypto: (query: string, config?: ProviderConfig) => queryCrypto(query, config),
  fx: (query: string, config?: ProviderConfig) => queryFx(query, config),
  weather: (query: string, config?: ProviderConfig) => queryWeather(query, config),
  news: (query: string, config?: ProviderConfig) => queryNews(query, config),
  techReleases: (query: string, config?: ProviderConfig) => queryTechReleases(query, config),
  academic: (query: string, config?: ProviderConfig) => queryAcademic(query, config),
  web: (query: string, config?: ProviderConfig) => queryWeb(query, config),
  read: (url: string, query?: string, config?: ProviderConfig) => readWebPage(url, query, config),
  auto: (query: string, config?: ProviderConfig) =>
    executeVimiTool('vimi_auto', { query, ...config }),
  execute: executeVimiTool,
  tools: getOpenAITools(),
  health: () => ({
    ok: true,
    zeroLlm: true,
    cacheEntries: sharedCache.size(),
    providers: sharedHealthPool.getSnapshot(),
  }),
};

export * from './types.js';
export {
  CACHE_TTLS,
  classifyIntent,
  executeVimiTool,
  getOpenAITools,
  sharedCache,
  sharedHealthPool,
  VIMI_TOOL_DEFINITIONS,
};
