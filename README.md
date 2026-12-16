# Vimi - Living (`vimi-living`)

**Zero-LLM, Ultra-Lightweight Live Internet Intelligence Extension for Offline, Legacy & Modern AI Models**

- **100% Zero-LLM Core**: Pure deterministic TypeScript. Zero internal AI SDKs, zero API keys, zero billing.
- **₹0 / Month Free Public Providers**: Parallel `Promise.any()` races with `AbortController` timeouts and self-healing EWMA + circuit breaker health pools.
- **Zero-Noise Distillation**: Local `@mozilla/readability` + `linkedom` + Jina Reader SPA fallback, BM25 + fact-density passage ranking, Jaccard deduplication, and strict character budgets.
- **Strict Provenance Stamping**: Every item carries `[Source URL | Exact UTC Timestamp | Provider Name | Data Tier]`.
- **Headless Multi-Transport Runtime**: MCP (`stdio`), Local HTTP & OpenAI Tool Bridge (`/v1/tools`, `/v1/execute`, `/v1/health`), Embedded Node/Bun/Deno SDK, and Standalone CLI.

## CLI Usage

```bash
# 1. MCP Server (stdio) for Antigravity IDE, Claude Desktop, Cursor, Windsurf
npx vimi-living mcp

# 2. Local HTTP & OpenAI Tool Bridge (Ollama, LM Studio, llama.cpp, Python bots)
npx vimi-living serve --port 4120

# 3. One-shot CLI / Auto-routed Query
npx vimi-living query "current Nifty 50 price"
npx vimi-living "USD to INR" --json
npx vimi-living health --json
```

## Embedded SDK Usage

```ts
import { vimi } from 'vimi-living';

const btc = await vimi.crypto('Bitcoin');
const quote = await vimi.stocks('RELIANCE.NS');
const fx = await vimi.fx('100 USD to INR');
const weather = await vimi.weather('Mumbai');
const news = await vimi.news('OpenAI model release');
const tech = await vimi.techReleases('vercel/next.js');
const papers = await vimi.academic('sparse attention');
const web = await vimi.web('TypeScript 5.7');
const page = await vimi.read('https://en.wikipedia.org/wiki/TypeScript', 'type system');
const auto = await vimi.auto('latest price of Ethereum');
```

## 10 Tools

| Tool | Domain |
| :--- | :--- |
| `vimi_stocks` | Live NSE/BSE/NASDAQ/NYSE quotes & indices |
| `vimi_crypto` | Millisecond crypto tickers (Binance, Kraken, CoinGecko) |
| `vimi_fx` | Live ECB-backed fiat currency rates (Frankfurter, Open ER) |
| `vimi_weather` | Current weather, US AQI & 7-day forecast (Open-Meteo) |
| `vimi_news` | Real-time breaking news (Google News RSS, GDELT, HN, Reddit) |
| `vimi_tech_releases` | Releases & changelogs (GitHub w/ ETag+Atom, Hugging Face, npm, PyPI) |
| `vimi_academic` | Research papers & abstracts (arXiv, Semantic Scholar) |
| `vimi_web` | Parallel web search race (DDG Lite, rotating SearXNG pool, Wikipedia) |
| `vimi_read` | Clean SSRF-protected page extraction & BM25 distillation |
| `vimi_auto` | Deterministic intent router for single-tool AI hosts |
