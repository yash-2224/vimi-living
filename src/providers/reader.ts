import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { CACHE_TTLS, sharedCache } from '../core/cache.js';
import { canonicalizeUrl, isCaptchaOrBlockedHtml } from '../core/dedupe.js';
import {
  cleanAndNormalizeText,
  distillPassages,
  extractInfoboxFacts,
  sanitizeDomForPromptInjection,
} from '../core/distiller.js';
import { formatErrorResponse, formatReadEnvelope } from '../core/formatter.js';
import { assertSafePublicUrl, fetchWithGuard } from '../core/http.js';
import type { ProviderConfig, VimiResponse, WebReadDto } from '../types.js';

function extractWithDefuddleFallback(doc: Document): { title: string; text: string } {
  const title = cleanAndNormalizeText(doc.title ?? '');
  const selectors = ['article', 'main', '[role="main"]', '.post-content', '.article-body', 'body'];

  for (const noisy of doc.querySelectorAll('nav, header, footer, aside, form, .sidebar, .ads, .cookie-banner')) {
    noisy.remove();
  }

  for (const sel of selectors) {
    const el = doc.querySelector(sel);
    if (el && el.textContent && el.textContent.trim().length >= 200) {
      return {
        title,
        text: cleanAndNormalizeText(el.textContent),
      };
    }
  }

  return {
    title,
    text: cleanAndNormalizeText(doc.body?.textContent ?? ''),
  };
}

function selectFetchMode(urlStr: string): 'api' | 'browser' {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    if (
      host.endsWith('wikipedia.org') ||
      host.endsWith('wikimedia.org') ||
      host.endsWith('wikidata.org') ||
      host.endsWith('arxiv.org') ||
      host.endsWith('reddit.com')
    ) {
      return 'api';
    }
  } catch {
    // fallback
  }
  return 'browser';
}

export async function fetchAndExtractPage(
  targetUrl: string,
  focusQuery = '',
  options: { timeoutMs?: number; maxChars?: number; allowJinaFallback?: boolean } = {}
): Promise<WebReadDto> {
  const timeoutMs = options.timeoutMs ?? 4000;
  const maxChars = options.maxChars ?? 2800;
  const allowJinaFallback = options.allowJinaFallback ?? true;
  const cleanTarget = canonicalizeUrl(targetUrl.trim());

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('TIMEOUT')), timeoutMs);

  try {
    // Strict SSRF Protection (DNS + IP + scheme validation)
    await assertSafePublicUrl(cleanTarget);

    let extractedTitle = cleanTarget;
    let extractedBody = '';
    let infoboxFacts: string[] = [];
    let byline: string | undefined;
    let publishedTime: string | undefined;
    let extractorUsed = 'Local Readability (@mozilla/readability + linkedom)';

    try {
      const res = await fetchWithGuard(cleanTarget, {
        signal: controller.signal,
        mode: selectFetchMode(cleanTarget),
        ssrfCheck: true,
      });

      if (!isCaptchaOrBlockedHtml(res.text)) {
        const { document } = parseHTML(res.text);
        sanitizeDomForPromptInjection(document as unknown as Document);

        // Extract .infobox / .vcard structured facts BEFORE Readability strips sidebar tables
        infoboxFacts = extractInfoboxFacts(document as unknown as Document);

        const reader = new Readability(document as unknown as Document);
        const article = reader.parse();

        if (article && article.textContent && article.textContent.trim().length >= 200) {
          extractedTitle = cleanAndNormalizeText(article.title || document.title || cleanTarget);
          extractedBody = cleanAndNormalizeText(article.textContent);
          byline = article.byline ? cleanAndNormalizeText(article.byline) : undefined;
          publishedTime = article.publishedTime ?? undefined;
        } else {
          const defuddled = extractWithDefuddleFallback(document as unknown as Document);
          if (defuddled.text.length >= 200) {
            extractedTitle = defuddled.title || cleanTarget;
            extractedBody = defuddled.text;
            extractorUsed = 'Local Semantic Extractor (Defuddle Fallback)';
          }
        }
      }
    } catch (localErr) {
      const msg = localErr instanceof Error ? localErr.message : String(localErr);
      if (msg.startsWith('SSRF_BLOCKED') || msg.startsWith('RESPONSE_TOO_LARGE')) {
        throw localErr;
      }
    }

    if (extractedBody.length < 200 && allowJinaFallback) {
      const jinaUrl = `https://r.jina.ai/${cleanTarget}`;
      const jinaRes = await fetchWithGuard(jinaUrl, {
        signal: controller.signal,
        mode: 'api',
      });
      const jinaCleaned = cleanAndNormalizeText(jinaRes.text);
      if (jinaCleaned.length >= 50) {
        extractedBody = jinaCleaned;
        const titleLine = jinaRes.text.match(/^Title:\s*(.+)$/m);
        if (titleLine) extractedTitle = cleanAndNormalizeText(titleLine[1]);
        extractorUsed = 'Jina Reader (JS-SPA Fallback)';
      }
    }

    const combinedRaw = [
      infoboxFacts.length > 0 ? `Infobox Facts: ${infoboxFacts.join('. ')}.` : '',
      extractedBody,
    ]
      .filter(Boolean)
      .join('\n\n');

    if (!combinedRaw || combinedRaw.length < 30) {
      throw new Error(`EMPTY_EXTRACTION: Could not extract readable prose from ${cleanTarget}`);
    }

    if (infoboxFacts.length > 0 && !extractorUsed.includes('Infobox')) {
      extractorUsed = `${extractorUsed} + Infobox`;
    }

    const distilled = distillPassages(combinedRaw, focusQuery || extractedTitle, maxChars);

    return {
      title: extractedTitle,
      url: cleanTarget,
      byline,
      publishedTime,
      distilledText: distilled,
      charCount: distilled.length,
      extractor: extractorUsed,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function readWebPage(
  targetUrl: string,
  focusQuery = '',
  config: ProviderConfig = {}
): Promise<VimiResponse<WebReadDto>> {
  const start = performance.now();
  const timeoutMs = config.timeoutMs ?? 5000;
  const maxChars = config.maxChars ?? 2800;
  const cleanTarget = canonicalizeUrl(targetUrl.trim());
  const cacheKey = `read:${cleanTarget}:${focusQuery.toLowerCase()}:${maxChars}`;

  if (!config.bypassCache) {
    const hit = sharedCache.get(cacheKey) as VimiResponse<WebReadDto> | undefined;
    if (hit) {
      return {
        ...hit,
        cached: true,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
      };
    }
  }

  try {
    const dto = await fetchAndExtractPage(cleanTarget, focusQuery, {
      timeoutMs,
      maxChars,
      allowJinaFallback: true,
    });
    const nowUtc = new Date().toISOString();

    const response = formatReadEnvelope(
      focusQuery || cleanTarget,
      dto,
      {
        sourceUrl: dto.url,
        timestampUtc: dto.publishedTime ?? nowUtc,
        provider: dto.extractor,
        tier: 'WEB_DISTILLED',
      },
      Math.max(1, Math.round(performance.now() - start)),
      false,
      maxChars
    );

    sharedCache.set(cacheKey, response, CACHE_TTLS.WEB_READ);
    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = msg.startsWith('SSRF_BLOCKED')
      ? 'SSRF_BLOCKED'
      : msg.startsWith('RESPONSE_TOO_LARGE')
      ? 'RESPONSE_TOO_LARGE'
      : 'READ_FAILED';
    return formatErrorResponse(
      'vimi_read',
      cleanTarget,
      code,
      msg,
      Math.max(1, Math.round(performance.now() - start))
    ) as VimiResponse<WebReadDto>;
  }
}
