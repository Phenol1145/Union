import * as assert from 'node:assert';
import {
  PROTOCOL_REFERENCE_DATA,
  SessionRestoreCoordinator,
  fetchProtocolReference,
  registerOpenPage,
  unregisterOpenPage,
} from '../src/console/sessionOps';
import type { GatewayHealthSnapshot, GatewayRpcCallResult, RpcMonitorEvent, RpcMonitorStats } from '../src/console/rpcMonitor';
import type { CliRunRecord } from '../src/console/cliRunner';

function makeHealth(online: boolean): GatewayHealthSnapshot {
  return {
    ok: online,
    online,
    serverUrl: 'http://127.0.0.1:47290',
    port: 47290,
    status: online ? 200 : 0,
    service: 'uniengine-server',
    version: '1.2.3',
    vaultName: 'demo-vault',
    vaultRoot: '/tmp/demo-vault',
    methodsCount: online ? 42 : 0,
    ts: Date.now(),
  };
}

export async function runSessionOpsTests(): Promise<void> {
  console.log('[Test] Running SessionOps & Protocol Reference Tests...');

  // 1. PROTOCOL_REFERENCE_DATA structure & completeness
  assert.strictEqual(
    PROTOCOL_REFERENCE_DATA.networkProtocols.length,
    5,
    'PROTOCOL_REFERENCE_DATA should define 5 network/transport protocol entries'
  );
  const netIds = PROTOCOL_REFERENCE_DATA.networkProtocols.map((p) => p.id);
  assert.deepStrictEqual(netIds, [
    'http-rpc',
    'ws-events',
    'health-probe',
    'instance-discovery',
    'mcp-ipc',
  ]);
  const httpEntry = PROTOCOL_REFERENCE_DATA.networkProtocols.find((p) => p.id === 'http-rpc')!;
  assert.ok(httpEntry.example.includes('curl'), 'HTTP JSON-RPC entry must provide a curl example');
  assert.ok(httpEntry.payloadOrEvents.includes('durationMs'), 'HTTP JSON-RPC payload contract should include durationMs');

  const wsEntry = PROTOCOL_REFERENCE_DATA.networkProtocols.find((p) => p.id === 'ws-events')!;
  assert.ok(wsEntry.payloadOrEvents.includes('system.shutdown-prepare'), 'WS events must list system.shutdown-prepare');
  assert.ok(wsEntry.payloadOrEvents.includes('vault-switched'), 'WS events must list vault-switched');

  const expectedAssetExts = [
    '.um',
    '.umt',
    '.ud',
    '.udc',
    '.umpp',
    '.usv',
    '.ustd',
    '.usgd',
    '.uswl',
    '.uat',
    '.uap',
  ];
  assert.strictEqual(
    PROTOCOL_REFERENCE_DATA.assetFileProtocols.length,
    11,
    'PROTOCOL_REFERENCE_DATA should define all 11 standard Union asset formats'
  );
  assert.deepStrictEqual(
    PROTOCOL_REFERENCE_DATA.assetFileProtocols.map((a) => a.ext),
    expectedAssetExts,
    'Asset file extensions should match the 11 standard Union formats'
  );

  // 2. fetchProtocolReference graceful fallback & live overlay
  const fallbackProto = await fetchProtocolReference({
    ipcPort: 47299,
    deps: {
      fetchHealth: async () => makeHealth(false),
      callRpc: async () => ({
        ok: false,
        durationMs: 2,
        status: 404,
        serverUrl: 'http://127.0.0.1:47290',
        error: 'method not found',
      }),
    },
  });
  assert.strictEqual(fallbackProto.summary.source, 'fallback');
  assert.strictEqual(fallbackProto.summary.online, false);
  assert.strictEqual(fallbackProto.summary.mcpIpcEndpoint, '127.0.0.1:47299');
  assert.strictEqual(fallbackProto.networkProtocols.length, 5);
  assert.strictEqual(fallbackProto.assetFileProtocols.length, 11);

  const liveProto = await fetchProtocolReference({
    ipcPort: 47291,
    deps: {
      fetchHealth: async () => makeHealth(true),
      callRpc: async (ns, method) => {
        assert.strictEqual(ns, 'system');
        assert.strictEqual(method, 'protocolInfo');
        return {
          ok: true,
          durationMs: 3,
          status: 200,
          serverUrl: 'http://127.0.0.1:48000',
          result: {
            httpBase: 'http://127.0.0.1:48000',
            wsUrl: 'ws://127.0.0.1:48000/ws',
            activeVault: '/vaults/live',
            methodsCount: 88,
            version: '2.0.0',
          },
        };
      },
    },
  });
  assert.strictEqual(liveProto.summary.source, 'live');
  assert.strictEqual(liveProto.summary.online, true);
  assert.strictEqual(liveProto.summary.httpRpcUrl, 'http://127.0.0.1:48000/rpc');
  assert.strictEqual(liveProto.summary.wsUrl, 'ws://127.0.0.1:48000/ws');
  assert.strictEqual(liveProto.summary.activeVault, '/vaults/live');
  assert.strictEqual(liveProto.summary.methodsCount, 88);
  assert.ok(
    liveProto.networkProtocols[0].example.includes('http://127.0.0.1:48000/rpc'),
    'Live overlay should update curl example URL'
  );

  // 3. restorePendingPages: ackSessionRestore MUST execute BEFORE any command, and isolate per-command errors
  const callOrder: string[] = [];
  let pendingFlag = true;
  const coordinator = new SessionRestoreCoordinator({
    callRpc: async (ns, method): Promise<GatewayRpcCallResult> => {
      callOrder.push(`rpc:${ns}.${method}`);
      if (ns === 'system' && method === 'getSessionSnapshot') {
        return {
          ok: true,
          durationMs: 1,
          status: 200,
          serverUrl: 'http://127.0.0.1:47290',
          result: {
            pendingRestore: pendingFlag,
            pages: [
              { id: 'p1', command: 'unimap.open', args: ['/vault/a.um'] },
              { id: 'p2', command: 'broken.cmd', args: [] },
              { id: 'p3', command: 'uniconsole.open', args: [] },
            ],
          },
        };
      }
      if (ns === 'system' && method === 'ackSessionRestore') {
        pendingFlag = false;
        return { ok: true, durationMs: 1, status: 200, serverUrl: 'http://127.0.0.1:47290', result: { ok: true } };
      }
      return { ok: false, durationMs: 1, status: 404, serverUrl: 'http://127.0.0.1:47290', error: 'unknown' };
    },
    executeCommand: async (cmd, ...args) => {
      callOrder.push(`cmd:${cmd}:${JSON.stringify(args)}`);
      if (cmd === 'broken.cmd') {
        throw new Error('simulated command failure');
      }
    },
  });

  const firstRestore = await coordinator.restorePendingPages();
  assert.strictEqual(firstRestore.skipped, false);
  assert.strictEqual(firstRestore.restoredCount, 2, 'Two healthy commands should succeed despite one failing');
  assert.strictEqual(firstRestore.errors?.length, 1);
  assert.deepStrictEqual(callOrder, [
    'rpc:system.getSessionSnapshot',
    'rpc:system.ackSessionRestore',
    'cmd:unimap.open:["/vault/a.um"]',
    'cmd:broken.cmd:[]',
    'cmd:uniconsole.open:[]',
  ]);

  // Loop prevention: second call sees pendingRestore === false and skips without executing any command
  callOrder.length = 0;
  const secondRestore = await coordinator.restorePendingPages();
  assert.strictEqual(secondRestore.skipped, true);
  assert.strictEqual(secondRestore.restoredCount, 0);
  assert.deepStrictEqual(callOrder, ['rpc:system.getSessionSnapshot']);

  // 4. safeSaveAndRestart end-to-end sequence
  const restartLog: string[] = [];
  let healthCalls = 0;
  let restartPending = false;
  const restartCoord = new SessionRestoreCoordinator({
    callRpc: async (ns, method): Promise<GatewayRpcCallResult> => {
      restartLog.push(`rpc:${ns}.${method}`);
      if (method === 'prepareShutdown') {
        restartPending = true;
        return { ok: true, durationMs: 2, status: 200, serverUrl: 'http://127.0.0.1:47290', result: { ok: true } };
      }
      if (method === 'getSessionSnapshot') {
        return {
          ok: true,
          durationMs: 1,
          status: 200,
          serverUrl: 'http://127.0.0.1:47290',
          result: {
            pendingRestore: restartPending,
            pages: [{ id: 'p1', command: 'uniconsole.open', args: [] }],
          },
        };
      }
      if (method === 'ackSessionRestore') {
        restartPending = false;
        return { ok: true, durationMs: 1, status: 200, serverUrl: 'http://127.0.0.1:47290', result: { ok: true } };
      }
      return { ok: false, durationMs: 1, status: 404, serverUrl: 'http://127.0.0.1:47290' };
    },
    fetchHealth: async () => {
      healthCalls += 1;
      restartLog.push(`health:${healthCalls}`);
      return makeHealth(healthCalls >= 2);
    },
    executeCommand: async (cmd) => {
      restartLog.push(`cmd:${cmd}`);
    },
    sleep: async () => {},
    healthTimeoutMs: 5000,
    healthPollIntervalMs: 10,
  });

  let monitorReconnected = false;
  const restartRes = await restartCoord.safeSaveAndRestart(
    {
      runPreset: async (presetId): Promise<CliRunRecord> => {
        restartLog.push(`cli:${presetId}`);
        return {
          id: 'run-1',
          commandDisplay: 'ue restart',
          argv: ['restart'],
          presetId,
          startedAt: Date.now(),
          endedAt: Date.now(),
          durationMs: 15,
          exitCode: 0,
          ok: true,
          stdout: 'restarted',
          stderr: '',
        };
      },
    },
    {
      reconnect: () => {
        monitorReconnected = true;
        restartLog.push('monitor:reconnect');
      },
    }
  );

  assert.strictEqual(restartRes.ok, true);
  assert.strictEqual(restartRes.prepared, true);
  assert.strictEqual(restartRes.restarted, true);
  assert.strictEqual(restartRes.healthReady, true);
  assert.strictEqual(restartRes.restoredCount, 1);
  assert.strictEqual(monitorReconnected, true);
  assert.deepStrictEqual(restartLog, [
    'rpc:system.prepareShutdown',
    'cli:lifecycle.restart',
    'health:1',
    'health:2',
    'monitor:reconnect',
    'rpc:system.getSessionSnapshot',
    'rpc:system.ackSessionRestore',
    'cmd:uniconsole.open',
  ]);

  // 5. attachToMonitor: triggers restore on WS reconnect after system.shutdown-prepare
  let eventCb: ((ev: RpcMonitorEvent) => void) | undefined;
  let statsCb: ((stats: RpcMonitorStats) => void) | undefined;
  let wsRestored = 0;

  const wsCoord = new SessionRestoreCoordinator({
    callRpc: async (_ns, method): Promise<GatewayRpcCallResult> => {
      if (method === 'getSessionSnapshot') {
        return {
          ok: true,
          durationMs: 1,
          status: 200,
          serverUrl: 'http://127.0.0.1:47290',
          result: { pendingRestore: true, pages: [{ command: 'uniconsole.open', args: [] }] },
        };
      }
      return { ok: true, durationMs: 1, status: 200, serverUrl: 'http://127.0.0.1:47290', result: { ok: true } };
    },
    executeCommand: async () => {
      wsRestored += 1;
    },
  });

  const sub = wsCoord.attachToMonitor({
    onEvent: (cb) => {
      eventCb = cb;
      return () => {
        eventCb = undefined;
      };
    },
    onStats: (cb) => {
      statsCb = cb;
      return () => {
        statsCb = undefined;
      };
    },
  });

  const baseStats: RpcMonitorStats = {
    connected: true,
    paused: false,
    serverUrl: 'http://127.0.0.1:47290',
    wsUrl: 'ws://127.0.0.1:47290/ws',
    totalEvents: 1,
    rpcCount: 0,
    errorCount: 0,
    eventsPerMin: 1,
    byNamespace: {},
    bufferSize: 1,
    maxBufferSize: 300,
  };

  eventCb!({
    id: 'ev-1',
    ts: Date.now(),
    type: 'system.shutdown-prepare',
    ns: 'system',
    method: 'shutdown-prepare',
    client: 'server',
    ok: true,
    summary: 'shutdown prepare',
  });
  // Still connected -> should NOT restore yet
  statsCb!({ ...baseStats, connected: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(wsRestored, 0, 'Should wait for disconnect + reconnect before restoring');

  // Disconnect then reconnect -> should restore once
  statsCb!({ ...baseStats, connected: false });
  statsCb!({ ...baseStats, connected: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(wsRestored, 1, 'WS reconnect after system.shutdown-prepare should trigger restore');
  sub.dispose();

  // 6. registerOpenPage / unregisterOpenPage best-effort behavior
  const regOk = await registerOpenPage(
    { id: 'uniconsole.dashboard', title: 'UniConsole', command: 'uniconsole.open' },
    {
      callRpc: async () => ({
        ok: true,
        durationMs: 1,
        status: 200,
        serverUrl: 'http://127.0.0.1:47290',
        result: { ok: true },
      }),
    }
  );
  assert.strictEqual(regOk, true);
  const unregFallback = await unregisterOpenPage('uniconsole.dashboard', {
    callRpc: async () => {
      throw new Error('offline');
    },
  });
  assert.strictEqual(unregFallback, false);

  console.log('[Test] SessionOps & Protocol Reference Tests Passed!');
}
