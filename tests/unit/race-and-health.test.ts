import assert from 'node:assert/strict';
import test from 'node:test';
import { BoundedTTLCache } from '../../src/core/cache.js';
import { ProviderHealthPool } from '../../src/core/health-pool.js';
import { ProviderHttpError, raceProviders } from '../../src/core/race.js';

test('raceProviders resolves with fastest valid provider and aborts slower ones', async () => {
  const pool = new ProviderHealthPool();
  let slowAborted = false;

  const winner = await raceProviders<string>(
    [
      {
        id: 'slow',
        name: 'Slow',
        run: (signal) =>
          new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => {
              slowAborted = true;
              reject(new Error('ABORTED'));
            });
            setTimeout(
              () => resolve({ data: 'slow-ok', sourceUrl: 'https://slow.test', tier: 'LIVE_STRUCTURED' }),
              500
            );
          }),
      },
      {
        id: 'fast',
        name: 'Fast',
        run: async () => ({
          data: 'fast-ok',
          sourceUrl: 'https://fast.test',
          tier: 'LIVE_STRUCTURED',
        }),
      },
    ],
    { timeoutMs: 1000, healthPool: pool }
  );

  assert.equal(winner.providerId, 'fast');
  assert.equal(winner.data, 'fast-ok');
  assert.equal(slowAborted, true);
});

test('ProviderHealthPool triggers cooldown after 2 failures and permanently blocks 451', () => {
  const pool = new ProviderHealthPool();
  pool.recordFailure('searx-1', 'HTTP 429');
  assert.equal(pool.isAvailable('searx-1'), true);
  pool.recordFailure('searx-1', 'HTTP 429');
  assert.equal(pool.isAvailable('searx-1'), false);

  pool.recordFailure('binance', 'HTTP 451', { geoBlocked: true });
  assert.equal(pool.isAvailable('binance'), false);
});

test('raceProviders falls back cleanly when primary returns HTTP 451', async () => {
  const pool = new ProviderHealthPool();
  const winner = await raceProviders<{ price: number }>(
    [
      {
        id: 'binance-sim',
        name: 'Binance Sim',
        run: async () => {
          throw new ProviderHttpError('HTTP 451', 451);
        },
      },
      {
        id: 'kraken-sim',
        name: 'Kraken Sim',
        run: async () => ({
          data: { price: 98420 },
          sourceUrl: 'https://api.kraken.com',
          tier: 'LIVE_STRUCTURED',
        }),
      },
    ],
    { timeoutMs: 1000, healthPool: pool }
  );

  assert.equal(winner.providerId, 'kraken-sim');
  assert.equal(pool.isAvailable('binance-sim'), false);
});

test('BoundedTTLCache enforces maxEntries LRU eviction and TTL', async () => {
  const cache = new BoundedTTLCache<string>(2);
  cache.set('a', '1', 5000);
  cache.set('b', '2', 5000);
  // Access 'a' so 'b' becomes oldest
  assert.equal(cache.get('a'), '1');
  cache.set('c', '3', 5000);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), '1');
  assert.equal(cache.get('c'), '3');

  cache.set('short', 'val', 10);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(cache.get('short'), undefined);
});
