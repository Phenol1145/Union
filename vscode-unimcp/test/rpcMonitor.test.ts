import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  RpcMonitor,
  buildCumulativeStats,
  buildFrequencySeries,
  callGatewayRpc,
  fetchGatewayHealth,
  filterRpcEvents,
  normalizeClientName,
  readServerTailLogs,
  recordEventIntoBucket,
  type RpcMonitorEvent,
  type RpcTimeBucket,
} from '../src/console/rpcMonitor';

export async function runRpcMonitorTests(): Promise<void> {
  console.log('[Test] Running RpcMonitor Tests...');

  // 1. Ring buffer & stats aggregation
  let fakeNow = 1_700_000_000_000;
  const monitor = new RpcMonitor({
    maxBufferSize: 10,
    nowFn: () => fakeNow,
  });

  for (let i = 0; i < 15; i += 1) {
    fakeNow += 1000;
    monitor.ingestRawEvent({
      type: 'rpc',
      ns: i % 2 === 0 ? 'vault' : 'db',
      method: `op_${i}`,
      ok: i % 5 !== 0,
      client: 'test-client',
      error: i % 5 === 0 ? `boom_${i}` : undefined,
      ts: fakeNow,
    });
  }

  const buffered = monitor.getEvents();
  assert.strictEqual(buffered.length, 10, 'Ring buffer should cap at maxBufferSize=10');
  assert.strictEqual(buffered[0].method, 'op_5', 'Oldest retained event should be op_5');
  assert.strictEqual(buffered[9].method, 'op_14', 'Newest retained event should be op_14');

  const stats = monitor.getStats();
  assert.strictEqual(stats.totalEvents, 15, 'totalEvents should track all ingested events');
  assert.strictEqual(stats.rpcCount, 15, 'rpcCount should match rpc events');
  assert.strictEqual(stats.errorCount, 3, 'errorCount should match failed events (0, 5, 10)');
  assert.strictEqual(stats.eventsPerMin, 15, 'All 15 events occurred within 60s window');
  assert.strictEqual(stats.byNamespace.vault, 8, 'vault namespace count should be 8');
  assert.strictEqual(stats.byNamespace.db, 7, 'db namespace count should be 7');

  // 2. Rolling 60s eventsPerMin decay
  fakeNow += 61_000;
  assert.strictEqual(monitor.getStats().eventsPerMin, 0, 'eventsPerMin should decay after 60s');

  // 3. Filtering (namespace, status, keyword)
  const vaultOnly = filterRpcEvents(buffered, { ns: 'vault' });
  assert.ok(vaultOnly.every((e) => e.ns === 'vault'), 'Namespace filter should keep only vault');

  const errsOnly = filterRpcEvents(buffered, { status: 'err' });
  assert.strictEqual(errsOnly.length, 2, 'Error filter should match op_5 and op_10 in buffer');
  assert.ok(errsOnly.every((e) => !e.ok), 'Error filter should keep only failed events');

  const kwMatch = filterRpcEvents(buffered, { keyword: 'boom_10' });
  assert.strictEqual(kwMatch.length, 1, 'Keyword filter should match error summary');
  assert.strictEqual(kwMatch[0].method, 'op_10');

  // 4. Pause / Resume & Clear
  monitor.pause();
  assert.strictEqual(monitor.isPaused(), true);
  const dropped = monitor.ingestRawEvent({ type: 'rpc', ns: 'server', method: 'info', ok: true });
  assert.strictEqual(dropped, null, 'Paused monitor should drop incoming events');
  assert.strictEqual(monitor.getStats().totalEvents, 15);

  monitor.resume();
  assert.strictEqual(monitor.isPaused(), false);
  const accepted = monitor.ingestRawEvent({ type: 'hello', clients: 2 });
  assert.ok(accepted !== null && accepted.type === 'hello');
  assert.strictEqual(monitor.getStats().totalEvents, 16);

  monitor.clear();
  assert.strictEqual(monitor.getEvents().length, 0);
  assert.strictEqual(monitor.getStats().totalEvents, 0);
  assert.strictEqual(monitor.getStats().errorCount, 0);

  // 5. readServerTailLogs
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uniconsole-log-'));
  const logPath = path.join(tmpDir, 'server-port-47290.log');
  const sampleLines = Array.from({ length: 25 }, (_, i) => `line-${i + 1}`);
  await fs.writeFile(logPath, `${sampleLines.join('\n')}\n`, 'utf8');

  const tail = await readServerTailLogs(10, { logFile: logPath });
  assert.strictEqual(tail.ok, true);
  assert.strictEqual(tail.lines.length, 10);
  assert.strictEqual(tail.lines[0], 'line-16');
  assert.strictEqual(tail.lines[9], 'line-25');
  assert.strictEqual(tail.truncated, true);

  const missing = await readServerTailLogs(10, { logFile: path.join(tmpDir, 'nope.log') });
  assert.strictEqual(missing.ok, false);
  assert.ok(missing.error && missing.error.length > 0);
  await fs.rm(tmpDir, { recursive: true, force: true });

  // 6. callGatewayRpc & fetchGatewayHealth with mock fetch
  const mockFetch: typeof fetch = (async (url: string | URL) => {
    const s = String(url);
    if (s.endsWith('/health')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          service: 'uniengine',
          version: '1.2.3',
          vaultName: 'demo-vault',
          methods: ['server.info', 'vault.list', 'db.query'],
          ts: 123456,
        }),
      } as unknown as Response;
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: '1', ns: 'server', method: 'info', ok: true, result: { pong: true }, durationMs: 4 }),
    } as unknown as Response;
  }) as typeof fetch;

  const health = await fetchGatewayHealth({ fetchFn: mockFetch, serverUrl: 'http://127.0.0.1:47290' });
  assert.strictEqual(health.online, true);
  assert.strictEqual(health.methodsCount, 3);
  assert.strictEqual(health.port, 47290);

  const rpcOk = await callGatewayRpc('server', 'info', '{"verbose":true}', {
    fetchFn: mockFetch,
    serverUrl: 'http://127.0.0.1:47290',
  });
  assert.strictEqual(rpcOk.ok, true);
  assert.deepStrictEqual(rpcOk.result, { pong: true });

  const rpcBadJson = await callGatewayRpc('server', 'info', '{bad json', {
    fetchFn: mockFetch,
    serverUrl: 'http://127.0.0.1:47290',
  });
  assert.strictEqual(rpcBadJson.ok, false);
  assert.ok(rpcBadJson.error?.includes('Invalid JSON'));

  // 7. Client ID hex-suffix normalization
  assert.strictEqual(normalizeClientName('vscode-unistorage-675ce13b'), 'vscode-unistorage');
  assert.strictEqual(normalizeClientName('vscode-unimcp-A1B2C3D4'), 'vscode-unimcp');
  assert.strictEqual(normalizeClientName('vscode-uniconsole'), 'vscode-uniconsole');
  assert.strictEqual(normalizeClientName('test-client'), 'test-client');
  assert.strictEqual(normalizeClientName(''), '-');

  // 8. buildFrequencySeries across dimensions & time windows (60s / 120s / 300s)
  const baseTs = 1_700_001_000_000;
  const buckets = new Map<number, RpcTimeBucket>();
  const sampleEvents: RpcMonitorEvent[] = [
    { id: 'e1', ts: baseTs - 2000, type: 'rpc', ns: 'storage', method: 'read', client: 'vscode-unistorage-675ce13b', ok: true, durationMs: 10, summary: 'read' },
    { id: 'e2', ts: baseTs - 2000, type: 'rpc', ns: 'storage', method: 'write', client: 'vscode-unistorage-deadbeef', ok: false, durationMs: 30, error: 'io', summary: 'ERR: io' },
    { id: 'e3', ts: baseTs - 1000, type: 'rpc', ns: 'vault', method: 'list', client: 'vscode-unimap-1234abcd', ok: true, durationMs: 20, summary: 'list' },
    { id: 'e4', ts: baseTs, type: 'manager.updated', ns: 'manager', method: 'updated', client: 'server', ok: true, summary: 'updated' },
    { id: 'e5', ts: baseTs, type: 'rpc', ns: 'storage', method: 'read', client: 'vscode-unistorage-675ce13b', ok: true, durationMs: 50, summary: 'read' },
    // Older event inside 120s window but outside 60s window
    { id: 'e6', ts: baseTs - 90_000, type: 'search.event', ns: 'search', method: 'event', client: 'server', ok: true, summary: 'search' },
    // Older event inside 300s window but outside 120s window
    { id: 'e7', ts: baseTs - 200_000, type: 'vault-switched', ns: 'gateway', method: 'vault-switched', client: 'server', ok: true, summary: 'vault' },
  ];
  for (const ev of sampleEvents) {
    recordEventIntoBucket(buckets, ev, baseTs);
  }

  const sTotal60 = buildFrequencySeries(buckets, baseTs, { windowSec: 60, groupBy: 'total' });
  assert.strictEqual(sTotal60.timestamps.length, 60);
  assert.strictEqual(sTotal60.series.length, 1);
  assert.strictEqual(sTotal60.totalInWindow, 5);
  assert.strictEqual(sTotal60.maxY, 2);
  assert.strictEqual(sTotal60.series[0].current, 2);
  assert.strictEqual(sTotal60.series[0].peak, 2);
  assert.strictEqual(sTotal60.avgPerSec, 5 / 60);

  const sTotal120 = buildFrequencySeries(buckets, baseTs, { windowSec: 120, groupBy: 'total' });
  assert.strictEqual(sTotal120.timestamps.length, 120);
  assert.strictEqual(sTotal120.totalInWindow, 6);

  const sTotal300 = buildFrequencySeries(buckets, baseTs, { windowSec: 300, groupBy: 'total' });
  assert.strictEqual(sTotal300.timestamps.length, 300);
  assert.strictEqual(sTotal300.totalInWindow, 7);

  const sNs = buildFrequencySeries(buckets, baseTs, { windowSec: 60, groupBy: 'ns' });
  assert.strictEqual(sNs.series[0].key, 'storage');
  assert.strictEqual(sNs.series[0].total, 3);
  assert.strictEqual(sNs.series[0].peak, 2);

  const sClient = buildFrequencySeries(buckets, baseTs, { windowSec: 60, groupBy: 'client' });
  assert.strictEqual(sClient.series[0].key, 'vscode-unistorage', 'Client IDs with -8hex suffix should aggregate together');
  assert.strictEqual(sClient.series[0].total, 3);

  const sMethod = buildFrequencySeries(buckets, baseTs, { windowSec: 60, groupBy: 'method', topN: 2 });
  assert.strictEqual(sMethod.series.length, 2, 'topN should cap returned series');
  assert.strictEqual(sMethod.series[0].key, 'storage.read');
  assert.strictEqual(sMethod.series[0].total, 2);

  const sType = buildFrequencySeries(buckets, baseTs, { windowSec: 60, groupBy: 'type' });
  assert.strictEqual(sType.series[0].key, 'rpc');
  assert.strictEqual(sType.series[0].total, 4);
  assert.strictEqual(sType.series[1].key, 'manager.updated');
  assert.strictEqual(sType.series[1].total, 1);

  const sStatus = buildFrequencySeries(buckets, baseTs, { windowSec: 60, groupBy: 'status' });
  assert.strictEqual(sStatus.series[0].key, 'ok');
  assert.strictEqual(sStatus.series[0].total, 4);
  assert.strictEqual(sStatus.series[1].key, 'error');
  assert.strictEqual(sStatus.series[1].total, 1);

  // 9. buildCumulativeStats sorting, share %, error counts, avg duration
  const cumByNs = buildCumulativeStats(sampleEvents, 'ns', baseTs);
  assert.strictEqual(cumByNs[0].key, 'storage');
  assert.strictEqual(cumByNs[0].totalCount, 3);
  assert.strictEqual(cumByNs[0].errorCount, 1);
  assert.strictEqual(cumByNs[0].totalDurationMs, 90);
  assert.strictEqual(cumByNs[0].avgDurationMs, 30);
  assert.strictEqual(cumByNs[0].sharePct, 42.9);

  const cumByClient = buildCumulativeStats(sampleEvents, 'client', baseTs);
  assert.strictEqual(cumByClient[0].key, 'server');
  assert.strictEqual(cumByClient[0].totalCount, 3);
  assert.strictEqual(cumByClient[1].key, 'vscode-unistorage');
  assert.strictEqual(cumByClient[1].totalCount, 3);
  assert.strictEqual(cumByClient[1].avgDurationMs, 30);

  const cumByStatus = buildCumulativeStats(sampleEvents, 'status', baseTs);
  assert.strictEqual(cumByStatus[0].key, 'ok');
  assert.strictEqual(cumByStatus[0].totalCount, 6);
  assert.strictEqual(cumByStatus[1].key, 'error');
  assert.strictEqual(cumByStatus[1].totalCount, 1);

  // 10. Live RpcMonitor time-series + cumulative tracking & clear() reset
  let liveNow = 1_700_002_000_000;
  const liveMon = new RpcMonitor({ nowFn: () => liveNow });
  liveMon.ingestRawEvent({ type: 'rpc', ns: 'storage', method: 'get', client: 'vscode-unistorage-1122aabb', ok: true, durationMs: 12, ts: liveNow });
  liveMon.ingestRawEvent({ type: 'rpc', ns: 'storage', method: 'get', client: 'vscode-unistorage-3344ccdd', ok: false, durationMs: 28, error: 'fail', ts: liveNow });
  const snap = liveMon.getChartSnapshot({ windowSec: 60, chartGroupBy: 'client', cumGroupBy: 'method' }, liveNow);
  assert.strictEqual(snap.currentRatePerSec, 2);
  assert.strictEqual(snap.peakRatePerSec, 2);
  assert.strictEqual(snap.totalCumulative, 2);
  assert.strictEqual(snap.series.series[0].key, 'vscode-unistorage');
  assert.strictEqual(snap.cumulative[0].key, 'storage.get');
  assert.strictEqual(snap.cumulative[0].avgDurationMs, 20);
  assert.strictEqual(snap.cumulative[0].errorCount, 1);

  liveMon.clear();
  const clearedSnap = liveMon.getChartSnapshot({ windowSec: 60, chartGroupBy: 'total', cumGroupBy: 'type' }, liveNow);
  assert.strictEqual(clearedSnap.totalCumulative, 0);
  assert.strictEqual(clearedSnap.series.totalInWindow, 0);
  assert.strictEqual(clearedSnap.cumulative.length, 0);
  liveMon.dispose();

  monitor.dispose();
  console.log('[Test] RpcMonitor Tests Passed!');
}
