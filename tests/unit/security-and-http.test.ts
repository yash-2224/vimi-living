import assert from 'node:assert/strict';
import test from 'node:test';
import { assertSafePublicUrl, isPrivateOrReservedIp } from '../../src/core/http.js';
import { createHttpBridgeServer } from '../../src/transports/http-bridge.js';

test('SSRF protection blocks private/loopback IPs and unsafe schemes', async () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('172.16.5.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('fc00::1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  await assert.rejects(() => assertSafePublicUrl('file:///etc/passwd'), /SSRF_BLOCKED/);
  await assert.rejects(() => assertSafePublicUrl('http://127.0.0.1:8080'), /SSRF_BLOCKED/);
  await assert.rejects(() => assertSafePublicUrl('http://localhost:4120/v1/health'), /SSRF_BLOCKED/);
  await assert.rejects(() => assertSafePublicUrl('http://169.254.169.254/latest'), /SSRF_BLOCKED/);
});

test('HTTP bridge exposes /v1/health and /v1/tools in OpenAI format', async () => {
  const server = createHttpBridgeServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;

    const healthRes = await fetch(`${base}/v1/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; zeroLlm: boolean };
    assert.equal(health.ok, true);
    assert.equal(health.zeroLlm, true);

    const toolsRes = await fetch(`${base}/v1/tools`);
    assert.equal(toolsRes.status, 200);
    const toolsJson = (await toolsRes.json()) as {
      ok: boolean;
      tools: Array<{ type: string; function: { name: string } }>;
    };
    assert.equal(toolsJson.ok, true);
    assert.equal(toolsJson.tools.length, 10);
    assert.equal(toolsJson.tools[0].type, 'function');

    const rootRes = await fetch(`${base}/`);
    assert.equal(rootRes.status, 200);
    const rootJson = (await rootRes.json()) as { ok: boolean; commands: { mcp: string } };
    assert.equal(rootJson.ok, true);
    assert.ok(rootJson.commands.mcp.includes('/vimi-living.tgz mcp'));

    const shRes = await fetch(`${base}/install.sh`);
    assert.equal(shRes.status, 200);
    const shText = await shRes.text();
    assert.ok(shText.includes('npm install -g'));

    const tgzRes = await fetch(`${base}/vimi-living.tgz`);
    assert.equal(tgzRes.status, 200);
    assert.equal(tgzRes.headers.get('content-type'), 'application/gzip');
    const tgzBytes = new Uint8Array(await tgzRes.arrayBuffer());
    assert.ok(tgzBytes.byteLength > 5000);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
