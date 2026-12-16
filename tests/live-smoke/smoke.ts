import { vimi } from '../../src/index.js';
import type { VimiResponse } from '../../src/types.js';

interface CheckCase {
  name: string;
  run: () => Promise<VimiResponse>;
  maxAllowedChars?: number;
}

const CASES: CheckCase[] = [
  { name: 'vimi_crypto (Bitcoin)', run: () => vimi.crypto('Bitcoin') },
  { name: 'vimi_stocks (RELIANCE.NS)', run: () => vimi.stocks('RELIANCE.NS') },
  { name: 'vimi_stocks (AAPL)', run: () => vimi.stocks('AAPL') },
  { name: 'vimi_fx (USD to INR)', run: () => vimi.fx('USD to INR') },
  { name: 'vimi_weather (Mumbai)', run: () => vimi.weather('Mumbai') },
  { name: 'vimi_news (AI models)', run: () => vimi.news('AI model release'), maxAllowedChars: 1800 },
  {
    name: 'vimi_tech_releases (vercel/next.js)',
    run: () => vimi.techReleases('vercel/next.js'),
    maxAllowedChars: 1800,
  },
  {
    name: 'vimi_tech_releases (Hugging Face Qwen)',
    run: () => vimi.techReleases('Hugging Face Qwen'),
    maxAllowedChars: 1800,
  },
  {
    name: 'vimi_academic (transformer attention)',
    run: () => vimi.academic('transformer attention'),
    maxAllowedChars: 1800,
  },
  { name: 'vimi_web (TypeScript 5)', run: () => vimi.web('TypeScript programming language'), maxAllowedChars: 1800 },
  {
    name: 'vimi_read (example.com / nodejs.org)',
    run: () => vimi.read('https://en.wikipedia.org/wiki/TypeScript', 'TypeScript release type system'),
    maxAllowedChars: 2800,
  },
  { name: 'vimi_auto (USD to EUR)', run: () => vimi.auto('convert 50 USD to EUR') },
];

async function runSmoke() {
  let passed = 0;
  let failed = 0;

  for (const c of CASES) {
    const res = await c.run();
    const hasProvenance = res.provenance.length > 0;
    const hasRawHtml = /<(script|style|div|span|html|body)\b/i.test(res.summaryMarkdown);
    const withinBudget = c.maxAllowedChars ? res.summaryMarkdown.length <= c.maxAllowedChars : true;
    const ok = res.ok && hasProvenance && !hasRawHtml && withinBudget;

    if (ok) {
      passed += 1;
      console.log(
        `[PASS] ${c.name} | ${res.latencyMs}ms | chars=${res.summaryMarkdown.length} | provider=${res.provenance[0].provider}`
      );
    } else {
      failed += 1;
      console.error(
        `[FAIL] ${c.name} | ok=${res.ok} | prov=${hasProvenance} | html=${hasRawHtml} | budget=${withinBudget} | err=${res.errorCode ?? ''}`
      );
      console.error(res.summaryMarkdown);
    }
  }

  console.log(`\nSmoke summary: ${passed}/${CASES.length} passed, ${failed} failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

runSmoke().catch((err) => {
  console.error(err);
  process.exit(1);
});
