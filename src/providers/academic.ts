import { CACHE_TTLS, sharedCache } from '../core/cache.js';
import { canonicalizeUrl, deduplicateItems } from '../core/dedupe.js';
import { cleanAndNormalizeText } from '../core/distiller.js';
import { formatAcademicEnvelope, formatErrorResponse } from '../core/formatter.js';
import { fetchWithGuard } from '../core/http.js';
import { raceProviders } from '../core/race.js';
import type { AcademicPaperDto, ProvenanceStamp, ProviderConfig, RaceCandidate, VimiResponse } from '../types.js';

function cleanAcademicQuery(raw: string): string {
  return raw
    .replace(/\b(arxiv|semantic\s*scholar|latest|recent|research|academic|scientific|papers?|preprints?|on|about|for)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim() || raw.trim();
}

export async function queryAcademic(
  rawQuery: string,
  config: ProviderConfig = {}
): Promise<VimiResponse<AcademicPaperDto[]>> {
  const start = performance.now();
  const timeoutMs = config.timeoutMs ?? 3000;
  const maxChars = config.maxChars ?? 1800;
  const cleanedQuery = cleanAcademicQuery(rawQuery);
  const cacheKey = `academic:${cleanedQuery.toLowerCase()}:${maxChars}`;

  if (!config.bypassCache) {
    const hit = sharedCache.get(cacheKey) as VimiResponse<AcademicPaperDto[]> | undefined;
    if (hit) {
      return {
        ...hit,
        query: rawQuery,
        cached: true,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
      };
    }
  }

  const candidates: RaceCandidate<AcademicPaperDto[]>[] = [
    {
      id: 'arxiv-api',
      name: 'arXiv API',
      run: async (signal) => {
        const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(
          cleanedQuery
        )}&sortBy=submittedDate&sortOrder=descending&max_results=5`;
        const res = await fetchWithGuard(url, { signal, mode: 'api' });
        const papers: AcademicPaperDto[] = [];
        const entries = res.text.matchAll(/<entry>([\s\S]*?)<\/entry>/gi);

        for (const match of entries) {
          const block = match[1];
          const id = block.match(/<id>([\s\S]*?)<\/id>/i)?.[1]?.trim() ?? '';
          const title = cleanAndNormalizeText(
            block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? ''
          );
          const published = block.match(/<published>([\s\S]*?)<\/published>/i)?.[1]?.trim();
          const summary = cleanAndNormalizeText(
            block.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1] ?? ''
          );
          const authors: string[] = [];
          for (const authMatch of block.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/gi)) {
            authors.push(authMatch[1].trim());
          }
          if (title && id) {
            papers.push({
              id,
              title,
              authors,
              publishedUtc: published ? new Date(published).toISOString() : new Date().toISOString(),
              abstract: summary.slice(0, 260) + (summary.length > 260 ? '...' : ''),
              url: canonicalizeUrl(id),
              source: 'arXiv',
            });
          }
        }

        return {
          sourceUrl: url,
          timestampUtc: new Date().toISOString(),
          tier: 'VERIFIED_ENCYCLOPEDIA',
          data: papers,
        };
      },
    },
    {
      id: 'semantic-scholar',
      name: 'Semantic Scholar API',
      run: async (signal) => {
        const url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(
          cleanedQuery
        )}&limit=5&fields=title,authors,year,publicationDate,abstract,url`;
        const res = await fetchWithGuard(url, { signal, mode: 'api' });
        const json = JSON.parse(res.text) as {
          data?: Array<{
            paperId?: string;
            title?: string;
            abstract?: string;
            url?: string;
            publicationDate?: string;
            year?: number;
            authors?: Array<{ name?: string }>;
          }>;
        };

        const papers: AcademicPaperDto[] = (json.data ?? [])
          .filter((p) => p.title && (p.url || p.paperId))
          .map((p) => {
            const abs = cleanAndNormalizeText(p.abstract ?? 'No abstract available.');
            const pub = p.publicationDate
              ? new Date(p.publicationDate).toISOString()
              : p.year
              ? `${p.year}-01-01T00:00:00.000Z`
              : new Date().toISOString();
            return {
              id: p.paperId ?? p.title!,
              title: p.title!,
              authors: (p.authors ?? []).map((a) => a.name ?? '').filter(Boolean),
              publishedUtc: pub,
              abstract: abs.slice(0, 260) + (abs.length > 260 ? '...' : ''),
              url: canonicalizeUrl(
                p.url ?? `https://www.semanticscholar.org/paper/${p.paperId ?? ''}`
              ),
              source: 'Semantic Scholar',
            };
          });

        return {
          sourceUrl: url,
          timestampUtc: new Date().toISOString(),
          tier: 'VERIFIED_ENCYCLOPEDIA',
          data: papers,
        };
      },
    },
  ];

  try {
    const winner = await raceProviders(candidates, { timeoutMs });
    const deduped = deduplicateItems(
      winner.data.map((p) => ({ ...p, snippet: p.abstract })),
      0.75
    );
    const provenance: ProvenanceStamp[] = deduped.map((p) => ({
      sourceUrl: p.url,
      timestampUtc: p.publishedUtc,
      provider: p.source,
      tier: 'VERIFIED_ENCYCLOPEDIA',
    }));

    const response = formatAcademicEnvelope(
      rawQuery,
      deduped,
      provenance,
      Math.max(1, Math.round(performance.now() - start)),
      false,
      maxChars
    );
    sharedCache.set(cacheKey, response, CACHE_TTLS.ENCYCLOPEDIA_ACADEMIC);
    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return formatErrorResponse(
      'vimi_academic',
      rawQuery,
      'NETWORK_UNAVAILABLE',
      msg,
      Math.max(1, Math.round(performance.now() - start))
    ) as VimiResponse<AcademicPaperDto[]>;
  }
}
