import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyIntent } from '../../src/core/router.js';

test('classifyIntent routes all 9 specialized domains accurately', () => {
  assert.equal(classifyIntent('https://nodejs.org/en/about').tool, 'vimi_read');
  assert.equal(classifyIntent('current Bitcoin price').tool, 'vimi_crypto');
  assert.equal(classifyIntent('USD to INR exchange rate').tool, 'vimi_fx');
  assert.equal(classifyIntent('weather in Mumbai').tool, 'vimi_weather');
  assert.equal(classifyIntent('current Nifty 50 price').tool, 'vimi_stocks');
  assert.equal(classifyIntent('RELIANCE.NS stock quote').tool, 'vimi_stocks');
  assert.equal(classifyIntent('latest release of vercel/next.js').tool, 'vimi_tech_releases');
  assert.equal(classifyIntent('arxiv papers on sparse attention').tool, 'vimi_academic');
  assert.equal(classifyIntent('breaking news OpenAI today').tool, 'vimi_news');
  assert.equal(classifyIntent('who invented the transistor').tool, 'vimi_web');
});
