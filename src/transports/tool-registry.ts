import { formatErrorResponse } from '../core/formatter.js';
import { classifyIntent } from '../core/router.js';
import { queryAcademic } from '../providers/academic.js';
import { queryCrypto } from '../providers/crypto.js';
import { queryFx } from '../providers/fx.js';
import { queryNews } from '../providers/news.js';
import { readWebPage } from '../providers/reader.js';
import { queryStocks } from '../providers/stocks.js';
import { queryTechReleases } from '../providers/tech.js';
import { queryWeather } from '../providers/weather.js';
import { queryWeb } from '../providers/web.js';
import type { ProviderConfig, VimiResponse, VimiToolName } from '../types.js';

export interface VimiToolDefinition {
  name: VimiToolName;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, { type: string; description: string }>;
    required: string[];
  };
}

export const VIMI_TOOL_DEFINITIONS: VimiToolDefinition[] = [
  {
    name: 'vimi_stocks',
    description:
      'Fetch live stock quotes, NSE (.NS), BSE (.BO), NASDAQ, NYSE prices, indices (Nifty 50, Sensex, S&P 500), daily change, and volume.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Stock ticker or company/index name (e.g. "RELIANCE.NS", "TCS", "AAPL", "Nifty 50").',
        },
        timeoutMs: { type: 'number', description: 'Optional per-provider timeout in ms.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'vimi_crypto',
    description:
      'Fetch millisecond-accurate live cryptocurrency prices, 24h high/low/change, and volume from Binance, Kraken, and CoinGecko.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Crypto asset or pair (e.g. "Bitcoin", "BTCUSDT", "ETH", "Solana").',
        },
        timeoutMs: { type: 'number', description: 'Optional per-provider timeout in ms.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'vimi_fx',
    description:
      'Live fiat currency conversion and ECB-backed exchange rates (e.g. "USD to INR", "100 EUR to USD").',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Currency pair or conversion expression (e.g. "USD to INR", "250 EUR in GBP").',
        },
        timeoutMs: { type: 'number', description: 'Optional per-provider timeout in ms.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'vimi_weather',
    description:
      'Real-time temperature, feels-like, humidity, wind speed, US AQI, and 7-day forecast for any city via Open-Meteo.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'City name or weather query (e.g. "Mumbai", "weather in Tokyo", "London AQI").',
        },
        timeoutMs: { type: 'number', description: 'Optional timeout in ms.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'vimi_news',
    description:
      'Live breaking news, tech/AI announcements, and community discussions with exact UTC timestamps from Google News RSS, GDELT, Hacker News, and Reddit.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'News topic or event query (e.g. "OpenAI model release", "Indian stock market").',
        },
        maxChars: { type: 'number', description: 'Maximum summary characters (default 1800).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'vimi_tech_releases',
    description:
      'Exact latest versions and release dates of AI models (Hugging Face), GitHub repos, npm packages, and PyPI packages.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Repo, package, or model query (e.g. "vercel/next.js", "npm react", "pypi torch", "Hugging Face Qwen").',
        },
        maxChars: { type: 'number', description: 'Maximum summary characters (default 1800).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'vimi_academic',
    description:
      'Latest scientific research papers, preprints, authors, publication dates, and abstracts from arXiv and Semantic Scholar.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Research topic or paper query (e.g. "sparse attention transformers", "GRPO reinforcement learning").',
        },
        maxChars: { type: 'number', description: 'Maximum summary characters (default 1800).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'vimi_web',
    description:
      'General real-time web search and instant verified encyclopedia facts via DuckDuckGo Lite, rotating SearXNG pool, and Wikipedia.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Web search query.',
        },
        maxChars: { type: 'number', description: 'Maximum summary characters (default 1800).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'vimi_read',
    description:
      'Clean, query-filtered text distillation from a specific live HTTP/HTTPS URL using local Readability with Jina Reader SPA fallback and SSRF protection.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Public HTTP or HTTPS URL to read and distill.',
        },
        query: {
          type: 'string',
          description: 'Optional focus query for BM25 passage ranking.',
        },
        maxChars: { type: 'number', description: 'Maximum summary characters (default 2800).' },
      },
      required: ['url'],
    },
  },
  {
    name: 'vimi_auto',
    description:
      'Unified zero-LLM smart router for legacy or single-tool AI hosts. Automatically routes any natural-language query to the optimal specialized Vimi tool.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Any natural-language live information query or URL.',
        },
        maxChars: { type: 'number', description: 'Optional character budget.' },
      },
      required: ['query'],
    },
  },
];

export function getOpenAITools() {
  return VIMI_TOOL_DEFINITIONS.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
    },
  }));
}

export async function executeVimiTool(
  toolName: string,
  args: Record<string, unknown> = {}
): Promise<VimiResponse> {
  const start = performance.now();
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const url = typeof args.url === 'string' ? args.url.trim() : '';
  const config: ProviderConfig = {
    timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
    maxChars: typeof args.maxChars === 'number' ? args.maxChars : undefined,
    bypassCache: typeof args.bypassCache === 'boolean' ? args.bypassCache : undefined,
  };

  try {
    switch (toolName) {
      case 'vimi_stocks':
        if (!query) return formatErrorResponse(toolName, '', 'INVALID_ARGS', 'Missing "query"', 1);
        return await queryStocks(query, config);

      case 'vimi_crypto':
        if (!query) return formatErrorResponse(toolName, '', 'INVALID_ARGS', 'Missing "query"', 1);
        return await queryCrypto(query, config);

      case 'vimi_fx':
        if (!query) return formatErrorResponse(toolName, '', 'INVALID_ARGS', 'Missing "query"', 1);
        return await queryFx(query, config);

      case 'vimi_weather':
        if (!query) return formatErrorResponse(toolName, '', 'INVALID_ARGS', 'Missing "query"', 1);
        return await queryWeather(query, config);

      case 'vimi_news':
        if (!query) return formatErrorResponse(toolName, '', 'INVALID_ARGS', 'Missing "query"', 1);
        return await queryNews(query, config);

      case 'vimi_tech_releases':
        if (!query) return formatErrorResponse(toolName, '', 'INVALID_ARGS', 'Missing "query"', 1);
        return await queryTechReleases(query, config);

      case 'vimi_academic':
        if (!query) return formatErrorResponse(toolName, '', 'INVALID_ARGS', 'Missing "query"', 1);
        return await queryAcademic(query, config);

      case 'vimi_web':
        if (!query) return formatErrorResponse(toolName, '', 'INVALID_ARGS', 'Missing "query"', 1);
        return await queryWeb(query, config);

      case 'vimi_read': {
        const target = url || query;
        if (!target) {
          return formatErrorResponse(toolName, '', 'INVALID_ARGS', 'Missing "url"', 1);
        }
        return await readWebPage(target, url ? query : '', config);
      }

      case 'vimi_auto': {
        const input = query || url;
        if (!input) {
          return formatErrorResponse(toolName, '', 'INVALID_ARGS', 'Missing "query"', 1);
        }
        const decision = classifyIntent(input);
        if (decision.tool === 'vimi_read') {
          return await readWebPage(decision.normalizedParam, input, config);
        }
        return await executeVimiTool(decision.tool, {
          ...args,
          query: decision.normalizedParam,
        });
      }

      default:
        return formatErrorResponse(
          toolName,
          query || url,
          'UNKNOWN_TOOL',
          `Unknown tool "${toolName}"`,
          Math.max(1, Math.round(performance.now() - start))
        );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return formatErrorResponse(
      toolName,
      query || url,
      'INTERNAL_ERROR',
      msg,
      Math.max(1, Math.round(performance.now() - start))
    );
  }
}
