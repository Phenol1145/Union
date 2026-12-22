import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  assertNoCliNameConflict,
  validateChannelIsolation,
  validateManagementStatusPayload,
} from '../../../packages/platform-contracts/dist/index.js';
import { createEngineHost } from '../../../packages/engine-host/dist/index.js';
import { createGateway, serveGateway } from '../../../packages/unigateway/src/index.mjs';
import {
  getDaemonStatus,
  loadOnboardingUiBundle,
  loadUiBundle,
  startConsole,
  startDaemon,
  stopDaemon,
} from '../../../packages/gateway-console/src/index.mjs';
import {
  createFlowPlugin,
  createNetworkPlugin,
  flowManifest,
  javascriptFlow,
  networkManifest,
} from '../../../packages/uniflowengine/src/index.mjs';
import { parseBasic } from '../../../packages/unidataset/dist/index.js';
import { readMedium } from '../../../packages/unidataset/dist/medium/index.js';
import { createEngineKernels, DbKernel, WebKernel } from '../../../packages/uniengine/dist/kernels/index.js';
import { createStoragePlugin, ResourceIndex, storageManifest } from '../../../packages/uniengine/dist/storage/index.js';
import { createTensorPlugin, KernelDatasetStore, tensorManifest } from '../../../packages/uniengine/dist/dataset/index.js';
import { createGraphPlugin, graphManifest } from '../../../packages/uniengine/dist/db/index.js';
import { compileUnique, openUnique } from '../../../packages/uniengine/dist/product/index.js';
import { createLabResultsPlugin, labResultsManifest } from '../../../packages/uniengine/dist/lab/index.js';
import {
  createTransferPlugin,
  transferDelegations,
  transferFlows,
  transferManifest,
} from '../../../packages/uniengine/dist/abstract/transfer/index.js';
import { createMindMapDocument, createMindMapNode, parseUmFile, serializeUmFile } from '../../../packages/unimap-engine/dist/index.js';
import { check as checkTorsionKernel, checkInputDigest, kernel as typeKernelSpec } from '../../../packages/type-kernel/dist/check.js';
import { createLabTasks } from '../../../packages/gateway-client/dist/index.js';
import { createFlowTickets } from '../../../deploy/activepieces/flow-tickets.mjs';
import { transferClient } from '../../../deploy/activepieces/transfer-client.mjs';
import { buildTypedViewsFixture } from '../../workflow/typed-views.fixture.mjs';

const execFileAsync = promisify(execFile);
const checkFile = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(checkFile), '..', '..', '..');
const consoleBin = join(repoRoot, 'packages/gateway-console/bin/console.mjs');

const PINNED_AP_IMAGE =
  'activepieces/activepieces:0.95.0@sha256:bd0e6e935689f8a644a912db9511c2d71b944d90a15e128b1eff7535eb1adf39';
const PINNED_NODE_IMAGE =
  'node:24.14.1-bookworm-slim@sha256:b506e7321f176aae77317f99d67a24b272c1f09f1d10f1761f2773447d8da26c';

const requireExternal =
  process.argv.includes('--require-external') ||
  process.env.UNION_REQUIRE_EXTERNAL === '1' ||
  process.env.UNION_STRICT_EXTERNAL_TIERS === '1';

export function sanitizeOutput(text, extraPaths = []) {
  let out = String(text ?? '');
  const home = homedir();
  for (const needle of [home, home.replaceAll('\\', '/'), repoRoot, repoRoot.replaceAll('\\', '/'), ...extraPaths]) {
    if (needle && needle.length > 1) {
      const replacement = needle === home || needle === home.replaceAll('\\', '/') ? '<HOME>' : '<WORKSPACE>';
      out = out.split(needle).join(replacement);
    }
  }
  out = out.replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_GH_TOKEN]');
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  out = out.replace(/\b(token|password|passwd|secret|api[_-]?key)(\s*[:=]\s*)(["']?)[^\s"',;]{6,}\3/gi, '$1$2[REDACTED]');
  return out;
}

function runCommandSync(cmd, args, { cwd = repoRoot, env = process.env, timeout = 30000 } = {}) {
  const startedAt = Date.now();
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
  });
  return {
    ok: res.status === 0 && !res.error,
    exitCode: res.status ?? 1,
    durationMs: Date.now() - startedAt,
    stdout: res.stdout || '',
    stderr: (res.stderr || '') + (res.error ? `\n${res.error.message}` : ''),
  };
}

export function probeLeanRuntime(env = process.env) {
  if (env.UNION_SKIP_LEAN === '1') {
    return { available: false, reason: 'Skipped by UNION_SKIP_LEAN=1' };
  }
  const leanEnv = {
    PATH: env.PATH || '',
    HOME: env.HOME || '',
    ELAN_HOME: env.ELAN_HOME || (env.HOME ? join(env.HOME, '.elan') : ''),
    SystemRoot: env.SystemRoot || '',
    ELAN_TOOLCHAIN: typeKernelSpec.toolchain,
  };
  const direct = runCommandSync('lean', ['--version'], { env: leanEnv, timeout: 10000 });
  if (direct.ok && /4\.36\.0/.test(direct.stdout)) {
    return {
      available: true,
      mode: 'lean-toolchain',
      version: direct.stdout.trim(),
      reason: 'Lean v4.36.0 executable available in PATH',
    };
  }
  const elanBin = leanEnv.ELAN_HOME ? join(leanEnv.ELAN_HOME, 'bin', 'elan') : 'elan';
  const elanCheck = runCommandSync(elanBin, ['run', 'v4.36.0', 'lean', '--version'], { env: leanEnv, timeout: 10000 });
  if (elanCheck.ok && /4\.36\.0/.test(elanCheck.stdout)) {
    return {
      available: false,
      reason: 'elan v4.36.0 found in ELAN_HOME but `lean` shim is missing from PATH (required by @uni/type-kernel)',
    };
  }
  return {
    available: false,
    reason: `Lean ${typeKernelSpec.toolchain} unavailable (${sanitizeOutput((direct.stderr || direct.stdout).trim()).slice(-200) || 'binary not found'})`,
  };
}

export function probeActivepiecesRuntime(env = process.env, { requireLive = requireExternal } = {}) {
  if (env.UNION_SKIP_ACTIVEPIECES === '1') {
    return {
      available: false,
      shouldRunLive: false,
      dockerAvailable: false,
      pinnedImagesPresent: false,
      reason: 'Skipped by UNION_SKIP_ACTIVEPIECES=1',
    };
  }
  const dockerInfo = runCommandSync('docker', ['info', '--format', '{{.ServerVersion}}'], { env, timeout: 8000 });
  if (!dockerInfo.ok) {
    return {
      available: false,
      shouldRunLive: false,
      dockerAvailable: false,
      pinnedImagesPresent: false,
      reason: `Docker daemon unavailable: ${sanitizeOutput((dockerInfo.stderr || dockerInfo.stdout).trim()).slice(-200)}`,
    };
  }
  const apInspect = runCommandSync('docker', ['image', 'inspect', PINNED_AP_IMAGE, '--format', '{{.Id}}'], { env, timeout: 8000 });
  const nodeInspect = runCommandSync('docker', ['image', 'inspect', PINNED_NODE_IMAGE, '--format', '{{.Id}}'], { env, timeout: 8000 });
  const pinnedImagesPresent = apInspect.ok && nodeInspect.ok;
  if (!pinnedImagesPresent) {
    return {
      available: false,
      shouldRunLive: false,
      dockerAvailable: true,
      pinnedImagesPresent: false,
      reason: 'Pinned Activepieces CE 0.95.0 or Node 24.14.1 Docker image missing locally (--pull never)',
    };
  }
  const shouldRunLive = env.UNION_RUN_ACTIVEPIECES === '1' || Boolean(requireLive);
  if (!shouldRunLive) {
    return {
      available: true,
      shouldRunLive: false,
      dockerAvailable: true,
      pinnedImagesPresent: true,
      reason:
        'Docker daemon and pinned Activepieces CE 0.95.0 images present; live compose check (~4m PGLite official-piece sync) requires UNION_RUN_ACTIVEPIECES=1 or --require-external (exceeds 120s run-group.mjs per-check timeout)',
    };
  }
  return {
    available: true,
    shouldRunLive: true,
    dockerAvailable: true,
    pinnedImagesPresent: true,
    reason: 'Docker daemon and pinned Activepieces CE 0.95.0 images ready for isolated live run',
  };
}

export function buildExternalOutcome({ tier, available, shouldRun = available, reason, executedResult, strict = false }) {
  if (!available || !shouldRun) {
    if (strict) {
      throw new Error(`Strict external mode enabled (--require-external): ${tier} cannot be skipped (${reason})`);
    }
    return {
      tier,
      status: 'skipped',
      passed: false,
      skipped: true,
      reason,
      durationMs: 0,
      details: null,
    };
  }
  return {
    tier,
    status: executedResult.ok ? 'passed' : 'failed',
    passed: Boolean(executedResult.ok),
    skipped: false,
    reason: executedResult.ok ? 'Executed and passed on real external runtime' : executedResult.reason,
    durationMs: executedResult.durationMs ?? 0,
    details: executedResult.details ?? null,
  };
}

function createSyntheticCatalogEnvironment() {
  const dir = mkdtempSync(join(tmpdir(), 'union-core-console-'));
  const stateDir = join(dir, 'state');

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
    const provider = `demo.${id}`;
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
    for (const version of ['1.0.0', '2.0.0']) {
      const bytes = Buffer.from(
        'export function createPlugins({approved,options}) {' +
          'if(!options.dataRoot) throw Error("missing data root");' +
          'return approved.map(manifest=>({manifest,setup:()=>()=>' +
          JSON.stringify(version) +
          '}))}\n' +
          'export function probe(){return {library:true}}',
      );
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      packages.push({
        manifest: runtime(id, version),
        files: [{ executable: true, size: bytes.length, path: 'bin/entry.mjs', sha256 }],
      });
      files[sha256] = bytes.toString('base64');
    }
  }
  const payload = JSON.stringify({ version: 1, packages });
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64');
  const bundleBytes = Buffer.from(JSON.stringify({ catalog: { publisher: 'test', payload, signature }, files }));
  const offlinePath = join(dir, 'bundle.json');
  const config = {
    keys: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
    engines: [deployment(dataId), deployment(flowId)],
    offline: offlinePath,
  };
  const configFile = join(dir, 'config.json');
  writeFileSync(configFile, JSON.stringify(config));
  writeFileSync(offlinePath, bundleBytes);
  return { dir, stateDir, configFile, config, bundleBytes, dataId, flowId };
}

const evidenceState = {
  schemaVersion: 1,
  group: 'basic/core',
  trackingIssue: 123,
  reviewIssue: 117,
  platform: `${process.platform}-${process.arch}`,
  nodeVersion: process.version,
  requireExternal,
  components: {
    gatewayCheckout: { status: 'pending', passed: false, details: null },
    unigateway: { status: 'pending', passed: false, details: null },
    unidataengine: { status: 'pending', passed: false, details: null },
    uniflowengine: { status: 'pending', passed: false, details: null },
    negativeControls: { status: 'pending', passed: false, details: null },
  },
  tiers: {
    deterministicCore: { tier: 'deterministic-core', status: 'pending', passed: false },
    externalLean: null,
    externalActivepiecesCe: null,
  },
};

test('Tier 1 (UniGateway): Windows autocrlf checkout preserves both verified UI bundles and builds', async (t) => {
  const startedAt = Date.now();
  const dir = mkdtempSync(join(tmpdir(), 'union-core-checkout-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const pkg = 'packages/gateway-console';
  const bundles = [
    ['dist-ui', 'ui-src', loadUiBundle],
    ['dist-onboarding', 'ui-onboarding', loadOnboardingUiBundle],
  ];
  // Use a private index, including when invoked from a Git hook or a source archive.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const git = (...args) => execFileAsync('git', args, { cwd: dir, env });
  await git('init', '--quiet');
  const files = ['LICENSE', pkg + '/package.json'];
  if (existsSync(join(repoRoot, '.gitattributes'))) files.push('.gitattributes');
  for (const [dist, src] of bundles) files.push(pkg + '/' + dist, pkg + '/' + src + '/src', pkg + '/' + src + '/build.mjs');
  for (const file of files) cpSync(join(repoRoot, file), join(dir, file), { recursive: true });
  const binary = Buffer.from([0, 10, 13, 10, 255]);
  const probe = pkg + '/ui-src/src/probe.bin';
  writeFileSync(join(dir, probe), binary);
  writeFileSync(join(dir, 'control.txt'), 'LF\n');
  await git('-c', 'core.autocrlf=false', 'add', '-f', '.');
  await git('-c', 'core.autocrlf=true', 'checkout-index', '--all', '--prefix=checkout/');
  const checkout = join(dir, 'checkout');
  assert.equal(readFileSync(join(checkout, 'control.txt'), 'utf8'), 'LF\r\n');
  assert.deepEqual(readFileSync(join(checkout, probe)), binary);
  for (const [dist, src, load] of bundles) {
    const checked = join(checkout, pkg, dist);
    const rebuilt = join(dir, 'rebuilt', dist);
    const { manifest } = load(checked);
    await execFileAsync(process.execPath, [join(checkout, pkg, src, 'build.mjs'), '--out-dir', rebuilt], { cwd: checkout });
    assert.deepEqual(load(rebuilt).manifest, manifest);
    assert.deepEqual(readFileSync(join(checked, 'manifest.json')), readFileSync(join(rebuilt, 'manifest.json')));
    const asset = join(checked, manifest.entrypoint);
    writeFileSync(asset, readFileSync(asset, 'utf8').replaceAll('\n', '\r\n'));
    assert.throws(() => load(checked), { code: 'DIGEST_MISMATCH' });
  }
  evidenceState.components.gatewayCheckout = { status: 'passed', passed: true, durationMs: Date.now() - startedAt };
});

test('Tier 1 (UniGateway): CLI, headless & --with-ui management, first install, health, grants & tampered repair', { timeout: 45000 }, async (t) => {
  const startedAt = Date.now();
  // 1. CLI ownership & channel isolation contracts (#104)
  assert.deepEqual(assertNoCliNameConflict(['unigateway', 'unigateway-console']), ['unigateway', 'unigateway-console']);
  for (const reserved of ['uni', 'ue', 'unidataengine', 'uniengine', 'UNI']) {
    assert.throws(() => assertNoCliNameConflict([reserved]), { code: 'CONFLICT' });
  }
  assert.equal(validateChannelIsolation('management-api', 'status.read', 'management-browser').allowed, true);
  assert.throws(
    () => validateChannelIsolation('management-api', 'grants.issue', 'management-browser'),
    { code: 'LOCAL_CLI_ONLY' },
  );
  assert.throws(
    () => validateChannelIsolation('management-api', 'status.read', 'business-session'),
    { code: 'FORBIDDEN' },
  );
  assert.throws(
    () => validateChannelIsolation('business-rpc', 'status.read', 'management-cli'),
    { code: 'BUSINESS_RPC_FORBIDDEN' },
  );

  // 2. Headless CLI daemon lifecycle: install, probe, client, grant, rpc, revoke, logs, restart, stop
  const envData = createSyntheticCatalogEnvironment();
  const { dir, stateDir, configFile, dataId } = envData;
  const runCli = async (...args) => {
    const { stdout } = await execFileAsync(process.execPath, [consoleBin, '--state-dir', stateDir, ...args], {
      cwd: dir,
      env: { ...process.env, HOME: dir, TMPDIR: dir },
    });
    return stdout.trim() ? JSON.parse(stdout.trim()) : null;
  };
  let recoveredConsole;
  t.after(async () => {
    // Close SQLite handles before removing state on Windows. Never signal the in-process server.
    try {
      if (recoveredConsole) await recoveredConsole.close();
      else await stopDaemon(stateDir);
    } catch (error) {
      if (error.code !== 'NOT_RUNNING') throw error;
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  const daemon = await startDaemon({ stateDir, configFile });
  assert.equal(daemon.daemon, true);
  assert.equal(daemon.mode, 'headless');
  assert.equal(daemon.uiAttached, false);

  if (process.platform !== 'win32') {
    assert.equal(statSync(join(stateDir, 'console.json')).mode & 0o077, 0);
  }
  // Headless mode blocks UI static routes and /session
  assert.equal((await fetch(`${daemon.origin}/`)).status, 404);
  assert.equal((await fetch(`${daemon.origin}/session`, { method: 'POST' })).status, 404);

  const healthRes = await fetch(`${daemon.origin}/health`);
  assert.equal(healthRes.status, 200);
  const health = validateManagementStatusPayload(await healthRes.json());
  assert.equal(health.mode, 'headless');
  assert.equal(health.uiAttached, false);
  assert.equal(health.status, 'ready');
  const secret = JSON.parse(readFileSync(join(stateDir, 'console.json'), 'utf8')).secret;
  assert.equal(JSON.stringify(health).includes(secret), false);

  // First-install plan -> negative unconfirmed apply -> confirmed apply -> probe
  const installPlan = await runCli('plan', 'install', `${dataId}@1.0.0`);
  assert.equal(installPlan.changes[0].to, '1.0.0');
  await assert.rejects(runCli('apply', 'wrong-plan-id'));
  assert.equal((await runCli('status')).installed.length, 0);

  const applied = await runCli('apply', installPlan.id);
  assert.equal(applied.engines[0].status, 'ready');
  const probed = await runCli('probe', dataId);
  assert.equal(probed.status, 'ready');
  assert.equal(probed.capabilities.library.available, true);

  // Scoped business client + grant + RPC + channel isolation negative checks + revoke
  const actor = { userId: 'core-ci', workspaceId: 'lab', entry: 'workflow' };
  const clientFile = join(dir, 'client.json');
  await assert.rejects(runCli('client', JSON.stringify({ ...actor, entry: 'local-admin' }), '--output', clientFile));
  await runCli('client', JSON.stringify(actor), '--output', clientFile);
  if (process.platform !== 'win32') {
    assert.equal(statSync(clientFile).mode & 0o077, 0);
  }
  const clientCreds = JSON.parse(readFileSync(clientFile, 'utf8'));

  // Negative: business token rejected on /manage; management secret rejected on /rpc
  const bizOnManage = await fetch(`${daemon.origin}/manage`, {
    method: 'POST',
    headers: { authorization: `Bearer ${clientCreds.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'status', args: [] }),
  });
  assert.equal(bizOnManage.status, 403);
  const mgmtOnRpc = await fetch(`${clientCreds.url}/rpc`, {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ns: 'demo', method: 'edit', params: {}, auth: { token: secret } }),
  });
  assert.equal(mgmtOnRpc.status, 401);

  const rpcEdit = async () =>
    (
      await fetch(`${clientCreds.url}/rpc`, {
        method: 'POST',
        headers: { authorization: `Bearer ${clientCreds.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ns: 'demo', method: 'edit', params: {}, auth: { token: clientCreds.token } }),
      })
    ).json();

  const { userId, workspaceId } = actor;
  assert.equal((await rpcEdit()).error.code, 'FORBIDDEN');
  await runCli('grant', JSON.stringify({ userId, workspaceId, id: 'edit-grant', operationId: 'edit.v1', permissions: ['read'] }));
  assert.equal((await rpcEdit()).result, '1.0.0');
  await runCli('revoke', 'edit-grant');
  assert.equal((await rpcEdit()).error.code, 'FORBIDDEN');

  const logs = await runCli('logs');
  assert.equal(JSON.stringify(logs).includes(secret), false);
  assert.equal(JSON.stringify(logs).includes(clientCreds.token), false);

  await runCli('stop');
  assert.equal((await getDaemonStatus(stateDir)).running, false);

  // 3. Tampered installed binary detection (DIGEST_MISMATCH) + signed repair + --with-ui session boundaries
  const uiChild = spawn(process.execPath, [consoleBin, '--state-dir', stateDir, 'serve', '--with-ui', '--config', configFile], {
    cwd: dir,
    env: { ...process.env, HOME: dir, TMPDIR: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const uiExit = once(uiChild, 'exit');
  t.after(async () => {
    if (uiChild.exitCode === null && !uiChild.signalCode) uiChild.kill('SIGTERM');
    await uiExit;
  });
  let uiStderr = '';
  uiChild.stderr.setEncoding('utf8').on('data', chunk => {
    uiStderr += chunk;
  });
  const uiLines = createInterface({ input: uiChild.stdout });
  const [firstLine] = await Promise.race([
    once(uiLines, 'line'),
    uiExit.then(() => {
      throw Error(uiStderr || 'UI serve exited early');
    }),
  ]);
  const uiInfo = JSON.parse(firstLine);
  assert.equal(uiInfo.mode, 'with-ui');
  assert.equal(uiInfo.uiAttached, true);
  const { origin, hash } = new URL(uiInfo.url);

  const pageRes = await fetch(uiInfo.url);
  assert.equal(pageRes.status, 200);
  assert.match(pageRes.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(
    (
      await fetch(`${origin}/session`, {
        method: 'POST',
        headers: { authorization: `Bearer ${hash.slice(1)}`, origin: 'https://foreign.invalid' },
      })
    ).status,
    403,
  );
  const sessionRes = await fetch(`${origin}/session`, {
    method: 'POST',
    headers: { authorization: `Bearer ${hash.slice(1)}` },
  });
  assert.equal(sessionRes.status, 200);
  const { token: browserToken } = await sessionRes.json();
  // One-time nonce cannot be replayed
  assert.equal(
    (
      await fetch(`${origin}/session`, {
        method: 'POST',
        headers: { authorization: `Bearer ${hash.slice(1)}` },
      })
    ).status,
    401,
  );
  // Browser cannot execute local-cli-only actions
  const forbiddenBrowser = await fetch(`${origin}/manage`, {
    method: 'POST',
    headers: { authorization: `Bearer ${browserToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'grants.issue', args: [] }),
  });
  assert.equal(forbiddenBrowser.status, 403);
  assert.equal((await forbiddenBrowser.json()).error, 'LOCAL_CLI_ONLY');

  // Stop UI serve, tamper installed entry.mjs, restart withUi via startConsole, observe DIGEST_MISMATCH, then repair
  const objectsDir = join(stateDir, 'packages', 'objects')
  const slotDirs = readdirSync(objectsDir)
  assert.equal(slotDirs.length >= 1, true)
  const installedEntry = join(objectsDir, slotDirs[0], 'bin', 'entry.mjs')
  assert.equal(existsSync(installedEntry), true)
  // A Windows SIGTERM would bypass the service shutdown and orphan the engine.
  const stopped = await runCli('stop');
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.forced, false);
  assert.deepEqual(await uiExit, [0, null]);
  writeFileSync(installedEntry, 'throw Error("tampered")')

  recoveredConsole = await startConsole({ stateDir, config: envData.config, withUi: true })
  const badHealth = recoveredConsole.health()
  assert.equal(badHealth.status, 'degraded')
  assert.equal(badHealth.engines[0].status, 'failed')

  const { hash: recHash } = new URL(recoveredConsole.url)
  const { token: recBrowserToken } = await (
    await fetch(`${recoveredConsole.origin}/session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${recHash.slice(1)}` },
    })
  ).json()
  const badManageStatus = await (
    await fetch(`${recoveredConsole.origin}/manage`, {
      method: 'POST',
      headers: { authorization: `Bearer ${recBrowserToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })
  ).json()
  assert.equal(badManageStatus.engines[0].lastError, 'DIGEST_MISMATCH')
  const repairPlan = await (
    await fetch(`${recoveredConsole.origin}/manage`, {
      method: 'POST',
      headers: { authorization: `Bearer ${recBrowserToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'plan', args: ['repair', dataId] }),
    })
  ).json();
  const repaired = await (
    await fetch(`${recoveredConsole.origin}/manage`, {
      method: 'POST',
      headers: { authorization: `Bearer ${recBrowserToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'apply', args: [repairPlan.id] }),
    })
  ).json();
  assert.equal(repaired.engines[0].status, 'ready');

  evidenceState.components.unigateway = {
    status: 'passed',
    passed: true,
    durationMs: Date.now() - startedAt,
    details: {
      cliNameReservation: 'verified',
      headlessDaemonLifecycle: 'verified',
      withUiSessionAndBoundary: 'verified',
      signedInstallAndRepair: 'verified',
      channelIsolation: 'verified',
    },
  };
});

test('Tier 1 (UniDataEngine): Storage index, Abstract graph/tensor/types, TypeKernel closed protocol & Unique offline reopen', { timeout: 45000 }, async (t) => {
  const startedAt = Date.now();
  const root = mkdtempSync(join(tmpdir(), 'union-core-data-'));
  const vaultRoot = join(root, 'vault');
  mkdirSync(vaultRoot, { recursive: true });
  const dbPath = join(root, 'source.sqlite');
  let kernels = createEngineKernels({ vaultRoot, dbPath });
  let store = new KernelDatasetStore(kernels);
  const workspace = 'core-ci-ws';
  const actor = { userId: 'alice', workspaceId: workspace };
  const approved = [storageManifest, graphManifest, tensorManifest, transferManifest];
  const gateway = createGateway({ approved });
  const host = createEngineHost({ id: 'unidataengine', approved, gateway });

  t.after(async () => {
    await host.stop();
    gateway.close();
    if (!kernels.db.isClosed()) kernels.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  let allowAccess = true;
  const startDataHost = async () => {
    const authorize = req => req.userId === actor.userId && req.workspaceId === workspace && allowAccess;
    const index = new ResourceIndex({ workspace, vaultRoot, db: kernels.db, authorize });
    const resolveCell = (_, choice) => store.tensors.resolve(choice);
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
      createTransferPlugin({ workspace, store, index, authorize }),
    ]);
    return { index, resolveCell };
  };

  let { index, resolveCell } = await startDataHost();
  for (const op of approved.flatMap(m => m.operations)) {
    if (!op.permissions.includes('local-admin')) {
      gateway.grant({ ...actor, id: op.id, operationId: op.id, permissions: op.permissions });
    }
  }
  const session = gateway.open({ ...actor, entry: 'workflow' });
  const deniedSession = gateway.open({ userId: 'bob', workspaceId: workspace, entry: 'workflow' });
  const call = (ns, method, params, extra = {}) => session.call({ ns, method, params, ...extra });

  // 1. Storage index: ingestWeb dedup, revisioning, select boundary, idempotent storeText & reopen persistence
  const pageHtml =
    '<head><title>隐藏标题</title><meta name="description" content="摘要"></head>' +
    '<body><p>核心正文</p><script>evil()</script><div hidden>PRIVATE_HIDDEN</div></body>';
  const ingested = await call('storage.resources', 'ingestWeb', {
    url: 'https://EXAMPLE.invalid:443/article#frag1',
    html: pageHtml,
  });
  assert.equal(ingested.revision, '1');
  const dedup = await call('storage.resources', 'ingestWeb', {
    url: 'https://example.invalid/article#frag2',
    html: pageHtml,
  });
  assert.deepEqual(dedup, ingested);
  assert.deepEqual(await call('storage.resources', 'search', { query: 'PRIVATE_HIDDEN' }), []);
  assert.equal((await call('storage.resources', 'search', { query: '核心正文' })).length, 1);

  const selected = await call('storage.resources', 'select', { id: ingested.id, revision: '1', fields: ['body'] });
  assert.equal(selected.values[0].value, '核心正文');
  assert.doesNotMatch(JSON.stringify(selected), /PRIVATE_HIDDEN|隐藏标题|example\.invalid/);

  await assert.rejects(
    deniedSession.call({ ns: 'storage.resources', method: 'search', params: { query: '' } }),
    { code: 'FORBIDDEN' },
  );

  // Idempotent storeText + conflict negative check + DB reopen
  const noteParams = { key: 'note-1', title: '笔记', body: '初版正文', expectedRevision: '' };
  const stored = await call('storage.resources', 'storeText', noteParams, { idempotencyKey: 'k-note-1' });
  assert.deepEqual(await call('storage.resources', 'receipt', { key: 'k-note-1' }), stored);
  await assert.rejects(
    call('storage.resources', 'storeText', { ...noteParams, body: '篡改' }, { idempotencyKey: 'k-note-1' }),
    { code: 'CONFLICT' },
  );

  // 2. Abstract graph + Tensor stable cell ref across reorder + typed Torsion@1 record
  const graphIngest = await call('abstract.graph', 'ingest', { id: ingested.id, revision: '1', fields: ['body'] });
  const bodyRef = graphIngest.fields[0].ref;
  assert.deepEqual(readMedium(bodyRef).target, bodyRef.target);

  store.save('tables', 'core-tbl', {
    id: 'core-tbl',
    name: 'core-tbl',
    columns: [
      { id: 'code', name: 'code' },
      { id: 'math', name: 'math' },
      { id: 'ref', name: 'ref' },
      { id: 'hidden', name: 'hidden' },
    ],
    rows: [
      {
        id: 'r1',
        cells: { code: 'const v = 42;\n', math: '\\frac{1}{2}', ref: bodyRef, hidden: 'private-neighbor' },
        cellTypes: { code: { kind: 'code', language: 'js' }, math: { kind: 'formula' } },
      },
    ],
  });
  const t1 = store.tensors.read('core-tbl');
  const codePinned = t1.ref(t1.at(0, 0).id, 'pinned');
  const mathPinned = t1.ref(t1.at(0, 1).id, 'pinned');
  const refLive = t1.ref(t1.at(0, 2).id, 'live');
  // Reorder columns & prepend unrelated row: elementId-based ref remains invariant
  store.save('tables', 'core-tbl', {
    id: 'core-tbl',
    name: 'core-tbl',
    columns: [
      { id: 'hidden', name: 'hidden' },
      { id: 'ref', name: 'ref' },
      { id: 'math', name: 'math' },
      { id: 'code', name: 'code' },
    ],
    rows: [
      { id: 'r0', cells: { code: 'other', math: '0', ref: 'other', hidden: 'private-neighbor' } },
      {
        id: 'r1',
        cells: { code: 'const v = 42;\n', math: '\\frac{1}{2}', ref: bodyRef, hidden: 'private-neighbor' },
        cellTypes: { code: { kind: 'code', language: 'js' }, math: { kind: 'formula' } },
      },
    ],
  });
  const followed = await call('abstract.graph', 'followCell', { tensorId: refLive.tensorId, elementId: refLive.elementId });
  assert.equal(JSON.parse(followed.contentJson).value, '核心正文');
  const resolvedCode = await call('abstract.tensor', 'resolve', codePinned);
  assert.equal(JSON.parse(resolvedCode.valueJson).value, 'const v = 42;\n');

  // Typed record compose & @uni/type-kernel closed-data policy checks
  const { snapshots, graph: typedGraph } = buildTypedViewsFixture();
  const crystalPin = { ...typedGraph.crystal, workspace };
  await call('abstract.graph', 'compose', {
    id: crystalPin.id,
    revision: crystalPin.revision,
    expectedHead: '',
    contentJson: JSON.stringify({ v: 1, kind: 'value', type: 'text', value: '晶体' }),
  });
  const measurement = structuredClone(snapshots.measurement);
  measurement.schema = { ...measurement.schema, workspace };
  measurement.content.schema = measurement.schema;
  measurement.origin.target = { ...measurement.origin.target, workspace };
  measurement.content.fields[4].input = { v: 1, kind: 'value', ...parseBasic('integer', '-4500') };
  const composed = await call('abstract.graph', 'compose', {
    id: 'core-angle',
    revision: '1',
    expectedHead: '',
    contentJson: JSON.stringify(measurement.content),
    dependencies: [crystalPin],
  });
  assert.equal(composed.verified, false);
  assert.deepEqual(
    kernels.pointer.typed.dependenciesOf({ workspace, id: 'core-angle', revision: '1' }),
    [crystalPin],
  );
  await call('abstract.graph', 'compose', {
    id: 'core-ref-holder',
    revision: '1',
    expectedHead: '',
    contentJson: JSON.stringify({
      v: 1,
      kind: 'record',
      schema: measurement.schema,
      fields: [
        {
          roleId: 'crystalRef',
          occurrenceId: 'occ-1',
          order: 0,
          input: { v: 1, kind: 'ref', target: crystalPin, selection: { kind: 'object' } },
        },
      ],
    }),
  });
  assert.equal((await call('abstract.graph', 'uses', { id: crystalPin.id, revision: crystalPin.revision })).length, 1);

  // Closed-data policy rejections in @uni/type-kernel (deterministic without spawning Lean)
  const sampleReq = {
    requestId: 'core-proto-1',
    kernel: typeKernelSpec,
    expected: { schema: measurement.schema, crystal: crystalPin },
    snapshot: { ...measurement, dependencies: [crystalPin] },
  };
  assert.match(checkInputDigest(sampleReq.expected, sampleReq.snapshot), /^[0-9a-f]{64}$/);
  for (const badExtra of [{ axioms: ['sorryAx'] }, { imports: ['IO'] }, { kernel: { ...typeKernelSpec, toolchain: 'latest' } }]) {
    const denied = await checkTorsionKernel({ ...sampleReq, ...badExtra });
    assert.equal(denied.status, 'invalid');
    assert.equal(denied.diagnostics[0].code, 'POLICY_DENIED');
  }
  const badUtf8 = structuredClone(sampleReq);
  badUtf8.expected.crystal.revision = '2\ud800';
  badUtf8.snapshot.dependencies[0].revision = '2\ud801';
  assert.equal((await checkTorsionKernel(badUtf8)).diagnostics[0].code, 'INVALID_INPUT');

  // 3. Unique compilation + unconfirmed loss negative test + offline reopen after moving DB & Vault
  const uniqueHost = {
    workspace,
    actor,
    resolveCell,
    authorize: req => req.userId === actor.userId && req.workspaceId === workspace && allowAccess,
    authorizeGraph: req => req.userId === actor.userId && allowAccess,
    resolveGraph: (_, pin) => ({ pin, content: kernels.pointer.typed.read(pin) }),
  };
  assert.throws(
    () => compileUnique({ target: 'html', cells: [codePinned, mathPinned, refLive], acceptedLosses: [] }, uniqueHost),
    { code: 'LOSS_NOT_CONFIRMED' },
  );
  const acceptedLosses = ['formula.source', 'page.layout', 'code.layout'];
  const compiled = {};
  for (const target of ['um', 'html', 'svg']) {
    const art = compileUnique({ target, cells: [codePinned, mathPinned, refLive], acceptedLosses }, uniqueHost);
    assert.equal(art.digest, createHash('sha256').update(art.content).digest('hex'));
    assert.doesNotMatch(art.content.toString(), /private-neighbor|PRIVATE_HIDDEN|example\.invalid/);
    compiled[target] = join(root, `artifact.${target}`);
    writeFileSync(compiled[target], art.content);
  }

  // Reopen Storage DB once to confirm persisted receipts, then shut down & move source files away
  await host.stop();
  kernels.dispose();
  kernels = createEngineKernels({ vaultRoot, dbPath });
  store = new KernelDatasetStore(kernels);
  ({ index, resolveCell } = await startDataHost());
  assert.equal((await call('storage.resources', 'receipt', { key: 'k-note-1' })).id, stored.id);

  // Detach & remove source DB + Vault, block network completely, reopen Unique artifacts
  await host.stop();
  kernels.dispose();
  renameSync(dbPath, join(root, 'moved.sqlite'));
  renameSync(vaultRoot, join(root, 'moved-vault'));

  const offlineFetch = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('offline');
  });
  const offlineConnect = t.mock.method(Socket.prototype, 'connect', () => {
    throw new Error('offline');
  });

  for (const target of ['um', 'html', 'svg']) {
    const reopened = openUnique({ target, content: readFileSync(compiled[target]) });
    const joined = reopened.values.map(([, val]) => val).join('\n');
    assert.ok(joined.includes('const v = 42;'));
    assert.ok(joined.includes('核心正文'));
    assert.doesNotMatch(joined, /private-neighbor|PRIVATE_HIDDEN|example\.invalid/);
  }
  assert.equal(offlineFetch.mock.callCount(), 0);
  assert.equal(offlineConnect.mock.callCount(), 0);

  // Negative: access revocation blocks Unique export when online
  allowAccess = false;
  assert.throws(
    () => compileUnique({ target: 'um', cells: [codePinned], acceptedLosses }, uniqueHost),
    { code: 'EXPORT_DENIED' },
  );

  evidenceState.components.unidataengine = {
    status: 'passed',
    passed: true,
    durationMs: Date.now() - startedAt,
    details: {
      storageIndexAndIdempotency: 'verified',
      abstractGraphAndTensorReorder: 'verified',
      typeKernelClosedDataPolicy: 'verified',
      uniqueOfflineReopen: ['um', 'html', 'svg'],
    },
  };
});

test('Tier 1 (UniFlowEngine): job submit, idempotency, cancel, controlled exec/runCell, writeback, restart reconcile & Activepieces ticket contract', { timeout: 45000 }, async (t) => {
  const startedAt = Date.now();
  const root = mkdtempSync(join(tmpdir(), 'union-core-flow-'));
  const actor = { userId: 'flow-ci', workspaceId: 'ws-flow', taskId: 'task-1' };
  const approved = [storageManifest, tensorManifest, labResultsManifest, transferManifest, flowManifest, networkManifest];
  const audit = [];
  const delegations = {
    ...transferDelegations,
    'flow.runCell.v1': ['tensor.resolve.v1', 'lab.saveResult.v1'],
    'flow.reconcile.v1': [...transferDelegations['flow.reconcile.v1'], 'lab.findResult.v1'],
  };
  const gateway = createGateway({ approved, delegations, audit: e => audit.push(e) });
  const dataHost = createEngineHost({ id: 'unidataengine', approved, gateway });
  const flowHost = createEngineHost({ id: 'uniflowengine', approved, gateway });
  const rpc = await serveGateway({ gateway, port: 0 });

  let kernels;
  let dropReply = false;
  t.after(async () => {
    await flowHost.stop();
    await dataHost.stop();
    await rpc.close();
    gateway.close();
    if (kernels && !kernels.db.isClosed()) kernels.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  const dbPath = join(root, 'source.sqlite');
  const jobsDbPath = join(root, 'jobs.sqlite');
  const vaultRoot = join(root, 'vault');
  mkdirSync(vaultRoot, { recursive: true });
  let store;
  let index;
  let cellRef;

  const startEngines = async () => {
    if (kernels && !kernels.db.isClosed()) {
      await flowHost.stop();
      await dataHost.stop();
      kernels.dispose();
    }
    kernels = createEngineKernels({ vaultRoot, dbPath });
    store = new KernelDatasetStore(kernels);
    const authorize = req => req.userId === actor.userId && req.workspaceId === actor.workspaceId;
    index = new ResourceIndex({ workspace: actor.workspaceId, vaultRoot, db: kernels.db, authorize });
    const rawTransfer = createTransferPlugin({ workspace: actor.workspaceId, store, index, authorize });

    await dataHost.start([
      createStoragePlugin(index),
      createTensorPlugin({ workspace: actor.workspaceId, store, authorize }),
      createLabResultsPlugin({
        workspace: actor.workspaceId,
        store,
        authorize: req => req.projectId === 'lab-proj' && authorize(req),
      }),
      {
        ...rawTransfer,
        setup(api) {
          const handle = rawTransfer.setup(api);
          return async (op, params, ctx) => {
            const res = await handle(op, params, ctx);
            if (dropReply && op.method === 'produce' && res.status === 'committed') {
              dropReply = false;
              throw new Error('Simulated response loss after commit');
            }
            return res;
          };
        },
      },
    ]);

    await flowHost.start([
      createFlowPlugin({
        dbPath: jobsDbPath,
        flows: {
          ...transferFlows,
          'cell.lab-book': javascriptFlow({ projectId: 'lab-proj', tensorId: 'lab-book', timeoutMs: 1200 }),
        },
      }),
      createNetworkPlugin({ providers: {} }),
    ]);
  };

  await startEngines();

  // Seed a controlled JS cell and a failing-timeout JS cell
  store.save('tables', 'lab-book', {
    id: 'lab-book',
    name: 'Lab Book',
    columns: [{ id: 'code', name: 'code' }],
    rows: [
      { id: 'ok', cells: { code: 'const a = 20;\nconst b = 22;\nconsole.log("sum=" + (a + b));' }, cellTypes: { code: { kind: 'code', language: 'js' } } },
      { id: 'net', cells: { code: 'fetch("https://example.invalid")' }, cellTypes: { code: { kind: 'code', language: 'js' } } },
    ],
  });
  const labTensor = store.tensors.read('lab-book');
  cellRef = { ...labTensor.ref(labTensor.at(0, 0).id, 'pinned'), projectId: 'lab-proj' };
  const netCellRef = { ...labTensor.ref(labTensor.at(1, 0).id, 'pinned'), projectId: 'lab-proj' };

  for (const taskId of [actor.taskId, 'other-task']) {
    for (const op of approved.flatMap(m => m.operations)) {
      if (!op.permissions.includes('local-admin')) {
        gateway.grant({ ...actor, taskId, id: `${taskId}.${op.id}`, operationId: op.id, permissions: op.permissions });
      }
    }
  }

  const connect = (entry, override = {}) =>
    transferClient({ rpcUrl: rpc.url, session: rpc.connect({ ...actor, entry, ...override }) });

  const view = connect('vscode');
  const worker = connect('workflow');
  const foreignView = connect('vscode', { taskId: 'other-task' });
  t.after(() => {
    view.close();
    worker.close();
    foreignView.close();
  });

  // 1. Transfer submit, idempotency, conflict, scope isolation, cancel before dispatch
  const page = await view.call('storage.resources', 'ingestWeb', {
    url: 'https://example.invalid/flow',
    html: '<title>隐藏备注</title><p>工作流样本</p>',
  });
  const ingestPlan = await view.prepareIngest({ id: page.id, revision: page.revision, fields: ['body'] });
  const submitted = await view.submit(ingestPlan);
  assert.equal(submitted.status, 'queued');
  assert.deepEqual(await view.call('flow', 'submit', {
    operationId: ingestPlan.operationId,
    flowId: ingestPlan.flowId,
    projectId: ingestPlan.projectId,
    revision: ingestPlan.revision,
    inputRef: ingestPlan.inputRef,
  }), submitted);
  // Negative: idempotency conflict with same operationId + different inputRef
  await assert.rejects(
    view.call('flow', 'submit', {
      operationId: ingestPlan.operationId,
      flowId: ingestPlan.flowId,
      projectId: ingestPlan.projectId,
      revision: ingestPlan.revision,
      inputRef: randomUUID(),
    }),
    { code: 'CONFLICT' },
  );
  // Negative: view cannot invoke flow.run; cross-task cannot query or cancel
  await assert.rejects(view.run(ingestPlan.operationId), { code: 'FORBIDDEN' });
  await assert.rejects(foreignView.status(ingestPlan.operationId), { code: 'FORBIDDEN' });

  // Cancel before dispatch leaves zero writes
  const doc = createMindMapDocument({
    root: createMindMapNode({ id: 'n1', text: '被取消节点' }),
  });
  const rawCancelled = serializeUmFile(doc, { format: 'json' });
  const cancelledPreview = await view.preview({
    raw: rawCancelled,
    nodeId: 'n1',
    key: 'cancel-note',
    title: 'Cancel',
    expectedRevision: '',
  });
  assert.equal((await view.cancel(cancelledPreview)).status, 'cancelled');
  await assert.rejects(view.submit(cancelledPreview), { code: 'NOT_FOUND' });

  // Cancel queued job via flow.cancel -> terminal cancelled
  const queuedCancelPlan = await view.preview({
    raw: rawCancelled,
    nodeId: 'n1',
    key: 'queued-cancel',
    title: 'QueuedCancel',
    expectedRevision: '',
  });
  await view.submit(queuedCancelPlan);
  assert.equal((await view.cancelJob(queuedCancelPlan.operationId)).status, 'cancelled');
  assert.equal((await worker.run(queuedCancelPlan.operationId)).status, 'cancelled');

  // 2. Execute ingest, verify trace correlation & artifact, then produce with simulated response loss + restart reconcile
  const ingestDone = await worker.run(ingestPlan.operationId);
  assert.equal(ingestDone.status, 'committed');
  const ingestResult = await view.result(ingestPlan.operationId);
  assert.equal(ingestResult.receiptId, ingestDone.receiptId);
  assert.doesNotMatch(ingestResult.raw, /隐藏备注|example\.invalid/);
  assert.ok(
    audit.some(
      row =>
        row.operationId === 'flow.run.v1' &&
        audit.some(child => child.operationId === 'forms.transfer.ingest' && child.traceId === row.traceId),
    ),
  );

  // Produce with response loss -> restart both engines -> reconcile without duplicate write
  const parsedIngest = parseUmFile(ingestResult.raw).document;
  parsedIngest.root.children[0].text = '回写正文';
  const prodPlan = await view.preview({
    raw: serializeUmFile(parsedIngest, { format: 'json' }),
    nodeId: parsedIngest.root.children[0].id,
    key: 'prod-1',
    title: 'Writeback',
    expectedRevision: '',
  });
  await view.submit(prodPlan);
  dropReply = true;
  const unknownOutcome = await worker.run(prodPlan.operationId);
  assert.equal(unknownOutcome.status, 'unknown');

  await startEngines();
  const reconciled = await worker.reconcile(prodPlan.operationId);
  assert.equal(reconciled.status, 'committed');
  assert.deepEqual(await worker.run(prodPlan.operationId), reconciled);
  assert.equal(kernels.db.sqlQuery('SELECT * FROM storage_resource_receipts').length, 1);

  // Negative: failed writeback (SQLite trigger abort) commits nothing
  kernels.db.sqlExec("CREATE TRIGGER block_writeback BEFORE INSERT ON storage_resource_index BEGIN SELECT RAISE(ABORT, 'failed'); END");
  const failedPlan = await view.preview({
    raw: rawCancelled,
    nodeId: 'n1',
    key: 'failed-write',
    title: 'FailedWrite',
    expectedRevision: '',
  });
  await view.submit(failedPlan);
  assert.equal((await worker.run(failedPlan.operationId)).status, 'rejected');
  assert.equal(kernels.db.sqlQuery('SELECT * FROM storage_resource_receipts').length, 1);
  kernels.db.sqlExec('DROP TRIGGER block_writeback');

  // 3. Controlled code-cell execution (flow.runCell) + isolated Worker sandbox rejection
  const labSession = gateway.open({ ...actor, entry: 'vscode' });
  const labWorker = gateway.open({ ...actor, entry: 'workflow' });
  t.after(() => {
    labSession.close();
    labWorker.close();
  });
  const labTasks = createLabTasks(labSession);
  const okCellOp = randomUUID();
  await labTasks.submit({ ...cellRef, operationId: okCellOp });
  const okCellDone = await labWorker.call({ ns: 'flow', method: 'runCell', params: { operationId: okCellOp } });
  assert.equal(okCellDone.status, 'committed');
  const okCellResult = await labTasks.result({ projectId: 'lab-proj', operationId: okCellOp });
  assert.equal(okCellResult.stdout, 'sum=42\n');

  const netCellOp = randomUUID();
  await labTasks.submit({ ...netCellRef, operationId: netCellOp });
  const netCellDone = await labWorker.call({ ns: 'flow', method: 'runCell', params: { operationId: netCellOp } });
  assert.equal(netCellDone.status, 'rejected');
  assert.equal(netCellDone.reason, 'execution-error');

  // Unconfigured WebKernel fails closed
  const webKernel = new WebKernel();
  await assert.rejects(webKernel.fetchRaw('https://example.invalid'), { code: 'POLICY_BLOCKED' });

  // 4. Activepieces one-time ticket contract deterministic check
  let now = 1000;
  let ticketRuns = 0;
  const tickets = createFlowTickets({
    now: () => now,
    ttlMs: 500,
    run: async () => {
      ticketRuns++;
      return { status: 'committed', receiptId: 'internal-only' };
    },
  });
  const issued = tickets.issue('produce', 'op-1');
  await assert.rejects(tickets.redeem('/v1/forms/ingest', issued));
  assert.deepEqual(await tickets.redeem('/v1/forms/produce', issued), { status: 'committed' });
  await assert.rejects(tickets.redeem('/v1/forms/produce', issued));
  const expired = tickets.issue('ingest', 'op-2');
  now += 600;
  await assert.rejects(tickets.redeem('/v1/forms/ingest', expired));
  assert.equal(ticketRuns, 1);

  evidenceState.components.uniflowengine = {
    status: 'passed',
    passed: true,
    durationMs: Date.now() - startedAt,
    details: {
      submitAndIdempotency: 'verified',
      cancelBeforeDispatch: 'verified',
      controlledExecAndRunCell: 'verified',
      restartReconcileNoDuplicateWrite: 'verified',
      failedWritebackRollback: 'verified',
      activepiecesTicketContract: 'verified',
    },
  };
});

function summarizeCore(components) {
  const results = Object.values(components);
  const passed = results.length > 0 && results.every(c => c.passed === true && c.status === 'passed');
  return {
    tier: 'deterministic-core',
    status: passed ? 'passed' : 'failed',
    passed,
    durationMs: results.reduce((ms, c) => ms + (c.durationMs ?? 0), 0),
  };
}

test('Tier 1 (Negative Controls): missing external probes never report passed and strict mode throws', () => {
  // A later passing flow test must never hide a failed or interrupted gateway test.
  const incomplete = summarizeCore({
    unigateway: { status: 'pending', passed: false },
    uniflowengine: { status: 'passed', passed: true },
  });
  assert.equal(incomplete.passed, false);
  assert.equal(incomplete.status, 'failed');
  const skippedLeanProbe = probeLeanRuntime({ ...process.env, UNION_SKIP_LEAN: '1' });
  assert.equal(skippedLeanProbe.available, false);
  const leanSkippedOutcome = buildExternalOutcome({
    tier: 'external-lean',
    available: skippedLeanProbe.available,
    reason: skippedLeanProbe.reason,
    strict: false,
  });
  assert.equal(leanSkippedOutcome.status, 'skipped');
  assert.equal(leanSkippedOutcome.passed, false);
  assert.equal(leanSkippedOutcome.skipped, true);

  const missingApProbe = probeActivepiecesRuntime({ ...process.env, UNION_SKIP_ACTIVEPIECES: '1' }, { requireLive: true });
  assert.equal(missingApProbe.available, false);
  const apSkippedOutcome = buildExternalOutcome({
    tier: 'external-activepieces-ce',
    available: missingApProbe.available,
    shouldRun: missingApProbe.shouldRunLive,
    reason: missingApProbe.reason,
    strict: false,
  });
  assert.equal(apSkippedOutcome.status, 'skipped');
  assert.equal(apSkippedOutcome.passed, false);
  assert.equal(apSkippedOutcome.skipped, true);

  assert.throws(
    () =>
      buildExternalOutcome({
        tier: 'external-activepieces-ce',
        available: false,
        shouldRun: false,
        reason: missingApProbe.reason,
        strict: true,
      }),
    /Strict external mode enabled/,
  );

  evidenceState.components.negativeControls = {
    status: 'passed',
    passed: true,
    details: {
      skippedExternalNeverPassed: true,
      strictModeThrowsOnMissingExternal: true,
    },
  };
});

test('Tier 2 (External Lean 4 v4.36.0): real @uni/type-kernel & abstract.graph.verifyTorsion proof', { timeout: 45000 }, async (t) => {
  const probe = probeLeanRuntime(process.env);
  if (!probe.available) {
    const outcome = buildExternalOutcome({
      tier: 'external-lean',
      available: false,
      reason: probe.reason,
      strict: requireExternal,
    });
    evidenceState.tiers.externalLean = outcome;
    t.diagnostic(`[SKIPPED] external-lean (passed=false): ${outcome.reason}`);
    assert.equal(outcome.status, 'skipped');
    assert.equal(outcome.passed, false);
    return;
  }

  const startedAt = Date.now();
  const db = new DbKernel({});
  const gateway = createGateway({ approved: [graphManifest] });
  const host = createEngineHost({ id: 'unidataengine', approved: [graphManifest], gateway });
  const actor = { userId: 'lean-ci', workspaceId: 'sample' };
  const session = gateway.open({ ...actor, entry: 'workflow' });
  t.after(async () => {
    await host.stop();
    gateway.close();
    db.close();
  });

  await host.start([
    createGraphPlugin({
      db,
      workspace: 'sample',
      authorize: ({ userId }) => userId === actor.userId,
    }),
  ]);
  for (const op of graphManifest.operations) {
    gateway.grant({ ...actor, id: op.id, operationId: op.id, permissions: op.permissions });
  }
  const call = (method, params) => session.call({ ns: 'abstract.graph', method, params });

  const { snapshots, graph: typedGraph } = buildTypedViewsFixture();
  await call('compose', {
    id: typedGraph.crystal.id,
    revision: typedGraph.crystal.revision,
    expectedHead: '',
    contentJson: JSON.stringify({ v: 1, kind: 'value', type: 'text', value: '晶体' }),
  });

  const validContent = structuredClone(snapshots.measurement.content);
  validContent.fields[4].input = { v: 1, kind: 'value', ...parseBasic('integer', '-4500') };
  await call('compose', {
    id: 'lean-ok',
    revision: '1',
    expectedHead: '',
    contentJson: JSON.stringify(validContent),
    dependencies: [typedGraph.crystal],
  });
  const okRes = await call('verifyTorsion', { id: 'lean-ok', revision: '1', crystal: typedGraph.crystal });
  assert.equal(okRes.status, 'valid');
  assert.match(okRes.inputDigest, /^[0-9a-f]{64}$/);
  assert.equal((await call('read', { id: 'lean-ok', revision: '1' })).verified, true);

  const badContent = structuredClone(validContent);
  badContent.fields[4].input = { v: 1, kind: 'value', ...parseBasic('integer', '18100') };
  await call('compose', {
    id: 'lean-bad',
    revision: '1',
    expectedHead: '',
    contentJson: JSON.stringify(badContent),
    dependencies: [typedGraph.crystal],
  });
  const badRes = await call('verifyTorsion', { id: 'lean-bad', revision: '1', crystal: typedGraph.crystal });
  assert.equal(badRes.status, 'invalid');
  assert.equal(badRes.diagnostics[0].code, 'OUT_OF_RANGE');
  assert.equal((await call('read', { id: 'lean-bad', revision: '1' })).verified, false);

  const outcome = buildExternalOutcome({
    tier: 'external-lean',
    available: true,
    strict: requireExternal,
    executedResult: {
      ok: true,
      durationMs: Date.now() - startedAt,
      details: {
        toolchain: typeKernelSpec.toolchain,
        version: probe.version,
        validCase: okRes.status,
        invalidCase: badRes.diagnostics[0].code,
      },
    },
  });
  evidenceState.tiers.externalLean = outcome;
  assert.equal(outcome.passed, true);
});

test('Tier 3 (External Activepieces CE 0.95.0): isolated Docker compose transfer rehearsal', { timeout: 480000 }, (t) => {
  const probe = probeActivepiecesRuntime(process.env, { requireLive: requireExternal });
  if (!probe.available || !probe.shouldRunLive) {
    const outcome = buildExternalOutcome({
      tier: 'external-activepieces-ce',
      available: probe.available,
      shouldRun: probe.shouldRunLive,
      reason: probe.reason,
      strict: requireExternal,
    });
    outcome.details = {
      dockerAvailable: probe.dockerAvailable,
      pinnedImagesPresent: probe.pinnedImagesPresent,
      composeFile: 'deploy/activepieces/compose.yaml',
      rehearsalScript: 'deploy/activepieces/flow-engine.mjs',
    };
    evidenceState.tiers.externalActivepiecesCe = outcome;
    t.diagnostic(`[SKIPPED] external-activepieces-ce (passed=false): ${outcome.reason}`);
    assert.equal(outcome.status, 'skipped');
    assert.equal(outcome.passed, false);
    return;
  }

  assert.equal(existsSync(join(repoRoot, 'deploy/activepieces/compose.yaml')), true);
  assert.equal(existsSync(join(repoRoot, 'deploy/activepieces/flow-engine.mjs')), true);
  const run = runCommandSync(process.execPath, ['deploy/activepieces/flow-engine.mjs', '--transfer'], {
    timeout: 450000,
  });
  const passLines = run.stdout
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.startsWith('FLOW PASS '));
  const ok = run.ok && passLines.includes('FLOW PASS complete');
  const outcome = buildExternalOutcome({
    tier: 'external-activepieces-ce',
    available: true,
    shouldRun: true,
    strict: requireExternal,
    executedResult: {
      ok,
      durationMs: run.durationMs,
      reason: ok ? 'Isolated Activepieces CE 0.95.0 bidirectional transfer passed' : sanitizeOutput(`${run.stdout}\n${run.stderr}`).slice(-2000),
      details: {
        dockerAvailable: true,
        pinnedImagesPresent: true,
        passSteps: passLines,
      },
    },
  });
  evidenceState.tiers.externalActivepiecesCe = outcome;
  assert.equal(outcome.passed, true, outcome.reason);
});

test.after((t) => {
  evidenceState.tiers.deterministicCore = summarizeCore(evidenceState.components);
  const canonical = JSON.stringify(evidenceState, null, 2);
  const evidenceSha256 = createHash('sha256').update(canonical, 'utf8').digest('hex');
  const payload = { ...evidenceState, evidenceSha256 };
  const summaryLine =
    `[CORE_EVIDENCE] deterministicCore=${payload.tiers.deterministicCore.status}(passed=${payload.tiers.deterministicCore.passed}) ` +
    `externalLean=${payload.tiers.externalLean?.status ?? 'unrun'}(passed=${Boolean(payload.tiers.externalLean?.passed)}) ` +
    `externalActivepiecesCe=${payload.tiers.externalActivepiecesCe?.status ?? 'unrun'}(passed=${Boolean(payload.tiers.externalActivepiecesCe?.passed)}) ` +
    `sha256=${evidenceSha256.slice(0, 12)}`;
  t.diagnostic(summaryLine);
  const outFile = process.env.UNION_CORE_EVIDENCE_OUT;
  if (outFile) {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  }
});
