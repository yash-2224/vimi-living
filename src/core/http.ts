import dns from 'node:dns/promises';
import net from 'node:net';
import { ProviderHttpError } from './race.js';

export const USER_AGENT_API =
  'Vimi-Living/1.0 (+https://github.com/starck-industries/vimi-living; zero-llm-runtime)';
export const USER_AGENT_BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const MAX_RESPONSE_BYTES = 3 * 1024 * 1024; // 3 MB

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  let normalized = ip.trim().toLowerCase();
  if (normalized.startsWith('::ffff:')) {
    normalized = normalized.slice(7);
  }

  if (net.isIPv4(normalized)) {
    const n = ipv4ToInt(normalized);
    // 0.0.0.0/8
    if ((n & 0xff000000) >>> 0 === 0x00000000) return true;
    // 10.0.0.0/8
    if ((n & 0xff000000) >>> 0 === 0x0a000000) return true;
    // 100.64.0.0/10 (CGNAT)
    if ((n & 0xffc00000) >>> 0 === 0x64400000) return true;
    // 127.0.0.0/8 (loopback)
    if ((n & 0xff000000) >>> 0 === 0x7f000000) return true;
    // 169.254.0.0/16 (link-local)
    if ((n & 0xffff0000) >>> 0 === 0xa9fe0000) return true;
    // 172.16.0.0/12
    if ((n & 0xfff00000) >>> 0 === 0xac100000) return true;
    // 192.168.0.0/16
    if ((n & 0xffff0000) >>> 0 === 0xc0a80000) return true;
    // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved)
    if (n >>> 28 >= 14) return true;
    return false;
  }

  if (net.isIPv6(normalized)) {
    const bare = normalized.split('%')[0];
    if (bare === '::' || bare === '::1') return true;
    // fc00::/7 (Unique Local Addresses: fc.. or fd..)
    if (/^f[cd][0-9a-f]{2}:/i.test(bare) || /^f[cd][0-9a-f]{0,2}$/i.test(bare)) {
      return true;
    }
    // fe80::/10 (Link-local)
    if (/^fe[89ab][0-9a-f]:/i.test(bare)) return true;
    return false;
  }

  return true;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('SSRF_BLOCKED: Invalid URL format');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`SSRF_BLOCKED: Disallowed scheme "${parsed.protocol}"`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new Error('SSRF_BLOCKED: Empty hostname');
  }

  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new Error(`SSRF_BLOCKED: Loopback or local hostname "${hostname}"`);
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`SSRF_BLOCKED: Private or reserved IP "${hostname}"`);
    }
    return parsed;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch {
    throw new Error(`DNS_RESOLUTION_FAILED: Could not resolve "${hostname}"`);
  }

  if (!records || records.length === 0) {
    throw new Error(`DNS_RESOLUTION_FAILED: No addresses for "${hostname}"`);
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(
        `SSRF_BLOCKED: Host "${hostname}" resolved to private IP "${record.address}"`
      );
    }
  }

  return parsed;
}

export async function readResponseTextWithCap(
  res: Response,
  maxBytes = MAX_RESPONSE_BYTES
): Promise<string> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel();
      throw new Error(`RESPONSE_TOO_LARGE: Content-Length ${declared} exceeds ${maxBytes} bytes`);
    }
  }

  if (!res.body) {
    return await res.text();
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error(`RESPONSE_TOO_LARGE: Stream exceeded ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

export async function fetchWithGuard(
  url: string,
  options: {
    signal?: AbortSignal;
    headers?: Record<string, string>;
    mode?: 'api' | 'browser';
    ssrfCheck?: boolean;
    maxBytes?: number;
  } = {}
): Promise<{ status: number; headers: Headers; text: string; finalUrl: string }> {
  if (options.ssrfCheck) {
    await assertSafePublicUrl(url);
  }

  const ua = options.mode === 'browser' ? USER_AGENT_BROWSER : USER_AGENT_API;
  const res = await fetch(url, {
    signal: options.signal,
    redirect: 'follow',
    headers: {
      'User-Agent': ua,
      Accept:
        options.mode === 'browser'
          ? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
          : 'application/json, text/plain, application/xml, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      ...options.headers,
    },
  });

  if (options.ssrfCheck && res.url && res.url !== url) {
    await assertSafePublicUrl(res.url);
  }

  if (res.status === 429 || res.status === 403 || res.status === 451) {
    await res.body?.cancel();
    throw new ProviderHttpError(`HTTP ${res.status} from ${url}`, res.status);
  }

  if (res.status === 304) {
    await res.body?.cancel();
    return { status: 304, headers: res.headers, text: '', finalUrl: res.url || url };
  }

  if (!res.ok) {
    await res.body?.cancel();
    throw new ProviderHttpError(`HTTP ${res.status} from ${url}`, res.status);
  }

  const text = await readResponseTextWithCap(res, options.maxBytes ?? MAX_RESPONSE_BYTES);
  return { status: res.status, headers: res.headers, text, finalUrl: res.url || url };
}
