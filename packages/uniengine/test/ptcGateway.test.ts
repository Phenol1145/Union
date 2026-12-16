import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  UniGateway,
  UniGatewayClient,
  PTC_DEFAULT_TIMEOUT_MS,
  PTC_MAX_TIMEOUT_MS,
} from '../dist/index.js';
import { startUniEngineServer } from '../dist/gateway/server.js';
import { GatewayRemoteClient } from '../../gateway-client/dist/index.js';

describe('UniEngine Gateway — ptc.* RPC 与 dataset.read 集成测试', () => {
  let vaultRoot = '';
  let registryPath = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  let directClient: UniGatewayClient | null = null;
  let remoteClient: GatewayRemoteClient | null = null;

  before(async () => {
    vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-ptc-gw-'));
    registryPath = path.join(vaultRoot, '.registry.json');
    running = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      vaultRoot,
      kernelsDbPath: ':memory:',
      registryPath,
      isolated: true,
    });
    directClient = UniGatewayClient.direct(running.gateway);
    remoteClient = new GatewayRemoteClient({
      serverUrl: `http://127.0.0.1:${running.port}`,
      client: 'ptc-test',
    });
  });

  after(async () => {
    remoteClient?.dispose();
    await running?.dispose();
    await running?.gateway.dispose();
    await fs.rm(vaultRoot, { recursive: true, force: true });
  });

  it('ptc.health 返回运行时可用性、会话池与超时边界', async () => {
    const health = await directClient!.ptc.health();
    assert.equal(health.ok, true);
    assert.equal(health.runtimes.node.available, true);
    assert.ok(health.runtimes.node.version?.startsWith('v'));
    assert.equal(health.defaultTimeoutMs, PTC_DEFAULT_TIMEOUT_MS);
    assert.equal(health.maxTimeoutMs, PTC_MAX_TIMEOUT_MS);
    assert.ok(Array.isArray(health.activeSessionIds));

    const remoteHealth = await remoteClient!.ptc.health();
    assert.equal(remoteHealth.ok, true);
    assert.equal(remoteHealth.runtimes.node.available, true);
  });

  it('ptc.execute 支持 node 与 bash 执行并返回标准输出', async () => {
    const nodeRes = await remoteClient!.ptc.execute({
      language: 'node',
      code: 'console.log(JSON.stringify({ sum: 19 + 23 }))',
      timeoutMs: 5000,
    });
    assert.equal(nodeRes.ok, true);
    assert.deepEqual(JSON.parse(nodeRes.output), { sum: 42 });
    assert.ok(nodeRes.durationMs >= 0);

    const bashRes = await directClient!.ptc.execute({
      language: 'bash',
      code: 'echo "hello-ptc"',
      timeoutMs: 5000,
    });
    assert.equal(bashRes.ok, true);
    assert.equal(bashRes.output, 'hello-ptc');
  });

  it('ptc.execute 强制拦截越界 timeoutMs、非阻塞模式、未知语言与高危 bash 指令', async () => {
    const badLang = await directClient!.request('ptc', 'execute', {
      language: 'ruby',
      code: 'puts 1',
    });
    assert.equal(badLang.ok, false);
    assert.equal(badLang.error?.code, 'INVALID_PARAMS');

    const badTimeout = await directClient!.request('ptc', 'execute', {
      language: 'node',
      code: 'console.log(1)',
      timeoutMs: PTC_MAX_TIMEOUT_MS + 1,
    });
    assert.equal(badTimeout.ok, false);
    assert.equal(badTimeout.error?.code, 'INVALID_PARAMS');

    const nonBlocking = await directClient!.request('ptc', 'execute', {
      language: 'node',
      code: 'console.log(1)',
      blocking: false,
    });
    assert.equal(nonBlocking.ok, false);
    assert.equal(nonBlocking.error?.code, 'INVALID_PARAMS');

    const dangerousBash = await directClient!.request('ptc', 'execute', {
      language: 'bash',
      code: 'rm -rf /',
    });
    assert.equal(dangerousBash.ok, false);
    assert.equal(dangerousBash.error?.code, 'FORBIDDEN');
  });

  it('dataset.save + dataset.read 端到端往返与缺失返回 NOT_FOUND', async () => {
    await remoteClient!.dataset.save({
      category: 'tables',
      id: 'phase2_tbl',
      data: { id: 'phase2_tbl', title: 'Phase 2 Table', rows: [1, 2, 3] },
    });
    const loaded = (await remoteClient!.dataset.read({
      category: 'tables',
      id: 'phase2_tbl',
    })) as { id: string; title: string; rows: number[] };
    assert.equal(loaded.id, 'phase2_tbl');
    assert.equal(loaded.title, 'Phase 2 Table');
    assert.deepEqual(loaded.rows, [1, 2, 3]);

    const miss = await remoteClient!.request('dataset', 'read', {
      category: 'tables',
      id: 'no_such_table',
    });
    assert.equal(miss.ok, false);
    assert.equal(miss.error?.code, 'NOT_FOUND');
  });
});
