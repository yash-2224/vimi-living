import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sharedCache } from '../core/cache.js';
import { sharedHealthPool } from '../core/health-pool.js';
import { executeVimiTool, getOpenAITools } from './tool-registry.js';

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, '../..');

function resolveTarballPath(): string | null {
  const candidates = [
    path.join(PKG_ROOT, 'vimi-living-1.0.0.tgz'),
    path.join(process.cwd(), 'vimi-living-1.0.0.tgz'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function getBaseUrl(req: http.IncomingMessage): string {
  const host = req.headers.host || '127.0.0.1:4120';
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto =
    typeof protoHeader === 'string' && protoHeader.length > 0
      ? protoHeader.split(',')[0].trim()
      : host.includes('laravel.cloud')
      ? 'https'
      : 'http';
  return `${proto}://${host}`;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;

    req.on('data', (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8').trim();
        if (!raw) {
          resolve({});
          return;
        }
        const parsed = JSON.parse(raw);
        resolve(typeof parsed === 'object' && parsed !== null ? parsed : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });

    req.on('error', reject);
  });
}

export interface HttpBridgeOptions {
  port?: number;
  host?: string;
}

export function createHttpBridgeServer() {
  const startedAt = Date.now();

  return http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const urlPath = (req.url ?? '/').split('?')[0];

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      res.end();
      return;
    }

    if (method === 'GET' && urlPath === '/') {
      const base = getBaseUrl(req);
      sendJson(res, 200, {
        ok: true,
        service: 'vimi-living',
        version: '1.0.0',
        zeroLlm: true,
        commands: {
          mcp: `npx -y ${base}/vimi-living.tgz mcp`,
          query: `npx -y ${base}/vimi-living.tgz query "current Bitcoin price"`,
          serve: `npx -y ${base}/vimi-living.tgz serve --port 4120`,
          installSh: `curl -fsSL ${base}/install.sh | sh`,
          installPs1: `irm ${base}/install.ps1 | iex`,
        },
        endpoints: {
          tarball: `${base}/vimi-living.tgz`,
          tools: `${base}/v1/tools`,
          execute: `${base}/v1/execute`,
          health: `${base}/v1/health`,
        },
      });
      return;
    }

    if (method === 'GET' && (urlPath === '/vimi-living.tgz' || urlPath === '/vimi-living-1.0.0.tgz')) {
      const tgzPath = resolveTarballPath();
      if (!tgzPath) {
        sendJson(res, 404, {
          ok: false,
          errorCode: 'TARBALL_NOT_FOUND',
          message: 'vimi-living-1.0.0.tgz has not been packed on this host.',
        });
        return;
      }
      const stat = fs.statSync(tgzPath);
      res.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Length': stat.size,
        'Content-Disposition': 'attachment; filename="vimi-living-1.0.0.tgz"',
        'Cache-Control': 'public, max-age=300',
        'Access-Control-Allow-Origin': '*',
      });
      fs.createReadStream(tgzPath).pipe(res);
      return;
    }

    if (method === 'GET' && urlPath === '/install.sh') {
      const base = getBaseUrl(req);
      const script = [
        '#!/usr/bin/env sh',
        'set -eu',
        `TARBALL_URL="${base}/vimi-living.tgz"`,
        'echo "Installing vimi-living from $TARBALL_URL..."',
        'npm install -g "$TARBALL_URL"',
        'echo "Done! Run: vimi-living mcp | vimi-living serve | vimi-living query \\"current Bitcoin price\\""',
        '',
      ].join('\n');
      res.writeHead(200, {
        'Content-Type': 'text/x-shellscript; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(script);
      return;
    }

    if (method === 'GET' && urlPath === '/install.ps1') {
      const base = getBaseUrl(req);
      const script = [
        '$ErrorActionPreference = "Stop"',
        `$TarballUrl = "${base}/vimi-living.tgz"`,
        'Write-Host "Installing vimi-living from $TarballUrl..."',
        'npm install -g $TarballUrl',
        'Write-Host "Done! Run: vimi-living mcp | vimi-living serve | vimi-living query `"current Bitcoin price`""',
        '',
      ].join('\r\n');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(script);
      return;
    }

    if (method === 'GET' && urlPath === '/v1/health') {
      const mem = process.memoryUsage();
      sendJson(res, 200, {
        ok: true,
        service: 'vimi-living',
        version: '1.0.0',
        zeroLlm: true,
        tarballReady: resolveTarballPath() !== null,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        memoryRssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
        cacheEntries: sharedCache.size(),
        providers: sharedHealthPool.getSnapshot(),
      });
      return;
    }

    if (method === 'GET' && urlPath === '/v1/tools') {
      sendJson(res, 200, {
        ok: true,
        tools: getOpenAITools(),
      });
      return;
    }

    if (method === 'POST' && urlPath === '/v1/execute') {
      try {
        const body = await readJsonBody(req);
        const toolName =
          typeof body.tool === 'string'
            ? body.tool
            : typeof body.name === 'string'
            ? body.name
            : 'vimi_auto';

        let args: Record<string, unknown> = {};
        if (typeof body.arguments === 'string') {
          args = JSON.parse(body.arguments) as Record<string, unknown>;
        } else if (body.arguments && typeof body.arguments === 'object') {
          args = body.arguments as Record<string, unknown>;
        } else {
          // Allow flat payload: { tool: "vimi_crypto", query: "bitcoin" }
          args = { ...body };
          delete args.tool;
          delete args.name;
        }

        const result = await executeVimiTool(toolName, args);
        sendJson(res, result.ok ? 200 : 502, result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        sendJson(res, msg === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
          ok: false,
          errorCode: msg,
          message: msg,
        });
      }
      return;
    }

    sendJson(res, 404, {
      ok: false,
      errorCode: 'NOT_FOUND',
      endpoints: [
        'GET /',
        'GET /vimi-living.tgz',
        'GET /install.sh',
        'GET /install.ps1',
        'GET /v1/health',
        'GET /v1/tools',
        'POST /v1/execute',
      ],
    });
  });
}

export async function startHttpBridge(options: HttpBridgeOptions = {}): Promise<http.Server> {
  const envPort = Number(process.env.PORT);
  const port = options.port ?? (Number.isFinite(envPort) && envPort > 0 ? envPort : 4120);
  const server = createHttpBridgeServer();

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    if (options.host) {
      server.listen(port, options.host, () => {
        server.off('error', reject);
        resolve();
      });
    } else {
      // Omitting host listens on all IPv4 + IPv6 interfaces (required by Laravel Cloud startup probes)
      server.listen(port, () => {
        server.off('error', reject);
        resolve();
      });
    }
  });

  console.error(
    `[vimi-living] HTTP & OpenAI Tool Bridge listening on ${options.host ?? '*:'}${port}`
  );
  console.error(`[vimi-living] Endpoints: GET /vimi-living.tgz | GET /v1/tools | POST /v1/execute | GET /v1/health`);
  return server;
}
