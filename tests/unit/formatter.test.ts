import assert from 'node:assert/strict';
import test from 'node:test';
import { formatWebEnvelope } from '../../src/core/formatter.js';
import type { ProvenanceStamp, WebSearchItemDto } from '../../src/types.js';

test('formatWebEnvelope header count always matches printed results under tight maxChars', () => {
  const items: WebSearchItemDto[] = Array.from({ length: 6 }, (_, i) => ({
    title: `Result Title Number ${i + 1}`,
    snippet: 'Detailed factual snippet with concrete numbers like 2026 and $100 million. '.repeat(3),
    url: `https://example.com/article-${i + 1}`,
    provider: 'DuckDuckGo Lite',
    tier: 'WEB_DISTILLED',
    timestampUtc: '2026-12-16T09:00:00.000Z',
  }));
  const prov: ProvenanceStamp[] = items.map((x) => ({
    sourceUrl: x.url,
    timestampUtc: x.timestampUtc,
    provider: x.provider,
    tier: x.tier,
  }));

  const env = formatWebEnvelope('test query', items, prov, 120, false, 950);
  const countMatch = env.summaryMarkdown.match(/^Results \((\d+)\):$/m);
  assert.ok(countMatch, 'Expected Results (N): header');
  const declaredCount = Number(countMatch[1]);
  const printedItems = env.summaryMarkdown.match(/^\d+\. /gm) ?? [];

  assert.equal(declaredCount, printedItems.length);
  assert.equal(env.structuredData?.length, declaredCount);
  assert.equal(env.provenance.length, declaredCount);
  assert.ok(env.summaryMarkdown.length <= 950);
});
