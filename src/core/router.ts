import type { VimiToolName } from '../types.js';

export interface RouteDecision {
  tool: Exclude<VimiToolName, 'vimi_auto'>;
  normalizedParam: string;
  confidence: number;
  reason: string;
}

const URL_REGEX = /https?:\/\/[^\s"'<>]+/i;

const CRYPTO_PATTERN =
  /\b(btc|bitcoin|eth|ethereum|sol|solana|xrp|ripple|doge|dogecoin|ada|cardano|bnb|binance\s*coin|usdt|usdc|avax|dot|polkadot|matic|polygon|ltc|litecoin|shib|sui|ton|pepe|link|chainlink|crypto|cryptocurrency)\b/i;

const FX_PAIR_PATTERN =
  /\b([a-z]{3})\s*(?:to|in|->|\/|vs)\s*([a-z]{3})\b/i;
const FX_KEYWORDS =
  /\b(exchange\s*rate|forex|fx\s*rate|currency\s*convert|currency\s*rate|usd|eur|inr|gbp|jpy|aud|cad|chf|cny|sgd|aed)\b/i;
const CURRENCY_CODES = new Set([
  'USD', 'EUR', 'INR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'CNY', 'SGD',
  'AED', 'HKD', 'NZD', 'SEK', 'NOK', 'DKK', 'KRW', 'BRL', 'MXN', 'ZAR',
  'TRY', 'THB', 'MYR', 'IDR', 'PHP', 'PLN', 'CZK', 'HUF', 'ILS', 'SAR',
]);

const WEATHER_PATTERN =
  /\b(weather|temperature|forecast|aqi|air\s*quality|humidity|rain|wind\s*speed|climate|feels\s*like)\b/i;

const STOCK_PATTERN =
  /\b(stock|share\s*price|equity|nifty|sensex|nasdaq|nyse|dow\s*jones|s&p\s*500|sp500|bse|nse|ticker|market\s*cap|reliance|tcs|infy|infosys|hdfc|icici|aapl|msft|nvda|tsla|googl|amzn|meta)\b|\.[Nn][Ss]\b|\.[Bb][Oo]\b/i;

const TECH_RELEASE_PATTERN =
  /\b(release|latest\s*version|changelog|npm|pypi|github\s*repo|hugging\s*face|huggingface|model\s*weights|tag|v\d+\.\d+|next\.js|nextjs|react|typescript|python|pytorch|llama|qwen|mistral|deepseek|gemma)\b/i;

const ACADEMIC_PATTERN =
  /\b(arxiv|preprint|research\s*paper|academic\s*paper|scientific\s*paper|semantic\s*scholar|doi:|peer[- ]reviewed|abstract)\b/i;

const NEWS_PATTERN =
  /\b(breaking\s*news|news|latest\s*updates?|announced|outage|headlines?|hacker\s*news|reddit|today|this\s*week)\b/i;

export function classifyIntent(rawQuery: string): RouteDecision {
  const query = rawQuery.trim();

  // 1. Direct URL -> vimi_read
  const urlMatch = query.match(URL_REGEX);
  if (urlMatch) {
    return {
      tool: 'vimi_read',
      normalizedParam: urlMatch[0],
      confidence: 0.99,
      reason: 'Query contains an explicit HTTP/HTTPS URL',
    };
  }

  // 2. FX / Currency conversion -> vimi_fx
  const pairMatch = query.match(FX_PAIR_PATTERN);
  if (
    pairMatch &&
    CURRENCY_CODES.has(pairMatch[1].toUpperCase()) &&
    CURRENCY_CODES.has(pairMatch[2].toUpperCase())
  ) {
    return {
      tool: 'vimi_fx',
      normalizedParam: query,
      confidence: 0.97,
      reason: `Matched currency pair ${pairMatch[1].toUpperCase()}/${pairMatch[2].toUpperCase()}`,
    };
  }
  if (FX_KEYWORDS.test(query) && /\b(rate|convert|price|value|exchange)\b/i.test(query)) {
    return {
      tool: 'vimi_fx',
      normalizedParam: query,
      confidence: 0.9,
      reason: 'Matched FX / currency conversion keywords',
    };
  }

  // 3. Crypto -> vimi_crypto
  if (CRYPTO_PATTERN.test(query)) {
    return {
      tool: 'vimi_crypto',
      normalizedParam: query,
      confidence: 0.96,
      reason: 'Matched cryptocurrency asset or ticker',
    };
  }

  // 4. Weather / AQI -> vimi_weather
  if (WEATHER_PATTERN.test(query)) {
    return {
      tool: 'vimi_weather',
      normalizedParam: query,
      confidence: 0.95,
      reason: 'Matched weather or AQI keywords',
    };
  }

  // 5. Stocks & Indices -> vimi_stocks
  if (STOCK_PATTERN.test(query)) {
    return {
      tool: 'vimi_stocks',
      normalizedParam: query,
      confidence: 0.94,
      reason: 'Matched stock ticker, index, or equity keywords',
    };
  }

  // 6. Academic Papers -> vimi_academic
  if (ACADEMIC_PATTERN.test(query)) {
    return {
      tool: 'vimi_academic',
      normalizedParam: query,
      confidence: 0.92,
      reason: 'Matched academic / arXiv / research paper keywords',
    };
  }

  // 7. Tech Releases -> vimi_tech_releases
  if (TECH_RELEASE_PATTERN.test(query)) {
    return {
      tool: 'vimi_tech_releases',
      normalizedParam: query,
      confidence: 0.91,
      reason: 'Matched software/AI model release or package registry keywords',
    };
  }

  // 8. Breaking News -> vimi_news
  if (NEWS_PATTERN.test(query)) {
    return {
      tool: 'vimi_news',
      normalizedParam: query,
      confidence: 0.88,
      reason: 'Matched breaking news or live community discussion keywords',
    };
  }

  // 9. General Web Fallback -> vimi_web
  return {
    tool: 'vimi_web',
    normalizedParam: query,
    confidence: 0.75,
    reason: 'General informational query routed to web search race',
  };
}
