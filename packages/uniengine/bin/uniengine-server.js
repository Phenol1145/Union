#!/usr/bin/env node
/**
 * uniengine-server - @uni/unidataengine 旧版 JSON-RPC 启动入口
 *
 * 用法:
 *   uniengine-server [--port <port>] [--host <host>]
 *
 * 端点:
 *   GET  /health  → { ok: true, timestamp, status: 'UP' }
 *   POST /rpc     → JSON-RPC 2.0（method 为 `ns.method`，如 cache.getStats）
 */
import { parseArgs } from 'node:util';
import { startServer, stopServer } from '../dist/server/index.js';
import { getSharedGateway, resetSharedGateway } from '../dist/index.js';

function printUsage() {
  process.stdout.write(
    [
      'Usage: uniengine-server [--port <port>] [--host <host>]',
      '',
      'Options:',
      '  --port   监听端口（默认 8787）',
      '  --host   监听地址（默认 127.0.0.1）',
      '  --help   显示帮助',
      '',
    ].join('\n')
  );
}

async function main() {
  const { values } = parseArgs({
    options: {
      port: { type: 'string', short: 'p' },
      host: { type: 'string' },
      help: { type: 'boolean' },
    },
    allowPositionals: false,
  });

  if (values.help) {
    printUsage();
    return;
  }

  const port = values.port !== undefined ? Number(values.port) : undefined;
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
    throw new Error(`无效的 --port 值: ${values.port}`);
  }

  const server = await startServer({
    port,
    host: values.host,
  });

  process.stdout.write(
    [
      `[uniengine-server] listening on ${server.url}`,
      `[uniengine-server]   POST ${server.url}/rpc    JSON-RPC 2.0 → UniGateway (${server.gateway.listMethods().length} 个命名空间方法)`,
      `[uniengine-server]   GET  ${server.url}/health  健康检查`,
      '',
    ].join('\n')
  );

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`\n[uniengine-server] received ${signal}, shutting down...\n`);
    try {
      await stopServer();
      await getSharedGateway().dispose();
      resetSharedGateway();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((e) => {
  process.stderr.write(`[uniengine-server] fatal: ${e instanceof Error ? e.stack : String(e)}\n`);
  process.exit(1);
});
