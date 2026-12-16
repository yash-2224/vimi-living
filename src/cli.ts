#!/usr/bin/env node
import { sharedCache } from './core/cache.js';
import { sharedHealthPool } from './core/health-pool.js';
import { startHttpBridge } from './transports/http-bridge.js';
import { startMcpServer } from './transports/mcp-server.js';
import { executeVimiTool } from './transports/tool-registry.js';

function printHelp(): void {
  console.log(
    [
      'vimi-living v1.0.0 — Zero-LLM Live Internet Intelligence Extension',
      '',
      'Usage:',
      '  vimi-living mcp                                 Start MCP stdio server',
      '  vimi-living serve [--port 4120] [--host 127.0.0.1]  Start HTTP & OpenAI tool bridge',
      '  vimi-living query "<query>" [--tool <name>] [--json] [--max-chars <n>]',
      '  vimi-living "<query>" [--json]                  Auto-route and execute query',
      '  vimi-living health [--json]                     Show runtime & provider health',
    ].join('\n')
  );
}

function parseFlags(args: string[]): {
  positional: string[];
  json: boolean;
  port?: number;
  host?: string;
  tool: string;
  maxChars?: number;
  help: boolean;
} {
  const positional: string[] = [];
  let json = false;
  let port: number | undefined;
  let host: string | undefined;
  let tool = 'vimi_auto';
  let maxChars: number | undefined;
  let help = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') {
      json = true;
    } else if (a === '--help' || a === '-h') {
      help = true;
    } else if (a === '--port' && args[i + 1]) {
      const parsed = Number(args[++i]);
      if (Number.isFinite(parsed) && parsed > 0) port = parsed;
    } else if (a === '--host' && args[i + 1]) {
      host = args[++i];
    } else if (a === '--tool' && args[i + 1]) {
      tool = args[++i];
    } else if (a === '--max-chars' && args[i + 1]) {
      const n = Number(args[++i]);
      if (Number.isFinite(n) && n > 0) maxChars = n;
    } else {
      positional.push(a);
    }
  }

  return { positional, json, port, host, tool, maxChars, help };
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const flags = parseFlags(rawArgs);
  const cmd = flags.positional[0];

  if (flags.help || !cmd) {
    printHelp();
    process.exit(0);
  }

  if (cmd === 'mcp') {
    await startMcpServer();
    return;
  }

  if (cmd === 'serve') {
    const defaultHost = process.env.PORT ? undefined : '127.0.0.1';
    await startHttpBridge({ port: flags.port, host: flags.host ?? defaultHost });
    return;
  }

  if (cmd === 'health') {
    const mem = process.memoryUsage();
    const status = {
      ok: true,
      service: 'vimi-living',
      version: '1.0.0',
      zeroLlm: true,
      memoryRssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      cacheEntries: sharedCache.size(),
      providers: sharedHealthPool.getSnapshot(),
    };
    if (flags.json) {
      console.log(JSON.stringify(status, null, 2));
    } else {
      console.log(`vimi-living v1.0.0 | zero-LLM | RSS: ${status.memoryRssMb} MB`);
    }
    process.exit(0);
  }

  const queryText =
    cmd === 'query' ? flags.positional.slice(1).join(' ').trim() : flags.positional.join(' ').trim();

  if (!queryText) {
    printHelp();
    process.exit(1);
  }

  const result = await executeVimiTool(flags.tool, {
    query: queryText,
    maxChars: flags.maxChars,
  });

  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(result.summaryMarkdown);
  }

  process.exit(result.ok ? 0 : 1);
}

main().catch((err) => {
  console.error('[vimi-living] Fatal CLI error:', err);
  process.exit(1);
});
