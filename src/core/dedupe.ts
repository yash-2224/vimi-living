const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  'source',
  'si',
  '_ga',
  '_gl',
  'yclid',
  'igshid',
]);

export function canonicalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key.toLowerCase()) || key.toLowerCase().startsWith('utm_')) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = '';
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    }
    return parsed.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function tokenizeForSimilarity(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1);
  return new Set(cleaned);
}

export function jaccardSimilarity(a: string, b: string): number {
  const setA = tokenizeForSimilarity(a);
  const setB = tokenizeForSimilarity(b);
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export interface DeduplicatableItem {
  title: string;
  snippet?: string;
  url: string;
  authorityScore?: number;
}

export function deduplicateItems<T extends DeduplicatableItem>(
  items: T[],
  similarityThreshold = 0.75
): T[] {
  const kept: T[] = [];
  const seenUrls = new Set<string>();

  for (const item of items) {
    const canonUrl = canonicalizeUrl(item.url);
    const normalizedItem = { ...item, url: canonUrl };

    if (seenUrls.has(canonUrl)) {
      continue;
    }

    const candidateText = `${item.title} ${item.snippet ?? ''}`.trim();
    let merged = false;

    for (let i = 0; i < kept.length; i++) {
      const existingText = `${kept[i].title} ${kept[i].snippet ?? ''}`.trim();
      const sim = jaccardSimilarity(candidateText, existingText);
      if (sim >= similarityThreshold) {
        const existingAuth = kept[i].authorityScore ?? 0;
        const newAuth = item.authorityScore ?? 0;
        if (newAuth > existingAuth) {
          seenUrls.delete(kept[i].url);
          seenUrls.add(canonUrl);
          kept[i] = normalizedItem;
        }
        merged = true;
        break;
      }
    }

    if (!merged) {
      seenUrls.add(canonUrl);
      kept.push(normalizedItem);
    }
  }

  return kept;
}

const CAPTCHA_MARKERS = [
  'cf-turnstile',
  'g-recaptcha',
  'h-captcha',
  'captcha-delivery',
  'verify you are human',
  'unusual traffic from your computer network',
  'please complete the security check',
  'enable javascript and cookies to continue',
  'attention required! | cloudflare',
  'sorry, you have been blocked',
];

export function isCaptchaOrBlockedHtml(html: string): boolean {
  const lower = html.slice(0, 12_000).toLowerCase();
  return CAPTCHA_MARKERS.some((marker) => lower.includes(marker));
}
