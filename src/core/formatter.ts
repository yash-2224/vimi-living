import type {
  AcademicPaperDto,
  CryptoQuoteDto,
  DataTier,
  FxRateDto,
  NewsItemDto,
  ProvenanceStamp,
  StockQuoteDto,
  TechReleaseDto,
  VimiResponse,
  WeatherDto,
  WebReadDto,
  WebSearchItemDto,
} from '../types.js';
import { clampSummaryText } from './distiller.js';

export function formatProvenanceLine(stamp: ProvenanceStamp): string {
  return `Provenance: [${stamp.sourceUrl} | ${stamp.timestampUtc} | ${stamp.provider} | Tier: ${stamp.tier}]`;
}

export function formatErrorResponse(
  tool: string,
  query: string,
  errorCode: string,
  message: string,
  latencyMs: number
): VimiResponse {
  const timestampUtc = new Date().toISOString();
  return {
    ok: false,
    tool,
    query,
    latencyMs,
    cached: false,
    errorCode,
    summaryMarkdown: [
      `### [VIMI LIVE · ERROR]`,
      `Query: ${query}`,
      `Error: ${errorCode} — ${message}`,
      `Timestamp: ${timestampUtc}`,
    ].join('\n'),
    provenance: [],
  };
}

export function formatStockEnvelope(
  query: string,
  dto: StockQuoteDto,
  stamp: ProvenanceStamp,
  latencyMs: number,
  cached: boolean
): VimiResponse<StockQuoteDto> {
  const sign = dto.change >= 0 ? '+' : '';
  const range =
    dto.dayHigh !== undefined && dto.dayLow !== undefined
      ? ` (High: ${dto.dayHigh.toFixed(2)} | Low: ${dto.dayLow.toFixed(2)})`
      : '';
  const vol = dto.volume !== undefined ? `\n- Volume: ${dto.volume.toLocaleString('en-US')}` : '';
  const state = dto.marketState ? ` [${dto.marketState}]` : '';

  const summaryMarkdown = [
    `### [VIMI LIVE · STRUCTURED_API]`,
    `Query: ${query}`,
    `Answer:`,
    `- Asset: ${dto.symbol} (${dto.name})${state}`,
    `- Price: ${dto.currency} ${dto.price.toFixed(2)}`,
    `- Change: ${sign}${dto.change.toFixed(2)} (${sign}${dto.changePercent.toFixed(2)}%)${range}${vol}`,
    formatProvenanceLine(stamp),
  ].join('\n');

  return {
    ok: true,
    tool: 'vimi_stocks',
    query,
    latencyMs,
    cached,
    summaryMarkdown,
    structuredData: dto,
    provenance: [stamp],
  };
}

export function formatCryptoEnvelope(
  query: string,
  dto: CryptoQuoteDto,
  stamp: ProvenanceStamp,
  latencyMs: number,
  cached: boolean
): VimiResponse<CryptoQuoteDto> {
  const chg =
    dto.change24hPercent !== undefined
      ? `${dto.change24hPercent >= 0 ? '+' : ''}${dto.change24hPercent.toFixed(2)}%`
      : 'N/A';
  const hiLo =
    dto.high24h !== undefined && dto.low24h !== undefined
      ? ` (High: $${dto.high24h.toLocaleString('en-US', { maximumFractionDigits: 4 })} | Low: $${dto.low24h.toLocaleString('en-US', { maximumFractionDigits: 4 })})`
      : '';
  const vol =
    dto.volume24h !== undefined
      ? `\n- 24h Volume: ${dto.volume24h.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
      : '';

  const summaryMarkdown = [
    `### [VIMI LIVE · STRUCTURED_API]`,
    `Query: ${query}`,
    `Answer:`,
    `- Asset: ${dto.pair}`,
    `- Price: $${dto.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`,
    `- 24h Change: ${chg}${hiLo}${vol}`,
    formatProvenanceLine(stamp),
  ].join('\n');

  return {
    ok: true,
    tool: 'vimi_crypto',
    query,
    latencyMs,
    cached,
    summaryMarkdown,
    structuredData: dto,
    provenance: [stamp],
  };
}

export function formatFxEnvelope(
  query: string,
  dto: FxRateDto,
  stamp: ProvenanceStamp,
  latencyMs: number,
  cached: boolean
): VimiResponse<FxRateDto> {
  const summaryMarkdown = [
    `### [VIMI LIVE · STRUCTURED_API]`,
    `Query: ${query}`,
    `Answer:`,
    `- Pair: ${dto.base}/${dto.target}`,
    `- Rate: 1 ${dto.base} = ${dto.rate.toFixed(6)} ${dto.target}`,
    `- Converted: ${dto.amount} ${dto.base} = ${dto.convertedAmount.toFixed(4)} ${dto.target} (Date: ${dto.date})`,
    formatProvenanceLine(stamp),
  ].join('\n');

  return {
    ok: true,
    tool: 'vimi_fx',
    query,
    latencyMs,
    cached,
    summaryMarkdown,
    structuredData: dto,
    provenance: [stamp],
  };
}

export function formatWeatherEnvelope(
  query: string,
  dto: WeatherDto,
  stamp: ProvenanceStamp,
  latencyMs: number,
  cached: boolean
): VimiResponse<WeatherDto> {
  const aqi = dto.aqiUs !== undefined ? ` | US AQI: ${dto.aqiUs}` : '';
  const forecastLines = dto.dailyForecast
    .slice(0, 7)
    .map((d) => `  - ${d.date}: ${d.tempMinC.toFixed(1)}°C–${d.tempMaxC.toFixed(1)}°C (${d.condition})`);

  const summaryMarkdown = [
    `### [VIMI LIVE · STRUCTURED_API]`,
    `Query: ${query}`,
    `Answer:`,
    `- Location: ${dto.location} (${dto.latitude.toFixed(2)}, ${dto.longitude.toFixed(2)})`,
    `- Current: ${dto.temperatureC.toFixed(1)}°C (Feels like ${dto.feelsLikeC.toFixed(1)}°C) · ${dto.condition}`,
    `- Details: Humidity ${dto.humidityPercent}% | Wind ${dto.windSpeedKmh.toFixed(1)} km/h${aqi}`,
    `- 7-Day Forecast:`,
    ...forecastLines,
    formatProvenanceLine(stamp),
  ].join('\n');

  return {
    ok: true,
    tool: 'vimi_weather',
    query,
    latencyMs,
    cached,
    summaryMarkdown,
    structuredData: dto,
    provenance: [stamp],
  };
}

export function formatNewsEnvelope(
  query: string,
  items: NewsItemDto[],
  provenance: ProvenanceStamp[],
  latencyMs: number,
  cached: boolean,
  maxChars = 1800
): VimiResponse<NewsItemDto[]> {
  const blocks: string[] = [];
  const keptItems: NewsItemDto[] = [];
  const keptProv: ProvenanceStamp[] = [];
  const prefixReserve = `### [VIMI LIVE · NEWS_STREAM]\nQuery: ${query}\nResults (Top ${items.length} · Sorted by Recency):\n`.length;
  let usedChars = prefixReserve;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const stamp: ProvenanceStamp = provenance[i] ?? {
      sourceUrl: item.url,
      timestampUtc: item.publishedUtc,
      provider: item.provider,
      tier: 'REALTIME_FEED',
    };
    const block = [
      `${blocks.length + 1}. ${item.title} (${item.publisher} · ${item.relativeTime}) — ${item.summary}`,
      `   ${formatProvenanceLine(stamp)}`,
    ].join('\n');

    if (usedChars + block.length + 1 > maxChars && blocks.length > 0) {
      break;
    }
    blocks.push(block);
    keptItems.push(item);
    keptProv.push(stamp);
    usedChars += block.length + 1;
  }

  const header = [
    `### [VIMI LIVE · NEWS_STREAM]`,
    `Query: ${query}`,
    `Results (Top ${blocks.length} · Sorted by Recency):`,
  ].join('\n');

  return {
    ok: true,
    tool: 'vimi_news',
    query,
    latencyMs,
    cached,
    summaryMarkdown: clampSummaryText([header, ...blocks].join('\n'), maxChars),
    structuredData: keptItems,
    provenance: keptProv,
  };
}

export function formatTechReleasesEnvelope(
  query: string,
  items: TechReleaseDto[],
  provenance: ProvenanceStamp[],
  latencyMs: number,
  cached: boolean,
  maxChars = 1800
): VimiResponse<TechReleaseDto[]> {
  const blocks: string[] = [];
  const keptItems: TechReleaseDto[] = [];
  const keptProv: ProvenanceStamp[] = [];
  const prefixReserve = `### [VIMI LIVE · STRUCTURED_API]\nQuery: ${query}\nReleases (${items.length}):\n`.length;
  let usedChars = prefixReserve;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const bullets =
      item.changelogBullets.length > 0
        ? item.changelogBullets.map((b) => `   * ${b}`).join('\n')
        : '';
    const stamp = provenance[i] ?? {
      sourceUrl: item.url,
      timestampUtc: item.publishedUtc,
      provider: item.registry,
      tier: 'LIVE_STRUCTURED' as DataTier,
    };
    const block = [
      `${blocks.length + 1}. ${item.name} [${item.registry}] — Latest: ${item.latestVersion} (Published: ${item.publishedUtc})`,
      bullets,
      `   ${formatProvenanceLine(stamp)}`,
    ]
      .filter(Boolean)
      .join('\n');

    if (usedChars + block.length + 1 > maxChars && blocks.length > 0) {
      break;
    }
    blocks.push(block);
    keptItems.push(item);
    keptProv.push(stamp);
    usedChars += block.length + 1;
  }

  const header = [
    `### [VIMI LIVE · STRUCTURED_API]`,
    `Query: ${query}`,
    `Releases (${blocks.length}):`,
  ].join('\n');

  return {
    ok: true,
    tool: 'vimi_tech_releases',
    query,
    latencyMs,
    cached,
    summaryMarkdown: clampSummaryText([header, ...blocks].join('\n'), maxChars),
    structuredData: keptItems,
    provenance: keptProv,
  };
}

export function formatAcademicEnvelope(
  query: string,
  items: AcademicPaperDto[],
  provenance: ProvenanceStamp[],
  latencyMs: number,
  cached: boolean,
  maxChars = 1800
): VimiResponse<AcademicPaperDto[]> {
  const blocks: string[] = [];
  const keptItems: AcademicPaperDto[] = [];
  const keptProv: ProvenanceStamp[] = [];
  const prefixReserve = `### [VIMI LIVE · ACADEMIC_PAPERS]\nQuery: ${query}\nPapers (${items.length}):\n`.length;
  let usedChars = prefixReserve;

  for (let i = 0; i < items.length; i++) {
    const p = items[i];
    const authors = p.authors.slice(0, 3).join(', ') + (p.authors.length > 3 ? ' et al.' : '');
    const stamp: ProvenanceStamp = provenance[i] ?? {
      sourceUrl: p.url,
      timestampUtc: p.publishedUtc,
      provider: p.source,
      tier: 'VERIFIED_ENCYCLOPEDIA',
    };
    const block = [
      `${blocks.length + 1}. ${p.title} (${authors} · ${p.publishedUtc.slice(0, 10)}) — ${p.abstract}`,
      `   ${formatProvenanceLine(stamp)}`,
    ].join('\n');

    if (usedChars + block.length + 1 > maxChars && blocks.length > 0) {
      break;
    }
    blocks.push(block);
    keptItems.push(p);
    keptProv.push(stamp);
    usedChars += block.length + 1;
  }

  const header = [
    `### [VIMI LIVE · ACADEMIC_PAPERS]`,
    `Query: ${query}`,
    `Papers (${blocks.length}):`,
  ].join('\n');

  return {
    ok: true,
    tool: 'vimi_academic',
    query,
    latencyMs,
    cached,
    summaryMarkdown: clampSummaryText([header, ...blocks].join('\n'), maxChars),
    structuredData: keptItems,
    provenance: keptProv,
  };
}

export function formatWebEnvelope(
  query: string,
  items: WebSearchItemDto[],
  provenance: ProvenanceStamp[],
  latencyMs: number,
  cached: boolean,
  maxChars = 1800
): VimiResponse<WebSearchItemDto[]> {
  const blocks: string[] = [];
  const keptItems: WebSearchItemDto[] = [];
  const keptProv: ProvenanceStamp[] = [];
  const prefixReserve = `### [VIMI LIVE · WEB_DISTILLED]\nQuery: ${query}\nResults (${items.length}):\n`.length;
  let usedChars = prefixReserve;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const stamp: ProvenanceStamp = provenance[i] ?? {
      sourceUrl: item.url,
      timestampUtc: item.timestampUtc,
      provider: item.provider,
      tier: item.tier,
    };
    const block = [
      `${blocks.length + 1}. ${item.title} — ${item.snippet}`,
      `   ${formatProvenanceLine(stamp)}`,
    ].join('\n');

    if (usedChars + block.length + 1 > maxChars && blocks.length > 0) {
      break;
    }
    blocks.push(block);
    keptItems.push(item);
    keptProv.push(stamp);
    usedChars += block.length + 1;
  }

  const header = [
    `### [VIMI LIVE · WEB_DISTILLED]`,
    `Query: ${query}`,
    `Results (${blocks.length}):`,
  ].join('\n');

  return {
    ok: true,
    tool: 'vimi_web',
    query,
    latencyMs,
    cached,
    summaryMarkdown: clampSummaryText([header, ...blocks].join('\n'), maxChars),
    structuredData: keptItems,
    provenance: keptProv,
  };
}

export function formatReadEnvelope(
  query: string,
  dto: WebReadDto,
  stamp: ProvenanceStamp,
  latencyMs: number,
  cached: boolean,
  maxChars = 2800
): VimiResponse<WebReadDto> {
  const header = [
    `### [VIMI LIVE · WEB_DISTILLED]`,
    `Title: ${dto.title}`,
    dto.byline ? `Author: ${dto.byline}` : '',
    dto.publishedTime ? `Published: ${dto.publishedTime}` : '',
    `Answer:`,
  ]
    .filter(Boolean)
    .join('\n');

  const footer = formatProvenanceLine(stamp);
  const availableForBody = Math.max(200, maxChars - header.length - footer.length - 4);
  const clampedBody = clampSummaryText(dto.distilledText, availableForBody);

  const summaryMarkdown = [header, clampedBody, footer].join('\n');

  return {
    ok: true,
    tool: 'vimi_read',
    query,
    latencyMs,
    cached,
    summaryMarkdown: clampSummaryText(summaryMarkdown, maxChars),
    structuredData: dto,
    provenance: [stamp],
  };
}
