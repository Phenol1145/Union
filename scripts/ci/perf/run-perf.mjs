#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const perfDir = dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = resolve(perfDir, '..', '..', '..');
export const DEFAULT_BASELINES_PATH = join(perfDir, 'baselines.json');
export const BENCHMARK_SPEC_VERSION = 1;
export const SUPPORTED_PLATFORMS = Object.freeze(['macos-arm64', 'linux-x64', 'windows-x64']);

export function detectPerfPlatform(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin' && arch === 'arm64') return 'macos-arm64';
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  if (platform === 'win32' && arch === 'x64') return 'windows-x64';
  const osName = platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : platform;
  return `${osName}-${arch}`;
}

export function sanitizePerfText(input, extraPaths = []) {
  let out = String(input ?? '');
  const home = os.homedir();
  const replacements = [
    [home, '<HOME>'],
    [home.replaceAll('\\', '/'), '<HOME>'],
    ...extraPaths
      .filter(Boolean)
      .flatMap(p => [
        [String(p), '<WORKSPACE>'],
        [String(p).replaceAll('\\', '/'), '<WORKSPACE>'],
      ]),
  ];
  for (const [needle, label] of replacements) {
    if (needle && needle.length > 1) {
      out = out.split(needle).join(label);
    }
  }
  out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');
  out = out.replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_GH_TOKEN]');
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  out = out.replace(/\b(token|password|passwd|secret|api[_-]?key)(\s*[:=]\s*)(["']?)[^\s"',;]{6,}\3/gi, '$1$2[REDACTED]');
  return out;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) {
        sorted[key] = canonicalize(value[key]);
      }
    }
    return sorted;
  }
  return value;
}

export function computePerfReportDigest(report) {
  const clone = { ...report };
  delete clone.reportSha256;
  const serialized = JSON.stringify(canonicalize(clone));
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

function roundNum(n, digits = 3) {
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

export function computeQuantile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  if (sortedValues.length === 1) return sortedValues[0];
  const idx = (sortedValues.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedValues[lo];
  const weight = idx - lo;
  return sortedValues[lo] * (1 - weight) + sortedValues[hi] * weight;
}

export function computeStats(rawValues) {
  const values = rawValues.map(Number).filter(Number.isFinite);
  if (values.length === 0) {
    return {
      samples: 0,
      min: 0,
      max: 0,
      mean: 0,
      median: 0,
      p50: 0,
      p95: 0,
      p99: 0,
      stddev: 0,
      variance: 0,
      cv: 0,
    };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const variance = sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n;
  const stddev = Math.sqrt(variance);
  const p50 = computeQuantile(sorted, 0.5);
  const p95 = computeQuantile(sorted, 0.95);
  const p99 = computeQuantile(sorted, 0.99);
  return {
    samples: n,
    min: roundNum(sorted[0]),
    max: roundNum(sorted[n - 1]),
    mean: roundNum(mean),
    median: roundNum(p50),
    p50: roundNum(p50),
    p95: roundNum(p95),
    p99: roundNum(p99),
    stddev: roundNum(stddev),
    variance: roundNum(variance),
    cv: mean > 0 ? roundNum(stddev / mean, 4) : 0,
  };
}

function captureMemory(labelStart) {
  const mu = process.memoryUsage();
  if (!labelStart) {
    return {
      rssStartBytes: mu.rss,
      heapUsedStartBytes: mu.heapUsed,
      heapTotalStartBytes: mu.heapTotal,
      rssPeakBytes: mu.rss,
    };
  }
  return {
    rssStartBytes: labelStart.rssStartBytes,
    rssEndBytes: mu.rss,
    rssPeakBytes: Math.max(labelStart.rssPeakBytes, mu.rss),
    rssDeltaBytes: mu.rss - labelStart.rssStartBytes,
    heapUsedStartBytes: labelStart.heapUsedStartBytes,
    heapUsedEndBytes: mu.heapUsed,
    heapUsedDeltaBytes: mu.heapUsed - labelStart.heapUsedStartBytes,
  };
}

async function runWithConcurrency(count, concurrency, worker) {
  const results = new Array(count);
  let cursor = 0;
  async function next() {
    while (cursor < count) {
      const idx = cursor++;
      results[idx] = await worker(idx);
    }
  }
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(1, count)) }, () => next());
  await Promise.all(workers);
  return results;
}

function resolveCommitSha(cwd, explicitSha) {
  if (explicitSha) return explicitSha;
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  const res = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
  if (res.status === 0 && res.stdout.trim()) return res.stdout.trim();
  return 'unknown';
}

function ensureFrontendServicesBuilt(repoRoot) {
  const servicesDir = join(repoRoot, 'vscode-union', 'src', 'services');
  const distFile = join(servicesDir, 'dist', 'frontendServices.js');
  if (existsSync(distFile)) return distFile;
  const req = createRequire(join(repoRoot, 'package.json'));
  const tscBin = req.resolve('typescript/bin/tsc');
  const tsconfigPath = join(servicesDir, 'tsconfig.services.json');
  const compile = spawnSync(process.execPath, [tscBin, '-p', tsconfigPath], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 60000,
  });
  if (compile.status !== 0) {
    throw new Error(`Failed to compile vscode-union services:\n${compile.stdout}\n${compile.stderr}`);
  }
  return distFile;
}

function createSyntheticGatewayFixtures(rootDir) {
  const stateDir = join(rootDir, 'state');
  const dataId = 'unidataengine';
  const flowId = 'uniflowengine';
  const runtime = (id, version) => ({
    schemaVersion: 1,
    kind: 'runtime',
    id,
    host: id,
    version,
    platforms: ['*'],
    dependencies: {},
    conflicts: [],
    operations: [],
  });
  const deployment = id => {
    const method = id === dataId ? 'edit' : 'run';
    const provider = `perf.${id}`;
    return {
      id,
      autoStart: true,
      approved: [
        {
          ...runtime(provider, '1.0.0'),
          host: id,
          kind: 'plugin',
          operations: [
            {
              id: `${method}.v1`,
              contractVersion: '1.0.0',
              ns: 'demo',
              method,
              permissions: ['read'],
              entries: ['workflow'],
              mode: 'sync',
              provider,
              input: { type: 'object', properties: {} },
              output: { type: 'string' },
            },
          ],
        },
      ],
    };
  };

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const packages = [];
  const files = {};
  for (const id of [dataId, flowId]) {
    const bytes = Buffer.from(
      'export function createPlugins({approved,options}) {' +
        'if(!options.dataRoot) throw Error("missing data root");' +
        'return approved.map(manifest=>({manifest,setup:()=>()=>"1.0.0"}))}\n' +
        'export function probe(){return {library:true}}',
    );
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    packages.push({
      manifest: runtime(id, '1.0.0'),
      files: [{ executable: true, size: bytes.length, path: 'bin/entry.mjs', sha256 }],
    });
    files[sha256] = bytes.toString('base64');
  }
  const payload = JSON.stringify({ version: 1, packages });
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64');
  const bundleBytes = Buffer.from(JSON.stringify({ catalog: { publisher: 'perf-test', payload, signature }, files }));
  const offlinePath = join(rootDir, 'bundle.json');
  const config = {
    keys: { 'perf-test': publicKey.export({ type: 'spki', format: 'pem' }) },
    engines: [deployment(dataId), deployment(flowId)],
    offline: offlinePath,
  };
  const configFile = join(rootDir, 'config.json');
  writeFileSync(offlinePath, bundleBytes);
  writeFileSync(configFile, JSON.stringify(config));
  return { stateDir, configFile, config, dataId, flowId };
}

export async function benchUniGatewayStartup({ repoRoot }) {
  const { startDaemon, stopDaemon } = await import(
    pathToFileURL(join(repoRoot, 'packages/gateway-console/src/index.mjs')).href
  );
  const { validateManagementStatusPayload } = await import(
    pathToFileURL(join(repoRoot, 'packages/platform-contracts/dist/index.js')).href
  );

  const memStart = captureMemory();
  const root = mkdtempSync(join(os.tmpdir(), 'union-perf-gw-'));
  try {
    const { stateDir, configFile, dataId, flowId } = createSyntheticGatewayFixtures(root);

    // 1. Cold start -> /health ready
    const coldT0 = performance.now();
    const daemon = await startDaemon({ stateDir, configFile });
    const healthRes = await fetch(`${daemon.origin}/health`);
    const healthJson = await healthRes.json();
    const coldStartMs = roundNum(performance.now() - coldT0);
    if (healthRes.status !== 200) {
      throw new Error(`UniGateway /health returned ${healthRes.status}`);
    }
    validateManagementStatusPayload(healthJson);

    // Install & verify dual-engine readiness via running daemon /manage API
    const secret = JSON.parse(readFileSync(join(stateDir, 'console.json'), 'utf8')).secret;
    const manageCall = async (action, args = []) => {
      const res = await fetch(`${daemon.origin}/manage`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${secret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action, args }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(`Daemon /manage ${action} failed (${res.status}): ${JSON.stringify(body)}`);
      }
      return body;
    };

    const engineT0 = performance.now();
    const plan = await manageCall('plan', ['install', `${dataId}@1.0.0`, `${flowId}@1.0.0`]);
    const applied = await manageCall('apply', [plan.id]);
    if (!applied.engines || applied.engines.length < 2 || applied.engines.some(e => e.status !== 'ready')) {
      throw new Error(`Dual-engine install failed: ${JSON.stringify(applied)}`);
    }
    const dualEngineReadyMs = roundNum(performance.now() - engineT0);
    await stopDaemon(stateDir);

    // 2. Warm start -> /health ready
    const warmStartSamples = [];
    const warmRuns = 3;
    let activeDaemon = null;
    for (let i = 0; i < warmRuns; i++) {
      const t0 = performance.now();
      activeDaemon = await startDaemon({ stateDir, configFile });
      const res = await fetch(`${activeDaemon.origin}/health`);
      const body = await res.json();
      validateManagementStatusPayload(body);
      warmStartSamples.push(performance.now() - t0);
      if (i < warmRuns - 1) {
        await stopDaemon(stateDir);
        activeDaemon = null;
      }
    }

    // 3. Concurrent /health readiness latency while daemon is live
    const warmup = 5;
    const samples = 20;
    const concurrency = 4;
    await runWithConcurrency(warmup, concurrency, async () => {
      const r = await fetch(`${activeDaemon.origin}/health`);
      await r.json();
    });
    const healthLatencies = await runWithConcurrency(samples, concurrency, async () => {
      const t0 = performance.now();
      const r = await fetch(`${activeDaemon.origin}/health`);
      if (r.status !== 200) throw new Error(`/health status ${r.status}`);
      await r.json();
      return performance.now() - t0;
    });

    await stopDaemon(stateDir);
    const memory = captureMemory(memStart);
    const warmStartStats = computeStats(warmStartSamples);
    const healthLatencyStats = computeStats(healthLatencies);

    return {
      scenario: 'unigateway-startup',
      config: { warmup, samples, concurrency, warmStartRuns: warmRuns },
      coldStartMs,
      dualEngineReadyMs,
      warmStartMs: warmStartStats.median,
      warmStartStats,
      healthLatencyStats,
      memory,
      metrics: {
        coldStartMs,
        warmStartMs: warmStartStats.median,
        dualEngineReadyMs,
        healthP95Ms: healthLatencyStats.p95,
        rssDeltaBytes: memory.rssDeltaBytes,
      },
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function benchUniDataEngineThroughput({ repoRoot }) {
  const { createEngineHost } = await import(pathToFileURL(join(repoRoot, 'packages/engine-host/dist/index.js')).href);
  const { createGateway } = await import(pathToFileURL(join(repoRoot, 'packages/unigateway/src/index.mjs')).href);
  const { createEngineKernels } = await import(pathToFileURL(join(repoRoot, 'packages/uniengine/dist/kernels/index.js')).href);
  const { createStoragePlugin, ResourceIndex, storageManifest } = await import(
    pathToFileURL(join(repoRoot, 'packages/uniengine/dist/storage/index.js')).href
  );
  const { createTensorPlugin, KernelDatasetStore, tensorManifest } = await import(
    pathToFileURL(join(repoRoot, 'packages/uniengine/dist/dataset/index.js')).href
  );
  const { createGraphPlugin, graphManifest } = await import(
    pathToFileURL(join(repoRoot, 'packages/uniengine/dist/db/index.js')).href
  );
  const { compileUnique, openUnique } = await import(
    pathToFileURL(join(repoRoot, 'packages/uniengine/dist/product/index.js')).href
  );

  const memStart = captureMemory();
  const root = mkdtempSync(join(os.tmpdir(), 'union-perf-data-'));
  const vaultRoot = join(root, 'vault');
  mkdirSync(vaultRoot, { recursive: true });
  const dbPath = join(root, 'data.sqlite');
  const workspace = 'perf-data-ws';
  const actor = { userId: 'perf-user', workspaceId: workspace };
  const approved = [storageManifest, graphManifest, tensorManifest];
  const gateway = createGateway({ approved });
  const host = createEngineHost({ id: 'unidataengine', approved, gateway });
  let kernels = createEngineKernels({ vaultRoot, dbPath });

  try {
    const store = new KernelDatasetStore(kernels);
    const authorize = req => req.userId === actor.userId && req.workspaceId === workspace;
    const index = new ResourceIndex({ workspace, vaultRoot, db: kernels.db, authorize });
    const resolveCell = (_, choice) => store.tensors.resolve(choice);

    const coldT0 = performance.now();
    await host.start([
      createStoragePlugin(index),
      createTensorPlugin({ workspace, store, authorize }),
      createGraphPlugin({
        workspace,
        db: kernels.db,
        authorize,
        resolveSelection: (who, choice) => index.select(who, choice),
        resolveCell,
        authorizeCell: authorize,
      }),
    ]);
    for (const op of approved.flatMap(m => m.operations)) {
      if (!op.permissions.includes('local-admin')) {
        gateway.grant({ ...actor, id: op.id, operationId: op.id, permissions: op.permissions });
      }
    }
    const session = gateway.open({ ...actor, entry: 'workflow' });
    const call = (ns, method, params, extra = {}) => session.call({ ns, method, params, ...extra });
    const coldInitMs = roundNum(performance.now() - coldT0);

    // Seed tensor + graph item for query/followCell benchmarks
    const seeded = await call('storage.resources', 'ingestWeb', {
      url: 'https://example.invalid/perf-seed',
      html: '<title>PerfSeed</title><body><p>union performance benchmark seed alpha</p></body>',
    });
    const graphSeed = await call('abstract.graph', 'ingest', { id: seeded.id, revision: '1', fields: ['body'] });
    const bodyRef = graphSeed.fields[0].ref;
    store.save('tables', 'perf-tbl', {
      id: 'perf-tbl',
      name: 'perf-tbl',
      columns: [
        { id: 'code', name: 'code' },
        { id: 'ref', name: 'ref' },
      ],
      rows: [
        {
          id: 'r1',
          cells: { code: 'const x = 7;\n', ref: bodyRef },
          cellTypes: { code: { kind: 'code', language: 'js' } },
        },
      ],
    });
    const tensor = store.tensors.read('perf-tbl');
    const codePinned = tensor.ref(tensor.at(0, 0).id, 'pinned');
    const refLive = tensor.ref(tensor.at(0, 1).id, 'live');

    const warmup = 5;
    const writeSamples = 25;
    const querySamples = 30;
    const queryConcurrency = 4;

    // Warmup writes
    for (let i = 0; i < warmup; i++) {
      await call(
        'storage.resources',
        'storeText',
        {
          key: `warm-${i}`,
          title: `Warm ${i}`,
          body: `warmup payload ${i}`,
          expectedRevision: '',
        },
        { idempotencyKey: `perf-warm-${i}` },
      );
    }

    // Measured writes (storeText + abstract.graph.compose)
    const writeLatencies = [];
    const writeBatchT0 = performance.now();
    for (let i = 0; i < writeSamples; i++) {
      const t0 = performance.now();
      await call(
        'storage.resources',
        'storeText',
        {
          key: `perf-note-${i}`,
          title: `Perf Note ${i}`,
          body: `benchmark content item ${i} alpha`,
          expectedRevision: '',
        },
        { idempotencyKey: `perf-write-${i}` },
      );
      await call('abstract.graph', 'compose', {
        id: `perf-node-${i}`,
        revision: '1',
        expectedHead: '',
        contentJson: JSON.stringify({ v: 1, kind: 'value', type: 'text', value: `node-${i}` }),
      });
      writeLatencies.push(performance.now() - t0);
    }
    const writeTotalMs = performance.now() - writeBatchT0;
    const writeOpsPerSec = roundNum((writeSamples * 2) / (writeTotalMs / 1000), 2);

    // Warmup queries
    await runWithConcurrency(warmup, queryConcurrency, async () => {
      await call('storage.resources', 'search', { query: 'alpha' });
      await call('abstract.graph', 'followCell', { tensorId: refLive.tensorId, elementId: refLive.elementId });
    });

    // Measured concurrent queries (search + followCell)
    const queryBatchT0 = performance.now();
    const queryLatencies = await runWithConcurrency(querySamples, queryConcurrency, async i => {
      const t0 = performance.now();
      const hits = await call('storage.resources', 'search', { query: i % 2 === 0 ? 'alpha' : 'benchmark' });
      if (!Array.isArray(hits) || hits.length === 0) {
        throw new Error('Expected non-empty search result');
      }
      await call('abstract.graph', 'followCell', { tensorId: refLive.tensorId, elementId: refLive.elementId });
      return performance.now() - t0;
    });
    const queryTotalMs = performance.now() - queryBatchT0;
    const queryOpsPerSec = roundNum((querySamples * 2) / (queryTotalMs / 1000), 2);

    // Compile Unique & measure offline reopen latency
    const artifact = compileUnique(
      {
        target: 'um',
        cells: [codePinned, refLive],
        acceptedLosses: ['formula.source', 'page.layout', 'code.layout'],
      },
      {
        workspace,
        actor,
        resolveCell,
        authorize,
        authorizeGraph: authorize,
        resolveGraph: (_, pin) => ({ pin, content: kernels.pointer.typed.read(pin) }),
      },
    );
    await host.stop();
    kernels.dispose();

    const reopenSamples = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      const reopened = openUnique({ target: 'um', content: artifact.content });
      if (!reopened.values.length) throw new Error('Expected values on Unique reopen');
      reopenSamples.push(performance.now() - t0);
    }

    const memory = captureMemory(memStart);
    const writeStats = computeStats(writeLatencies);
    const queryStats = computeStats(queryLatencies);
    const reopenStats = computeStats(reopenSamples);

    return {
      scenario: 'unidataengine-throughput',
      config: { warmup, writeSamples, querySamples, queryConcurrency, reopenSamples: 10 },
      coldInitMs,
      writeStats,
      writeThroughputOpsPerSec: writeOpsPerSec,
      queryStats,
      queryThroughputOpsPerSec: queryOpsPerSec,
      reopenStats,
      memory,
      metrics: {
        writeP95Ms: writeStats.p95,
        writeThroughputOpsPerSec: writeOpsPerSec,
        queryP95Ms: queryStats.p95,
        queryThroughputOpsPerSec: queryOpsPerSec,
        reopenP95Ms: reopenStats.p95,
        rssDeltaBytes: memory.rssDeltaBytes,
      },
    };
  } finally {
    await host.stop().catch(() => {});
    gateway.close();
    if (!kernels.db.isClosed()) kernels.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}

export async function benchUniFlowEngineThroughput({ repoRoot }) {
  const { createEngineHost } = await import(pathToFileURL(join(repoRoot, 'packages/engine-host/dist/index.js')).href);
  const { createGateway, serveGateway } = await import(pathToFileURL(join(repoRoot, 'packages/unigateway/src/index.mjs')).href);
  const { createFlowPlugin, flowManifest, javascriptFlow } = await import(
    pathToFileURL(join(repoRoot, 'packages/uniflowengine/src/index.mjs')).href
  );
  const { createEngineKernels } = await import(pathToFileURL(join(repoRoot, 'packages/uniengine/dist/kernels/index.js')).href);
  const { createStoragePlugin, ResourceIndex, storageManifest } = await import(
    pathToFileURL(join(repoRoot, 'packages/uniengine/dist/storage/index.js')).href
  );
  const { createTensorPlugin, KernelDatasetStore, tensorManifest } = await import(
    pathToFileURL(join(repoRoot, 'packages/uniengine/dist/dataset/index.js')).href
  );
  const { createTransferPlugin, transferDelegations, transferFlows, transferManifest } = await import(
    pathToFileURL(join(repoRoot, 'packages/uniengine/dist/abstract/transfer/index.js')).href
  );
  const { transferClient } = await import(pathToFileURL(join(repoRoot, 'deploy/activepieces/transfer-client.mjs')).href);

  const memStart = captureMemory();
  const root = mkdtempSync(join(os.tmpdir(), 'union-perf-flow-'));
  const vaultRoot = join(root, 'vault');
  mkdirSync(vaultRoot, { recursive: true });
  const dbPath = join(root, 'data.sqlite');
  const jobsDbPath = join(root, 'jobs.sqlite');
  const actor = { userId: 'perf-flow', workspaceId: 'perf-flow-ws', taskId: 'perf-task' };
  const approved = [storageManifest, tensorManifest, transferManifest, flowManifest];
  const gateway = createGateway({ approved, delegations: transferDelegations });
  const dataHost = createEngineHost({ id: 'unidataengine', approved, gateway });
  const flowHost = createEngineHost({ id: 'uniflowengine', approved, gateway });
  const rpc = await serveGateway({ gateway, port: 0 });
  const kernels = createEngineKernels({ vaultRoot, dbPath });

  let view;
  let worker;
  try {
    const store = new KernelDatasetStore(kernels);
    const authorize = req => req.userId === actor.userId && req.workspaceId === actor.workspaceId;
    const index = new ResourceIndex({ workspace: actor.workspaceId, vaultRoot, db: kernels.db, authorize });

    await dataHost.start([
      createStoragePlugin(index),
      createTensorPlugin({ workspace: actor.workspaceId, store, authorize }),
      createTransferPlugin({ workspace: actor.workspaceId, store, index, authorize }),
    ]);
    await flowHost.start([
      createFlowPlugin({
        dbPath: jobsDbPath,
        flows: {
          ...transferFlows,
          'cell.perf-book': javascriptFlow({ projectId: 'perf-proj', tensorId: 'perf-book', timeoutMs: 2000 }),
        },
      }),
    ]);

    for (const op of approved.flatMap(m => m.operations)) {
      if (!op.permissions.includes('local-admin')) {
        gateway.grant({ ...actor, id: op.id, operationId: op.id, permissions: op.permissions });
      }
    }

    view = transferClient({ rpcUrl: rpc.url, session: rpc.connect({ ...actor, entry: 'vscode' }) });
    worker = transferClient({ rpcUrl: rpc.url, session: rpc.connect({ ...actor, entry: 'workflow' }) });

    const page = await view.call('storage.resources', 'ingestWeb', {
      url: 'https://example.invalid/perf-flow',
      html: '<p>flow benchmark payload</p>',
    });

    const warmup = 4;
    const samples = 24;
    const concurrency = 4;

    // Warmup submit/poll/run
    for (let i = 0; i < warmup; i++) {
      const plan = await view.prepareIngest({ id: page.id, revision: page.revision, fields: ['body'] });
      await view.submit(plan);
      await view.status(plan.operationId);
      await worker.run(plan.operationId);
    }

    const plans = [];
    for (let i = 0; i < samples; i++) {
      plans.push(await view.prepareIngest({ id: page.id, revision: page.revision, fields: ['body'] }));
    }

    // 1. Concurrent flow.submit throughput & latency
    const submitT0 = performance.now();
    const submitLatencies = await runWithConcurrency(samples, concurrency, async idx => {
      const t0 = performance.now();
      const res = await view.submit(plans[idx]);
      if (res.status !== 'queued') throw new Error(`Expected queued, got ${res.status}`);
      return performance.now() - t0;
    });
    const submitTotalMs = performance.now() - submitT0;
    const submitThroughputOpsPerSec = roundNum(samples / (submitTotalMs / 1000), 2);

    // 2. Concurrent flow.status poll throughput & latency
    const pollT0 = performance.now();
    const pollLatencies = await runWithConcurrency(samples, concurrency, async idx => {
      const t0 = performance.now();
      const res = await view.status(plans[idx].operationId);
      if (res.status !== 'queued') throw new Error(`Expected queued on poll, got ${res.status}`);
      return performance.now() - t0;
    });
    const pollTotalMs = performance.now() - pollT0;
    const pollThroughputOpsPerSec = roundNum(samples / (pollTotalMs / 1000), 2);

    // 3. Controlled flow.run execution latency (subset of 8)
    const runCount = 8;
    const runLatencies = [];
    for (let i = 0; i < runCount; i++) {
      const t0 = performance.now();
      const done = await worker.run(plans[i].operationId);
      if (done.status !== 'committed') throw new Error(`Expected committed, got ${done.status}`);
      runLatencies.push(performance.now() - t0);
    }

    const memory = captureMemory(memStart);
    const submitStats = computeStats(submitLatencies);
    const pollStats = computeStats(pollLatencies);
    const runStats = computeStats(runLatencies);

    return {
      scenario: 'uniflowengine-throughput',
      config: { warmup, samples, concurrency, runSamples: runCount },
      submitStats,
      submitThroughputOpsPerSec,
      pollStats,
      pollThroughputOpsPerSec,
      runStats,
      memory,
      metrics: {
        submitP95Ms: submitStats.p95,
        submitThroughputOpsPerSec,
        pollP95Ms: pollStats.p95,
        pollThroughputOpsPerSec,
        runP95Ms: runStats.p95,
        rssDeltaBytes: memory.rssDeltaBytes,
      },
    };
  } finally {
    view?.close();
    worker?.close();
    await flowHost.stop().catch(() => {});
    await dataHost.stop().catch(() => {});
    await rpc.close().catch(() => {});
    gateway.close();
    if (!kernels.db.isClosed()) kernels.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}

async function runBrowserRenderBenchmark(distDir) {
  const indexPath = join(distDir, 'index.html');
  if (!existsSync(indexPath)) {
    return {
      status: 'skipped',
      available: false,
      reason: 'apps/unimap-desktop/dist/index.html not built; adapter boot benchmark measured without browser render',
    };
  }

  // On Windows the Python 3 executable is normally python.exe. Reuse the
  // interpreter that actually passed the browser probe for the timed run.
  const probeArgs = [
    '-I',
    '-B',
    '-c',
    [
      'import json, os',
      'from playwright.sync_api import sync_playwright',
      'with sync_playwright() as pw:',
      '    exe = pw.chromium.executable_path',
      '    if not exe or not os.path.exists(exe): raise FileNotFoundError(exe)',
      '    b = pw.chromium.launch(headless=True)',
      '    b.close()',
    ].join('\n'),
  ];
  let python;
  let pyRes;
  for (python of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    pyRes = spawnSync(python, probeArgs, { encoding: 'utf8', timeout: 20000 });
    if (pyRes.error?.code !== 'ENOENT') break;
  }
  if (pyRes.status !== 0) {
    return {
      status: 'skipped',
      available: false,
      reason: `Playwright Chromium unavailable: ${sanitizePerfText((pyRes.stderr || pyRes.stdout || pyRes.error?.message || 'Python probe failed').trim()).slice(-200)}`,
    };
  }

  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
  };

  const server = http.createServer((req, res) => {
    const cleanPath = (req.url || '/').split('?')[0];
    const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
    const target = resolve(distDir, rel);
    if (!target.startsWith(resolve(distDir)) || !existsSync(target)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = target.slice(target.lastIndexOf('.'));
    res.writeHead(200, { 'content-type': mimeTypes[ext] || 'application/octet-stream' });
    res.end(readFileSync(target));
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}/index.html`;

  try {
    const pyScript = [
      'import json, sys, time',
      'from playwright.sync_api import sync_playwright',
      'url = sys.argv[1]',
      'with sync_playwright() as p:',
      '    browser = p.chromium.launch(headless=True)',
      '    ctx = browser.new_context(viewport={"width": 1360, "height": 860})',
      '    ctx.route("http://127.0.0.1:47290/**", lambda r: r.abort())',
      '    page = ctx.new_page()',
      '    t0 = time.perf_counter()',
      '    page.goto(url, wait_until="domcontentloaded")',
      '    page.get_by_test_id("first-launch-handoff").wait_for(state="visible", timeout=15000)',
      '    cold_boot_ms = (time.perf_counter() - t0) * 1000.0',
      '    page.get_by_test_id("handoff-complete-btn").click()',
      '    t1 = time.perf_counter()',
      '    page.get_by_test_id("sample-table-btn").click()',
      '    page.get_by_test_id("table-doc-workspace").wait_for(state="visible", timeout=15000)',
      '    first_view_ms = (time.perf_counter() - t1) * 1000.0',
      '    warm_samples = []',
      '    for _ in range(3):',
      '        tw = time.perf_counter()',
      '        page.reload(wait_until="domcontentloaded")',
      '        page.get_by_test_id("table-doc-workspace").wait_for(state="visible", timeout=15000)',
      '        warm_samples.append((time.perf_counter() - tw) * 1000.0)',
      '    browser.close()',
      '    print(json.dumps({"coldBootMs": round(cold_boot_ms, 3), "firstViewRenderMs": round(first_view_ms, 3), "warmReloadSamples": [round(x, 3) for x in warm_samples]}))',
    ].join('\n');

    const run = await new Promise((resolveRun) => {
      const child = spawn(python, ['-I', '-B', '-c', pyScript, baseUrl], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
      }, 45000);
      child.stdout.on('data', d => { stdout += d.toString('utf8'); });
      child.stderr.on('data', d => { stderr += d.toString('utf8'); });
      child.on('error', err => {
        clearTimeout(timer);
        resolveRun({ status: 1, stdout, stderr: `${stderr}\n${err.message}` });
      });
      child.on('close', code => {
        clearTimeout(timer);
        resolveRun({ status: timedOut ? 124 : (code ?? 1), stdout, stderr });
      });
    });
    if (run.status !== 0) {
      return {
        status: 'failed',
        available: true,
        reason: sanitizePerfText((run.stderr || run.stdout).trim()).slice(-500),
      };
    }
    const parsed = JSON.parse(run.stdout.trim());
    const warmReloadStats = computeStats(parsed.warmReloadSamples);
    return {
      status: 'passed',
      available: true,
      coldBootMs: parsed.coldBootMs,
      firstViewRenderMs: parsed.firstViewRenderMs,
      warmReloadStats,
    };
  } finally {
    await new Promise(resolveClose => server.close(resolveClose));
  }
}

export async function benchWorkbenchStartup({ repoRoot, skipBrowser = false }) {
  const memStart = captureMemory();
  const tempDir = mkdtempSync(join(os.tmpdir(), 'union-perf-wb-'));
  try {
    const esbuild = await import('esbuild');
    const adapterEntry = join(repoRoot, 'apps/unimap-desktop/desktop/adapters/sdkHostBridge.ts');
    const bundleOut = join(tempDir, 'sdkHostBridge.mjs');
    await esbuild.build({
      entryPoints: [adapterEntry],
      outfile: bundleOut,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
    });

    const { createSdkBackedWorkbenchHost } = await import(pathToFileURL(bundleOut).href);

    const makeLoader = entry => async () => ({
      setup(api) {
        api.registerContribution('command', `${entry.moduleId}.open`, () => `opened:${entry.moduleId}`);
        if (entry.manifest.capabilities.includes('service.export')) {
          api.provide({ moduleId: entry.moduleId });
        }
      },
    });

    // Cold adapter boot + 18-entry registration + first view trigger
    const coldT0 = performance.now();
    const coldCtx = createSdkBackedWorkbenchHost({ resourceBaseDir: tempDir, dynamicResourceBaseDir: tempDir });
    const entries = coldCtx.runtime.registerAllEntries(makeLoader);
    if (entries.length !== 18) throw new Error(`Expected 18 workbench entries, got ${entries.length}`);
    await coldCtx.runtime.trigger('command:unimap.open');
    coldCtx.services.documents.openDocument({
      docId: 'wb-first-view',
      kind: 'table',
      title: 'First View Table',
      content: '{"rows":[]}',
    });
    const coldAdapterBootMs = roundNum(performance.now() - coldT0);
    await coldCtx.host.dispose();
    coldCtx.services.dispose();

    // Warm adapter boot samples
    const warmup = 2;
    const samples = 10;
    for (let i = 0; i < warmup; i++) {
      const ctx = createSdkBackedWorkbenchHost({ resourceBaseDir: tempDir, dynamicResourceBaseDir: tempDir });
      ctx.runtime.registerAllEntries(makeLoader);
      await ctx.runtime.trigger('command:unimap.open');
      await ctx.host.dispose();
      ctx.services.dispose();
    }

    const warmSamples = [];
    for (let i = 0; i < samples; i++) {
      const t0 = performance.now();
      const ctx = createSdkBackedWorkbenchHost({ resourceBaseDir: tempDir, dynamicResourceBaseDir: tempDir });
      ctx.runtime.registerAllEntries(makeLoader);
      await ctx.runtime.trigger('command:unimap.open');
      ctx.services.documents.openDocument({
        docId: `wb-doc-${i}`,
        kind: 'table',
        title: `Table ${i}`,
        content: '{"rows":[]}',
      });
      warmSamples.push(performance.now() - t0);
      await ctx.host.dispose();
      ctx.services.dispose();
    }

    const browserRender = skipBrowser
      ? { status: 'skipped', available: false, reason: 'Skipped by --skip-browser' }
      : await runBrowserRenderBenchmark(join(repoRoot, 'apps/unimap-desktop/dist'));

    if (browserRender.available && browserRender.status === 'failed') {
      throw new Error(`Workbench browser render benchmark failed: ${browserRender.reason}`);
    }

    const memory = captureMemory(memStart);
    const warmAdapterBootStats = computeStats(warmSamples);
    const metrics = {
      coldAdapterBootMs,
      warmAdapterBootP95Ms: warmAdapterBootStats.p95,
      rssDeltaBytes: memory.rssDeltaBytes,
    };
    if (browserRender.status === 'passed') {
      metrics.browserColdBootMs = browserRender.coldBootMs;
      metrics.browserFirstViewRenderMs = browserRender.firstViewRenderMs;
    }

    return {
      scenario: 'workbench-startup',
      config: { warmup, samples, concurrency: 1, registeredEntries: 18 },
      coldAdapterBootMs,
      warmAdapterBootStats,
      browserRender,
      memory,
      metrics,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export async function benchSingleHostLazyLoad({ repoRoot }) {
  const memStart = captureMemory();
  const tempDir = mkdtempSync(join(os.tmpdir(), 'union-perf-host-'));
  try {
    const servicesDist = ensureFrontendServicesBuilt(repoRoot);
    const { createFrontendServices } = await import(pathToFileURL(servicesDist).href);
    const { FRONTEND_SDK_API_VERSION, createFrontendHost } = await import(
      pathToFileURL(join(repoRoot, 'packages/subplugin-sdk/dist/index.js')).href
    );
    const { buildUnionManifest } = await import(
      pathToFileURL(join(repoRoot, 'vscode-union/scripts/build-manifest.mjs')).href
    );

    const inventory = JSON.parse(
      readFileSync(join(repoRoot, 'scripts/platform/single-host/v2-inventory.json'), 'utf8'),
    );
    const functionalModules = inventory.packages.filter(p => p.membership !== 'aggregator');

    // 1. Manifest synthesis check latency
    buildUnionManifest({ repoRoot, check: true });
    const manifestSamples = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const res = buildUnionManifest({ repoRoot, check: true });
      if (!res.ok) throw new Error(`buildUnionManifest failed: ${JSON.stringify(res.errors)}`);
      manifestSamples.push(performance.now() - t0);
    }

    // 2. Single-host registration (0 eager loads) + cold vs warm module activation
    const services = createFrontendServices({
      initialWorkspace: { workspaceId: 'perf-ws', workspaceRoot: tempDir },
      draftStorageDir: join(tempDir, 'drafts'),
    });
    const host = createFrontendHost({
      apiVersion: FRONTEND_SDK_API_VERSION,
      resourceBaseDir: tempDir,
      dynamicResourceBaseDir: tempDir,
      hostServices: services.toSubpluginHostServices(),
    });

    const loadCounters = new Map();
    for (const mod of functionalModules) {
      const fullId = mod.legacyExtensionId;
      host.register({
        manifest: {
          schemaVersion: 1,
          id: fullId,
          version: '2.1.0',
          apiVersion: FRONTEND_SDK_API_VERSION,
          boundary: 'builtin',
          dependencies: {},
          capabilities: ['view.render', 'command.register', 'workspace.fs'],
          optionalCapabilities: ['selection.emit'],
          resourceRoot: `subplugins/${mod.moduleId}`,
          activationTriggers: [`command:${mod.moduleId}.open`, 'explicit'],
        },
        async load() {
          loadCounters.set(fullId, (loadCounters.get(fullId) ?? 0) + 1);
          return {
            async setup(api) {
              if (!services.modules.getModule(fullId)) {
                services.modules.registerModule({
                  id: fullId,
                  version: '2.1.0',
                  boundary: 'builtin',
                  capabilities: ['view.render', 'command.register', 'workspace.fs'],
                });
              } else {
                services.modules.enableModule(fullId);
              }
              await services.modules.activateModule(fullId);
              const busSvc = api.hostService('union.contextBus');
              const cmdSvc = api.hostService('union.commands');
              const sub = busSvc.subscribeSelection(fullId, () => {});
              const cmd = cmdSvc.registerCommand({
                id: `${mod.moduleId}.perfPing`,
                ownerModuleId: fullId,
                handler: () => mod.moduleId,
              });
              api.registerDisposable(sub);
              api.registerDisposable(cmd);
              api.onDispose(async () => {
                if (services.modules.isModuleActive(fullId)) {
                  await services.modules.disableModule(fullId);
                }
              });
            },
          };
        },
      });
    }

    if (host.listActive().length !== 0 || loadCounters.size !== 0) {
      throw new Error('Eager loading detected before trigger');
    }

    // Cold activation of first 8 distinct modules via triggers
    const coldSamples = [];
    for (const mod of functionalModules.slice(0, 8)) {
      const t0 = performance.now();
      await host.trigger(`command:${mod.moduleId}.open`);
      coldSamples.push(performance.now() - t0);
    }

    // Warm re-activation after deactivate (10 iterations)
    const warmSamples = [];
    const targetMod = functionalModules[0];
    for (let i = 0; i < 10; i++) {
      await host.deactivate(targetMod.legacyExtensionId);
      const t0 = performance.now();
      await host.activate(targetMod.legacyExtensionId);
      warmSamples.push(performance.now() - t0);
    }

    // Document reopen latency
    const docReopenSamples = [];
    for (let i = 0; i < 10; i++) {
      const docPath = join(tempDir, `doc-${i}.um`);
      const t0 = performance.now();
      const doc = services.bus.openDocument({ fsPath: docPath, content: `doc-${i}-v1` });
      await services.documents.stageDocumentDraft({
        moduleId: targetMod.legacyExtensionId,
        docKey: doc.docKey,
        content: `draft-${i}`,
      });
      await services.documents.requestPreview({
        moduleId: targetMod.legacyExtensionId,
        docKey: doc.docKey,
        render: async () => ({ html: `<p>${i}</p>` }),
      });
      services.drafts.recoverDraft({
        workspaceId: 'perf-ws',
        moduleId: targetMod.legacyExtensionId,
        docKey: doc.docKey,
      });
      docReopenSamples.push(performance.now() - t0);
    }

    // Repeated enable/disable toggle memory delta (20 cycles across 4 modules)
    const toggleTargets = functionalModules.slice(0, 4).map(m => m.legacyExtensionId);
    for (const id of toggleTargets) {
      if (host.isActive(id)) await host.deactivate(id);
    }
    if (typeof globalThis.gc === 'function') globalThis.gc();
    const toggleMemBefore = process.memoryUsage();
    const toggleCycles = 20;
    const toggleLatencies = [];
    for (let cycle = 0; cycle < toggleCycles; cycle++) {
      const t0 = performance.now();
      for (const id of toggleTargets) {
        await host.activate(id);
        await host.deactivate(id);
      }
      toggleLatencies.push(performance.now() - t0);
    }
    if (typeof globalThis.gc === 'function') globalThis.gc();
    const toggleMemAfter = process.memoryUsage();
    const toggleHeapDeltaBytes = toggleMemAfter.heapUsed - toggleMemBefore.heapUsed;
    const toggleRssDeltaBytes = toggleMemAfter.rss - toggleMemBefore.rss;

    for (const id of toggleTargets) {
      if (services.bus.getListenerCount(id) !== 0) {
        throw new Error(`Listener leak detected for ${id} after toggle cycles`);
      }
    }

    await host.dispose();
    await services.dispose();
    const memory = captureMemory(memStart);

    const manifestCheckStats = computeStats(manifestSamples);
    const coldActivationStats = computeStats(coldSamples);
    const warmActivationStats = computeStats(warmSamples);
    const docReopenStats = computeStats(docReopenSamples);
    const toggleCycleStats = computeStats(toggleLatencies);

    return {
      scenario: 'single-host-lazy-load',
      config: {
        registeredModules: functionalModules.length,
        eagerLoadedBeforeTrigger: 0,
        coldSamples: coldSamples.length,
        warmSamples: warmSamples.length,
        docReopenSamples: docReopenSamples.length,
        toggleCycles,
        toggleModulesPerCycle: toggleTargets.length,
      },
      manifestCheckStats,
      coldActivationStats,
      warmActivationStats,
      docReopenStats,
      toggleCycleStats,
      toggleMemoryDelta: {
        rssDeltaBytes: toggleRssDeltaBytes,
        heapUsedDeltaBytes: toggleHeapDeltaBytes,
        perCycleHeapBytes: roundNum(toggleHeapDeltaBytes / toggleCycles, 1),
      },
      memory,
      metrics: {
        manifestCheckP95Ms: manifestCheckStats.p95,
        coldActivationP95Ms: coldActivationStats.p95,
        warmActivationP95Ms: warmActivationStats.p95,
        docReopenP95Ms: docReopenStats.p95,
        toggleCycleP95Ms: toggleCycleStats.p95,
        toggleHeapDeltaBytes,
        rssDeltaBytes: memory.rssDeltaBytes,
      },
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const SCENARIO_RUNNERS = {
  'unigateway-startup': benchUniGatewayStartup,
  'unidataengine-throughput': benchUniDataEngineThroughput,
  'uniflowengine-throughput': benchUniFlowEngineThroughput,
  'workbench-startup': benchWorkbenchStartup,
  'single-host-lazy-load': benchSingleHostLazyLoad,
};

export const ALL_SCENARIO_IDS = Object.freeze(Object.keys(SCENARIO_RUNNERS));

export function loadBaselines(baselinesPath = DEFAULT_BASELINES_PATH) {
  return JSON.parse(readFileSync(baselinesPath, 'utf8'));
}

function applySlowdownToReport(report, injectSlowdown) {
  if (!injectSlowdown) return report;
  const spec = typeof injectSlowdown === 'string'
    ? (() => {
        const [target, rawVal] = injectSlowdown.split('=');
        const [scenarioId, metricKey] = target.split('.');
        return { scenarioId, metricKey, delayMs: Number(rawVal) };
      })()
    : injectSlowdown;

  const cloned = structuredClone(report);
  const sc = cloned.scenarios?.[spec.scenarioId];
  if (!sc) {
    throw new Error(`Unknown slowdown target scenario "${spec.scenarioId}"`);
  }
  const current = sc.metrics?.[spec.metricKey];
  if (typeof current !== 'number') {
    throw new Error(`Unknown slowdown target metric "${spec.scenarioId}.${spec.metricKey}"`);
  }
  if (Number.isFinite(spec.multiplier) && spec.multiplier > 0) {
    sc.metrics[spec.metricKey] = roundNum(current * spec.multiplier);
  } else if (Number.isFinite(spec.delayMs)) {
    sc.metrics[spec.metricKey] = roundNum(current + spec.delayMs);
  }
  cloned.syntheticSlowdownInjected = spec;
  return cloned;
}

function validThreshold(spec) {
  return Number.isFinite(spec?.maxRegressionPct) && spec.maxRegressionPct >= 0
    && Number.isFinite(spec?.minAbsoluteDelta) && spec.minAbsoluteDelta >= 0
    && ['higher_is_better', 'lower_is_better'].includes(spec?.direction);
}

function evaluateMetric(metricKey, baselineSpec, candidateValue) {
  const { baseline: baselineValue, direction, maxRegressionPct, minAbsoluteDelta } = baselineSpec;

  const delta = roundNum(candidateValue - baselineValue);
  const deltaPct = baselineValue > 0 ? roundNum((delta / baselineValue) * 100, 2) : 0;

  let breached = false;
  if (direction === 'higher_is_better') {
    const drop = baselineValue - candidateValue;
    const dropPct = baselineValue > 0 ? (drop / baselineValue) * 100 : 0;
    breached = dropPct > maxRegressionPct && drop > minAbsoluteDelta;
  } else if (baselineValue <= 0) {
    breached = delta > minAbsoluteDelta;
  } else {
    breached = deltaPct > maxRegressionPct && delta > minAbsoluteDelta;
  }

  return {
    metric: metricKey,
    unit: baselineSpec.unit || 'ms',
    direction,
    baselineValue,
    candidateValue: roundNum(candidateValue),
    delta,
    deltaPct,
    maxRegressionPct,
    minAbsoluteDelta,
    breached,
  };
}

function incomparableReason(report, baselines, baseline) {
  if (baseline?.status !== 'established') {
    return baseline?.reason || `No established baseline exists for ${report.platform}.`;
  }
  const differences = [];
  function compare(key, expected, actual) {
    if (!expected || expected !== actual) {
      differences.push(`${key} (baseline=${expected ?? 'missing'}, candidate=${actual ?? 'missing'})`);
    }
  }
  compare('benchmarkSpecVersion', baselines.benchmarkSpecVersion, report.benchmarkSpecVersion);
  compare('nodeVersion', baseline.nodeVersion, report.nodeVersion);
  for (const field of ['cpuCount', 'totalMemMb']) {
    compare(field, baseline.hardwareProfile?.[field], report.hardwareProfile?.[field]);
  }
  // Legacy v1 measurements did not record the chip model.
  if (baseline.hardwareProfile?.cpuModel) {
    compare('cpuModel', baseline.hardwareProfile.cpuModel, report.hardwareProfile?.cpuModel);
  }
  if (differences.length) return `Incomparable benchmark profiles: ${differences.join(', ')}.`;

  if (!Object.keys(report.scenarios || {}).length) return 'No candidate scenarios.';
  for (const [id, scenario] of Object.entries(report.scenarios)) {
    if (baseline.configs && !isDeepStrictEqual(baseline.configs[id], scenario.config)) {
      return `Benchmark configuration mismatch for ${id}.`;
    }
    const specs = baseline.metrics?.[id];
    if (!Object.keys(specs || {}).length) return `No baseline metrics for ${id}.`;
    if (baseline.configs) {
      for (const key of Object.keys(scenario.metrics || {})) {
        if (!Object.hasOwn(specs, key)) return `Missing baseline measurement for ${id}.${key}.`;
      }
    }
    for (const [key, spec] of Object.entries(specs)) {
      if (!validThreshold(spec)) return `Missing or invalid threshold for ${id}.${key}.`;
      if (!Number.isFinite(spec?.baseline) || !Number.isFinite(scenario.metrics?.[key])) {
        return `Missing or invalid measurement for ${id}.${key}.`;
      }
    }
  }
  return null;
}

export async function compareWithBaseline({
  report,
  baselines,
  baselinePlatform,
  baselineReport,
  requireBrowser = false,
  rerunScenario,
  allowRerun = true,
}) {
  const targetPlatform = baselinePlatform || report.platform;
  if (targetPlatform !== report.platform) {
    const err = new Error(
      `BASELINE_OS_MISMATCH: Cannot compare candidate on "${report.platform}" against baseline for "${targetPlatform}". Cross-OS/arch performance comparisons are strictly forbidden.`,
    );
    err.code = 'BASELINE_OS_MISMATCH';
    throw err;
  }

  const platformBaseline = baselines?.platforms?.[targetPlatform];
  if (platformBaseline && platformBaseline.platform && platformBaseline.platform !== report.platform) {
    const err = new Error(
      `BASELINE_OS_MISMATCH: Baseline entry platform "${platformBaseline.platform}" mismatches report platform "${report.platform}".`,
    );
    err.code = 'BASELINE_OS_MISMATCH';
    throw err;
  }
  if ((platformBaseline?.arch && platformBaseline.arch !== report.arch) ||
      (platformBaseline?.os && platformBaseline.os !== report.os)) {
    const err = new Error(
      `BASELINE_OS_MISMATCH: Baseline ${platformBaseline.os}/${platformBaseline.arch} mismatches report ${report.os}/${report.arch}.`,
    );
    err.code = 'BASELINE_OS_MISMATCH';
    throw err;
  }

  const missingRenders = [];
  if (requireBrowser) {
    for (const [side, sample] of [['baseline', baselineReport], ['candidate', report]]) {
      const render = sample?.scenarios?.['workbench-startup']?.browserRender;
      if (render?.status !== 'passed') {
        missingRenders.push(`${side}=${render?.status ?? 'missing'}${render?.reason ? ` (${render.reason})` : ''}`);
      }
    }
  }
  const baselineReason = missingRenders.length
    ? `Required Chromium render unavailable: ${missingRenders.join(', ')}`
    : incomparableReason(report, baselines, platformBaseline);
  if (baselineReason) {
    const comparisons = [];
    for (const [scenarioId, sc] of Object.entries(report.scenarios || {})) {
      for (const [metricKey, val] of Object.entries(sc.metrics || {})) {
        comparisons.push({
          scenario: scenarioId,
          metric: metricKey,
          candidateValue: val,
          baselineValue: null,
          delta: null,
          deltaPct: null,
          status: 'unjudged',
          reruns: 0,
        });
      }
    }
    return {
      baselineStatus: 'unjudged',
      verdict: missingRenders.length ? 'failed' : 'unjudged',
      passed: missingRenders.length ? false : null,
      baselineReason,
      comparisons,
      regressions: [],
      flakyRecovered: [],
    };
  }

  const maxReruns = allowRerun ? (baselines.rerunPolicy?.maxRerunsOnBreach ?? 1) : 0;
  const comparisons = [];
  const regressions = [];
  const flakyRecovered = [];
  const rerunCache = new Map();

  for (const [scenarioId, scenarioMetrics] of Object.entries(platformBaseline.metrics || {})) {
    const candidateScenario = report.scenarios?.[scenarioId];
    if (!candidateScenario) continue;

    for (const [metricKey, baselineSpec] of Object.entries(scenarioMetrics)) {
      const candidateVal = candidateScenario.metrics?.[metricKey];
      if (typeof candidateVal !== 'number') continue;

      const initialEval = evaluateMetric(metricKey, baselineSpec, candidateVal);
      if (!initialEval.breached) {
        comparisons.push({
          scenario: scenarioId,
          ...initialEval,
          status: 'ok',
          reruns: 0,
        });
        continue;
      }

      // Breach detected -> apply rerun rule before confirming regression
      const samples = [candidateVal];
      let rerunsExecuted = 0;
      if (maxReruns > 0 && typeof rerunScenario === 'function') {
        if (!rerunCache.has(scenarioId)) {
          const rerunResults = [];
          for (let r = 0; r < maxReruns; r++) {
            rerunResults.push(await rerunScenario(scenarioId));
          }
          rerunCache.set(scenarioId, rerunResults);
        }
        const cached = rerunCache.get(scenarioId);
        rerunsExecuted = cached.length;
        for (const rr of cached) {
          const val = rr?.metrics?.[metricKey];
          if (!Number.isFinite(val)) throw new Error(`Missing or invalid rerun measurement for ${scenarioId}.${metricKey}`);
          samples.push(val);
        }
      }

      const aggregatedValue = computeStats(samples).median;
      const finalEval = evaluateMetric(metricKey, baselineSpec, aggregatedValue);
      if (finalEval.breached) {
        const reg = {
          code: 'REGRESSION_DETECTED',
          scenario: scenarioId,
          ...finalEval,
          initialCandidateValue: candidateVal,
          candidateSamples: samples,
          status: 'regression',
          reruns: rerunsExecuted,
        };
        comparisons.push(reg);
        regressions.push(reg);
      } else {
        const rec = {
          scenario: scenarioId,
          ...finalEval,
          initialCandidateValue: candidateVal,
          candidateSamples: samples,
          status: 'flaky_recovered',
          reruns: rerunsExecuted,
        };
        comparisons.push(rec);
        flakyRecovered.push(rec);
      }
    }
  }

  const passed = regressions.length === 0;
  return {
    baselineStatus: 'established',
    verdict: passed ? 'passed' : 'failed',
    passed,
    baselineMeasuredAt: platformBaseline.measuredAt,
    rerunScenarios: Object.fromEntries(rerunCache),
    comparisons,
    regressions,
    flakyRecovered,
  };
}

export function renderPerfMarkdown(report) {
  const lines = [
    '## Union Performance Benchmark Report',
    '',
    `- **Verdict**: \`${report.verdict}\` (baselineStatus=\`${report.baselineStatus}\`, passed=\`${report.passed}\`)`,
    `- **Platform**: \`${report.platform}\` (\`${report.os}\` / \`${report.arch}\`, Node \`${report.nodeVersion}\`)`,
    `- **Commit SHA**: \`${report.commitSha}\``,
    ...(report.baselineSha ? [`- **Baseline SHA**: \`${report.baselineSha}\``] : []),
    ...(report.comparison?.baselineReason ? [`- **Comparison unavailable**: ${report.comparison.baselineReason}`] : []),
    `- **Report SHA-256**: \`${report.reportSha256}\``,
    '',
    '### Scenario Metrics & Baseline Trend Diff',
    '',
    '| Scenario | Metric | Candidate | Baseline | Delta | Status |',
    '| --- | --- | --- | --- | --- | --- |',
  ];

  for (const row of report.comparison?.comparisons || []) {
    const baseText = row.baselineValue === null ? '_unjudged_' : `${row.baselineValue} ${row.unit || ''}`.trim();
    const aggregation = row.reruns ? ` (median of ${row.candidateSamples.join(', ')})` : '';
    const candText = `${row.candidateValue} ${row.unit || ''}`.trim() + aggregation;
    const deltaText =
      row.delta === null ? '_unjudged_' : `${row.delta >= 0 ? '+' : ''}${row.delta} (${row.deltaPct >= 0 ? '+' : ''}${row.deltaPct}%)`;
    lines.push(`| \`${row.scenario}\` | \`${row.metric}\` | ${candText} | ${baseText} | ${deltaText} | **${row.status}** |`);
  }

  if (report.comparison?.regressions?.length > 0) {
    lines.push('', '### Confirmed Regressions', '');
    for (const r of report.comparison.regressions) {
      lines.push(
        `- \`${r.code}\` \`${r.scenario}.${r.metric}\`: candidate=${r.candidateValue} vs baseline=${r.baselineValue} (${r.deltaPct >= 0 ? '+' : ''}${r.deltaPct}%, threshold=${r.maxRegressionPct}% & minDelta=${r.minAbsoluteDelta})`,
      );
    }
  }

  if (report.limitations?.length > 0) {
    lines.push('', '### Environment & Limitations', '');
    for (const l of report.limitations) {
      lines.push(`- ${l}`);
    }
  }

  return lines.join('\n') + '\n';
}

// v1 stores the reviewed thresholds alongside the macOS measurements. Copy
// only the gate definitions. Every measured value comes from the native run.
export function baselinesFromMeasurement(sample, policy) {
  if (policy.benchmarkSpecVersion !== sample.benchmarkSpecVersion) {
    throw new Error('No reviewed threshold policy for this benchmarkSpecVersion');
  }
  const { platform, os, arch, commitSha, nodeVersion, hardwareProfile } = sample;
  const metrics = {};
  const configs = {};
  for (const [id, scenario] of Object.entries(sample.scenarios)) {
    configs[id] = scenario.config;
    metrics[id] = {};
    for (const [key, value] of Object.entries(scenario.metrics)) {
      const spec = policy.platforms[platform]?.metrics?.[id]?.[key]
        ?? policy.platforms['macos-arm64']?.metrics?.[id]?.[key];
      if (!validThreshold(spec)) {
        throw new Error(`Missing reviewed threshold for ${id}.${key}`);
      }
      const { unit, direction, maxRegressionPct, minAbsoluteDelta } = spec;
      metrics[id][key] = {
        baseline: unit === 'bytes' ? Math.max(0, value) : value,
        unit, direction, maxRegressionPct, minAbsoluteDelta,
      };
    }
  }
  return {
    benchmarkSpecVersion: sample.benchmarkSpecVersion,
    rerunPolicy: policy.rerunPolicy,
    platforms: {
      [platform]: {
        platform, os, arch, commitSha, nodeVersion, hardwareProfile,
        status: 'established', measuredAt: sample.finishedAt, configs, metrics,
      },
    },
  };
}

function verifyCheckout(root, sha, role) {
  const result = root && existsSync(join(root, '.git'))
    && spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (!/^[a-f0-9]{40}$/.test(sha) || result?.status !== 0 || result.stdout.trim() !== sha) {
    throw new Error(`${role}_SHA_MISMATCH: expected a checkout at the specified full commit SHA`);
  }
}

function measureReference(options, repoRoot, commitSha) {
  const { baselineRoot, baselineSha } = options;
  verifyCheckout(baselineRoot, baselineSha, 'BASELINE');
  verifyCheckout(repoRoot, commitSha, 'CANDIDATE');
  if (baselineSha === commitSha) throw new Error('Refusing to compare a candidate to itself');
  // Check tracked files against HEAD, including staged changes. Candidates can
  // still be measured during local development with uncommitted edits.
  const diff = spawnSync('git', ['diff', '--quiet', 'HEAD', '--'], { cwd: baselineRoot });
  if (diff.status === 1) throw new Error('BASELINE_DIRTY: tracked baseline files differ from HEAD');
  if (diff.status !== 0) throw new Error('BASELINE_VERIFY_FAILED: cannot verify the baseline working tree');
  const policy = spawnSync('git', ['show', `${baselineSha}:scripts/ci/perf/baselines.json`], {
    cwd: baselineRoot, encoding: 'utf8',
  });
  if (policy.status !== 0) throw new Error('Cannot load threshold policy from the baseline commit');

  // Same harness and Node executable, fresh module cache, heap and fixtures.
  const args = [fileURLToPath(import.meta.url), '--measure-reference', '--sha', baselineSha];
  if (options.scenarios?.length) args.push('--scenarios', options.scenarios.join(','));
  if (options.skipBrowser) args.push('--skip-browser');
  const child = spawnSync(process.execPath, args, { cwd: baselineRoot, encoding: 'utf8', timeout: 135000 });
  if (child.status !== 0) {
    const detail = child.error?.message || child.stderr || 'unknown error';
    throw new Error(`Reference measurement failed: ${sanitizePerfText(detail, [baselineRoot, repoRoot]).slice(-1000)}`);
  }
  const baselineReport = JSON.parse(child.stdout);
  if (baselineReport.commitSha !== baselineSha || baselineReport.reportSha256 !== computePerfReportDigest(baselineReport)) {
    throw new Error('Invalid reference measurement SHA or digest');
  }
  return { baselineReport, baselines: baselinesFromMeasurement(baselineReport, JSON.parse(policy.stdout)) };
}

async function measureScenarios(options, repoRoot, commitSha) {
  const platform = detectPerfPlatform();
  const selectedIds = options.scenarios?.length ? options.scenarios : ALL_SCENARIO_IDS;
  for (const id of selectedIds) {
    if (!Object.hasOwn(SCENARIO_RUNNERS, id)) {
      throw new Error(`Unknown performance scenario "${id}". Allowed: ${ALL_SCENARIO_IDS.join(', ')}`);
    }
  }

  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  const scenarios = {};
  for (const id of selectedIds) {
    scenarios[id] = await SCENARIO_RUNNERS[id]({
      repoRoot,
      skipBrowser: Boolean(options.skipBrowser),
    });
  }

  return {
    schemaVersion: 1,
    benchmarkSpecVersion: BENCHMARK_SPEC_VERSION,
    group: 'performance',
    trackingIssue: 119,
    reviewIssue: 117,
    platform,
    os: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    commitSha,
    hardwareProfile: {
      cpuCount: os.cpus().length,
      totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
      cpuModel: os.cpus()[0]?.model,
    },
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: roundNum(performance.now() - t0),
    scenarios,
    limitations: [
      'Cross-OS/arch absolute values are strictly isolated by platform key (macos-arm64, linux-x64, windows-x64).',
      ...(scenarios['workbench-startup']?.browserRender?.status === 'skipped'
        ? [`Workbench browser render skipped: ${scenarios['workbench-startup'].browserRender.reason}`]
        : []),
    ],
  };
}

function protectBaselines(options, baselinesPath) {
  const paths = [DEFAULT_BASELINES_PATH, baselinesPath];
  if (options.baselineRoot) paths.push(join(options.baselineRoot, 'scripts/ci/perf/baselines.json'));
  for (const path of [options.outPath, options.markdownOutPath]) {
    if (!path) continue;
    const output = statSync(path, { throwIfNoEntry: false });
    if (!output) continue;
    for (const source of paths) {
      const info = statSync(source, { throwIfNoEntry: false });
      if (info && info.dev === output.dev && info.ino === output.ino) {
        throw new Error('Refusing to overwrite a performance baseline with report output');
      }
    }
  }
}

export async function runPerfSuite(options = {}) {
  const repoRoot = resolve(options.repoRoot || defaultRepoRoot);
  const commitSha = resolveCommitSha(repoRoot, options.sha);
  const paired = options.baselineRoot !== undefined || options.baselineSha !== undefined;
  if (paired && (options.baselinesPath || options.updateBaseline)) {
    throw new Error('Paired measurements cannot use or update a custom baseline');
  }
  if (options.updateBaseline) {
    if (!options.confirmBaselineUpdate) {
      throw new Error('Refusing silent baseline update: pass --confirm-baseline-update explicitly');
    }
    if (options.injectSlowdown || options.scenarios?.length || options.skipBrowser) {
      throw new Error('Refusing synthetic or partial baseline update');
    }
  }
  const baselinesPath = resolve(options.baselinesPath || DEFAULT_BASELINES_PATH);
  protectBaselines(options, baselinesPath);
  const { baselines, baselineReport } = paired
    ? measureReference(options, repoRoot, commitSha)
    : { baselines: loadBaselines(baselinesPath) };
  const rawReport = await measureScenarios(options, repoRoot, commitSha);
  const { platform } = rawReport;
  const effectiveReport = applySlowdownToReport(rawReport, options.injectSlowdown);

  const comparison = await compareWithBaseline({
    report: effectiveReport,
    baselines,
    baselineReport,
    requireBrowser: options.requireBrowser,
    baselinePlatform: options.baselinePlatform,
    allowRerun: options.allowRerun !== false && !options.injectSlowdown,
    rerunScenario: async scenarioId =>
      SCENARIO_RUNNERS[scenarioId]({
        repoRoot,
        skipBrowser: Boolean(options.skipBrowser),
      }),
  });

  const requireBaselineFailed = Boolean(options.requireBaseline) && comparison.baselineStatus === 'unjudged';
  const passed = requireBaselineFailed ? false : comparison.passed;

  const finalBase = {
    ...effectiveReport,
    baselineStatus: comparison.baselineStatus,
    baselineReason: comparison.baselineReason ?? null,
    baselineSha: baselines.platforms?.[platform]?.commitSha ?? null,
    ...(baselineReport && { baselineReport }),
    verdict: comparison.verdict,
    passed,
    comparison,
  };
  const report = {
    ...finalBase,
    reportSha256: computePerfReportDigest(finalBase),
  };

  if (options.updateBaseline) {
    if (report.scenarios['workbench-startup'].browserRender.status !== 'passed') {
      throw new Error('Refusing partial baseline update without the workbench browser metrics');
    }
    const existing = loadBaselines(baselinesPath);
    existing.platforms[platform] = {
      ...baselinesFromMeasurement(report, existing).platforms[platform],
      provenance: `Measured via scripts/ci/perf/run-perf.mjs on ${platform}`,
    };
    writeFileSync(baselinesPath, JSON.stringify(existing, null, 2) + '\n', 'utf8');
  }

  if (options.outPath) {
    mkdirSync(dirname(options.outPath), { recursive: true });
    writeFileSync(options.outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  if (options.markdownOutPath) {
    mkdirSync(dirname(options.markdownOutPath), { recursive: true });
    writeFileSync(options.markdownOutPath, renderPerfMarkdown(report), 'utf8');
  }

  return report;
}

function parseArgs(argv) {
  const opts = { scenarios: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    switch (arg) {
      case '--out':
        opts.outPath = resolve(next());
        break;
      case '--markdown-out':
        opts.markdownOutPath = resolve(next());
        break;
      case '--baseline':
        opts.baselinesPath = resolve(next());
        break;
      case '--baseline-platform':
        opts.baselinePlatform = next();
        break;
      case '--scenarios':
        opts.scenarios = next().split(',').map(s => s.trim()).filter(Boolean);
        break;
      case '--inject-slowdown':
        opts.injectSlowdown = next();
        break;
      case '--sha':
        opts.sha = next();
        break;
      case '--require-baseline':
        opts.requireBaseline = true;
        break;
      case '--no-rerun':
        opts.allowRerun = false;
        break;
      case '--skip-browser':
        opts.skipBrowser = true;
        break;
      case '--update-baseline':
        opts.updateBaseline = true;
        break;
      case '--confirm-baseline-update':
        opts.confirmBaselineUpdate = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--measure-reference':
        opts.measureReference = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

if (import.meta.main) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const report = opts.measureReference
      ? await measureScenarios(opts, process.cwd(), opts.sha)
      : await runPerfSuite({
          ...opts,
          baselineRoot: process.env.UNION_PERF_BASELINE_ROOT,
          baselineSha: process.env.UNION_PERF_BASELINE_SHA,
          requireBrowser: process.env.UNION_PERF_REQUIRE_BROWSER === '1',
        });
    if (opts.measureReference) report.reportSha256 = computePerfReportDigest(report);
    if (opts.json || opts.measureReference) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    } else {
      process.stdout.write(renderPerfMarkdown(report));
    }
    if (report.passed === false) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`run-perf error${error?.code ? ` [${error.code}]` : ''}: ${error.message}\n`);
    process.exitCode = 1;
  }
}
