import * as assert from 'node:assert';
import * as http from 'node:http';
import * as net from 'node:net';
import { GatewayRemoteClient } from '@uni/gateway-client';
import {
  dispatchPtcExecute,
  queryPtcHealth,
  setGatewayClient,
} from '../src/mcp/agentGateway';
import { McpToolsRegistry } from '../src/mcp/tools';

interface RecordedRpcCall {
  ns: string;
  method: string;
  params: Record<string, unknown>;
}

async function startMockGatewayServer(): Promise<{
  serverUrl: string;
  calls: RecordedRpcCall[];
  close: () => Promise<void>;
}> {
  const calls: RecordedRpcCall[] = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, status: 'ready' }));
      return;
    }

    if (req.method === 'POST' && req.url === '/rpc') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString('utf-8');
      });
      req.on('end', () => {
        const rpc = JSON.parse(body) as {
          id: string;
          ns: string;
          method: string;
          params?: Record<string, unknown>;
        };
        const params = rpc.params ?? {};
        calls.push({ ns: rpc.ns, method: rpc.method, params });

        if (rpc.ns === 'ptc' && rpc.method === 'execute') {
          if (typeof params.code === 'string' && params.code.includes('rm -rf /')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                id: rpc.id,
                ns: rpc.ns,
                method: rpc.method,
                ok: false,
                error: {
                  code: 'FORBIDDEN',
                  message: 'PTC 安全拦截：禁止根目录递归强制删除 (rm -rf /)',
                },
                durationMs: 2,
              })
            );
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: rpc.id,
              ns: rpc.ns,
              method: rpc.method,
              ok: true,
              result: {
                ok: true,
                output: `[gateway:${String(params.language)}] ${String(params.code)}`,
                sessionId: params.sessionId ?? (params.stateful ? 'sess_auto_1' : undefined),
                durationMs: 12,
              },
              durationMs: 13,
            })
          );
          return;
        }

        if (rpc.ns === 'ptc' && rpc.method === 'health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: rpc.id,
              ns: rpc.ns,
              method: rpc.method,
              ok: true,
              result: {
                ok: true,
                runtimes: {
                  node: { available: true, command: 'node', version: process.version },
                  python: { available: true, command: 'python3', version: 'Python 3.12.0' },
                  bash: { available: true, command: 'bash', version: 'GNU bash 5.2' },
                },
                activeSessionIds: ['sess_42'],
                defaultTimeoutMs: 10000,
                maxTimeoutMs: 60000,
              },
              durationMs: 5,
            })
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: rpc.id,
            ns: rpc.ns,
            method: rpc.method,
            ok: false,
            error: { code: 'METHOD_NOT_FOUND', message: `Unknown method ${rpc.ns}.${rpc.method}` },
            durationMs: 1,
          })
        );
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as net.AddressInfo;

  return {
    serverUrl: `http://127.0.0.1:${addr.port}`,
    calls,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function getClosedLoopbackPort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (srv.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => {
    srv.close(() => resolve());
  });
  return port;
}

export async function runPtcGatewayTests(): Promise<void> {
  console.log('--- Testing PTC Gateway Proxy & Offline Guidance ---');

  let localRunnerCalls = 0;
  const poisonMatrixRunner = {
    execute: async () => {
      localRunnerCalls++;
      throw new Error('Local MatrixRunner.execute must never be invoked');
    },
    listJobs: () => [],
    getSessionPool: () => ({ listSessions: () => [] }),
  } as any;

  // 1. Online Gateway round-trip via real GatewayRemoteClient + shared singleton
  const mockGateway = await startMockGatewayServer();
  const onlineClient = new GatewayRemoteClient({
    serverUrl: mockGateway.serverUrl,
    client: 'test-vscode-unimcp',
    timeoutMs: 3000,
  });

  try {
    setGatewayClient(onlineClient);

    // Registry without explicit 8th arg must route via shared gatewayClient() singleton
    const registry = new McpToolsRegistry(
      {} as any,
      {} as any,
      {} as any,
      poisonMatrixRunner
    );

    // 1a. unimcp_ptc_execute (bash)
    const bashRes = await registry.callTool('unimcp_ptc_execute', {
      language: 'bash',
      code: 'echo "hello gateway"',
      stateful: false,
      batch: true,
      blocking: true,
      timeoutMs: 5000,
    });
    assert.ok(!bashRes.isError, 'Online ptc.execute must succeed');
    const bashBody = JSON.parse(bashRes.content[0].text);
    assert.strictEqual(bashBody.ok, true);
    assert.strictEqual(bashBody.proxiedTo, 'uniengine-gateway');
    assert.strictEqual(bashBody.serverUrl, mockGateway.serverUrl);
    assert.strictEqual(bashBody.language, 'bash');
    assert.strictEqual(bashBody.output, '[gateway:bash] echo "hello gateway"');
    assert.strictEqual(bashBody.stdout, '[gateway:bash] echo "hello gateway"');
    assert.strictEqual(bashBody.durationMs, 12);

    // 1b. unimcp_ptc_execute ('typescript' normalized to 'node' + stateful session)
    const tsRes = await registry.callTool('unimcp_ptc_execute', {
      language: 'typescript',
      code: 'console.log(1 + 2)',
      stateful: true,
      sessionId: 'sess_42',
    });
    assert.ok(!tsRes.isError, 'typescript alias must normalize to node');
    const tsBody = JSON.parse(tsRes.content[0].text);
    assert.strictEqual(tsBody.ok, true);
    assert.strictEqual(tsBody.language, 'node');
    assert.strictEqual(tsBody.sessionId, 'sess_42');
    assert.strictEqual(tsBody.sessionPointer, 'unisess://repl/sess_42');
    assert.strictEqual(mockGateway.calls[1].ns, 'ptc');
    assert.strictEqual(mockGateway.calls[1].method, 'execute');
    assert.strictEqual(mockGateway.calls[1].params.language, 'node');

    // 1c. unimcp_ptc_health
    const healthRes = await registry.callTool('unimcp_ptc_health', {});
    assert.ok(!healthRes.isError, 'Online ptc.health must succeed');
    const healthBody = JSON.parse(healthRes.content[0].text);
    assert.strictEqual(healthBody.ok, true);
    assert.strictEqual(healthBody.proxiedTo, 'uniengine-gateway');
    assert.strictEqual(healthBody.serverUrl, mockGateway.serverUrl);
    assert.strictEqual(healthBody.runtimes.node.available, true);
    assert.strictEqual(healthBody.runtimes.python.version, 'Python 3.12.0');
    assert.deepStrictEqual(healthBody.activeSessionIds, ['sess_42']);
    assert.strictEqual(healthBody.defaultTimeoutMs, 10000);
    assert.strictEqual(healthBody.maxTimeoutMs, 60000);

    // 1d. Gateway reachable security rejection (FORBIDDEN) must preserve code & not claim offline
    const blockedRes = await registry.callTool('unimcp_ptc_execute', {
      language: 'bash',
      code: 'rm -rf /',
    });
    assert.strictEqual(blockedRes.isError, true, 'Gateway FORBIDDEN must return isError=true');
    const blockedBody = JSON.parse(blockedRes.content[0].text);
    assert.strictEqual(blockedBody.ok, false);
    assert.strictEqual(blockedBody.unreachable, false);
    assert.strictEqual(blockedBody.code, 'FORBIDDEN');
    assert.ok(blockedBody.error.includes('PTC 安全拦截'));

    // 2. Direct helper smoke check (dispatchPtcExecute / queryPtcHealth)
    const directExec = await dispatchPtcExecute({ language: 'python', code: 'print(42)' }, onlineClient);
    assert.strictEqual(directExec.ok, true);
    assert.strictEqual(directExec.output, '[gateway:python] print(42)');
    const directHealth = await queryPtcHealth(onlineClient);
    assert.strictEqual(directHealth.ok, true);
    assert.strictEqual(directHealth.runtimes?.bash.available, true);

    // 3. Offline / Unreachable UniEngine Server guidance
    const closedPort = await getClosedLoopbackPort();
    const offlineClient = new GatewayRemoteClient({
      serverUrl: `http://127.0.0.1:${closedPort}`,
      client: 'test-vscode-unimcp-offline',
      timeoutMs: 2000,
    });
    try {
      const offlineRegistry = new McpToolsRegistry(
        {} as any,
        {} as any,
        {} as any,
        poisonMatrixRunner,
        undefined,
        undefined,
        undefined,
        offlineClient
      );

      const offlineExec = await offlineRegistry.callTool('unimcp_ptc_execute', {
        language: 'bash',
        code: 'echo "should never run locally"',
      });
      assert.strictEqual(offlineExec.isError, true, 'Offline ptc.execute must error');
      const offlineExecBody = JSON.parse(offlineExec.content[0].text);
      assert.strictEqual(offlineExecBody.ok, false);
      assert.strictEqual(offlineExecBody.unreachable, true);
      assert.strictEqual(offlineExecBody.code, 'NETWORK_ERROR');
      assert.ok(offlineExecBody.error.includes('uni server start'), 'Must guide user to run `uni server start`');
      assert.ok(offlineExecBody.error.includes('@uni/uni-mcp'), 'Must mention `@uni/uni-mcp`');
      assert.ok(offlineExecBody.hint.includes('uni server start'));

      const offlineHealth = await offlineRegistry.callTool('unimcp_ptc_health', {});
      assert.strictEqual(offlineHealth.isError, true, 'Offline ptc.health must error');
      const offlineHealthBody = JSON.parse(offlineHealth.content[0].text);
      assert.strictEqual(offlineHealthBody.ok, false);
      assert.strictEqual(offlineHealthBody.unreachable, true);
      assert.strictEqual(offlineHealthBody.code, 'NETWORK_ERROR');
      assert.ok(offlineHealthBody.error.includes('uni server start'), 'Offline health must guide user to run `uni server start`');
      assert.ok(offlineHealthBody.hint.includes('uni server start'));
    } finally {
      offlineClient.dispose();
    }

    // 4. Legacy IDE-Local Companion tools remain backward-compatible
    const schedRes = await registry.callTool('unimcp_scheduler', { action: 'list' });
    assert.ok(!schedRes.isError, 'Legacy unimcp_scheduler list must stay backward-compatible');
    const auditRes = await registry.callTool('unimcp_tool_library', {
      action: 'audit',
      code: 'def add(a, b):\n    return a + b\n',
    });
    assert.ok(!auditRes.isError, 'Legacy unimcp_tool_library audit must stay backward-compatible');
    const auditBody = JSON.parse(auditRes.content[0].text);
    assert.strictEqual(auditBody.tier, 'tier0_pure');

    // Final invariant: local MatrixRunner.execute must NEVER have been invoked!
    assert.strictEqual(localRunnerCalls, 0, 'Local MatrixRunner.execute must never be invoked by unimcp_ptc_execute');
  } finally {
    setGatewayClient(null);
    onlineClient.dispose();
    await mockGateway.close();
  }

  console.log('✅ PTC Gateway Proxy & Offline Guidance tests passed.');
}
