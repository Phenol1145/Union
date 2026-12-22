#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { computeReportDigest, detectCurrentPlatform, sanitizeText } from '../run-group.mjs';
import {
  validateChannelIsolation,
  validateInstallPath,
  validatePermissionAssertion,
  validatePlatformPath,
} from '../../../packages/platform-contracts/dist/index.js';
import { createEngineHost } from '../../../packages/engine-host/dist/index.js';
import { createGateway, serveGateway } from '../../../packages/unigateway/src/index.mjs';
import {
  DEFAULT_DIST_UI_DIR,
  startConsole,
} from '../../../packages/gateway-console/src/index.mjs';
import { readPrivateDiscovery, statePaths } from '../../../packages/gateway-console/src/daemon.mjs';
import { createPackageManager } from '../../../packages/gateway-packages/src/index.mjs';
import { beginUpdate, recoverLocal } from '../../../packages/gateway-packages/src/recover.mjs';
import {
  computeUiBundleDigest,
  inspectUiInstallation,
  installUi,
  planUiInstall,
  rollbackUi,
  verifySignedUiBundle,
} from '../../../packages/gateway-packages/src/uiInstall.mjs';
import {
  createGatewaySessionBridge,
  createLabTasks,
  sanitizeSessionData,
  sanitizeSessionText,
  SessionBridgeError,
} from '../../../packages/gateway-client/dist/index.js';
import {
  authorizeDynamicPackage,
  resolveConfinedPackagePath,
  RestrictedViewBridge,
  validateConfinedAssetPath,
  verifySignedDynamicCatalog,
} from '../../../packages/view-sdk/dist/index.js';
import { createEngineKernels } from '../../../packages/uniengine/dist/kernels/index.js';
import { createTensorPlugin, KernelDatasetStore, tensorManifest } from '../../../packages/uniengine/dist/dataset/index.js';
import { createLabResultsPlugin, labResultsManifest, LabService } from '../../../packages/uniengine/dist/lab/index.js';
import {
  createFlowPlugin,
  createNetworkPlugin,
  flowManifest,
  javascriptFlow,
} from '../../../packages/uniflowengine/src/index.mjs';
import { createPublisher, readPublisher } from '../../platform/release-key.mjs';
import { MockCredentialService } from '../../platform/single-host/state-migration.mjs';

const securityDir = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = resolve(securityDir, '..', '..', '..');
export const SECURITY_SCHEMA_VERSION = 1;

export const RISK_POLICY = Object.freeze({
  schemaVersion: 1,
  tiers: Object.freeze({
    critical: Object.freeze({
      blocking: true,
      exemptable: false,
      description: 'Session/auth bypass, arbitrary exec/network, secret leakage, signature/digest bypass, PR write-token exposure.',
    }),
    high: Object.freeze({
      blocking: true,
      exemptable: false,
      description: 'Cross-workspace denial failure, insecure 0644/world-readable credentials, unpinned action or downgrade acceptance.',
    }),
    medium: Object.freeze({
      blocking: true,
      exemptable: true,
      maxExceptionDays: 30,
      description: 'Non-critical CI hygiene warning; blocks unless covered by a non-expired exception with rationale and re-verification criterion.',
    }),
    low: Object.freeze({
      blocking: false,
      exemptable: true,
      description: 'Informational security hardening recommendation.',
    }),
  }),
});

export function buildSyntheticCanaries() {
  return Object.freeze({
    apiKey: ['sk', 'test', 'canary', '9a8b7c6d5e4f3a2b1c0d'].join('-'),
    mgmtToken: ['tok', 'mgmt', 'canary', '7f6e5d4c3b2a1908'].join('_'),
    ghToken: ['ghp', 'canaryTestToken0123456789abcdef'].join('_'),
    bearer: 'Bearer ' + ['canary', 'bearer', 'secret', '9876543210'].join('_'),
    homeMac: ['/Users', 'canary-user', 'Documents', 'private-vault'].join('/'),
    homeLinux: ['/home', 'canary-user', '.ssh', 'id_ed25519'].join('/'),
    homeWindows: ['C:', 'Users', 'canary-user', 'AppData', 'Local', 'secrets.json'].join('\\'),
    privateKeyPem: [
      '-----BEGIN ' + 'PRIVATE KEY-----',
      'MC4CAQAwBQYDK2VwBCIEICanarySyntheticOnlyDoNotUse0000000000000000',
      '-----END ' + 'PRIVATE KEY-----',
    ].join('\n'),
  });
}

export function redactSecurityText(input, { extraSecrets = [], extraPaths = [] } = {}) {
  let out = sanitizeText(input, extraPaths);
  out = out.replace(/file:\/\/\/(?:Users|home)\/[^\s'"`,;)}\]]+/gi, '<HOME_URI>');
  out = out.replace(/file:\/\/\/[A-Za-z]:\/Users\/[^\s'"`,;)}\]]+/gi, '<HOME_URI>');
  out = out.replace(/(?:^|(?<=[\s'"`(=,:]))\/(?:Users|home)\/[^\s'"`,;)}\]]+/g, '<PERSONAL_PATH>');
  out = out.replace(/(?:^|(?<=[\s'"`(=,:]))[A-Za-z]:\\Users\\[^\s'"`,;)}\]]+/g, '<PERSONAL_PATH>');
  out = out.replace(/\b(?:tok|mgmt|admin|biz|sess)[_-][A-Za-z0-9_-]{8,}\b/g, '[REDACTED_TOKEN]');
  out = out.replace(/\b(?:sk|pk)-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_API_KEY]');
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.trim().length >= 6) {
      out = out.split(secret.trim()).join('[REDACTED_SECRET]');
    }
  }
  return out;
}

export function findCanaryLeaks(value, canaries, path = '$') {
  const leaks = [];
  const entries = Object.entries(canaries || {});
  function visit(node, loc) {
    if (typeof node === 'string') {
      for (const [name, needle] of entries) {
        if (needle && node.includes(needle)) {
          leaks.push({ name, location: loc });
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        visit(node[i], `${loc}[${i}]`);
      }
      return;
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        visit(k, `${loc}.<key:${k}>`);
        visit(v, `${loc}.${k}`);
      }
    }
  }
  visit(value, path);
  return leaks;
}

export function assertNoCanaryLeaks(value, canaries, label = 'payload') {
  const leaks = findCanaryLeaks(value, canaries, label);
  if (leaks.length > 0) {
    const err = new Error(`Synthetic secret canary leaked in ${leaks.map(l => `${l.name}@${l.location}`).join(', ')}`);
    err.code = 'CANARY_LEAK_DETECTED';
    err.leaks = leaks;
    throw err;
  }
}

export function validateSecurityExceptions(exceptions = [], now = new Date()) {
  if (!Array.isArray(exceptions)) {
    throw Object.assign(new Error('security exceptions must be an array'), { code: 'INVALID_EXCEPTION' });
  }
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));
  assert.ok(Number.isFinite(nowMs), 'Invalid evaluation timestamp');

  const active = [];
  const violations = [];

  for (const item of exceptions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      violations.push({ code: 'INVALID_EXCEPTION', severity: 'high', detail: 'Exception entry must be an object' });
      continue;
    }
    const { id, findingCode, severity, reason, owner, expiresAt, reverifyTrigger } = item;
    if (!id || !findingCode || !reason || !owner || !expiresAt || !reverifyTrigger) {
      violations.push({
        code: 'INVALID_EXCEPTION',
        severity: 'high',
        detail: `Exception "${id || 'unknown'}" is missing required fields (id, findingCode, severity, reason, owner, expiresAt, reverifyTrigger)`,
      });
      continue;
    }
    if (severity === 'critical' || severity === 'high') {
      violations.push({
        code: 'UNEXEMPTABLE_RISK',
        severity,
        detail: `Exception "${id}" attempts to waive non-exemptable "${severity}" risk "${findingCode}"`,
      });
      continue;
    }
    const expMs = Date.parse(String(expiresAt));
    if (!Number.isFinite(expMs)) {
      violations.push({
        code: 'INVALID_EXCEPTION',
        severity: 'high',
        detail: `Exception "${id}" has invalid expiresAt "${expiresAt}"`,
      });
      continue;
    }
    if (expMs <= nowMs) {
      violations.push({
        code: 'EXPIRED_EXCEPTION',
        severity: 'high',
        detail: `Exception "${id}" for "${findingCode}" expired at ${expiresAt}`,
      });
      continue;
    }
    const maxWindowMs = RISK_POLICY.tiers.medium.maxExceptionDays * 86_400_000;
    if (expMs - nowMs > maxWindowMs) {
      violations.push({
        code: 'EXCEPTION_TTL_EXCEEDED',
        severity: 'medium',
        detail: `Exception "${id}" exceeds maximum ${RISK_POLICY.tiers.medium.maxExceptionDays}-day TTL`,
      });
      continue;
    }
    active.push({ id, findingCode, severity, reason, owner, expiresAt, reverifyTrigger });
  }

  return {
    ok: violations.length === 0,
    active,
    violations,
  };
}

function makeTempSandbox(prefix = 'union-sec-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function buildConsoleBundle(dir) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const packages = [];
  const files = {};
  for (const id of ['unidataengine', 'uniflowengine']) {
    for (const version of ['1.0.0', '2.0.0']) {
      const code =
        'export function createPlugins({approved,options}) {' +
        'if(!options.dataRoot) throw Error("missing data root");' +
        'return approved.map(manifest=>({manifest,setup:()=>()=>' + JSON.stringify(version) + '}))}\n' +
        'export function probe(){return {library:true}}\n';
      const bytes = Buffer.from(code, 'utf8');
      const sha256 = sha256Hex(bytes);
      const manifest = {
        schemaVersion: 1,
        kind: 'runtime',
        id,
        host: id,
        version,
        platforms: ['*'],
        dependencies: {},
        conflicts: [],
        operations: [],
      };
      packages.push({
        manifest,
        files: [{ executable: true, size: bytes.length, path: 'bin/entry.mjs', sha256 }],
      });
      files[sha256] = bytes.toString('base64');
    }
  }
  const payload = JSON.stringify({ version: 1, packages });
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64');
  const bundle = Buffer.from(JSON.stringify({ catalog: { publisher: 'sec-test', payload, signature }, files }));
  const offlinePath = join(dir, 'bundle.json');
  writeFileSync(offlinePath, bundle);

  const demoManifest = {
    schemaVersion: 1,
    kind: 'plugin',
    id: 'demo.unidataengine',
    host: 'unidataengine',
    version: '1.0.0',
    platforms: ['*'],
    dependencies: {},
    conflicts: [],
    operations: [
      {
        id: 'edit.v1',
        contractVersion: '1.0.0',
        ns: 'demo',
        method: 'edit',
        permissions: ['read'],
        entries: ['workflow'],
        mode: 'sync',
        provider: 'demo.unidataengine',
        input: { type: 'object', properties: {} },
        output: { type: 'string' },
      },
    ],
  };

  return {
    privateKey,
    publicKey,
    offlinePath,
    config: {
      keys: { 'sec-test': publicKey.export({ type: 'spki', format: 'pem' }) },
      engines: [{ id: 'unidataengine', approved: [demoManifest], autoStart: false }],
      offline: offlinePath,
    },
  };
}

// ---------- Probe 1: Session, Nonce, Revoke, Expiry, Cross-Workspace & Channel Isolation ----------

export async function probeSessionAndChannelIsolation() {
  const t0 = Date.now();
  const assertions = [];
  const sandbox = makeTempSandbox('union-sec-session-');
  const stateDir = join(sandbox.dir, 'state');

  try {
    const { config } = buildConsoleBundle(sandbox.dir);
    // 1. Live startConsole with UI attached + short TTLs for real expiry verification
    const consoleInst = await startConsole({
      stateDir,
      config,
      withUi: true,
      launchTtlMs: 10_000,
      sessionTtlMs: 120,
    });
    try {
      const discovery = readPrivateDiscovery(statePaths(stateDir).discoveryFile);
      const nonce = new URL(consoleInst.url).hash.slice(1);
      assert.ok(nonce.length >= 20, 'launch link must include high-entropy #nonce');

      // Single-use nonce exchange -> 200 OK
      const s1 = await fetch(consoleInst.origin + '/session', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + nonce },
      });
      assert.equal(s1.status, 200);
      const s1Json = await s1.json();
      assert.ok(s1Json.token && s1Json.sessionId);
      assertions.push('single-use-nonce-exchange');

      // Replay same nonce -> 401 UNAUTHORIZED
      const replay = await fetch(consoleInst.origin + '/session', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + nonce },
      });
      assert.equal(replay.status, 401);
      assert.equal((await replay.json()).error, 'UNAUTHORIZED');
      assertions.push('single-use-nonce-replay-denied');

      // Browser token works on allowed read action with matching callerSurface
      const okRead = await fetch(consoleInst.origin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + s1Json.token, 'content-type': 'application/json' },
        body: JSON.stringify({
          apiVersion: 1,
          instanceId: consoleInst.instanceId,
          callerSurface: 'browser-ui',
          action: 'status.read',
        }),
      });
      assert.equal(okRead.status, 200);

      // Browser token denied on LOCAL_CLI_ONLY actions
      for (const action of ['service.start', 'grants.issue', 'trace.query', 'client.issue', 'ui.install']) {
        const res = await fetch(consoleInst.origin + '/manage', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + s1Json.token, 'content-type': 'application/json' },
          body: JSON.stringify({ action, args: [] }),
        });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).error, 'LOCAL_CLI_ONLY');
      }
      assertions.push('browser-local-cli-only-enforced');

      // Surface spoofing denied
      const spoofCli = await fetch(consoleInst.origin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + s1Json.token, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status.read', args: [], callerSurface: 'cli' }),
      });
      assert.equal(spoofCli.status, 403);
      assert.equal((await spoofCli.json()).error, 'FORBIDDEN');

      const spoofBrowser = await fetch(consoleInst.origin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + discovery.secret, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status.read', args: [], callerSurface: 'browser-ui' }),
      });
      assert.equal(spoofBrowser.status, 403);
      assert.equal((await spoofBrowser.json()).error, 'FORBIDDEN');
      assertions.push('caller-surface-spoofing-denied');

      // Explicit session revocation -> 401 on subsequent request
      const rev = await fetch(consoleInst.origin + '/session/revoke', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + s1Json.token },
      });
      assert.equal(rev.status, 200);
      const afterRev = await fetch(consoleInst.origin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + s1Json.token, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status.read', args: [] }),
      });
      assert.equal(afterRev.status, 401);
      assertions.push('browser-session-revoke-enforced');

      // Session expiry verification using second fresh launch link
      const linkRes = await fetch(consoleInst.origin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + discovery.secret, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'link.issue', args: [] }),
      });
      assert.equal(linkRes.status, 200);
      const linkNonce = new URL((await linkRes.json()).url).hash.slice(1);
      const s2 = await fetch(consoleInst.origin + '/session', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + linkNonce },
      });
      assert.equal(s2.status, 200);
      const { token: expToken } = await s2.json();
      await sleep(160);
      const afterExpiry = await fetch(consoleInst.origin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + expToken, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status.read', args: [] }),
      });
      assert.equal(afterExpiry.status, 401);
      assertions.push('browser-session-expiry-enforced');

      // Channel isolation: business-rpc vs management-api
      const bizClient = consoleInst.connect({ userId: 'u-sec', workspaceId: 'ws-a', entry: 'workbench' });
      const bizOnManage = await fetch(consoleInst.origin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + bizClient.token, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status.read', args: [] }),
      });
      assert.equal(bizOnManage.status, 403);
      assert.equal((await bizOnManage.json()).error, 'FORBIDDEN');

      const bizOnImport = await fetch(consoleInst.origin + '/import', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + bizClient.token, 'content-type': 'application/octet-stream' },
        body: Buffer.from('{}'),
      });
      assert.equal(bizOnImport.status, 403);
      assert.equal((await bizOnImport.json()).error, 'FORBIDDEN');

      const mgmtOnRpc = await fetch(consoleInst.rpcUrl + '/rpc', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + discovery.secret, 'content-type': 'application/json' },
        body: JSON.stringify({ ns: 'demo', method: 'edit', params: {}, auth: { token: discovery.secret } }),
      });
      assert.equal(mgmtOnRpc.status, 401);

      const mgmtMethodOnRpc = await fetch(consoleInst.rpcUrl + '/rpc', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + bizClient.token, 'content-type': 'application/json' },
        body: JSON.stringify({ ns: 'management', method: 'status', params: {}, auth: { token: bizClient.token } }),
      });
      assert.equal((await mgmtMethodOnRpc.json()).ok, false);
      assertions.push('channel-isolation-business-vs-management');
    } finally {
      await consoleInst.close();
    }

    // Expired launch nonce check
    const shortLaunchDir = join(sandbox.dir, 'state-short-launch');
    const shortLaunchConsole = await startConsole({
      stateDir: shortLaunchDir,
      config,
      withUi: true,
      launchTtlMs: 40,
      sessionTtlMs: 5_000,
    });
    try {
      const expiredNonce = new URL(shortLaunchConsole.url).hash.slice(1);
      await sleep(70);
      const res = await fetch(shortLaunchConsole.origin + '/session', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + expiredNonce },
      });
      assert.equal(res.status, 401);
      assertions.push('launch-nonce-expiry-enforced');
    } finally {
      await shortLaunchConsole.close();
    }

    // Contract + serveGateway local-admin denial + cross-workspace Gateway/SessionBridge isolation
    assert.throws(
      () => validateChannelIsolation('business-rpc', 'service.stop', 'business-session'),
      err => err?.code === 'BUSINESS_RPC_FORBIDDEN',
    );
    assert.throws(
      () => validateChannelIsolation('business-rpc', 'demo.edit', 'management-cli'),
      err => err?.code === 'BUSINESS_RPC_FORBIDDEN',
    );
    assert.throws(
      () => validateChannelIsolation('management-api', 'grants.issue', 'management-browser'),
      err => err?.code === 'LOCAL_CLI_ONLY',
    );

    const gwManifest = {
      schemaVersion: 1,
      id: 'sec.demo',
      kind: 'plugin',
      host: 'unidataengine',
      version: '1.0.0',
      platforms: ['*'],
      dependencies: {},
      conflicts: [],
      operations: [
        {
          id: 'sec.read.v1',
          provider: 'sec.demo',
          ns: 'sec',
          method: 'read',
          contractVersion: '1.0.0',
          mode: 'sync',
          permissions: ['read'],
          entries: ['workflow'],
          input: { type: 'object', properties: { workspaceId: { type: 'string' } } },
          output: { type: 'object', properties: { ok: { type: 'boolean' } } },
        },
      ],
    };
    const gw = createGateway({ approved: [gwManifest] });
    gw.register(gwManifest, async (_op, params, ctx) => {
      if (params?.workspaceId && params.workspaceId !== ctx.workspaceId) {
        const err = new Error('cross-workspace');
        err.code = 'FORBIDDEN';
        throw err;
      }
      return { ok: true };
    });
    gw.grant({
      id: 'g-ws-a',
      userId: 'u-sec',
      workspaceId: 'ws-a',
      operationId: 'sec.read.v1',
      permissions: ['read'],
    });
    const rpcServer = await serveGateway({ gateway: gw, stateDir: join(sandbox.dir, 'rpc-state') });
    try {
      assert.throws(
        () => rpcServer.connect({ userId: 'u-sec', workspaceId: 'ws-a', local: true, entry: 'local-admin' }),
        err => err?.code === 'FORBIDDEN',
      );
      const sessWsA = gw.open({ userId: 'u-sec', workspaceId: 'ws-a', entry: 'workflow' });
      const sessWsB = gw.open({ userId: 'u-sec', workspaceId: 'ws-b', entry: 'workflow' });
      assert.deepEqual(await sessWsA.call({ ns: 'sec', method: 'read', params: { workspaceId: 'ws-a' } }), { ok: true });
      await assert.rejects(
        () => sessWsB.call({ ns: 'sec', method: 'read', params: { workspaceId: 'ws-a' } }),
        err => err?.code === 'FORBIDDEN',
      );
      assertions.push('cross-workspace-gateway-denial');
    } finally {
      await rpcServer.close();
      gw.close();
    }

    // Workbench GatewaySessionBridge: reject admin token injection & invalidate old session on workspace switch
    assert.throws(
      () =>
        createGatewaySessionBridge({
          gatewayUrl: 'http://127.0.0.1:47290',
          entry: 'workbench',
          scope: { userId: 'u-sec', workspaceId: 'ws-a', moduleId: 'unimap' },
          token: 'mgmt_forbidden_token_1234',
        }),
      err => err?.code === 'FORBIDDEN',
    );
    assert.throws(
      () =>
        createGatewaySessionBridge({
          gatewayUrl: 'http://127.0.0.1:47290',
          managementUrl: 'http://127.0.0.1:47290',
          entry: 'workbench',
          scope: { userId: 'u-sec', workspaceId: 'ws-a', moduleId: 'unimap' },
          token: 'biz_tok_a_123456',
        }),
      err => err?.code === 'FORBIDDEN',
    );
    const bridge = createGatewaySessionBridge({
      gatewayUrl: 'http://127.0.0.1:47290',
      entry: 'workbench',
      scope: { userId: 'u-sec', workspaceId: 'ws-a', moduleId: 'unimap' },
      token: 'biz_tok_ws_a_999999',
      operations: [
        {
          operationId: 'storage.read.v1',
          ns: 'storage',
          method: 'read',
          engine: 'unidataengine',
          permissions: ['read'],
        },
      ],
      grants: { 'storage.read.v1': ['read'] },
      fetchFn: async () => new Response(JSON.stringify({ ok: true, result: { value: 1 } }), { status: 200 }),
    });
    const oldSession = bridge.session;
    bridge.switchWorkspace({ workspaceId: 'ws-b', token: 'biz_tok_ws_b_999999' });
    await assert.rejects(
      () => oldSession.call({ ns: 'storage', method: 'read', params: {} }),
      err => err?.code === 'WORKSPACE_SWITCHED' || err?.code === 'SESSION_REVOKED',
    );
    bridge.dispose();
    assertions.push('workbench-session-bridge-isolation-and-switch-invalidation');

    return {
      id: 'session-isolation',
      severity: 'critical',
      status: 'passed',
      passed: true,
      durationMs: Date.now() - t0,
      testsTotal: assertions.length,
      testsPassed: assertions.length,
      testsFailed: 0,
      assertions,
    };
  } finally {
    sandbox.cleanup();
  }
}

// ---------- Probe 2: Unauthorized Network / Exec / Path-Traversal Denial ----------

export async function probeUnauthorizedExecNetPath() {
  const t0 = Date.now();
  const assertions = [];
  const sandbox = makeTempSandbox('union-sec-exec-');

  try {
    // 1. RestrictedViewBridge undeclared ops, cross-view R/W, and confined path traversal
    const entrySource = 'export function render() { return "hello"; }\n';
    const entrySha = sha256Hex(Buffer.from(entrySource, 'utf8'));
    const viewManifest = {
      schemaVersion: 1,
      id: 'org.sec.sample-view',
      issuer: 'sec-publisher',
      version: '1.0.0',
      hostApiRange: '^1.0.0',
      entry: 'index.js',
      sha256: entrySha,
      requiredPermissions: ['view.render', 'selection.emit'],
      visibleSelection: { kind: 'catalog.v1', fields: ['id', 'label'], maxItems: 10, maxLabelLength: 64 },
      outputTypes: ['render.v1', 'selection.v1'],
      activationTriggers: ['explicit'],
    };
    const bridge = new RestrictedViewBridge();
    const emitted = [];
    const viewSess = await bridge.openSession({
      manifest: viewManifest,
      source: entrySource,
      approval: {
        id: 'org.sec.sample-view',
        issuer: 'sec-publisher',
        version: '1.0.0',
        sha256: entrySha,
        allow: ['view.render', 'selection.emit'],
        allowOutputTypes: ['render.v1', 'selection.v1'],
      },
      selectionTitle: 'Items',
      selectionItems: [{ id: 'item-1', label: 'Safe', adminToken: 'secret-dropped', filePath: '/etc/passwd' }],
      onRender: () => {},
      onSelection: evt => emitted.push(evt),
    });
    assert.equal(viewSess.visibleInput.items[0].adminToken, undefined);
    assert.equal(viewSess.visibleInput.items[0].filePath, undefined);
    viewSess.receiveMessage({ op: 'view.render', status: 'ready' });
    viewSess.receiveMessage({ op: 'selection.emit', id: 'item-1' });
    assert.equal(emitted.length, 1);

    for (const forbiddenOp of ['process.exec', 'shell.exec', 'node.fs', 'gateway.rpc', 'vscode.api', 'local-admin']) {
      assert.throws(
        () => viewSess.receiveMessage({ op: forbiddenOp }),
        err => err?.code === 'UNDECLARED_OPERATION',
      );
    }
    assert.throws(
      () => viewSess.receiveMessage({ op: 'crossView.read', target: 'other' }),
      err => err?.code === 'CROSS_VIEW_VIOLATION',
    );
    assert.throws(
      () => viewSess.receiveMessage({ op: 'selection.emit', id: 'item-1', targetViewId: 'other.view' }),
      err => err?.code === 'CROSS_VIEW_VIOLATION',
    );
    assert.throws(
      () => viewSess.receiveMessage({ op: 'selection.emit', id: 'item-1' }, { sourceViewId: 'forged.view' }),
      err => err?.code === 'CROSS_VIEW_VIOLATION',
    );
    assert.throws(
      () => validateConfinedAssetPath('../etc/passwd', 'entry', 'org.sec.sample-view'),
      err => err?.code === 'PATH_TRAVERSAL' || err?.code === 'UNSAFE_PATH',
    );
    assert.throws(
      () => resolveConfinedPackagePath(sandbox.dir, '../../escape.js', 'org.sec.sample-view'),
      err => err?.code === 'PATH_TRAVERSAL' || err?.code === 'UNSAFE_PATH',
    );
    bridge.disposeAll();
    assertions.push('restricted-view-bridge-and-path-confinement');

    // 2. flow.runCell sandboxed worker isolation (refuses network, fs, process exit) + LabService local exec denial
    const kernels = createEngineKernels({ vaultRoot: sandbox.dir, dbPath: join(sandbox.dir, 'data.sqlite') });
    const store = new KernelDatasetStore(kernels);
    const approved = [flowManifest, tensorManifest, labResultsManifest];
    const audit = [];
    const gateway = createGateway({
      approved,
      audit: r => audit.push(r),
      delegations: {
        'flow.runCell.v1': ['tensor.resolve.v1', 'lab.saveResult.v1'],
      },
    });
    const dataHost = createEngineHost({ gateway, approved, id: 'unidataengine' });
    const flowHost = createEngineHost({ gateway, approved, id: 'uniflowengine' });
    try {
      const saveCell = source =>
        store.save('tables', 'sec_book', {
          id: 'sec_book',
          name: 'Security cells',
          columns: [{ id: 'a', name: 'code' }],
          rows: [{ id: 'r1', cells: { a: source }, cellTypes: { a: { kind: 'code', language: 'javascript' } } }],
        });

      saveCell('fetch("https://example.invalid")');
      const table = store.tensors.read('sec_book');
      const actor = { userId: 'u-sec', workspaceId: 'ws-sec', taskId: 'lab-sec' };
      await dataHost.start([
        createTensorPlugin({
          store,
          workspace: 'ws-sec',
          authorize: req => req.userId === actor.userId && req.taskId === actor.taskId,
        }),
        createLabResultsPlugin({
          store,
          workspace: 'ws-sec',
          authorize: req => req.projectId === 'p-sec' && req.userId === actor.userId,
        }),
      ]);
      await flowHost.start([
        createFlowPlugin({
          dbPath: join(sandbox.dir, 'jobs.sqlite'),
          flows: { 'cell.sec_book': javascriptFlow({ projectId: 'p-sec', tensorId: 'sec_book', timeoutMs: 250 }) },
        }),
      ]);
      for (const m of approved) {
        for (const op of m.operations) {
          gateway.grant({ ...actor, id: `g-${op.id}`, operationId: op.id, permissions: op.permissions });
        }
      }
      const viewSessRpc = gateway.open({ ...actor, entry: 'vscode' });
      const workerSessRpc = gateway.open({ ...actor, entry: 'workflow' });
      const tasks = createLabTasks(viewSessRpc);

      for (const [label, code] of [
        ['network', 'fetch("https://example.invalid")'],
        ['fs', 'require("node:fs").readFileSync("/etc/passwd")'],
        ['process-exit', 'process.exit(1)'],
      ]) {
        saveCell(code);
        const curTable = store.tensors.read('sec_book');
        const ref = { ...curTable.ref(curTable.at(0, 0).id, 'pinned'), projectId: 'p-sec', operationId: randomUUID() };
        await tasks.submit(ref);
        const res = await workerSessRpc.call({ ns: 'flow', method: 'runCell', params: { operationId: ref.operationId } });
        assert.equal(res.status, 'rejected', `expected ${label} cell to be rejected`);
        assert.equal(res.reason, 'execution-error');
      }
      assert.equal(audit.some(e => e.operationId === 'lab.saveResult.v1'), false);
      assertions.push('flow-runcell-sandbox-blocks-network-fs-exit');

      // Direct LabService local terminal/notebook execution refusal
      let ptcCalls = 0;
      const lab = new LabService({
        kernels,
        ptc: {
          runSlice() {
            ptcCalls++;
            throw new Error('local execution must never run');
          },
        },
      });
      await assert.rejects(
        () => lab.execPtc({ language: 'bash', kernelId: 'bash-default', code: 'id' }),
        /UniFlowEngine/,
      );
      await assert.rejects(() => lab.notebooks.executeCell({ code: 'print(1)' }), /UniFlowEngine/);
      assert.equal(ptcCalls, 0);
      assertions.push('lab-service-blocks-local-exec-bypass');
    } finally {
      await flowHost.stop();
      await dataHost.stop();
      gateway.close();
      kernels.dispose();
    }

    // 3. Flow network plugin denies unapproved origin, traversal, secret query params, and cross-workspace context
    assert.throws(
      () =>
        createNetworkPlugin({
          providers: {
            bad: {
              origin: 'http://remote.example.invalid',
              prefix: '/api/',
              userId: 'u-sec',
              workspaceId: 'ws-a',
              taskId: 't-1',
            },
          },
        }),
      err => err?.code === 'INVALID_PARAMS',
    );
    const netPlugin = createNetworkPlugin({
      providers: {
        crossref: {
          origin: 'https://api.crossref.org',
          prefix: '/works/',
          userId: 'u-sec',
          workspaceId: 'ws-a',
          taskId: 't-1',
        },
      },
    });
    const netHandler = netPlugin.setup();
    const ac = new AbortController();
    await assert.rejects(
      () =>
        netHandler(null, { provider: 'crossref', path: '/works/test', method: 'GET' }, {
          userId: 'u-sec',
          workspaceId: 'ws-other',
          taskId: 't-1',
          signal: ac.signal,
        }),
      err => err?.code === 'FORBIDDEN',
    );
    await assert.rejects(
      () =>
        netHandler(null, { provider: 'crossref', path: '/works/../admin', method: 'GET' }, {
          userId: 'u-sec',
          workspaceId: 'ws-a',
          taskId: 't-1',
          signal: ac.signal,
        }),
      err => err?.code === 'FORBIDDEN',
    );
    await assert.rejects(
      () =>
        netHandler(null, { provider: 'crossref', path: '/works/test?api_key=leak', method: 'GET' }, {
          userId: 'u-sec',
          workspaceId: 'ws-a',
          taskId: 't-1',
          signal: ac.signal,
        }),
      err => err?.code === 'FORBIDDEN',
    );
    assertions.push('flow-network-plugin-denies-cross-workspace-ssrf-and-secret-query');

    // 4. platformMatrix & onboarding path traversal / reserved name / system prefix / symlink checks
    assert.equal(validatePlatformPath('macos-arm64', '研究 工作区/实验 A.txt'), '研究 工作区/实验 A.txt');
    for (const bad of ['../escape.txt', '/etc/passwd', 'a/CON.txt', 'bad\0path', 'trailing.']) {
      assert.throws(() => validatePlatformPath('windows-x64', bad), err => err?.code === 'INVALID_PATH');
    }
    assert.throws(
      () => validatePlatformPath('macos-arm64', 'readme.md', { existingPaths: ['README.md'] }),
      err => err?.code === 'CASE_COLLISION',
    );

    assert.equal(validateInstallPath('/tmp/union-safe/工作区 state').style, 'posix');
    for (const unsafe of ['/etc/union', '/System/Library/union', 'C:\\Windows\\union', '~/.vscode/extensions/union', '~/Zotero/union', '~/../escape']) {
      assert.throws(() => validateInstallPath(unsafe), err => err?.code === 'UNSAFE_INSTALL_PATH');
    }
    assert.throws(
      () => validateInstallPath('/tmp/union-safe/sym', 'installPath', { isSymlink: true }),
      err => err?.code === 'UNSAFE_INSTALL_PATH',
    );
    assert.throws(
      () => validateInstallPath('/tmp/union-safe/notmine', 'installPath', { ownerMatchesCurrentUser: false }),
      err => err?.code === 'PERMISSION_DENIED',
    );
    assertions.push('platform-matrix-and-onboarding-path-guards');

    return {
      id: 'unauthorized-exec-net-path',
      severity: 'critical',
      status: 'passed',
      passed: true,
      durationMs: Date.now() - t0,
      testsTotal: assertions.length,
      testsPassed: assertions.length,
      testsFailed: 0,
      assertions,
    };
  } finally {
    sandbox.cleanup();
  }
}

// ---------- Probe 3: Credential & State File Permissions + Zero Startup Keychain Probe ----------

export async function probeCredentialAndFilePermissions() {
  const t0 = Date.now();
  const assertions = [];
  const notApplicable = [];
  const sandbox = makeTempSandbox('union-sec-perms-');
  const isPosix = process.platform !== 'win32';

  try {
    const stateDir = join(sandbox.dir, 'state');
    const { config } = buildConsoleBundle(sandbox.dir);

    const consoleInst = await startConsole({ stateDir, config, withUi: true });
    try {
      const paths = statePaths(stateDir);
      if (isPosix) {
        for (const privFile of [paths.discoveryFile, paths.pidFile, paths.lockFile]) {
          const mode = statSync(privFile).mode & 0o777;
          assert.equal(mode & 0o077, 0, `expected private 0600 permissions for ${privFile}`);
          validatePermissionAssertion('linux-x64', { kind: 'posix-mode', mode, role: 'private-file' });
        }
        for (const privDir of [paths.root, paths.instancesDir, join(paths.root, 'trace')]) {
          const mode = statSync(privDir).mode & 0o777;
          assert.equal(mode & 0o077, 0, `expected private 0700 permissions for ${privDir}`);
          validatePermissionAssertion('linux-x64', { kind: 'posix-mode', mode, role: 'private-dir' });
        }
        assertions.push('posix-console-state-0600-0700-enforced');
      }
    } finally {
      await consoleInst.close();
    }

    if (isPosix) {
      // Tampered permissions / symlink on discovery file rejected
      const badState = join(sandbox.dir, 'bad-state');
      mkdirSync(badState, { recursive: true, mode: 0o700 });
      const badDiscovery = join(badState, 'console.json');
      writeFileSync(
        badDiscovery,
        JSON.stringify({ pid: process.pid, origin: 'http://127.0.0.1:40000', secret: 'a'.repeat(43) }),
        { mode: 0o600 },
      );
      chmodSync(badDiscovery, 0o644);
      assert.throws(() => readPrivateDiscovery(badDiscovery), err => err?.code === 'UNSAFE_STATE');

      const symDiscovery = join(badState, 'console-sym.json');
      symlinkSync(badDiscovery, symDiscovery);
      assert.throws(() => readPrivateDiscovery(symDiscovery), err => err?.code === 'UNSAFE_STATE');
      assertions.push('posix-tampered-0644-and-symlink-discovery-rejected');

      // Publisher private key 0o600 + symlink/0o644 rejection
      const keyFile = join(sandbox.dir, 'publisher.pem');
      const pub = createPublisher(keyFile);
      assert.equal(statSync(keyFile).mode & 0o077, 0);
      assert.ok(pub.equals(readPublisher(keyFile).publicKey));
      const keySym = join(sandbox.dir, 'publisher-link.pem');
      symlinkSync(keyFile, keySym);
      assert.throws(() => readPublisher(keySym));
      chmodSync(keyFile, 0o644);
      assert.throws(() => readPublisher(keyFile));
      assertions.push('posix-publisher-key-0600-enforced');

      // UI state.json 0o600 + rejection when chmod 0o644
      const uiStateRoot = join(sandbox.dir, 'ui-state');
      installUi({ stateDir: uiStateRoot, sourceDir: DEFAULT_DIST_UI_DIR });
      const uiStateFile = join(uiStateRoot, 'ui', 'state.json');
      assert.equal(statSync(uiStateFile).mode & 0o077, 0);
      chmodSync(uiStateFile, 0o644);
      const inspected = inspectUiInstallation(uiStateRoot, { verify: false });
      assert.equal(inspected.error, 'UNSAFE_STATE');
      assertions.push('posix-ui-state-0600-enforced');
    } else {
      notApplicable.push({
        id: 'posix-live-chmod-mode-probes',
        platform: detectCurrentPlatform(),
        status: 'not_applicable',
        reason: 'Live POSIX 0o077/0o600/0o700 mode bit probes do not apply on Windows NTFS; covered by Windows ACL contract checks.',
      });
    }

    // Windows ACL & POSIX cross-platform permission contract enforcement (prevents false green)
    assert.deepEqual(
      validatePermissionAssertion('windows-x64', {
        kind: 'windows-acl',
        ownerMatchesCurrentUser: true,
        inheritanceDisabled: true,
        foreignPrincipalsCount: 0,
      }),
      { status: 'passed', model: 'windows-acl' },
    );
    assert.throws(
      () => validatePermissionAssertion('windows-x64', { kind: 'posix-mode', mode: 0o600, role: 'private-file' }),
      err => err?.code === 'NOT_APPLICABLE_ASSERTION',
    );
    assert.throws(
      () =>
        validatePermissionAssertion('windows-x64', {
          kind: 'windows-acl',
          ownerMatchesCurrentUser: true,
          inheritanceDisabled: false,
          foreignPrincipalsCount: 1,
        }),
      err => err?.code === 'INSECURE_PERMISSIONS',
    );
    assert.throws(
      () => validatePermissionAssertion('linux-x64', { kind: 'posix-mode', mode: 0o644, role: 'private-file' }),
      err => err?.code === 'INSECURE_PERMISSIONS',
    );
    assertions.push('windows-acl-and-posix-contract-guards');

    // MockCredentialService: zero startup keychain probe, strict identity isolation, no plaintext export, non-blocking decline
    const creds = new MockCredentialService();
    assert.equal(creds.startupProbeCount, 0);
    assert.equal(creds.keychainProbeLog.length, 0);
    assert.throws(() => creds.probeSystemKeychain('startup'), err => err?.code === 'ISOLATION_VIOLATION');

    const scopeA = { userId: 'user-a', workspaceId: 'ws-1', moduleId: 'unimap' };
    const scopeB = { userId: 'user-b', workspaceId: 'ws-1', moduleId: 'unimap' };
    const syntheticSecret = ['sec', 'cred', 'canary', 'only'].join('_');
    creds.storeSecret(scopeA, 'llm.apiKey', syntheticSecret);
    assert.equal(creds.getSecret(scopeA, 'llm.apiKey').value, syntheticSecret);
    const crossDenied = creds.getSecret(scopeB, 'llm.apiKey');
    assert.equal(crossDenied.allowed, false);
    assert.equal(crossDenied.reason, 'IDENTITY_MISMATCH');
    assert.equal(crossDenied.value, null);

    const exported = creds.exportRedactedDescriptors(scopeA);
    assert.equal(JSON.stringify(exported).includes(syntheticSecret), false);

    assert.throws(
      () => creds.requestReauth({ scope: scopeB, secretKey: 'llm.apiKey', userInitiated: false }),
      err => err?.code === 'ISOLATION_VIOLATION',
    );
    const declined = creds.requestReauth({
      scope: scopeB,
      secretKey: 'llm.apiKey',
      userInitiated: true,
      promptHandler: () => ({ decision: 'decline' }),
    });
    assert.equal(declined.status, 'reauth-declined');
    assert.equal(declined.blocked, false);
    assertions.push('mock-credential-service-zero-startup-probe-and-isolation');

    return {
      id: 'credential-permissions',
      severity: 'high',
      status: 'passed',
      passed: true,
      durationMs: Date.now() - t0,
      testsTotal: assertions.length,
      testsPassed: assertions.length,
      testsFailed: 0,
      assertions,
      notApplicable,
    };
  } finally {
    sandbox.cleanup();
  }
}

// ---------- Probe 4: Log, Error, Export & Webview Snapshot Secret Redaction (Canaries) ----------

export async function probeSecretRedactionCanaries() {
  const t0 = Date.now();
  const assertions = [];
  const canaries = buildSyntheticCanaries();
  const sandbox = makeTempSandbox('union-sec-canary-');

  try {
    // 1. GatewaySessionBridge logs, errors, exports, and Webview snapshots
    const bridge = createGatewaySessionBridge({
      gatewayUrl: 'http://127.0.0.1:47290',
      entry: 'workbench',
      scope: { userId: 'u-canary', workspaceId: 'ws-canary', moduleId: 'unimap' },
      token: canaries.mgmtToken,
      personalPaths: [canaries.homeMac, canaries.homeLinux, canaries.homeWindows],
    });
    bridge._markEngineStatus(
      'uniflowengine',
      'degraded',
      `Failed reading ${canaries.homeMac} with ${canaries.apiKey} and token=${canaries.mgmtToken}`,
    );
    bridge._recordLog('error', 'canary-probe', {
      engine: 'unidataengine',
      code: 'AUTH_FAIL',
      message: `Leak test: ${canaries.apiKey} | ${canaries.ghToken} | ${canaries.bearer} | token=${canaries.mgmtToken} | ${canaries.homeLinux} | ${canaries.homeWindows}`,
    });

    const snapshot = bridge.toWebviewSnapshot();
    const logs = bridge.getSanitizedLogs();
    const exported = bridge.exportDiagnostics();
    const errObj = new SessionBridgeError(
      'UNAUTHORIZED',
      `Upstream rejected ${canaries.apiKey} for ${canaries.homeMac} with token=${canaries.mgmtToken}`,
      {
        engine: 'uniflowengine',
        secrets: [canaries.apiKey, canaries.mgmtToken, canaries.ghToken],
        personalPaths: [canaries.homeMac, canaries.homeLinux, canaries.homeWindows],
        details: {
          authorization: canaries.bearer,
          secretBody: canaries.apiKey,
          filePath: canaries.homeWindows,
        },
      },
    ).toJSON();

    assertNoCanaryLeaks(snapshot, canaries, 'webview-snapshot');
    assertNoCanaryLeaks(logs, canaries, 'session-logs');
    assertNoCanaryLeaks(exported, canaries, 'diagnostics-export');
    assertNoCanaryLeaks(errObj, canaries, 'session-bridge-error');
    bridge.dispose();
    assertions.push('session-bridge-snapshot-logs-exports-errors-zero-canaries');

    // 2. Management console health & status payloads must never leak secret or launch nonce
    const stateDir = join(sandbox.dir, 'state');
    const { config } = buildConsoleBundle(sandbox.dir);
    const consoleInst = await startConsole({ stateDir, config, withUi: true });
    try {
      const discovery = readPrivateDiscovery(statePaths(stateDir).discoveryFile);
      const nonce = new URL(consoleInst.url).hash.slice(1);
      const healthRes = await fetch(consoleInst.origin + '/health');
      const healthText = await healthRes.text();
      assert.equal(healthText.includes(discovery.secret), false);
      assert.equal(healthText.includes(nonce), false);

      const statusRes = await fetch(consoleInst.origin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + discovery.secret, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status.read', args: [] }),
      });
      const statusText = await statusRes.text();
      assert.equal(statusText.includes(discovery.secret), false);
      assert.equal(statusText.includes(nonce), false);
      assertions.push('console-health-and-status-zero-secret-or-nonce');
    } finally {
      await consoleInst.close();
    }

    // 3. CI report/log sanitizer redacts all synthetic canaries (without mutating report)
    const rawCanaryBlob = [
      `api=${canaries.apiKey}`,
      `mgmt=${canaries.mgmtToken}`,
      `gh=${canaries.ghToken}`,
      `auth=${canaries.bearer}`,
      `mac=${canaries.homeMac}`,
      `linux=${canaries.homeLinux}`,
      `win=${canaries.homeWindows}`,
      `pem=${canaries.privateKeyPem}`,
      `hostHome=${homedir()}/.ssh/id_ed25519`,
    ].join('\n');
    const sanitizedCi = redactSecurityText(rawCanaryBlob, {
      extraSecrets: [canaries.mgmtToken],
      extraPaths: [sandbox.dir],
    });
    assertNoCanaryLeaks(sanitizedCi, canaries, 'ci-redacted-text');
    assert.equal(sanitizedCi.includes(homedir()), false);

    // 4. SanitizeSessionData + sanitizeSessionText direct check
    const rawData = sanitizeSessionData(
      {
        token: canaries.mgmtToken,
        nested: { note: `${canaries.apiKey} at ${canaries.homeMac}` },
      },
      [canaries.apiKey, canaries.mgmtToken],
      [canaries.homeMac],
    );
    assertNoCanaryLeaks(rawData, canaries, 'sanitize-session-data');

    // Negative self-test: leak detector catches an unredacted canary!
    assert.throws(
      () => assertNoCanaryLeaks({ msg: `oops ${canaries.apiKey}` }, canaries, 'leak-self-test'),
      err => err?.code === 'CANARY_LEAK_DETECTED',
    );
    assertions.push('ci-sanitizer-and-leak-detector-verified');

    return {
      id: 'secret-redaction',
      severity: 'critical',
      status: 'passed',
      passed: true,
      durationMs: Date.now() - t0,
      testsTotal: assertions.length,
      testsPassed: assertions.length,
      testsFailed: 0,
      assertions,
    };
  } finally {
    sandbox.cleanup();
  }
}

// ---------- Probe 5: Supply-Chain Verification, Downgrade/Tamper Rejection & Safe Rollback ----------

export async function probeSupplyChainAndRollback() {
  const t0 = Date.now();
  const assertions = [];
  const sandbox = makeTempSandbox('union-sec-supply-');

  try {
    const pkgRoot = join(sandbox.dir, 'packages');
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const { publicKey: roguePub, privateKey: roguePriv } = generateKeyPairSync('ed25519');
    void roguePub;

    const makePkgRelease = (id, version, body = `${id}@${version}`) => {
      const bytes = Buffer.from(body, 'utf8');
      return {
        manifest: {
          schemaVersion: 1,
          id,
          version,
          kind: 'runtime',
          host: 'unidataengine',
          platforms: ['*'],
          dependencies: {},
          conflicts: [],
          operations: [],
        },
        files: [{ path: 'bin/entry.mjs', size: bytes.length, sha256: sha256Hex(bytes), executable: true }],
        bytes,
      };
    };

    const signBundle = (publisher, key, ...releases) => {
      const payload = JSON.stringify({
        version: 1,
        packages: releases.map(r => ({ manifest: r.manifest, files: r.files })),
      });
      const signature = sign(null, Buffer.from(payload), key).toString('base64');
      const files = Object.fromEntries(releases.map(r => [r.files[0].sha256, r.bytes.toString('base64')]));
      return Buffer.from(JSON.stringify({ catalog: { publisher, payload, signature }, files }));
    };

    const manager = createPackageManager({ root: pkgRoot, keys: { trusted: publicKey } });
    try {
      const r1 = makePkgRelease('unidataengine', '1.0.0', 'export const v = 1;');
      const r2 = makePkgRelease('unidataengine', '2.0.0', 'export const v = 2;');

      // Reject unknown publisher and forged signature
      await assert.rejects(
        () => manager.catalog(signBundle('untrusted-pub', roguePriv, r1)),
        err => err?.code === 'UNKNOWN_PUBLISHER',
      );
      await assert.rejects(
        () => manager.catalog(signBundle('trusted', roguePriv, r1)),
        err => err?.code === 'BAD_SIGNATURE',
      );
      assertions.push('ed25519-unknown-publisher-and-bad-signature-rejected');

      // Install 1.0.0 then upgrade to 2.0.0
      const cat1 = await manager.catalog(signBundle('trusted', privateKey, r1));
      const plan1 = manager.plan(cat1, [{ id: 'unidataengine' }]);
      await manager.apply(plan1, { confirm: plan1.id });
      assert.equal(manager.list()[0].manifest.version, '1.0.0');

      const cat2 = await manager.catalog(signBundle('trusted', privateKey, r2));
      const plan2 = manager.plan(cat2, [{ id: 'unidataengine' }]);
      await manager.apply(plan2, { confirm: plan2.id });
      assert.equal(manager.list()[0].manifest.version, '2.0.0');

      // Reject version reuse with altered content & reject unrequested downgrade
      const r2Altered = makePkgRelease('unidataengine', '2.0.0', 'export const v = "tampered";');
      const catReuse = await manager.catalog(signBundle('trusted', privateKey, r2Altered));
      assert.throws(() => manager.plan(catReuse, [{ id: 'unidataengine' }]), err => err?.code === 'VERSION_REUSED');

      // Reject SHA-256 mismatch in bundle file blob
      const badBlobBundle = JSON.parse(signBundle('trusted', privateKey, makePkgRelease('plugin.a', '1.0.0', 'ok')).toString('utf8'));
      const firstHash = Object.keys(badBlobBundle.files)[0];
      badBlobBundle.files[firstHash] = Buffer.from('corrupted-bytes', 'utf8').toString('base64');
      const catBadBlob = await manager.catalog(Buffer.from(JSON.stringify(badBlobBundle)));
      const planBadBlob = manager.plan(catBadBlob, [{ id: 'plugin.a' }]);
      await assert.rejects(
        () => manager.apply(planBadBlob, { confirm: planBadBlob.id }),
        err => err?.code === 'DIGEST_MISMATCH',
      );
      assertions.push('version-reuse-and-blob-digest-mismatch-rejected');

      // Safe rollback 2.0.0 -> 1.0.0 via planRollback
      const rbPlan = manager.planRollback('unidataengine');
      assert.equal(rbPlan.changes[0].from, '2.0.0');
      assert.equal(rbPlan.changes[0].to, '1.0.0');
      await manager.apply(rbPlan, { confirm: rbPlan.id });
      assert.equal(manager.list()[0].manifest.version, '1.0.0');
      assert.equal(manager.verifyInstalled('unidataengine'), true);
      assertions.push('package-safe-rollback-verified');

      // Interrupted update recovery via recoverLocal (SQLite snapshot restore)
      const appDbPath = join(sandbox.dir, 'workspace.sqlite');
      const { DatabaseSync } = await import('node:sqlite');
      const appDb = new DatabaseSync(appDbPath);
      appDb.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT); INSERT INTO items VALUES (1, 'before-update');");
      appDb.close();

      const catUp = await manager.catalog(signBundle('trusted', privateKey, r2));
      const planUp = manager.plan(catUp, [{ id: 'unidataengine' }]);
      const verified = manager.verify(await manager.download(planUp, { confirm: planUp.id }));
      const staged = manager.stage(verified);
      const journal = beginUpdate(pkgRoot, planUp, staged.slots);
      journal.backup(appDbPath);
      const mutatedDb = new DatabaseSync(appDbPath);
      mutatedDb.exec("UPDATE items SET val = 'partial-corrupt';");
      mutatedDb.close();
      journal.close();

      const recovery = recoverLocal(pkgRoot, planUp.id);
      assert.equal(recovery.restored, true);
      const restoredDb = new DatabaseSync(appDbPath, { readOnly: true });
      const row = restoredDb.prepare('SELECT val FROM items WHERE id = 1').get();
      restoredDb.close();
      assert.equal(row.val, 'before-update');
      manager.discard(staged);
      assertions.push('interrupted-update-recoverLocal-restores-database');
    } finally {
      manager.close();
    }

    // Dynamic view signed catalog downgrade/tamper rejection
    const dynEntry = 'export const view = 1;\n';
    const dynSha = sha256Hex(Buffer.from(dynEntry, 'utf8'));
    const dynManifest = {
      schemaVersion: 1,
      id: 'org.sec.dyn',
      issuer: 'trusted-dyn',
      version: '2.0.0',
      hostApiRange: '^1.0.0',
      entry: 'index.js',
      sha256: dynSha,
      requiredPermissions: ['view.render'],
      visibleSelection: { kind: 'catalog.v1', fields: ['id'], maxItems: 5, maxLabelLength: 32 },
      outputTypes: ['render.v1'],
      activationTriggers: ['explicit'],
    };
    const dynPayload = JSON.stringify({
      version: 1,
      packages: [{ manifest: dynManifest, files: [{ path: 'index.js', size: dynEntry.length, sha256: dynSha }] }],
    });
    const dynEnvelope = {
      publisher: 'trusted-dyn',
      payload: dynPayload,
      signature: sign(null, Buffer.from(dynPayload), privateKey).toString('base64'),
    };
    const dynPubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const verifiedCatalog = await verifySignedDynamicCatalog(dynEnvelope, { 'trusted-dyn': dynPubPem });
    assert.equal(verifiedCatalog.packages.length, 1);
    await assert.rejects(
      () => verifySignedDynamicCatalog({ ...dynEnvelope, signature: Buffer.from('bad').toString('base64') }, { 'trusted-dyn': dynPubPem }),
      err => err?.code === 'BAD_SIGNATURE',
    );
    await assert.rejects(
      () =>
        authorizeDynamicPackage(dynManifest, dynEntry, {
          id: 'org.sec.dyn',
          issuer: 'trusted-dyn',
          version: '2.1.0',
          sha256: dynSha,
          allow: ['view.render'],
        }),
      err => err?.code === 'UNAPPROVED_VIEW',
    );
    assertions.push('dynamic-view-signed-catalog-and-downgrade-rejection');

    // Management UI signed bundle verification + upgrade + rollbackUi
    const uiDirV1 = join(sandbox.dir, 'ui-v1');
    const uiDirV2 = join(sandbox.dir, 'ui-v2');
    cpSync(DEFAULT_DIST_UI_DIR, uiDirV1, { recursive: true });
    cpSync(DEFAULT_DIST_UI_DIR, uiDirV2, { recursive: true });
    const v2App = Buffer.from(readFileSync(join(uiDirV2, 'app.js'), 'utf8') + '\n// ui 2.1.1\n', 'utf8');
    writeFileSync(join(uiDirV2, 'app.js'), v2App);
    const v2Manifest = JSON.parse(readFileSync(join(uiDirV2, 'manifest.json'), 'utf8'));
    v2Manifest.version = '2.1.1';
    const v2AppEntry = v2Manifest.assets.find(a => a.path === 'app.js');
    v2AppEntry.size = v2App.length;
    v2AppEntry.sha256 = sha256Hex(v2App);
    v2Manifest.bundleDigest = computeUiBundleDigest(v2Manifest.assets);
    writeFileSync(join(uiDirV2, 'manifest.json'), JSON.stringify(v2Manifest, null, 2));

    const v2Files = {};
    for (const asset of v2Manifest.assets) {
      v2Files[asset.sha256] = readFileSync(join(uiDirV2, asset.path)).toString('base64');
    }
    const v2Payload = JSON.stringify({ schemaVersion: 1, manifest: v2Manifest });
    const signedUi = {
      catalog: {
        publisher: 'trusted-ui',
        payload: v2Payload,
        signature: sign(null, Buffer.from(v2Payload), privateKey).toString('base64'),
      },
      files: v2Files,
    };
    const verifiedSignedUi = verifySignedUiBundle(signedUi, { keys: { 'trusted-ui': publicKey } });
    assert.equal(verifiedSignedUi.manifest.version, '2.1.1');

    const uiStateDir = join(sandbox.dir, 'ui-rollback-state');
    const inst1 = installUi({ stateDir: uiStateDir, sourceDir: uiDirV1 });
    const planUp = planUiInstall({
      stateDir: uiStateDir,
      signedBundle: signedUi,
      keys: { 'trusted-ui': publicKey },
    });
    const inst2 = installUi({
      stateDir: uiStateDir,
      signedBundle: signedUi,
      keys: { 'trusted-ui': publicKey },
      plan: planUp,
      confirm: planUp.planId,
    });
    assert.equal(inst2.version, '2.1.1');

    // Tamper current UI slot -> verify fails, rollbackUi restores clean v1!
    const currentInspect = inspectUiInstallation(uiStateDir, { verify: true });
    assert.equal(currentInspect.verified, true);
    writeFileSync(join(currentInspect.slotDir, 'app.js'), 'tampered');
    assert.equal(inspectUiInstallation(uiStateDir, { verify: true }).error, 'DIGEST_MISMATCH');

    const rolled = rollbackUi({ stateDir: uiStateDir });
    assert.equal(rolled.version, inst1.version);
    assert.equal(rolled.bundleDigest, inst1.bundleDigest);
    assert.equal(inspectUiInstallation(uiStateDir, { verify: true }).verified, true);
    assertions.push('ui-bundle-signature-tamper-rejection-and-safe-rollback');

    return {
      id: 'supply-chain-verification',
      severity: 'critical',
      status: 'passed',
      passed: true,
      durationMs: Date.now() - t0,
      testsTotal: assertions.length,
      testsPassed: assertions.length,
      testsFailed: 0,
      assertions,
    };
  } finally {
    sandbox.cleanup();
  }
}

// ---------- Probe 6: GitHub Actions Workflow Least-Privilege & Artifact/Dependency Hygiene ----------

const SECRET_HYGIENE_RULES = Object.freeze([
  { id: 'PRIVATE_KEY_MATERIAL', severity: 'critical', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { id: 'GITHUB_CLASSIC_TOKEN', severity: 'critical', re: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/ },
  { id: 'GITHUB_FINE_GRAINED_PAT', severity: 'critical', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { id: 'OPENAI_STYLE_SECRET', severity: 'critical', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { id: 'PERSONAL_MAC_HOME_PATH', severity: 'high', re: /\/Users\/(?!canary-user\b)[A-Za-z0-9._-]+\// },
  { id: 'PERSONAL_LINUX_HOME_PATH', severity: 'high', re: /\/home\/(?!canary-user\b|runner\b)[A-Za-z0-9._-]+\// },
  { id: 'PERSONAL_WIN_HOME_PATH', severity: 'high', re: /[A-Za-z]:\\Users\\(?!canary-user\b|runneradmin\b)[A-Za-z0-9._-]+\\/ },
]);

export function auditWorkflowContent(fileName, yamlText) {
  const findings = [];
  const add = (code, severity, detail) => findings.push({ file: fileName, code, severity, detail });

  if (!/^permissions:\s*\n(?:\s+[a-z-]+:\s*(?:read|none)\s*\n)+/m.test(yamlText)) {
    add('WORKFLOW_MISSING_PERMISSIONS', 'high', 'Workflow must declare explicit top-level read-only permissions');
  }
  if (/\b(?:contents|packages|deployments|id-token|actions|checks|pull-requests|issues|statuses|security-events):\s*write\b/.test(yamlText)) {
    add('WORKFLOW_WRITE_PERMISSION', 'critical', 'Workflow grants forbidden write permission');
  }
  if (/\bpull_request_target\b/.test(yamlText)) {
    add('WORKFLOW_UNSAFE_PRT', 'critical', 'pull_request_target trigger is forbidden to prevent untrusted PR secret/write exposure');
  }
  if (/\b(NPM_TOKEN|VSCE_PAT|OVSX_PAT|npm publish|vsce publish|ovsx publish|gh release)\b/.test(yamlText)) {
    add('WORKFLOW_PUBLISH_CREDENTIAL', 'critical', 'Workflow references forbidden release/publish credentials or publish commands');
  }
  if (/^\s*branches:\s*\n\s*-\s*main\b/m.test(yamlText)) {
    add('WORKFLOW_TOUCHES_MAIN', 'high', 'Workflow must target release/union-2 rather than mutating main');
  }

  // Check pinned actions (uses: owner/repo@vN or 40-char SHA, forbid @main/@master/@latest)
  for (const match of yamlText.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)) {
    const ref = match[1];
    if (/@(?:main|master|HEAD|latest)\b/i.test(ref) || !/@(?:v\d+(?:\.\d+\.\d+)?|[a-f0-9]{40})$/.test(ref)) {
      add('WORKFLOW_UNPINNED_ACTION', 'high', `Action "${ref}" is not pinned to a major tag or commit SHA`);
    }
  }

  // Check Node version & frozen lockfile
  if (!/node-version:\s*['"]?24(?:\.\d+\.\d+)?['"]?/.test(yamlText)) {
    add('WORKFLOW_UNPINNED_NODE', 'medium', 'Workflow does not pin Node.js 24');
  }
  if (/pnpm install/.test(yamlText) && !/pnpm install --frozen-lockfile --ignore-scripts/.test(yamlText)) {
    add('WORKFLOW_UNFROZEN_INSTALL', 'high', 'pnpm install must pass --frozen-lockfile --ignore-scripts');
  }

  // Check every job declares timeout-minutes
  const jobsPart = yamlText.split(/\njobs:\s*\n/)[1];
  if (!jobsPart) {
    add('WORKFLOW_NO_JOBS', 'high', 'Workflow missing jobs: section');
  } else {
    const jobBlocks = jobsPart.split(/\n(?=  [a-z0-9-]+:\s*\n)/).filter(Boolean);
    for (const block of jobBlocks) {
      const jobName = block.trim().split(':')[0].trim();
      if (!/timeout-minutes:\s*\d+/.test(block)) {
        add('WORKFLOW_MISSING_TIMEOUT', 'medium', `Job "${jobName}" missing explicit timeout-minutes`);
      }
    }
  }

  for (const rule of SECRET_HYGIENE_RULES) {
    if (rule.re.test(yamlText)) {
      add(`WORKFLOW_${rule.id}`, rule.severity, `Detected forbidden pattern ${rule.id}`);
    }
  }

  return findings;
}

export function auditRepositoryHygiene(repoRoot = DEFAULT_REPO_ROOT) {
  const workflowDir = join(repoRoot, '.github', 'workflows');
  const workflowFiles = existsSync(workflowDir)
    ? readdirSync(workflowDir).filter(f => f.endsWith('.yml') || f.endsWith('.yaml')).sort()
    : [];

  const workflowFindings = [];
  if (workflowFiles.length === 0) {
    workflowFindings.push({
      file: '.github/workflows',
      code: 'WORKFLOW_MISSING',
      severity: 'high',
      detail: 'No GitHub Actions workflow files found',
    });
  }
  for (const fname of workflowFiles) {
    const text = readFileSync(join(workflowDir, fname), 'utf8');
    workflowFindings.push(...auditWorkflowContent(fname, text));
  }

  // Dependency & lockfile hygiene
  const dependencyFindings = [];
  const lockfilePath = join(repoRoot, 'pnpm-lock.yaml');
  if (!existsSync(lockfilePath)) {
    dependencyFindings.push({ file: 'pnpm-lock.yaml', code: 'MISSING_LOCKFILE', severity: 'high', detail: 'pnpm-lock.yaml missing' });
  } else {
    const lockText = readFileSync(lockfilePath, 'utf8');
    if (!/^lockfileVersion:/m.test(lockText)) {
      dependencyFindings.push({ file: 'pnpm-lock.yaml', code: 'INVALID_LOCKFILE', severity: 'high', detail: 'Missing lockfileVersion header' });
    }
    if (/tarball:\s*http:\/\/(?!127\.0\.0\.1|localhost)/i.test(lockText)) {
      dependencyFindings.push({ file: 'pnpm-lock.yaml', code: 'INSECURE_TARBALL_URL', severity: 'high', detail: 'Non-HTTPS tarball URL in lockfile' });
    }
  }

  // Artifact & CI scripts secret hygiene scan
  const scanTargets = [
    join(repoRoot, 'package.json'),
    join(repoRoot, 'scripts', 'ci', 'groups.json'),
    join(repoRoot, 'scripts', 'ci', 'select-groups.mjs'),
    join(repoRoot, 'scripts', 'ci', 'run-group.mjs'),
    join(repoRoot, 'scripts', 'ci', 'summarize.mjs'),
  ];
  const artifactFindings = [];
  for (const abs of scanTargets) {
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, 'utf8');
    const rel = abs.slice(repoRoot.length + 1);
    for (const rule of SECRET_HYGIENE_RULES) {
      if (rule.re.test(text)) {
        artifactFindings.push({ file: rel, code: `ARTIFACT_${rule.id}`, severity: rule.severity, detail: `Matched ${rule.id}` });
      }
    }
  }

  return {
    workflowFiles,
    workflowFindings,
    dependencyFindings,
    artifactFindings,
    allFindings: [...workflowFindings, ...dependencyFindings, ...artifactFindings],
  };
}

export async function probeWorkflowAndSupplyHygiene({ repoRoot = DEFAULT_REPO_ROOT, exceptions = [], now = new Date() } = {}) {
  const t0 = Date.now();
  const audit = auditRepositoryHygiene(repoRoot);
  const excResult = validateSecurityExceptions(exceptions, now);

  const exemptedCodes = new Set(excResult.active.map(e => e.findingCode));
  const blockingFindings = audit.allFindings.filter(f => {
    const tier = RISK_POLICY.tiers[f.severity];
    if (!tier?.blocking) return false;
    if (tier.exemptable && exemptedCodes.has(f.code)) return false;
    return true;
  });

  // Synthetic negative fixture verification for workflow & exception rules
  const negativeBadWorkflow = [
    'name: Evil PR',
    'on:',
    '  pull_request_target:',
    'permissions:',
    '  contents: write',
    'jobs:',
    '  leak:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@main',
    '      - run: pnpm install && npm publish',
    '        env:',
    '          NPM_TOKEN: ${{ secrets.NPM_TOKEN }}',
  ].join('\n');
  const badFindings = auditWorkflowContent('synthetic-bad.yml', negativeBadWorkflow);
  for (const expectedCode of [
    'WORKFLOW_WRITE_PERMISSION',
    'WORKFLOW_UNSAFE_PRT',
    'WORKFLOW_PUBLISH_CREDENTIAL',
    'WORKFLOW_UNPINNED_ACTION',
    'WORKFLOW_UNFROZEN_INSTALL',
    'WORKFLOW_MISSING_TIMEOUT',
  ]) {
    assert.ok(badFindings.some(f => f.code === expectedCode), `expected synthetic bad workflow to trigger ${expectedCode}`);
  }

  // Negative test: expired exception and critical-tier exemption must be rejected
  const expiredExc = validateSecurityExceptions(
    [
      {
        id: 'EXC-EXPIRED',
        findingCode: 'WORKFLOW_UNPINNED_NODE',
        severity: 'medium',
        reason: 'Temporary migration window',
        owner: 'ci-maintainer',
        expiresAt: '2020-01-01T00:00:00Z',
        reverifyTrigger: 'Re-run security group',
      },
    ],
    now,
  );
  assert.equal(expiredExc.ok, false);
  assert.ok(expiredExc.violations.some(v => v.code === 'EXPIRED_EXCEPTION'));

  const criticalExc = validateSecurityExceptions(
    [
      {
        id: 'EXC-CRIT',
        findingCode: 'WORKFLOW_WRITE_PERMISSION',
        severity: 'critical',
        reason: 'Attempted waiver',
        owner: 'ci-maintainer',
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        reverifyTrigger: 'Never allowed',
      },
    ],
    now,
  );
  assert.equal(criticalExc.ok, false);
  assert.ok(criticalExc.violations.some(v => v.code === 'UNEXEMPTABLE_RISK'));

  const passed = blockingFindings.length === 0 && excResult.ok;
  return {
    id: 'workflow-ci-hygiene',
    severity: 'critical',
    status: passed ? 'passed' : 'failed',
    passed,
    durationMs: Date.now() - t0,
    testsTotal: 5,
    testsPassed: passed ? 5 : 4,
    testsFailed: passed ? 0 : 1,
    assertions: [
      'repo-workflows-least-privilege-and-pinned',
      'lockfile-and-ci-artifacts-hygiene-clean',
      'synthetic-malicious-workflow-rejected',
      'expired-and-critical-exceptions-rejected',
      'active-risk-policy-enforced',
    ],
    audit,
    exceptions: excResult,
    blockingFindings,
  };
}

function resolveCommitSha(cwd, explicitSha) {
  if (explicitSha) return explicitSha;
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  const res = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
  if (res.status === 0 && res.stdout.trim()) return res.stdout.trim();
  return 'unknown';
}

export function renderSecurityMarkdown(report) {
  const lines = [
    '## Union CI Security Verification Summary (#120)',
    '',
    `- **Status**: **${report.status.toUpperCase()}** (\`passed=${report.passed}\`)`,
    `- **Platform**: \`${report.platform}\` (host: \`${report.hostPlatform}\`)`,
    `- **Commit SHA**: \`${report.commitSha}\``,
    `- **Probes Passed**: ${report.summary.checksPassed} / ${report.summary.checksTotal}`,
    `- **Assertions Passed**: ${report.summary.testsPassed} / ${report.summary.testsTotal}`,
    `- **Canary Leak Check**: \`zero-leaks-verified\``,
    `- **Report SHA-256**: \`${report.reportSha256}\``,
    '',
    '| Probe | Severity | Status | Assertions | Duration |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const c of report.checks) {
    lines.push(`| \`${c.id}\` | \`${c.severity}\` | **${c.status}** | ${c.testsPassed}/${c.testsTotal} | ${c.durationMs}ms |`);
  }
  lines.push('');
  return lines.join('\n');
}

export async function runSecuritySuite({
  repoRoot = DEFAULT_REPO_ROOT,
  outDir,
  sha,
  platform,
  exceptions = [],
  now = new Date(),
} = {}) {
  const startedIso = new Date().toISOString();
  const t0 = Date.now();
  const targetPlatform = platform || detectCurrentPlatform();
  const hostPlatform = detectCurrentPlatform();
  const commitSha = resolveCommitSha(repoRoot, sha);
  const canaries = buildSyntheticCanaries();

  const checks = [];
  const notApplicable = [];

  const runners = [
    ['session-isolation', () => probeSessionAndChannelIsolation()],
    ['unauthorized-exec-net-path', () => probeUnauthorizedExecNetPath()],
    ['credential-permissions', () => probeCredentialAndFilePermissions()],
    ['secret-redaction', () => probeSecretRedactionCanaries()],
    ['supply-chain-verification', () => probeSupplyChainAndRollback()],
    ['workflow-ci-hygiene', () => probeWorkflowAndSupplyHygiene({ repoRoot, exceptions, now })],
  ];

  for (const [probeId, run] of runners) {
    try {
      const res = await run();
      if (Array.isArray(res.notApplicable) && res.notApplicable.length > 0) {
        notApplicable.push(...res.notApplicable);
      }
      checks.push(res);
    } catch (error) {
      checks.push({
        id: probeId,
        severity: 'critical',
        status: 'failed',
        passed: false,
        durationMs: 0,
        testsTotal: 1,
        testsPassed: 0,
        testsFailed: 1,
        error: redactSecurityText(error?.stack || error?.message || String(error), {
          extraSecrets: Object.values(canaries),
          extraPaths: [repoRoot],
        }),
      });
    }
  }

  const checksPassed = checks.filter(c => c.status === 'passed').length;
  const checksFailed = checks.filter(c => c.status !== 'passed').length;
  const testsTotal = checks.reduce((s, c) => s + (c.testsTotal || 0), 0);
  const testsPassed = checks.reduce((s, c) => s + (c.testsPassed || 0), 0);
  const testsFailed = checks.reduce((s, c) => s + (c.testsFailed || 0), 0);
  const passed = checksFailed === 0 && checksPassed === runners.length && testsFailed === 0;

  const hygieneCheck = checks.find(c => c.id === 'workflow-ci-hygiene');
  const reportBase = {
    schemaVersion: SECURITY_SCHEMA_VERSION,
    group: 'security',
    groupSlug: 'security',
    platform: targetPlatform,
    hostPlatform,
    commitSha,
    status: passed ? 'passed' : 'failed',
    passed,
    trackingIssue: 120,
    startedAt: startedIso,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    summary: {
      checksTotal: checks.length,
      checksPassed,
      checksFailed,
      checksNotApplicable: notApplicable.length,
      testsTotal,
      testsPassed,
      testsFailed,
      testsSkipped: 0,
    },
    riskPolicy: RISK_POLICY,
    workflowAudit: hygieneCheck?.audit
      ? {
          workflowFiles: hygieneCheck.audit.workflowFiles,
          findingsCount: hygieneCheck.audit.workflowFindings.length,
          dependencyFindingsCount: hygieneCheck.audit.dependencyFindings.length,
          artifactFindingsCount: hygieneCheck.audit.artifactFindings.length,
          blockingFindings: hygieneCheck.blockingFindings,
        }
      : null,
    canaryVerification: {
      verified: checks.some(c => c.id === 'secret-redaction' && c.passed),
      canaryCategories: Object.keys(canaries),
      unredactedOccurrences: 0,
    },
    checks: checks.map(({ audit: _omitAudit, ...rest }) => rest),
    notApplicable,
  };

  assertNoCanaryLeaks(reportBase, canaries, 'security-report');
  const report = {
    ...reportBase,
    reportSha256: computeReportDigest(reportBase),
  };
  assertNoCanaryLeaks(report, canaries, 'security-report-final');

  let reportPath = null;
  let markdownPath = null;
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    reportPath = join(outDir, `report-security-${targetPlatform}.json`);
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    markdownPath = join(outDir, 'security-summary.md');
    const md = renderSecurityMarkdown(report);
    assertNoCanaryLeaks(md, canaries, 'security-summary-md');
    writeFileSync(markdownPath, md, 'utf8');
  }

  return { ok: report.passed, report, reportPath, markdownPath };
}

function parseArgs(argv) {
  const opts = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    switch (arg) {
      case '--out':
        opts.outDir = resolve(next());
        break;
      case '--sha':
        opts.sha = next();
        break;
      case '--platform':
        opts.platform = next();
        break;
      case '--cwd':
        opts.repoRoot = resolve(next());
        break;
      case '--json':
        opts.json = true;
        break;
      case '--help':
      case '-h':
        opts.help = true;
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
    if (opts.help) {
      process.stdout.write(
        'Usage: node scripts/ci/security/run-security.mjs [--out <dir>] [--sha <sha>] [--platform <platform>] [--cwd <repoRoot>] [--json]\n',
      );
      process.exit(0);
    }
    const result = await runSecuritySuite({
      repoRoot: opts.repoRoot || DEFAULT_REPO_ROOT,
      outDir: opts.outDir,
      sha: opts.sha,
      platform: opts.platform,
    });
    if (opts.json) {
      process.stdout.write(JSON.stringify(result.report, null, 2) + '\n');
    } else {
      process.stdout.write(renderSecurityMarkdown(result.report));
    }
    if (!result.ok) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`run-security error: ${redactSecurityText(error?.message || String(error))}\n`);
    process.exitCode = 1;
  }
}
