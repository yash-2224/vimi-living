import { CACHE_TTLS, githubETagCache, sharedCache } from '../core/cache.js';
import { cleanAndNormalizeText } from '../core/distiller.js';
import { formatErrorResponse, formatTechReleasesEnvelope } from '../core/formatter.js';
import { fetchWithGuard, USER_AGENT_API } from '../core/http.js';
import { ProviderHttpError } from '../core/race.js';
import type { ProvenanceStamp, ProviderConfig, TechReleaseDto, VimiResponse } from '../types.js';

const REPO_ALIASES: Record<string, { github?: string; npm?: string; pypi?: string; hf?: string }> = {
  'next.js': { github: 'vercel/next.js', npm: 'next' },
  nextjs: { github: 'vercel/next.js', npm: 'next' },
  react: { github: 'facebook/react', npm: 'react' },
  typescript: { github: 'microsoft/TypeScript', npm: 'typescript' },
  node: { github: 'nodejs/node' },
  nodejs: { github: 'nodejs/node' },
  vite: { github: 'vitejs/vite', npm: 'vite' },
  bun: { github: 'oven-sh/bun' },
  python: { github: 'python/cpython' },
  pytorch: { github: 'pytorch/pytorch', pypi: 'torch' },
  transformers: { github: 'huggingface/transformers', pypi: 'transformers' },
  langchain: { github: 'langchain-ai/langchain', pypi: 'langchain' },
  ollama: { github: 'ollama/ollama' },
  vllm: { github: 'vllm-project/vllm', pypi: 'vllm' },
  llama: { hf: 'meta-llama' },
  qwen: { hf: 'Qwen' },
  gemma: { hf: 'google/gemma' },
  mistral: { hf: 'mistralai' },
  deepseek: { hf: 'deepseek-ai' },
};

function stripBadgesAndHtmlToBullets(body: string): string[] {
  const cleaned = body
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
    .replace(/<[^>]+>/g, ' ');
  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^[-*•]\s*/, '').trim())
    .filter((l) => l.length > 8 && !/^#+\s*$/.test(l) && !l.startsWith('http'));

  return lines.slice(0, 3).map((l) => cleanAndNormalizeText(l).slice(0, 180));
}

function cleanTechQuery(raw: string): string {
  return raw
    .replace(/\b(latest|release|releases|version|versions|changelog|model|weights|of|for|on|github|npm|pypi|hugging\s*face|huggingface|what|is|the)\b/gi, ' ')
    .replace(/[?!,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchGitHubRelease(
  ownerRepo: string,
  signal: AbortSignal
): Promise<{ dto: TechReleaseDto; stamp: ProvenanceStamp }> {
  const apiUrl = `https://api.github.com/repos/${ownerRepo}/releases/latest`;
  const etagKey = `gh-etag:${ownerRepo}`;
  const cachedEtag = githubETagCache.get(etagKey);

  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
    };
    if (cachedEtag?.etag) {
      headers['If-None-Match'] = cachedEtag.etag;
    }

    const res = await fetch(apiUrl, {
      signal,
      headers: {
        'User-Agent': USER_AGENT_API,
        ...headers,
      },
    });

    if (res.status === 304 && cachedEtag) {
      await res.body?.cancel();
      const dto = cachedEtag.data as TechReleaseDto;
      return {
        dto,
        stamp: {
          sourceUrl: apiUrl,
          timestampUtc: cachedEtag.timestampUtc,
          provider: 'GitHub REST API (304 ETag)',
          tier: 'LIVE_STRUCTURED',
        },
      };
    }

    if (res.status === 403 || res.status === 429) {
      await res.body?.cancel();
      throw new ProviderHttpError(`GitHub rate limit ${res.status}`, res.status);
    }

    if (!res.ok) {
      await res.body?.cancel();
      throw new ProviderHttpError(`GitHub HTTP ${res.status}`, res.status);
    }

    const json = (await res.json()) as {
      tag_name?: string;
      name?: string;
      published_at?: string;
      html_url?: string;
      body?: string;
    };

    const publishedUtc = json.published_at
      ? new Date(json.published_at).toISOString()
      : new Date().toISOString();
    const dto: TechReleaseDto = {
      name: ownerRepo,
      registry: 'github',
      latestVersion: json.tag_name ?? json.name ?? 'unknown',
      publishedUtc,
      changelogBullets: stripBadgesAndHtmlToBullets(json.body ?? ''),
      url: json.html_url ?? `https://github.com/${ownerRepo}/releases`,
    };

    const etag = res.headers.get('etag');
    if (etag) {
      githubETagCache.set(etagKey, { etag, data: dto, timestampUtc: publishedUtc }, 3_600_000);
    }

    return {
      dto,
      stamp: {
        sourceUrl: apiUrl,
        timestampUtc: publishedUtc,
        provider: 'GitHub REST API',
        tier: 'LIVE_STRUCTURED',
      },
    };
  } catch (err) {
    // Rate-limit or API fallback: GitHub Atom releases feed (zero REST API rate limit)
    if (cachedEtag) {
      const dto = cachedEtag.data as TechReleaseDto;
      return {
        dto,
        stamp: {
          sourceUrl: apiUrl,
          timestampUtc: cachedEtag.timestampUtc,
          provider: 'GitHub ETag Cache',
          tier: 'LIVE_STRUCTURED',
        },
      };
    }

    const atomUrl = `https://github.com/${ownerRepo}/releases.atom`;
    const atomRes = await fetchWithGuard(atomUrl, { signal, mode: 'api' });
    const entryMatch = atomRes.text.match(/<entry>([\s\S]*?)<\/entry>/i);
    if (!entryMatch) {
      throw err;
    }
    const entry = entryMatch[1];
    const title = entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? 'latest';
    const updated = entry.match(/<updated>([\s\S]*?)<\/updated>/i)?.[1]?.trim();
    const link = entry.match(/<link[^>]*href="([^"]+)"/i)?.[1] ?? atomUrl;
    const content = entry.match(/<content[^>]*>([\s\S]*?)<\/content>/i)?.[1] ?? '';

    const publishedUtc = updated ? new Date(updated).toISOString() : new Date().toISOString();
    const dto: TechReleaseDto = {
      name: ownerRepo,
      registry: 'github',
      latestVersion: cleanAndNormalizeText(title),
      publishedUtc,
      changelogBullets: stripBadgesAndHtmlToBullets(content),
      url: link,
    };

    return {
      dto,
      stamp: {
        sourceUrl: atomUrl,
        timestampUtc: publishedUtc,
        provider: 'GitHub Releases Atom Feed',
        tier: 'LIVE_STRUCTURED',
      },
    };
  }
}

async function fetchNpmPackage(
  pkg: string,
  signal: AbortSignal
): Promise<{ dto: TechReleaseDto; stamp: ProvenanceStamp }> {
  const url = `https://registry.npmjs.org/${encodeURIComponent(pkg)}`;
  const res = await fetchWithGuard(url, { signal, mode: 'api' });
  const json = JSON.parse(res.text) as {
    name?: string;
    'dist-tags'?: Record<string, string>;
    time?: Record<string, string>;
    description?: string;
  };
  const latest = json['dist-tags']?.latest;
  if (!latest) {
    throw new Error(`No latest dist-tag for npm package ${pkg}`);
  }
  const publishedUtc = json.time?.[latest]
    ? new Date(json.time[latest]).toISOString()
    : new Date().toISOString();
  const pageUrl = `https://www.npmjs.com/package/${encodeURIComponent(pkg)}`;

  return {
    dto: {
      name: json.name ?? pkg,
      registry: 'npm',
      latestVersion: latest,
      publishedUtc,
      changelogBullets: json.description ? [cleanAndNormalizeText(json.description)] : [],
      url: pageUrl,
    },
    stamp: {
      sourceUrl: `${url}/latest`,
      timestampUtc: publishedUtc,
      provider: 'npm Registry API',
      tier: 'LIVE_STRUCTURED',
    },
  };
}

async function fetchPyPiPackage(
  pkg: string,
  signal: AbortSignal
): Promise<{ dto: TechReleaseDto; stamp: ProvenanceStamp }> {
  const url = `https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`;
  const res = await fetchWithGuard(url, { signal, mode: 'api' });
  const json = JSON.parse(res.text) as {
    info?: { name?: string; version?: string; summary?: string; home_page?: string };
    releases?: Record<string, Array<{ upload_time_iso_8601?: string }>>;
  };
  const version = json.info?.version;
  if (!version) {
    throw new Error(`No PyPI version for ${pkg}`);
  }
  const uploadTime = json.releases?.[version]?.[0]?.upload_time_iso_8601;
  const publishedUtc = uploadTime ? new Date(uploadTime).toISOString() : new Date().toISOString();
  const pageUrl = `https://pypi.org/project/${encodeURIComponent(pkg)}/`;

  return {
    dto: {
      name: json.info?.name ?? pkg,
      registry: 'pypi',
      latestVersion: version,
      publishedUtc,
      changelogBullets: json.info?.summary ? [cleanAndNormalizeText(json.info.summary)] : [],
      url: pageUrl,
    },
    stamp: {
      sourceUrl: url,
      timestampUtc: publishedUtc,
      provider: 'PyPI JSON API',
      tier: 'LIVE_STRUCTURED',
    },
  };
}

async function fetchHuggingFaceModels(
  searchTerm: string,
  signal: AbortSignal
): Promise<Array<{ dto: TechReleaseDto; stamp: ProvenanceStamp }>> {
  const url = searchTerm
    ? `https://huggingface.co/api/models?search=${encodeURIComponent(
        searchTerm
      )}&sort=lastModified&direction=-1&limit=3`
    : `https://huggingface.co/api/models?sort=lastModified&direction=-1&limit=3`;
  const res = await fetchWithGuard(url, { signal, mode: 'api' });
  const json = JSON.parse(res.text) as Array<{
    id?: string;
    modelId?: string;
    lastModified?: string;
    pipeline_tag?: string;
    downloads?: number;
    likes?: number;
  }>;

  if (!Array.isArray(json) || json.length === 0) {
    throw new Error(`No Hugging Face models found for "${searchTerm}"`);
  }

  return json.slice(0, 3).map((m) => {
    const id = m.id ?? m.modelId ?? 'unknown';
    const publishedUtc = m.lastModified
      ? new Date(m.lastModified).toISOString()
      : new Date().toISOString();
    const modelUrl = `https://huggingface.co/${id}`;
    const bullets: string[] = [];
    if (m.pipeline_tag) bullets.push(`Task: ${m.pipeline_tag}`);
    if (typeof m.downloads === 'number' || typeof m.likes === 'number') {
      bullets.push(`Downloads: ${m.downloads ?? 0} | Likes: ${m.likes ?? 0}`);
    }
    return {
      dto: {
        name: id,
        registry: 'huggingface',
        latestVersion: `updated ${publishedUtc.slice(0, 10)}`,
        publishedUtc,
        changelogBullets: bullets,
        url: modelUrl,
      },
      stamp: {
        sourceUrl: modelUrl,
        timestampUtc: publishedUtc,
        provider: 'Hugging Face Hub API',
        tier: 'LIVE_STRUCTURED',
      },
    };
  });
}

export async function queryTechReleases(
  rawQuery: string,
  config: ProviderConfig = {}
): Promise<VimiResponse<TechReleaseDto[]>> {
  const start = performance.now();
  const timeoutMs = config.timeoutMs ?? 4500;
  const maxChars = config.maxChars ?? 1800;
  const cacheKey = `tech:${rawQuery.trim().toLowerCase()}:${maxChars}`;

  if (!config.bypassCache) {
    const hit = sharedCache.get(cacheKey) as VimiResponse<TechReleaseDto[]> | undefined;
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
    const lower = rawQuery.toLowerCase();
    const cleaned = cleanTechQuery(rawQuery);
    const alias = REPO_ALIASES[cleaned.toLowerCase()];
    const ownerRepoMatch = rawQuery.match(/\b([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)\b/);

    const tasks: Array<Promise<Array<{ dto: TechReleaseDto; stamp: ProvenanceStamp }>>> = [];

    if (lower.includes('hugging') || lower.includes('hf') || lower.includes('model') || alias?.hf) {
      tasks.push(fetchHuggingFaceModels(alias?.hf ?? cleaned, controller.signal));
    }

    if (ownerRepoMatch && !lower.includes('hugging')) {
      tasks.push(fetchGitHubRelease(ownerRepoMatch[1], controller.signal).then((r) => [r]));
    } else if (alias?.github) {
      tasks.push(fetchGitHubRelease(alias.github, controller.signal).then((r) => [r]));
    }

    if (lower.includes('npm') || alias?.npm) {
      const pkg = alias?.npm ?? cleaned.split(/\s+/)[0];
      if (pkg) {
        tasks.push(fetchNpmPackage(pkg, controller.signal).then((r) => [r]));
      }
    }

    if (lower.includes('pypi') || lower.includes('pip') || alias?.pypi) {
      const pkg = alias?.pypi ?? cleaned.split(/\s+/)[0];
      if (pkg) {
        tasks.push(fetchPyPiPackage(pkg, controller.signal).then((r) => [r]));
      }
    }

    // Generic fallback: probe npm + pypi + huggingface in parallel if no specific registry matched
    if (tasks.length === 0) {
      const token = cleaned.split(/\s+/)[0] || rawQuery.trim();
      tasks.push(fetchNpmPackage(token, controller.signal).then((r) => [r]));
      tasks.push(fetchPyPiPackage(token, controller.signal).then((r) => [r]));
      tasks.push(fetchHuggingFaceModels(cleaned || token, controller.signal));
    }

    const settled = await Promise.allSettled(tasks);
    const results: Array<{ dto: TechReleaseDto; stamp: ProvenanceStamp }> = [];
    for (const s of settled) {
      if (s.status === 'fulfilled') {
        results.push(...s.value);
      }
    }

    if (results.length === 0) {
      throw new Error(`NETWORK_UNAVAILABLE: No tech release data found for "${rawQuery}"`);
    }

    const dtos = results.map((r) => r.dto);
    const stamps = results.map((r) => r.stamp);

    const response = formatTechReleasesEnvelope(
      rawQuery,
      dtos,
      stamps,
      Math.max(1, Math.round(performance.now() - start)),
      false,
      maxChars
    );
    sharedCache.set(cacheKey, response, CACHE_TTLS.TECH_RELEASES);
    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return formatErrorResponse(
      'vimi_tech_releases',
      rawQuery,
      'NETWORK_UNAVAILABLE',
      msg,
      Math.max(1, Math.round(performance.now() - start))
    ) as VimiResponse<TechReleaseDto[]>;
  } finally {
    clearTimeout(timer);
  }
}
