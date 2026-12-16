const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'he',
  'in', 'is', 'it', 'its', 'of', 'on', 'that', 'the', 'to', 'was', 'were',
  'will', 'with', 'this', 'these', 'those', 'or', 'but', 'if', 'not', 'what',
  'when', 'where', 'who', 'why', 'how', 'can', 'could', 'should', 'would',
]);

export function stemToken(token: string): string {
  let t = token.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (t.length <= 3) return t;
  if (t.endsWith('ies') && t.length > 4) return t.slice(0, -3) + 'y';
  if (t.endsWith('ing') && t.length > 5) return t.slice(0, -3);
  if (t.endsWith('ed') && t.length > 4) return t.slice(0, -2);
  if (t.endsWith('es') && t.length > 4) return t.slice(0, -2);
  if (t.endsWith('s') && !t.endsWith('ss') && t.length > 3) return t.slice(0, -1);
  return t;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9.%$₹€£+-]+/)
    .map((t) => stemToken(t))
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

export function stripWikiCitations(text: string): string {
  return text
    .replace(/\[(?:\d+|citation needed|note \d+|[a-z]|edit)\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanAndNormalizeText(raw: string): string {
  return raw
    // Strip markdown image links
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    // Convert markdown links [label](url) to label
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Strip HTML tags
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    // Decode common HTML entities
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    // Strip wiki bracket citations
    .replace(/\[(?:\d+|citation needed|edit|note \d+)\]/gi, '')
    // Strip common nav boilerplate phrases
    .replace(
      /\b(Skip to (main )?content|Accept (all )?cookies|Cookie Policy|Privacy Policy|Terms of Service|Sign up for our newsletter|Subscribe now)\b/gi,
      ' '
    )
    // Normalize whitespace
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Strips hidden HTML elements (display:none, visibility:hidden, opacity:0,
 * font-size:0, HTML comments) to prevent hidden prompt injection attacks.
 */
export function sanitizeDomForPromptInjection(doc: Document): void {
  const dangerous = doc.querySelectorAll('script, style, noscript, iframe, template, svg');
  for (const el of dangerous) {
    el.remove();
  }

  const removeComments = (node: Node) => {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType === 8) {
        child.parentNode?.removeChild(child);
      } else {
        removeComments(child);
      }
    }
  };
  if (doc.documentElement) {
    removeComments(doc.documentElement);
  }

  const allElements = doc.querySelectorAll('*');
  for (const el of allElements) {
    const style = (el.getAttribute('style') ?? '').toLowerCase().replace(/\s+/g, '');
    const ariaHidden = el.getAttribute('aria-hidden');
    const hiddenAttr = el.hasAttribute('hidden');

    if (
      hiddenAttr ||
      ariaHidden === 'true' ||
      style.includes('display:none') ||
      style.includes('visibility:hidden') ||
      style.includes('opacity:0;') ||
      style === 'opacity:0' ||
      /font-size:0(px|em|rem|%)?(;|$)/.test(style)
    ) {
      el.remove();
    }
  }
}

/**
 * Extracts structured Key: Value facts from HTML infoboxes / summary tables
 * (e.g., Wikipedia .infobox, .vcard) BEFORE Readability strips table sidebars.
 */
export function extractInfoboxFacts(doc: Document, maxFacts = 16): string[] {
  const facts: string[] = [];
  const seen = new Set<string>();
  const tables = doc.querySelectorAll(
    'table.infobox, table.vcard, table[class*="infobox"], aside.infobox'
  );

  for (const table of tables) {
    const rows = table.querySelectorAll('tr');
    for (const row of rows) {
      if (facts.length >= maxFacts) break;
      const th = row.querySelector('th');
      const td = row.querySelector('td');
      if (!th || !td) continue;

      const key = stripWikiCitations(cleanAndNormalizeText(th.textContent ?? ''));
      const val = stripWikiCitations(cleanAndNormalizeText(td.textContent ?? ''));
      if (!key || !val || key.length > 60 || val.length > 220) continue;
      if (/^(v\s*t\s*e|coordinates|website|signature)$/i.test(key)) continue;

      const fact = `${key}: ${val}`;
      const norm = fact.toLowerCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        facts.push(fact);
      }
    }
    if (facts.length >= maxFacts) break;
  }

  return facts;
}

export function splitIntoPassages(text: string): string[] {
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 16);

  if (sentences.length === 0) {
    return text.trim() ? [text.trim()] : [];
  }
  if (sentences.length <= 3) {
    return [sentences.join(' ')];
  }

  // Overlapping 2-3 sentence passages, keeping structured Infobox lines intact
  const passages: string[] = [];
  for (let i = 0; i < sentences.length; i += 2) {
    const window = sentences.slice(i, i + 3).join(' ');
    if (window.length > 0) {
      passages.push(window);
    }
    if (i + 3 >= sentences.length) break;
  }
  return passages;
}

const ANSWER_CUE_REGEX =
  /\b(incumbent|sworn in|assumed office|took office|serving since|currently|present|appointed|elected|chief minister|prime minister|president|governor|ceo|founder|director|leader|head|winner|released|launched|version)\b/i;

function computeFactDensityBonus(passage: string): number {
  let signals = 0;
  // Numbers, percentages, currencies, version tags, dates
  const numbers = passage.match(/\b\d+(?:[.,]\d+)?%?\b/g);
  if (numbers) signals += Math.min(numbers.length, 3);
  if (/[$₹€£¥]\s?\d+/.test(passage)) signals += 2;
  if (/\bv?\d+\.\d+(?:\.\d+)?\b/i.test(passage)) signals += 2;
  if (
    /\b(202[4-9]|19\d\d|20[01]\d|Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b/i.test(
      passage
    )
  ) {
    signals += 2;
  }
  // Structured Infobox key-value or proper-noun entity names (e.g. "Mamata Banerjee", "Suvendu Adhikari")
  if (/\b[A-Z][a-z]{2,}\s+[A-Z][a-z]{2,}\b/.test(passage)) signals += 2;
  if (/(?:^|\s)(?:Incumbent|Assumed office|Officeholder|Capital|Founded|Born|CEO|Leader):/i.test(passage)) {
    signals += 3;
  }
  if (ANSWER_CUE_REGEX.test(passage)) signals += 2;

  return Math.min(1, signals / 7);
}

function computePositionRecencyBonus(passage: string, index: number, total: number): number {
  // Keep mild position bias so generic lead boilerplate doesn't crush deep factual answers
  const positionScore = total <= 1 ? 1 : 1 - index / total;
  const hasRecentMarker =
    /\b(2026|2025|2024|today|yesterday|latest|released|announced|updated|incumbent|currently|sworn in|assumed office)\b/i.test(
      passage
    )
      ? 0.65
      : 0;
  return Math.min(1, positionScore * 0.35 + hasRecentMarker);
}

export interface ScoredPassage {
  index: number;
  text: string;
  score: number;
}

export function distillPassages(
  rawText: string,
  query: string,
  maxChars = 2800
): string {
  const cleaned = cleanAndNormalizeText(rawText);
  if (!cleaned) return '';

  const passages = splitIntoPassages(cleaned);
  if (passages.length === 0) return '';

  const queryTokens = tokenize(query);
  const querySet = new Set(queryTokens);

  const k1 = 1.5;
  const b = 0.75;
  const tokenizedPassages = passages.map((p) => tokenize(p));
  const avgDl =
    tokenizedPassages.reduce((sum, toks) => sum + toks.length, 0) /
    Math.max(1, tokenizedPassages.length);

  const df = new Map<string, number>();
  for (const qt of querySet) {
    let count = 0;
    for (const pToks of tokenizedPassages) {
      if (pToks.includes(qt)) count += 1;
    }
    df.set(qt, count);
  }

  const N = passages.length;
  const rawBm25Scores = tokenizedPassages.map((pToks) => {
    if (querySet.size === 0 || pToks.length === 0) return 0;
    const tfMap = new Map<string, number>();
    for (const t of pToks) {
      tfMap.set(t, (tfMap.get(t) ?? 0) + 1);
    }

    let bm25 = 0;
    for (const qt of querySet) {
      const tf = tfMap.get(qt) ?? 0;
      if (tf === 0) continue;
      const docFreq = df.get(qt) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const denom = tf + k1 * (1 - b + b * (pToks.length / Math.max(1, avgDl)));
      bm25 += idf * ((tf * (k1 + 1)) / denom);
    }
    return bm25;
  });

  const maxBm25 = Math.max(0.0001, ...rawBm25Scores);

  const scored: ScoredPassage[] = passages.map((text, index) => {
    const bm25Norm = rawBm25Scores[index] / maxBm25;
    const factBonus = computeFactDensityBonus(text);
    const posRecencyBonus = computePositionRecencyBonus(text, index, N);
    // 50% BM25 + 30% Fact & Entity-Cue Density + 20% Recency/Position
    const totalScore = bm25Norm * 0.5 + factBonus * 0.3 + posRecencyBonus * 0.2;
    return { index, text, score: totalScore };
  });

  const byRank = [...scored].sort((a, b) => b.score - a.score);
  const selected: ScoredPassage[] = [];
  let charCount = 0;

  for (const item of byRank) {
    const addition = item.text.length + (selected.length > 0 ? 2 : 0);
    if (charCount + addition > maxChars) {
      if (selected.length === 0) {
        selected.push({
          ...item,
          text: item.text.slice(0, Math.max(0, maxChars - 3)) + '...',
        });
      }
      break;
    }
    selected.push(item);
    charCount += addition;
  }

  selected.sort((a, b) => a.index - b.index);
  return selected.map((s) => s.text).join('\n\n').slice(0, maxChars);
}

export function clampSummaryText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const truncated = text.slice(0, Math.max(0, maxChars - 3));
  const lastNewline = truncated.lastIndexOf('\n');
  if (lastNewline > maxChars * 0.6) {
    return truncated.slice(0, lastNewline).trimEnd();
  }
  return truncated.trimEnd() + '...';
}
