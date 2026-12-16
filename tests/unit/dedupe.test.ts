import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalizeUrl,
  deduplicateItems,
  isCaptchaOrBlockedHtml,
  jaccardSimilarity,
} from '../../src/core/dedupe.js';

test('canonicalizeUrl strips tracking parameters and trailing slashes', () => {
  const dirty = 'https://example.com/news/?utm_source=twitter&fbclid=123&id=42#top';
  assert.equal(canonicalizeUrl(dirty), 'https://example.com/news?id=42');
});

test('deduplicateItems merges near-duplicates preserving highest authority', () => {
  const items = [
    {
      title: 'Next.js 16 released with Turbopack improvements',
      snippet: 'Vercel released Next.js 16 today with faster builds.',
      url: 'https://blog.example.com/nextjs-16?utm_source=x',
      authorityScore: 1,
    },
    {
      title: 'Next.js 16 released with Turbopack improvements',
      snippet: 'Vercel released Next.js 16 today with faster builds and caching.',
      url: 'https://nextjs.org/blog/next-16',
      authorityScore: 5,
    },
  ];
  const deduped = deduplicateItems(items, 0.75);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].url, 'https://nextjs.org/blog/next-16');
  assert.ok(jaccardSimilarity(items[0].title, items[1].title) >= 0.75);
});

test('isCaptchaOrBlockedHtml detects anti-bot challenges', () => {
  assert.equal(isCaptchaOrBlockedHtml('<html><div class="cf-turnstile"></div></html>'), true);
  assert.equal(isCaptchaOrBlockedHtml('<html><body>Normal article</body></html>'), false);
});
