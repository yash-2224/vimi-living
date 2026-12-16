export type DataTier =
  | 'LIVE_STRUCTURED'
  | 'REALTIME_FEED'
  | 'VERIFIED_ENCYCLOPEDIA'
  | 'WEB_DISTILLED';

export interface ProvenanceStamp {
  sourceUrl: string;
  timestampUtc: string; // ISO-8601 UTC
  provider: string;
  tier: DataTier;
}

export interface VimiResponse<T = unknown> {
  ok: boolean;
  tool: string;
  query: string;
  latencyMs: number;
  cached: boolean;
  summaryMarkdown: string; // Ready for direct injection into any LLM
  structuredData?: T; // Optional typed payload for SDK / JSON consumers
  provenance: ProvenanceStamp[];
  warnings?: string[];
  errorCode?: string;
}

export type VimiToolName =
  | 'vimi_stocks'
  | 'vimi_crypto'
  | 'vimi_fx'
  | 'vimi_weather'
  | 'vimi_news'
  | 'vimi_tech_releases'
  | 'vimi_academic'
  | 'vimi_web'
  | 'vimi_read'
  | 'vimi_auto';

export interface StockQuoteDto {
  symbol: string;
  name: string;
  price: number;
  currency: string;
  change: number;
  changePercent: number;
  dayHigh?: number;
  dayLow?: number;
  volume?: number;
  marketState?: string;
  exchangeTimestamp: string;
}

export interface CryptoQuoteDto {
  pair: string;
  baseAsset: string;
  quoteAsset: string;
  price: number;
  change24hPercent?: number;
  high24h?: number;
  low24h?: number;
  volume24h?: number;
  timestampUtc: string;
}

export interface FxRateDto {
  base: string;
  target: string;
  amount: number;
  rate: number;
  convertedAmount: number;
  date: string;
  timestampUtc: string;
}

export interface WeatherDto {
  location: string;
  latitude: number;
  longitude: number;
  temperatureC: number;
  feelsLikeC: number;
  humidityPercent: number;
  windSpeedKmh: number;
  condition: string;
  aqiUs?: number;
  dailyForecast: Array<{
    date: string;
    tempMaxC: number;
    tempMinC: number;
    condition: string;
  }>;
  timestampUtc: string;
}

export interface NewsItemDto {
  title: string;
  publisher: string;
  publishedUtc: string;
  relativeTime: string;
  summary: string;
  url: string;
  provider: string;
}

export interface TechReleaseDto {
  name: string;
  registry: 'github' | 'huggingface' | 'npm' | 'pypi';
  latestVersion: string;
  publishedUtc: string;
  changelogBullets: string[];
  url: string;
}

export interface AcademicPaperDto {
  id: string;
  title: string;
  authors: string[];
  publishedUtc: string;
  abstract: string;
  url: string;
  source: 'arXiv' | 'Semantic Scholar';
}

export interface WebSearchItemDto {
  title: string;
  snippet: string;
  url: string;
  provider: string;
  tier: DataTier;
  timestampUtc: string;
  authorityScore?: number;
}

export interface WebReadDto {
  title: string;
  url: string;
  byline?: string;
  publishedTime?: string;
  distilledText: string;
  charCount: number;
  extractor: string;
}

export interface ProviderConfig {
  timeoutMs?: number;
  maxChars?: number;
  bypassCache?: boolean;
}

export interface ProviderHealthTelemetry {
  id: string;
  ewmaLatencyMs: number;
  consecutiveFailures: number;
  cooldownUntil: number;
  geoBlocked: boolean;
  recentOutcomes: boolean[]; // Rolling 20-request success ratio
  successRate: number;
  lastError?: string;
}

export interface RaceResult<T> {
  providerId: string;
  providerName: string;
  data: T;
  latencyMs: number;
  sourceUrl: string;
  timestampUtc: string;
  tier: DataTier;
}

export interface RaceCandidate<T> {
  id: string;
  name: string;
  run: (signal: AbortSignal) => Promise<{
    data: T;
    sourceUrl: string;
    timestampUtc?: string;
    tier: DataTier;
  }>;
}
