#!/usr/bin/env node
/**
 * unidataengine-server / uniengine-server - UniDataEngine 独立服务化入口
 *
 * 用法：
 *   node bin/uniengine-server.mjs [--host 0.0.0.0] [--port 47290] [--vault ~/.unimap] [--token <secret>]
 *
 * 启动后：
 * - POST http://<host>:<port>/rpc   网关 RPC（@uni/gateway-client 线协议）
 * - GET  http://<host>:<port>/health 健康探测
 * - WS   ws://<host>:<port>/ws      事件通道（RPC 广播）
 *
 * VSCode 薄客户端插件只需配置 `unimap.serverUrl = http://<本机IP>:<port>` 即可跨机接入。
 */
import os from 'node:os';
import path from 'node:path';
import { startUniDataEngineServer } from '../dist/gateway/server.js';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  return fallback;
}

const host = arg('host', '127.0.0.1');
const port = parseInt(arg('port', '47290'), 10);
const vaultArg = arg('vault', '');
const workspaceArg = arg('workspace', '');
const materialsArg = arg('materials', '') || process.env.UNI_MATERIALS_ROOT || '';
const productArg = arg('product', '') || process.env.UNI_PRODUCT_ROOT || '';
const token = arg('token', '') || process.env.UNION_GATEWAY_TOKEN || undefined;
const expand = (p) => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
const vaultRoot = vaultArg ? expand(vaultArg) : undefined;
const workspaceRoot = workspaceArg ? expand(workspaceArg) : undefined;
const materialsRoot = materialsArg ? expand(materialsArg) : undefined;
const productRoot = productArg ? expand(productArg) : undefined;

const running = await startUniDataEngineServer({
  host,
  port,
  vaultRoot,
  workspaceRoot,
  materialsRoot,
  productRoot,
  token,
});

console.log(`[unidataengine-server] UniDataEngine 已连接 UniGateway`);
console.log(`[unidataengine-server] RPC       : http://${running.host}:${running.port}/rpc`);
console.log(`[unidataengine-server] Health    : http://${running.host}:${running.port}/health`);
console.log(`[unidataengine-server] Events    : ws://${running.host}:${running.port}/ws`);
if (running.gateway.services.materialsRoot) {
  console.log(`[unidataengine-server] Materials : ${running.gateway.services.materialsRoot}`);
}
console.log(`[unidataengine-server] Vault     : ${running.gateway.services.vault?.root ?? '(未挂载)'}`);
if (running.gateway.services.productRoot) {
  console.log(`[unidataengine-server] Product   : ${running.gateway.services.productRoot}`);
}
if (host === '127.0.0.1') {
  console.log(`[unidataengine-server] 提示：跨机接入请用 --host 0.0.0.0 并在插件中配置本机局域网 IP`);
}

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  console.log('\n[unidataengine-server] 正在关闭…');
  try {
    await running.dispose();
    await running.gateway.dispose();
  } finally {
    process.exit(0);
  }
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
