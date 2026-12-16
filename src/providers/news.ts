import { CACHE_TTLS, sharedCache } from '../core/cache.js';
import { canonicalizeUrl, deduplicateItems } from '../core/dedupe.js';
import { cleanAndNormalizeText } from '../core/distiller.js';
import { formatErrorResponse, formatNewsEnvelope } from '../core/formatter.js';
import { fetchWithGuard } from '../core/http.js';
import { sharedHealthPool } from '../core/health-pool.js';
import type { NewsItemDto, ProvenanceStamp, ProviderConfig, VimiResponse } from '../types.js';
import { fetchAndExtractPage } from './reader.js';

function formatRelativeTime(isoDate: string): string {
  const diffMs = Math.max(0, Date.now() - Date.parse(isoDate));
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function firstSentence(text: string, fallback: string): string {
  const cleaned = cleanAndNormalizeText(text);
  if (!cleaned) return fallback;
  const match = cleaned.match(/^(.{20,220}?[.!?])(?:\s|$)/);
  return match ? match[1] : cleaned.slice(0, 200);
}

async function fetchGoogleNewsRss(query: string, signal: AbortSignal): Promise<NewsItemDto[]> {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(
    query
  )}&hl=en-US&gl=US&ceid=US:en`;
  const start = performance.now();
  const res = await fetchWithGuard(url, { signal, mode: 'api' });
  const items: NewsItemDto[] = [];
  const itemMatches = res.text.matchAll(/<item>([\s\S]*?)<\/item>/gi);

  for (const match of itemMatches) {
    if (items.length >= 8) break;
    const block = match[1];
    const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? '';
    const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? '';
    const pubDateRaw = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] ?? '';
    const sourceRaw = block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] ?? 'Google News';
    const descRaw = block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ?? '';

    const fullTitle = decodeXmlEntities(titleRaw).trim();
    const publisher = decodeXmlEntities(sourceRaw).trim() || 'News';
    const title = fullTitle.replace(new RegExp(`\\s*-\\s*${publisher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '').trim();
    const publishedMs = Date.parse(pubDateRaw);
    const publishedUtc = Number.isFinite(publishedMs)
      ? new Date(publishedMs).toISOString()
      : new Date().toISOString();
    const link = canonicalizeUrl(decodeXmlEntities(linkRaw).trim());

    if (title && link) {
      items.push({
        title,
        publisher,
        publishedUtc,
        relativeTime: formatRelativeTime(publishedUtc),
        summary: firstSentence(decodeXmlEntities(descRaw), title),
        url: link,
        provider: 'Google News RSS',
      });
    }
  }

  sharedHealthPool.recordSuccess('google-news-rss', Math.round(performance.now() - start));
  return items;
}

async function fetchHackerNews(query: string, signal: AbortSignal): Promise<NewsItemDto[]> {
  const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(
    query
  )}&tags=story&hitsPerPage=6`;
  const start = performance.now();
  const res = await fetchWithGuard(url, { signal, mode: 'api' });
  const json = JSON.parse(res.text) as {
    hits?: Array<{
      title?: string;
      url?: string;
      objectID?: string;
      created_at?: string;
      author?: string;
      points?: number;
      num_comments?: number;
    }>;
  };
  const items: NewsItemDto[] = [];
  for (const hit of json.hits ?? []) {
    if (!hit.title) continue;
    const itemUrl = canonicalizeUrl(
      hit.url || `https://news.ycombinator.com/item?id=${hit.objectID ?? ''}`
    );
    const publishedUtc = hit.created_at ? new Date(hit.created_at).toISOString() : new Date().toISOString();
    items.push({
      title: hit.title,
      publisher: 'Hacker News',
      publishedUtc,
      relativeTime: formatRelativeTime(publishedUtc),
      summary: `HN discussion (${hit.points ?? 0} pts, ${hit.num_comments ?? 0} comments) by ${hit.author ?? 'user'}.`,
      url: itemUrl,
      provider: 'Hacker News Algolia API',
    });
  }
  sharedHealthPool.recordSuccess('hn-algolia', Math.round(performance.now() - start));
  return items;
}

async function fetchGdelt(query: string, signal: AbortSignal): Promise<NewsItemDto[]> {
  const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(
    query
  )}&mode=artlist&format=json&maxrecords=6`;
  const start = performance.now();
  const res = await fetchWithGuard(url, { signal, mode: 'api' });
  const json = JSON.parse(res.text) as {
    articles?: Array<{
      title?: string;
      url?: string;
      seendate?: string;
      domain?: string;
    }>;
  };
  const items: NewsItemDto[] = [];
  for (const art of json.articles ?? []) {
    if (!art.title || !art.url) continue;
    // GDELT seendate format: 20261215T141000Z
    let publishedUtc = new Date().toISOString();
    if (art.seendate && /^\d{8}T\d{6}Z$/.test(art.seendate)) {
      const s = art.seendate;
      publishedUtc = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`;
    }
    items.push({
      title: art.title.trim(),
      publisher: art.domain ?? 'GDELT',
      publishedUtc,
      relativeTime: formatRelativeTime(publishedUtc),
      summary: art.title.trim(),
      url: canonicalizeUrl(art.url),
      provider: 'GDELT 2.0 Doc API',
    });
  }
  sharedHealthPool.recordSuccess('gdelt-doc', Math.round(performance.now() - start));
  return items;
}

async function fetchRedditJson(query: string, signal: AbortSignal): Promise<NewsItemDto[]> {
  const subMatch = query.match(/\br\/([a-zA-Z0-9_]+)/i);
  const url = subMatch
    ? `https://www.reddit.com/r/${encodeURIComponent(subMatch[1])}/new.json?limit=6`
    : `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&sort=new&limit=6`;

  const start = performance.now();
  const res = await fetchWithGuard(url, { signal, mode: 'api' });
  const json = JSON.parse(res.text) as {
    data?: {
      children?: Array<{
        data?: {
          title?: string;
          permalink?: string;
          url?: string;
          subreddit_name_prefixed?: string;
          created_utc?: number;
          selftext?: string;
        };
      }>;
    };
  };

  const items: NewsItemDto[] = [];
  for (const child of json.data?.children ?? []) {
    const p = child.data;
    if (!p?.title) continue;
    const publishedUtc = p.created_utc
      ? new Date(p.created_utc * 1000).toISOString()
      : new Date().toISOString();
    const itemUrl = canonicalizeUrl(
      p.permalink ? `https://www.reddit.com${p.permalink}` : p.url || 'https://www.reddit.com'
    );
    items.push({
      title: p.title,
      publisher: p.subreddit_name_prefixed ?? 'Reddit',
      publishedUtc,
      relativeTime: formatRelativeTime(publishedUtc),
      summary: firstSentence(p.selftext ?? '', p.title),
      url: itemUrl,
      provider: 'Reddit Live JSON',
    });
  }
  sharedHealthPool.recordSuccess('reddit-json', Math.round(performance.now() - start));
  return items;
}

export async function queryNews(
  rawQuery: string,
  config: ProviderConfig = {}
): Promise<VimiResponse<NewsItemDto[]>> {
  const start = performance.now();
  const timeoutMs = config.timeoutMs ?? 2500;
  const maxChars = config.maxChars ?? 1800;
  const cacheKey = `news:${rawQuery.trim().toLowerCase()}:${maxChars}`;

  if (!config.bypassCache) {
    const hit = sharedCache.get(cacheKey) as VimiResponse<NewsItemDto[]> | undefined;
    if (hit) {
      return {
        ...hit,
        cached: true,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
      };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('TIMEOUT')), timeoutMs);

  try {
    const results = await Promise.allSettled([
      sharedHealthPool.isAvailable('google-news-rss')
        ? fetchGoogleNewsRss(rawQuery, controller.signal)
        : Promise.reject(new Error('COOLDOWN')),
      sharedHealthPool.isAvailable('hn-algolia')
        ? fetchHackerNews(rawQuery, controller.signal)
        : Promise.reject(new Error('COOLDOWN')),
      sharedHealthPool.isAvailable('gdelt-doc')
        ? fetchGdelt(rawQuery, controller.signal)
        : Promise.reject(new Error('COOLDOWN')),
      sharedHealthPool.isAvailable('reddit-json')
        ? fetchRedditJson(rawQuery, controller.signal)
        : Promise.reject(new Error('COOLDOWN')),
    ]);

    const combined: NewsItemDto[] = [];
    for (const r of results) {
      if (r.status === 'fulfilled') {
        combined.push(...r.value);
      }
    }

    if (combined.length === 0) {
      throw new Error('NETWORK_UNAVAILABLE: All news streams failed or returned empty');
    }

    // Deduplicate and sort by recency descending
    const deduped = deduplicateItems(
      combined.map((item) => ({
        ...item,
        snippet: item.summary,
        authorityScore: item.provider === 'Google News RSS' ? 2 : 1,
      })),
      0.75
    );

    deduped.sort((a, b) => Date.parse(b.publishedUtc) - Date.parse(a.publishedUtc));
    const candidates: NewsItemDto[] = deduped.slice(0, 6).map((d) => ({
      title: d.title,
      publisher: d.publisher,
      publishedUtc: d.publishedUtc,
      relativeTime: d.relativeTime,
      summary: d.summary,
      url: d.url,
      provider: d.provider,
    }));

    // Deep-fetch top 3 direct publisher articles in parallel so we return full facts, not just headlines
    const enrichIndices: number[] = [];
    for (let i = 0; i < candidates.length && enrichIndices.length < 3; i++) {
      const u = candidates[i].url;
      if (!u.includes('news.google.com') && !u.includes('news.ycombinator.com')) {
        enrichIndices.push(i);
      }
    }

    if (enrichIndices.length > 0) {
      const perArticleChars = Math.max(280, Math.floor(maxChars * 0.25));
      const settled = await Promise.allSettled(
        enrichIndices.map((idx) =>
          fetchAndExtractPage(candidates[idx].url, rawQuery, {
            timeoutMs: Math.min(timeoutMs, 2000),
            maxChars: perArticleChars,
            allowJinaFallback: false,
          })
        )
      );

      for (let j = 0; j < enrichIndices.length; j++) {
        const outcome = settled[j];
        if (outcome.status === 'fulfilled' && outcome.value.distilledText.length >= 60) {
          const idx = enrichIndices[j];
          candidates[idx] = {
            ...candidates[idx],
            summary: outcome.value.distilledText,
            provider: `${candidates[idx].provider} + ${outcome.value.extractor}`,
          };
        }
      }
    }

    const topItems = candidates;

    const provenance: ProvenanceStamp[] = topItems.map((item) => ({
      sourceUrl: item.url,
      timestampUtc: item.publishedUtc,
      provider: item.provider,
      tier: 'REALTIME_FEED',
    }));

    const response = formatNewsEnvelope(
      rawQuery,
      topItems,
      provenance,
      Math.max(1, Math.round(performance.now() - start)),
      false,
      maxChars
    );
    sharedCache.set(cacheKey, response, CACHE_TTLS.NEWS);
    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return formatErrorResponse(
      'vimi_news',
      rawQuery,
      'NETWORK_UNAVAILABLE',
      msg,
      Math.max(1, Math.round(performance.now() - start))
    ) as VimiResponse<NewsItemDto[]>;
  } finally {
    clearTimeout(timer);
  }
}
