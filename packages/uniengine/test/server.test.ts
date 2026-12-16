import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  UniGateway,
  setSharedGateway,
  resetSharedGateway,
} from '../dist/index.js';
import {
  startServer,
  stopServer,
  getRunningServer,
} from '../dist/server/index.js';

describe('UniEngine Server: 轻量级独立 Server 运行时', () => {
  let tmpRoot: string;
  let regDir: string;
  let registryPath: string;
  let gateway: UniGateway;
  let baseUrl: string;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uniserver-vault-'));
    regDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uniserver-reg-'));
    registryPath = path.join(regDir, 'vaults.json');

    // 共享网关单例（服务端 /rpc 默认经由该单例分发）
    gateway = await UniGateway.createDefault({ vaultRoot: tmpRoot, registryPath });
    setSharedGateway(gateway);

    // 随机临时端口启动
    const server = await startServer({ port: 0, host: '127.0.0.1' });
    baseUrl = server.url;
    assert.strictEqual(server.port > 0, true);
    assert.strictEqual(getRunningServer(), server);
  });

  after(async () => {
    await stopServer();
    assert.strictEqual(getRunningServer(), undefined);
    await gateway.dispose();
    resetSharedGateway();
    await fs.rm(tmpRoot, { recursive: true, force: true });
    await fs.rm(regDir, { recursive: true, force: true });
  });

  describe('/health 健康检查', () => {
    it('返回 { ok: true, timestamp, status: "UP" }', async () => {
      const res = await fetch(`${baseUrl}/health`);
      assert.strictEqual(res.status, 200);
      assert.match(res.headers.get('content-type') ?? '', /application\/json/);
      const body = (await res.json()) as {
        ok: boolean;
        timestamp: string;
        status: string;
      };
      assert.strictEqual(body.ok, true);
      assert.strictEqual(body.status, 'UP');
      assert.strictEqual(Number.isNaN(Date.parse(body.timestamp)), false);
    });

    it('HEAD /health 不返回响应体', async () => {
      const res = await fetch(`${baseUrl}/health`, { method: 'HEAD' });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(await res.text(), '');
    });
  });

  describe('全跨域 CORS', () => {
    it('所有响应携带 Access-Control-Allow-Origin: *', async () => {
      const res = await fetch(`${baseUrl}/health`);
      assert.strictEqual(res.headers.get('access-control-allow-origin'), '*');
    });

    it('OPTIONS 预检直通（204 + 允许 POST/Content-Type）', async () => {
      const res = await fetch(`${baseUrl}/rpc`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://example.com',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type',
        },
      });
      assert.strictEqual(res.status, 204);
      assert.strictEqual(res.headers.get('access-control-allow-origin'), '*');
      assert.match(res.headers.get('access-control-allow-methods') ?? '', /POST/);
      assert.match(
        res.headers.get('access-control-allow-headers') ?? '',
        /Content-Type/
      );
    });
  });

  describe('/rpc JSON-RPC 2.0 → 共享网关分发', () => {
    const rpc = (payload: unknown) =>
      fetch(`${baseUrl}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: typeof payload === 'string' ? payload : JSON.stringify(payload),
      });

    it('成功调用：cache.set / cache.get（id 原样回显）', async () => {
      const setRes = await rpc({
        jsonrpc: '2.0',
        id: 'req-1',
        method: 'cache.set',
        params: { key: 'greeting', value: { hello: 'uni' } },
      });
      assert.strictEqual(setRes.status, 200);
      const setBody = (await setRes.json()) as {
        jsonrpc: string;
        id: string;
        result: { ok: boolean; key: string };
      };
      assert.strictEqual(setBody.jsonrpc, '2.0');
      assert.strictEqual(setBody.id, 'req-1');
      assert.deepStrictEqual(setBody.result, { ok: true, key: 'greeting' });

      const getRes = await rpc({
        jsonrpc: '2.0',
        id: 42,
        method: 'cache.get',
        params: { key: 'greeting' },
      });
      const getBody = (await getRes.json()) as {
        id: number;
        result: { found: boolean; value: { hello: string } };
      };
      assert.strictEqual(getBody.id, 42);
      assert.strictEqual(getBody.result.found, true);
      assert.deepStrictEqual(getBody.result.value, { hello: 'uni' });
    });

    it('未知方法 → JSON-RPC error -32601（METHOD_NOT_FOUND 映射）', async () => {
      const res = await rpc({
        jsonrpc: '2.0',
        id: 'req-2',
        method: 'nope.nope',
        params: {},
      });
      const body = (await res.json()) as {
        id: string;
        error: { code: number; message: string };
      };
      assert.strictEqual(body.id, 'req-2');
      assert.strictEqual(body.error.code, -32601);
      assert.match(body.error.message, /未注册的网关方法/);
    });

    it('非法参数 → -32602（INVALID_PARAMS 映射）', async () => {
      const res = await rpc({
        jsonrpc: '2.0',
        id: 'req-3',
        method: 'cache.get',
        params: {},
      });
      const body = (await res.json()) as { error: { code: number } };
      assert.strictEqual(body.error.code, -32602);
    });

    it('method 缺少命名空间 → -32600 Invalid Request', async () => {
      const res = await rpc({ jsonrpc: '2.0', id: 'req-4', method: 'health' });
      const body = (await res.json()) as { error: { code: number } };
      assert.strictEqual(body.error.code, -32600);
    });

    it('非法 JSON → -32700 Parse error', async () => {
      const res = await rpc('{"jsonrpc": "2.0", "method":');
      const body = (await res.json()) as {
        id: null;
        error: { code: number };
      };
      assert.strictEqual(body.id, null);
      assert.strictEqual(body.error.code, -32700);
    });

    it('notification（无 id）：处理后 204 无响应体', async () => {
      const res = await rpc({
        jsonrpc: '2.0',
        method: 'cache.set',
        params: { key: 'silent', value: 1 },
      });
      assert.strictEqual(res.status, 204);
      assert.strictEqual(await res.text(), '');
    });
  });

  describe('HTTP 语义边界', () => {
    it('未知路径 → 404 JSON', async () => {
      const res = await fetch(`${baseUrl}/no-such-endpoint`);
      assert.strictEqual(res.status, 404);
      const body = (await res.json()) as { error: string };
      assert.strictEqual(body.error, 'NOT_FOUND');
    });

    it('GET /rpc → 405', async () => {
      const res = await fetch(`${baseUrl}/rpc`);
      assert.strictEqual(res.status, 405);
    });

    it('重复启动被拒绝 / stopServer 幂等', async () => {
      await assert.rejects(() => startServer({ port: 0 }), /已在运行/);
      await stopServer();
      await stopServer();
      // 重新拉起以维持后续用例（当前套件已到尾部，安全关闭由 after 兜底）
      const server = await startServer({ port: 0 });
      baseUrl = server.url;
    });
  });
});
