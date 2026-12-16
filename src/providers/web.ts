import { parseHTML } from 'linkedom';
import { CACHE_TTLS, sharedCache } from '../core/cache.js';
import { canonicalizeUrl, deduplicateItems, isCaptchaOrBlockedHtml } from '../core/dedupe.js';
import { cleanAndNormalizeText } from '../core/distiller.js';
import { formatErrorResponse, formatWebEnvelope } from '../core/formatter.js';
import { sharedHealthPool } from '../core/health-pool.js';
import { fetchWithGuard } from '../core/http.js';
import { ProviderHttpError, raceProviders } from '../core/race.js';
import type { ProvenanceStamp, ProviderConfig, RaceCandidate, VimiResponse, WebSearchItemDto } from '../types.js';
import { fetchAndExtractPage } from './reader.js';

// Curated rotating pool of 15+ public JSON-enabled SearXNG instances
export const SEARXNG_INSTANCES = [
  'https://searx.be',
  'https://search.sapti.me',
  'https://searx.tiekoetter.com',
  'https://priv.au',
  'https://paulgo.io',
  'https://search.ononoki.org',
  'https://searx.work',
  'https://opnxng.com',
  'https://search.mdosch.de',
  'https://etsi.me',
  'https://searx.fmac.xyz',
  'https://search.inetol.net',
  'https://searx.oakleycord.dev',
  'https://northboot.xyz',
  'https://baresearch.org',
  'https://searxng.site',
];

function extractRealDuckDuckGoUrl(rawHref: string): string {
  try {
    const resolved = rawHref.startsWith('//') ? `https:${rawHref}` : rawHref;
    const u = new URL(resolved, 'https://html.duckduckgo.com');
    const uddg = u.searchParams.get('uddg');
    if (uddg) return canonicalizeUrl(uddg);
    return canonicalizeUrl(u.toString());
  } catch {
    return canonicalizeUrl(rawHref);
  }
}

async function searchDuckDuckGoLite(query: string, signal: AbortSignal): Promise<WebSearchItemDto[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await fetchWithGuard(url, { signal, mode: 'browser' });
  if (isCaptchaOrBlockedHtml(res.text)) {
    throw new ProviderHttpError('DuckDuckGo returned bot/CAPTCHA challenge', 429);
  }

  const { document } = parseHTML(res.text);
  const results: WebSearchItemDto[] = [];
  const now = new Date().toISOString();
  const nodes = document.querySelectorAll('.result');

  for (const node of nodes) {
    if (results.length >= 8) break;
    const linkEl = node.querySelector('a.result__a');
    const snippetEl = node.querySelector('.result__snippet');
    const href = linkEl?.getAttribute('href') ?? '';
    const title = cleanAndNormalizeText(linkEl?.textContent ?? '');
    const snippet = cleanAndNormalizeText(snippetEl?.textContent ?? '');
    const cleanUrl = extractRealDuckDuckGoUrl(href);

    if (title && cleanUrl.startsWith('http')) {
      results.push({
        title,
        snippet: snippet || title,
        url: cleanUrl,
        provider: 'DuckDuckGo Lite',
        tier: 'WEB_DISTILLED',
        timestampUtc: now,
        authorityScore: 2,
      });
    }
  }

  return results;
}

function makeSearXngCandidate(instanceBase: string, query: string): RaceCandidate<WebSearchItemDto[]> {
  return {
    id: `searxng:${instanceBase}`,
    name: `SearXNG (${new URL(instanceBase).hostname})`,
    run: async (signal) => {
      const url = `${instanceBase}/search?q=${encodeURIComponent(query)}&format=json&language=en`;
      const res = await fetchWithGuard(url, { signal, mode: 'api' });
      if (isCaptchaOrBlockedHtml(res.text)) {
        throw new ProviderHttpError('SearXNG returned CAPTCHA', 429);
      }
      const json = JSON.parse(res.text) as {
        results?: Array<{ title?: string; url?: string; content?: string }>;
      };
      const now = new Date().toISOString();
      const items: WebSearchItemDto[] = (json.results ?? [])
        .filter((r) => r.title && r.url && r.url.startsWith('http'))
        .slice(0, 8)
        .map((r) => ({
          title: cleanAndNormalizeText(r.title!),
          snippet: cleanAndNormalizeText(r.content ?? r.title!),
          url: canonicalizeUrl(r.url!),
          provider: `SearXNG (${new URL(instanceBase).hostname})`,
          tier: 'WEB_DISTILLED',
          timestampUtc: now,
          authorityScore: 3,
        }));

      return {
        sourceUrl: url,
        timestampUtc: now,
        tier: 'WEB_DISTILLED',
        data: items,
      };
    },
  };
}

async function fetchWikipediaSummary(query: string, signal: AbortSignal): Promise<WebSearchItemDto | null> {
  const cleaned = query
    .replace(/^(who is|what is|where is|when was|define|explain|about|tell me about)\s+(the\s+)?(current\s+)?/i, '')
    .replace(/[?!.]+$/g, '')
    .trim();
  if (!cleaned) return null;

  try {
    // First try direct REST summary if short, else resolve exact page title via Wikipedia search API
    let pageTitle = cleaned;
    if (cleaned.split(/\s+/).length > 3) {
      const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        cleaned
      )}&srlimit=1&format=json`;
      const searchRes = await fetchWithGuard(searchUrl, { signal, mode: 'api' });
      const searchJson = JSON.parse(searchRes.text) as {
        query?: { search?: Array<{ title?: string }> };
      };
      if (searchJson.query?.search?.[0]?.title) {
        pageTitle = searchJson.query.search[0].title;
      }
    }

    const titleSlug = encodeURIComponent(pageTitle.replace(/\s+/g, '_'));
    const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${titleSlug}`;
    const res = await fetchWithGuard(url, { signal, mode: 'api' });
    const json = JSON.parse(res.text) as {
      title?: string;
      extract?: string;
      timestamp?: string;
      content_urls?: { desktop?: { page?: string } };
      type?: string;
    };
    if (!json.extract || json.type === 'disambiguation') return null;

    return {
      title: json.title ?? pageTitle,
      snippet: cleanAndNormalizeText(json.extract).slice(0, 420),
      url: canonicalizeUrl(
        json.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${titleSlug}`
      ),
      provider: 'Wikipedia REST API',
      tier: 'VERIFIED_ENCYCLOPEDIA',
      timestampUtc: json.timestamp ? new Date(json.timestamp).toISOString() : new Date().toISOString(),
      authorityScore: 5,
    };
  } catch {
    return null;
  }
}

async function searchMojeekHtml(query: string, signal: AbortSignal): Promise<WebSearchItemDto[]> {
  const url = `https://www.mojeek.com/search?q=${encodeURIComponent(query)}`;
  const res = await fetchWithGuard(url, { signal, mode: 'browser' });
  if (isCaptchaOrBlockedHtml(res.text)) {
    throw new ProviderHttpError('Mojeek returned CAPTCHA', 429);
  }
  const { document } = parseHTML(res.text);
  const items: WebSearchItemDto[] = [];
  const now = new Date().toISOString();

  for (const li of document.querySelectorAll('ul.results-standard > li')) {
    if (items.length >= 6) break;
    const link = li.querySelector('a.title');
    const desc = li.querySelector('p.s');
    const href = link?.getAttribute('href') ?? '';
    const title = cleanAndNormalizeText(link?.textContent ?? '');
    const snippet = cleanAndNormalizeText(desc?.textContent ?? '');
    if (title && href.startsWith('http')) {
      items.push({
        title,
        snippet: snippet || title,
        url: canonicalizeUrl(href),
        provider: 'Mojeek',
        tier: 'WEB_DISTILLED',
        timestampUtc: now,
        authorityScore: 1,
      });
    }
  }
  return items;
}

async function searchStartpageHtml(query: string, signal: AbortSignal): Promise<WebSearchItemDto[]> {
  const url = `https://www.startpage.com/sp/search?query=${encodeURIComponent(query)}`;
  const res = await fetchWithGuard(url, { signal, mode: 'browser' });
  if (isCaptchaOrBlockedHtml(res.text)) {
    throw new ProviderHttpError('Startpage returned CAPTCHA', 429);
  }
  const { document } = parseHTML(res.text);
  const items: WebSearchItemDto[] = [];
  const now = new Date().toISOString();

  for (const el of document.querySelectorAll('.w-gl__result')) {
    if (items.length >= 6) break;
    const link = el.querySelector('a.w-gl__result-title');
    const desc = el.querySelector('.w-gl__description');
    const href = link?.getAttribute('href') ?? '';
    const title = cleanAndNormalizeText(link?.textContent ?? '');
    const snippet = cleanAndNormalizeText(desc?.textContent ?? '');
    if (title && href.startsWith('http')) {
      items.push({
        title,
        snippet: snippet || title,
        url: canonicalizeUrl(href),
        provider: 'Startpage',
        tier: 'WEB_DISTILLED',
        timestampUtc: now,
        authorityScore: 2,
      });
    }
  }
  return items;
}

/**
 * Deep-fetches and query-distills the top 1-2 SERP URLs (including Wikipedia .infobox
 * tables and article prose) so answers aren't limited to truncated SERP meta snippets.
 */
async function enrichTopResults(
  items: WebSearchItemDto[],
  rawQuery: string,
  perPageMaxChars: number,
  timeoutMs: number
): Promise<WebSearchItemDto[]> {
  if (items.length === 0) return items;

  const targets = items.slice(0, 2);
  const settled = await Promise.allSettled(
    targets.map((item) =>
      fetchAndExtractPage(item.url, rawQuery, {
        timeoutMs,
        maxChars: perPageMaxChars,
        allowJinaFallback: false, // Keep web race fast; local Readability + Infobox only
      })
    )
  );

  return items.map((item, idx) => {
    if (idx >= targets.length) return item;
    const outcome = settled[idx];
    if (outcome.status !== 'fulfilled') return item;

    const extracted = outcome.value;
    if (!extracted.distilledText || extracted.distilledText.length < 40) {
      return item;
    }

    return {
      ...item,
      snippet: extracted.distilledText,
      provider: `${item.provider} + ${extracted.extractor}`,
      timestampUtc: extracted.publishedTime ?? item.timestampUtc,
    };
  });
}

export async function queryWeb(
  rawQuery: string,
  config: ProviderConfig = {}
): Promise<VimiResponse<WebSearchItemDto[]>> {
  const start = performance.now();
  const timeoutMs = config.timeoutMs ?? 3500;
  const maxChars = config.maxChars ?? 1800;
  const cacheKey = `web:${rawQuery.trim().toLowerCase()}:${maxChars}`;

  if (!config.bypassCache) {
    const hit = sharedCache.get(cacheKey) as VimiResponse<WebSearchItemDto[]> | undefined;
    if (hit) {
      return {
        ...hit,
        cached: true,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
      };
    }
  }

  const rankedSearxIds = sharedHealthPool
    .rankIds(SEARXNG_INSTANCES.map((u) => `searxng:${u}`))
    .slice(0, 3)
    .map((id) => id.replace(/^searxng:/, ''));

  const primaryCandidates: RaceCandidate<WebSearchItemDto[]>[] = [
    {
      id: 'duckduckgo-lite',
      name: 'DuckDuckGo Lite',
      run: async (signal) => ({
        sourceUrl: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(rawQuery)}`,
        timestampUtc: new Date().toISOString(),
        tier: 'WEB_DISTILLED',
        data: await searchDuckDuckGoLite(rawQuery, signal),
      }),
    },
    ...rankedSearxIds.map((base) => makeSearXngCandidate(base, rawQuery)),
  ];

  // Start optional Wikipedia entity lookup in parallel with the web race
  const wikiCtrl = new AbortController();
  const wikiTimer = setTimeout(() => wikiCtrl.abort(), Math.min(timeoutMs, 1800));
  const wikiPromise = fetchWikipediaSummary(rawQuery, wikiCtrl.signal).finally(() =>
    clearTimeout(wikiTimer)
  );

  try {
    let winnerData: WebSearchItemDto[] = [];
    try {
      const winner = await raceProviders(primaryCandidates, { timeoutMs });
      winnerData = winner.data;
    } catch {
      const fallbackCandidates: RaceCandidate<WebSearchItemDto[]>[] = [
        {
          id: 'startpage-html',
          name: 'Startpage',
          run: async (signal) => ({
            sourceUrl: `https://www.startpage.com/sp/search?query=${encodeURIComponent(rawQuery)}`,
            timestampUtc: new Date().toISOString(),
            tier: 'WEB_DISTILLED',
            data: await searchStartpageHtml(rawQuery, signal),
          }),
        },
        {
          id: 'mojeek-html',
          name: 'Mojeek',
          run: async (signal) => ({
            sourceUrl: `https://www.mojeek.com/search?q=${encodeURIComponent(rawQuery)}`,
            timestampUtc: new Date().toISOString(),
            tier: 'WEB_DISTILLED',
            data: await searchMojeekHtml(rawQuery, signal),
          }),
        },
      ];
      try {
        const fallbackWinner = await raceProviders(fallbackCandidates, { timeoutMs });
        winnerData = fallbackWinner.data;
      } catch (fallbackErr) {
        const wikiFallback = await wikiPromise;
        if (!wikiFallback) {
          throw fallbackErr;
        }
      }
    }

    const wikiItem = await wikiPromise;
    const merged = wikiItem ? [wikiItem, ...winnerData] : winnerData;
    const deduped = deduplicateItems(merged, 0.75).slice(0, 5);

    // Deep-fetch and distill the top 2 URLs (including .infobox tables) in parallel
    const perPageBudget = Math.max(380, Math.floor(maxChars * 0.34));
    const enriched = await enrichTopResults(
      deduped,
      rawQuery,
      perPageBudget,
      Math.min(timeoutMs, 1800)
    );

    const provenance: ProvenanceStamp[] = enriched.map((item) => ({
      sourceUrl: item.url,
      timestampUtc: item.timestampUtc,
      provider: item.provider,
      tier: item.tier,
    }));

    const response = formatWebEnvelope(
      rawQuery,
      enriched,
      provenance,
      Math.max(1, Math.round(performance.now() - start)),
      false,
      maxChars
    );
    sharedCache.set(cacheKey, response, CACHE_TTLS.WEB_SEARCH);
    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return formatErrorResponse(
      'vimi_web',
      rawQuery,
      'NETWORK_UNAVAILABLE',
      msg,
      Math.max(1, Math.round(performance.now() - start))
    ) as VimiResponse<WebSearchItemDto[]>;
  }
}
