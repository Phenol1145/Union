import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as http from 'node:http';
import test from 'node:test';
import {
  GatewaySessionBridge,
  SessionBridgeError,
  createGatewaySessionBridge,
  sanitizeEndpointForDisplay,
  sanitizeSessionData,
  sanitizeSessionText,
  validateSessionScope,
} from '../dist/index.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[1] = payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  header[0] = 0x81;
  return Buffer.concat([header, payload]);
}

function decodeWsClientFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const opcode = buffer[offset] & 0x0f;
    const masked = (buffer[offset + 1] & 0x80) !== 0;
    let len = buffer[offset + 1] & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buffer.length) break;
      len = buffer.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      if (pos + 8 > buffer.length) break;
      len = Number(buffer.readBigUInt64BE(pos));
      pos += 8;
    }
    let maskKey = null;
    if (masked) {
      if (pos + 4 > buffer.length) break;
      maskKey = buffer.subarray(pos, pos + 4);
      pos += 4;
    }
    if (pos + len > buffer.length) break;
    const raw = Buffer.from(buffer.subarray(pos, pos + len));
    if (maskKey) {
      for (let i = 0; i < raw.length; i++) raw[i] ^= maskKey[i & 3];
    }
    offset = pos + len;
    if (opcode === 0x1) messages.push({ opcode, text: raw.toString('utf8') });
    else if (opcode === 0x8) messages.push({ opcode, text: '' });
  }
  return { messages, remaining: buffer.subarray(offset) };
}

async function startDualEngineGatewayStub(t, initial = {}) {
  const state = {
    gatewayUp: true,
    dataUp: initial.dataUp ?? true,
    flowUp: initial.flowUp ?? true,
    legacyMode: initial.legacyMode ?? false,
    validToken: initial.validToken ?? 'biz_tok_valid_1234',
    vaultRoot: initial.vaultRoot ?? '/Users/alice-canary/Vault',
    workspaceRoot: initial.workspaceRoot ?? '/Users/alice-canary/Workspace',
    rpcCalls: [],
    reconcileCalls: [],
    onRpc: initial.onRpc ?? null,
    wsClients: new Set(),
  };

  const server = http.createServer((req, res) => {
    if (!state.gatewayUp) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false }));
      return;
    }
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (state.legacyMode) {
        res.end(JSON.stringify({
          ok: true,
          service: 'uniengine-gateway',
          version: '2.0.0',
          vaultRoot: state.vaultRoot,
          workspaceRoot: state.workspaceRoot,
          ts: Date.now(),
        }));
        return;
      }
      const services = [{ id: 'unigateway', displayName: 'UniGateway' }];
      if (state.dataUp) services.push({ id: 'unidataengine', displayName: 'UniDataEngine' });
      if (state.flowUp) services.push({ id: 'uniflowengine', displayName: 'UniFlowEngine' });
      res.end(JSON.stringify({
        ok: true,
        service: 'uniengine-gateway',
        serviceId: 'unigateway',
        version: '2.1.0',
        vaultRoot: state.vaultRoot,
        workspaceRoot: state.workspaceRoot,
        services,
        ts: Date.now(),
      }));
      return;
    }
    if (req.method === 'POST' && req.url === '/rpc') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', async () => {
        const body = JSON.parse(raw);
        state.rpcCalls.push({ body, authHeader: req.headers.authorization });
        if (state.validToken && (
          req.headers.authorization !== `Bearer ${state.validToken}` ||
          body.auth?.token !== state.validToken
        )) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: body.id,
            ns: body.ns,
            method: body.method,
            ok: false,
            error: { code: 'UNAUTHORIZED', message: 'invalid session token' },
            durationMs: 1,
          }));
          return;
        }
        if (state.onRpc) {
          const handled = await state.onRpc(body, req, res, state);
          if (handled) return;
        }
        const isFlow = body.ns === 'flow' || body.ns === 'ptc' || body.ns === 'search';
        if (isFlow && !state.flowUp) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: body.id,
            ns: body.ns,
            method: body.method,
            ok: false,
            error: { code: 'METHOD_NOT_FOUND', message: 'uniflowengine stopped' },
            durationMs: 1,
          }));
          return;
        }
        if (!isFlow && !state.dataUp) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: body.id,
            ns: body.ns,
            method: body.method,
            ok: false,
            error: { code: 'METHOD_NOT_FOUND', message: 'unidataengine stopped' },
            durationMs: 1,
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: body.id,
          ns: body.ns,
          method: body.method,
          ok: true,
          result: { echoed: `${body.ns}.${body.method}`, params: body.params },
          durationMs: 1,
        }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on('upgrade', (req, socket) => {
    if (req.url !== '/ws') {
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const clientRecord = { socket, operationId: null, closed: false };
    state.wsClients.add(clientRecord);
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const { messages, remaining } = decodeWsClientFrames(buf);
      buf = remaining;
      for (const msg of messages) {
        if (msg.opcode === 0x8) {
          clientRecord.closed = true;
          socket.end();
          return;
        }
        if (msg.opcode === 0x1) {
          const parsed = JSON.parse(msg.text);
          if (parsed.type === 'subscribe') {
            if (state.validToken && parsed.token !== state.validToken) {
              const closePayload = Buffer.alloc(2);
              closePayload.writeUInt16BE(1008, 0);
              const hdr = Buffer.from([0x88, 2]);
              socket.write(Buffer.concat([hdr, closePayload]));
              socket.end();
              return;
            }
            clientRecord.operationId = parsed.operationId;
            socket.write(encodeWsTextFrame(JSON.stringify({ type: 'subscribed', operationId: parsed.operationId })));
          }
        }
      }
    });
    socket.on('close', () => {
      clientRecord.closed = true;
      state.wsClients.delete(clientRecord);
    });
    socket.on('error', () => {
      clientRecord.closed = true;
      state.wsClients.delete(clientRecord);
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    for (const c of state.wsClients) c.socket.destroy();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  });

  return {
    url,
    state,
    pushEvent(operationId, event) {
      for (const c of state.wsClients) {
        if (!c.closed && c.operationId === operationId) {
          c.socket.write(encodeWsTextFrame(JSON.stringify({ type: 'operation', operationId, event })));
        }
      }
    },
    closeWsWithCode(code) {
      for (const c of state.wsClients) {
        if (!c.closed) {
          const payload = Buffer.alloc(2);
          payload.writeUInt16BE(code, 0);
          c.socket.write(Buffer.concat([Buffer.from([0x88, 2]), payload]));
          c.socket.end();
        }
      }
    },
  };
}

const SAMPLE_OPS = Object.freeze([
  {
    operationId: 'storage.resources.search',
    ns: 'storage.resources',
    method: 'search',
    engine: 'unidataengine',
    permissions: ['read'],
    legacyCompatAllowed: true,
    legacyAlias: { ns: 'dataset', method: 'queryConsole' },
  },
  {
    operationId: 'storage.resources.save',
    ns: 'storage.resources',
    method: 'save',
    engine: 'unidataengine',
    permissions: ['read', 'write'],
  },
  {
    operationId: 'vault.read.legacy',
    ns: 'vault',
    method: 'read',
    engine: 'unidataengine',
    permissions: ['read'],
    routePreference: 'legacy-compat',
    legacyCompatAllowed: true,
  },
  {
    operationId: 'flow.runCell.v1',
    ns: 'flow',
    method: 'runCell',
    engine: 'uniflowengine',
    permissions: ['read', 'write', 'execute'],
    mode: 'task',
    reconcile: { ns: 'flow', method: 'reconcile', notFoundMeansRejected: true },
  },
]);

test('rejects admin tokens, management channels, local-admin entries, and bad scopes', () => {
  assert.throws(
    () => validateSessionScope({ userId: ' ', workspaceId: 'ws1', moduleId: 'unimap' }),
    (err) => err instanceof SessionBridgeError && err.code === 'INVALID_PARAMS',
  );
  assert.throws(
    () => validateSessionScope({ userId: 'u1', workspaceId: 'ws1', moduleId: 'unimap', taskId: 'bad\0id' }),
    (err) => err instanceof SessionBridgeError && err.code === 'INVALID_PARAMS',
  );

  const base = {
    gatewayUrl: 'http://127.0.0.1:47290',
    entry: 'vscode',
    scope: { userId: 'pilot', workspaceId: 'ws-1', taskId: 'task-1', moduleId: 'unichem' },
    token: 'biz_tok_ok',
  };

  for (const forbidden of [
    { ...base, adminToken: 'secret-admin' },
    { ...base, managementToken: 'secret-mgmt' },
    { ...base, managementSession: {} },
    { ...base, local: true },
    { ...base, entry: 'local-admin' },
    { ...base, channel: 'management-api' },
    { ...base, tokenKind: 'management-admin' },
    { ...base, token: 'mgmt_secret_123' },
    { ...base, token: 'admin_secret_123' },
    { ...base, gatewayUrl: 'http://127.0.0.1:47999', managementUrl: 'http://127.0.0.1:47999' },
    { ...base, gatewayUrl: 'http://127.0.0.1:47290/management' },
    { ...base, serverUrl: 'http://user:pass@127.0.0.1:47290' },
    { ...base, serverUrl: 'http://127.0.0.1:47290?token=leak' },
  ]) {
    assert.throws(
      () => createGatewaySessionBridge(forbidden),
      (err) => err instanceof SessionBridgeError && err.code === 'FORBIDDEN',
    );
  }
});

test('separates visibility from write grants and tracks migrated vs legacy serverUrl compatibility routes', async (t) => {
  const gw = await startDualEngineGatewayStub(t, { validToken: 'biz_tok_1' });
  const legacy = await startDualEngineGatewayStub(t, { validToken: 'biz_tok_1', legacyMode: true, flowUp: false });

  const bridge = createGatewaySessionBridge({
    gatewayUrl: gw.url,
    serverUrl: legacy.url,
    entry: 'vscode',
    scope: { userId: 'pilot', workspaceId: 'ws-a', taskId: 't-1', moduleId: 'unidata' },
    token: 'biz_tok_1',
    operations: SAMPLE_OPS,
    // 仅授予 read 权限，不授予 write/execute
    grants: {
      'storage.resources.search': ['read'],
      'vault.read.legacy': ['read'],
      'storage.resources.save': ['read'], // 缺少 write
    },
  });
  t.after(() => bridge.dispose());

  const health = await bridge.refreshHealth();
  assert.equal(health.mode, 'full');
  assert.equal(health.unidataengine.available, true);
  assert.equal(health.uniflowengine.available, true);

  const snap = bridge.toWebviewSnapshot();
  assert.equal(snap.routeSummary.total, 4);
  assert.equal(snap.routeSummary.migrated, 3);
  assert.equal(snap.routeSummary.legacyCompat, 1);
  assert.equal(snap.routeSummary.writableGranted, 0);

  const saveCap = snap.capabilities.find((c) => c.operationId === 'storage.resources.save');
  assert.equal(saveCap.visible, true);
  assert.equal(saveCap.granted, false);
  assert.equal(saveCap.writable, false);
  assert.equal(saveCap.reason, 'missing-write-grant');

  // 可见入口不能越权写回或执行
  await assert.rejects(
    () => bridge.session.call({ ns: 'storage.resources', method: 'save', params: { id: 'x' } }),
    (err) => err instanceof SessionBridgeError && err.code === 'FORBIDDEN',
  );
  await assert.rejects(
    () => bridge.session.call({ ns: 'flow', method: 'runCell', params: { operationId: 'op-1' } }),
    (err) => err instanceof SessionBridgeError && err.code === 'FORBIDDEN',
  );
  assert.equal(gw.state.rpcCalls.length, 0);

  // 已迁移能力走 gatewayUrl
  const searchRes = await bridge.session.call({ ns: 'storage.resources', method: 'search', params: { q: 'abc' } });
  assert.equal(searchRes.echoed, 'storage.resources.search');
  assert.equal(gw.state.rpcCalls.length, 1);
  assert.equal(legacy.state.rpcCalls.length, 0);

  // 兼容能力保留走旧 serverUrl
  const legacyRes = await bridge.session.call({ ns: 'vault', method: 'read', params: { file: 'a.um' } });
  assert.equal(legacyRes.echoed, 'vault.read');
  assert.equal(legacy.state.rpcCalls.length, 1);
  assert.equal(gw.state.rpcCalls.length, 1);

  // 纯 legacy serverUrl（未传 gatewayUrl）正确识别为 legacy-compat，FlowEngine 明确不可用
  const legacyOnly = createGatewaySessionBridge({
    serverUrl: legacy.url,
    entry: 'vscode',
    scope: { userId: 'pilot', workspaceId: 'ws-a', moduleId: 'unimap' },
    token: 'biz_tok_1',
    operations: SAMPLE_OPS,
  });
  t.after(() => legacyOnly.dispose());
  const legacyHealth = await legacyOnly.refreshHealth();
  assert.equal(legacyHealth.mode, 'legacy-compat');
  assert.equal(legacyHealth.unidataengine.available, true);
  assert.equal(legacyHealth.uniflowengine.available, false);
  await assert.rejects(
    () => legacyOnly.session.call({ ns: 'flow', method: 'runCell', params: { operationId: 'op-x' } }),
    (err) => err instanceof SessionBridgeError && err.code === 'ENGINE_UNAVAILABLE',
  );
});

test('never leaks admin tokens, business tokens, secret bodies, or personal paths into webviews, logs, or exports', async (t) => {
  const tokenCanary = 'biz_tok_canary_998877';
  const bearerCanary = 'Bearer canary_secret_bearer_4455';
  const jwtCanary = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwaWxvdCJ9.sig1234567890';
  const personalMacPath = '/Users/alice-canary/Vault/private-notes.md';
  const personalLinuxPath = '/home/bob-canary/.union/console/console.json';
  const personalWinPath = 'C:\\Users\\charlie-canary\\Documents\\secret.um';

  const gw = await startDualEngineGatewayStub(t, {
    validToken: tokenCanary,
    vaultRoot: '/Users/alice-canary/Vault',
    workspaceRoot: '/Users/alice-canary/Workspace',
    onRpc: (body, _req, res) => {
      if (body.method === 'failWithSecrets') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: body.id,
          ns: body.ns,
          method: body.method,
          ok: false,
          error: {
            code: 'INTERNAL',
            message: `failed at ${personalMacPath} with ${bearerCanary} and ${jwtCanary} and ${personalWinPath}`,
            details: {
              token: tokenCanary,
              secretBody: 'TOP_SECRET_BODY_VALUE',
              vaultRoot: personalLinuxPath,
            },
          },
          durationMs: 1,
        }));
        return true;
      }
      return false;
    },
  });

  const bridge = createGatewaySessionBridge({
    gatewayUrl: gw.url,
    entry: 'workbench',
    scope: { userId: 'pilot', workspaceId: 'ws-sec', taskId: 'task-sec', moduleId: 'uniagents' },
    token: tokenCanary,
    personalPaths: [personalLinuxPath, personalWinPath],
    operations: [
      {
        operationId: 'storage.resources.search',
        ns: 'storage.resources',
        method: 'search',
        engine: 'unidataengine',
        permissions: ['read'],
      },
      {
        operationId: 'storage.failWithSecrets',
        ns: 'storage',
        method: 'failWithSecrets',
        engine: 'unidataengine',
        permissions: ['read'],
      },
    ],
  });
  t.after(() => bridge.dispose());

  await bridge.refreshHealth();

  const receivedEvents = [];
  let onSubscribed;
  const subscribedPromise = new Promise((r) => { onSubscribed = r; });
  const off = bridge.session.subscribe('storage.resources.search', (ev) => {
    if (ev.type === 'subscribed') onSubscribed();
    if (ev.type === 'operation') receivedEvents.push(ev);
  });
  await subscribedPromise;
  gw.pushEvent('storage.resources.search', {
    token: tokenCanary,
    secretBody: 'PRIVATE_NOTE_BODY',
    note: `read ${personalMacPath} and ${personalWinPath}`,
    stdout: 'SECRET_STDOUT',
    vaultRoot: '/Users/alice-canary/Vault',
  });
  await new Promise((r) => setTimeout(r, 60));
  off();

  assert.equal(receivedEvents.length, 1);

  let caught;
  try {
    await bridge.session.call({ ns: 'storage', method: 'failWithSecrets' });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof SessionBridgeError);

  const combined = JSON.stringify({
    snapshot: bridge.toWebviewSnapshot(),
    logs: bridge.getSanitizedLogs(),
    exported: bridge.exportDiagnostics(),
    errorJson: caught.toJSON(),
    errorMessage: caught.message,
    receivedEvents,
  });

  for (const forbidden of [
    tokenCanary,
    'canary_secret_bearer_4455',
    jwtCanary,
    'alice-canary',
    'bob-canary',
    'charlie-canary',
    'TOP_SECRET_BODY_VALUE',
    'PRIVATE_NOTE_BODY',
    'SECRET_STDOUT',
    '/Users/alice-canary',
    '/home/bob-canary',
    'C:\\Users\\charlie-canary',
  ]) {
    assert.ok(!combined.includes(forbidden), `Sensitive value leaked: ${forbidden}`);
  }

  assert.equal(sanitizeEndpointForDisplay('http://user:pass@127.0.0.1:47290/path?token=abc#nonce'), 'http://127.0.0.1:47290');
  assert.equal(sanitizeSessionText('Bearer abc123456 at /Users/me/file.txt').includes('abc123456'), false);
  const sanitizedObj = sanitizeSessionData({ password: 'p1', filePath: '/Users/x/y', nested: { ok: 'safe' } });
  assert.equal(sanitizedObj.password, '[REDACTED]');
  assert.equal(sanitizedObj.filePath, '<redacted-path>');
  assert.equal(sanitizedObj.nested.ok, 'safe');
});

test('invalidates sessions and subscriptions cleanly on revoke, HTTP 401, WS 1008, logout, and workspace switch', async (t) => {
  let releaseSlowCall;
  const gw = await startDualEngineGatewayStub(t, {
    validToken: 'biz_tok_live',
    onRpc: async (body, _req, res) => {
      if (body.method === 'slowRead') {
        await new Promise((resolve) => { releaseSlowCall = resolve; });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: body.id,
          ns: body.ns,
          method: body.method,
          ok: true,
          result: { stale: true },
          durationMs: 5,
        }));
        return true;
      }
      return false;
    },
  });

  // 1. Revoke cancels in-flight call + stops WS deliveries + blocks replay
  const bridge1 = createGatewaySessionBridge({
    gatewayUrl: gw.url,
    entry: 'vscode',
    scope: { userId: 'pilot', workspaceId: 'ws-1', taskId: 't-1', moduleId: 'unimap' },
    token: 'biz_tok_live',
    operations: SAMPLE_OPS,
  });
  t.after(() => bridge1.dispose());

  const oldSess = bridge1.session;
  const events1 = [];
  let resolveSub1;
  const sub1Ready = new Promise((r) => { resolveSub1 = r; });
  oldSess.subscribe('storage.resources.search', (ev) => {
    if (ev.type === 'subscribed') resolveSub1();
    if (ev.type === 'operation') events1.push(ev);
  });
  await sub1Ready;
  gw.pushEvent('storage.resources.search', { seq: 1 });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(events1.length, 1);

  const slowPromise = oldSess.call({ ns: 'storage.resources', method: 'slowRead' });
  await new Promise((r) => setTimeout(r, 40));
  bridge1.revoke('admin revoked access');
  releaseSlowCall?.();

  await assert.rejects(
    () => slowPromise,
    (err) => err instanceof SessionBridgeError && err.code === 'SESSION_REVOKED',
  );
  gw.pushEvent('storage.resources.search', { seq: 2 });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(events1.length, 1);
  await assert.rejects(
    () => oldSess.call({ ns: 'storage.resources', method: 'search' }),
    (err) => err instanceof SessionBridgeError && err.code === 'SESSION_REVOKED',
  );
  assert.throws(
    () => oldSess.subscribe('storage.resources.search', () => {}),
    (err) => err instanceof SessionBridgeError && err.code === 'SESSION_REVOKED',
  );

  // 2. Workspace switch invalidates old workspace session & blocks cross-workspace landing
  const bridge2 = createGatewaySessionBridge({
    gatewayUrl: gw.url,
    entry: 'vscode',
    scope: { userId: 'pilot', workspaceId: 'ws-a', taskId: 't-a', moduleId: 'unidata' },
    token: 'biz_tok_live',
    operations: SAMPLE_OPS,
  });
  t.after(() => bridge2.dispose());

  const sessA = bridge2.session;
  const eventsA = [];
  let resolveSubA;
  const subAReady = new Promise((r) => { resolveSubA = r; });
  sessA.subscribe('storage.resources.search', (ev) => {
    if (ev.type === 'subscribed') resolveSubA();
    if (ev.type === 'operation') eventsA.push(ev);
  });
  await subAReady;

  const slowA = sessA.call({ ns: 'storage.resources', method: 'slowRead' });
  await new Promise((r) => setTimeout(r, 40));
  const sessB = bridge2.switchWorkspace({ workspaceId: 'ws-b', taskId: 't-b' });
  releaseSlowCall?.();

  await assert.rejects(
    () => slowA,
    (err) => err instanceof SessionBridgeError && err.code === 'WORKSPACE_SWITCHED',
  );
  assert.equal(sessA.status, 'switched');
  assert.equal(sessB.scope.workspaceId, 'ws-b');
  assert.equal(sessB.generation, 2);
  gw.pushEvent('storage.resources.search', { seq: 99 });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(eventsA.length, 0);

  // 3. Logout wipes credentials and rejects subsequent calls
  bridge2.logout('user signed out');
  await assert.rejects(
    () => sessB.call({ ns: 'storage.resources', method: 'search' }),
    (err) => err instanceof SessionBridgeError && err.code === 'SESSION_LOGGED_OUT',
  );

  // 4. Server-side HTTP 401 & WS 1008 trigger local session revocation
  const bridge3 = createGatewaySessionBridge({
    gatewayUrl: gw.url,
    entry: 'vscode',
    scope: { userId: 'pilot', workspaceId: 'ws-c', moduleId: 'unichem' },
    token: 'biz_tok_live',
    operations: SAMPLE_OPS,
  });
  t.after(() => bridge3.dispose());
  bridge3.session.subscribe('storage.resources.search', () => {});
  await new Promise((r) => setTimeout(r, 80));
  gw.closeWsWithCode(1008);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(bridge3.session.status, 'revoked');

  const bridge4 = createGatewaySessionBridge({
    gatewayUrl: gw.url,
    entry: 'vscode',
    scope: { userId: 'pilot', workspaceId: 'ws-d', moduleId: 'unichem' },
    token: 'biz_tok_wrong',
    operations: SAMPLE_OPS,
  });
  t.after(() => bridge4.dispose());
  await assert.rejects(
    () => bridge4.session.call({ ns: 'storage.resources', method: 'search' }),
    (err) => err instanceof SessionBridgeError && err.code === 'SESSION_REVOKED',
  );
  assert.equal(bridge4.session.status, 'revoked');

  // 5. Grant-level revocation stops only that operation's subscription & calls
  const bridge5 = createGatewaySessionBridge({
    gatewayUrl: gw.url,
    entry: 'vscode',
    scope: { userId: 'pilot', workspaceId: 'ws-e', moduleId: 'unilab' },
    token: 'biz_tok_live',
    operations: SAMPLE_OPS,
    grants: ['storage.resources.search', 'flow.runCell.v1'],
  });
  t.after(() => bridge5.dispose());
  const flowEvents = [];
  let resolveSub5;
  const sub5Ready = new Promise((r) => { resolveSub5 = r; });
  bridge5.session.subscribe('flow.runCell.v1', (ev) => {
    if (ev.type === 'subscribed') resolveSub5();
    if (ev.type === 'operation') flowEvents.push(ev);
  });
  await sub5Ready;
  assert.equal(bridge5.revokeGrant('flow.runCell.v1'), true);
  gw.pushEvent('flow.runCell.v1', { pct: 100 });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(flowEvents.length, 0);
  await assert.rejects(
    () => bridge5.session.call({ ns: 'flow', method: 'runCell', params: { operationId: 'op-1' } }),
    (err) => err instanceof SessionBridgeError && err.code === 'FORBIDDEN',
  );
  const okSearch = await bridge5.session.call({ ns: 'storage.resources', method: 'search' });
  assert.equal(okSearch.echoed, 'storage.resources.search');

  // 6. Alternating ws-a -> ws-b -> ws-a generation fence & cross-audience WS filtering
  const bridge6 = createGatewaySessionBridge({
    gatewayUrl: gw.url,
    entry: 'vscode',
    scope: { userId: 'pilot', workspaceId: 'ws-a', taskId: 't-a', moduleId: 'unimap' },
    token: 'biz_tok_live',
    operations: SAMPLE_OPS,
  });
  t.after(() => bridge6.dispose());
  const sessAGen1 = bridge6.session;
  const deliveredA = [];
  let sub6ReadyResolve;
  const sub6Ready = new Promise((r) => { sub6ReadyResolve = r; });
  sessAGen1.subscribe('storage.resources.search', (ev) => {
    if (ev.type === 'subscribed') sub6ReadyResolve();
    if (ev.type === 'operation') deliveredA.push(ev);
  });
  await sub6Ready;
  // 跨身份/跨工作区事件被严格丢弃，仅匹配当前 (userId, workspaceId, taskId) 的事件可送达
  gw.pushEvent('storage.resources.search', { userId: 'other', workspaceId: 'ws-a', taskId: 't-a', tag: 'bad-user' });
  gw.pushEvent('storage.resources.search', { userId: 'pilot', workspaceId: 'ws-other', taskId: 't-a', tag: 'bad-ws' });
  gw.pushEvent('storage.resources.search', { userId: 'pilot', workspaceId: 'ws-a', taskId: 't-other', tag: 'bad-task' });
  gw.pushEvent('storage.resources.search', { userId: 'pilot', workspaceId: 'ws-a', taskId: 't-a', tag: 'ok' });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(deliveredA.map((e) => e.event.tag), ['ok']);

  // A -> B -> A 切换期间，即使回到同名 ws-a，旧 gen=1 的慢响应也绝不能落地
  const slowAGen1 = sessAGen1.call({ ns: 'storage.resources', method: 'slowRead' });
  await new Promise((r) => setTimeout(r, 40));
  bridge6.switchWorkspace({ workspaceId: 'ws-b', taskId: 't-b' });
  const sessAGen3 = bridge6.switchWorkspace({ workspaceId: 'ws-a', taskId: 't-a' });
  releaseSlowCall?.();
  await assert.rejects(
    () => slowAGen1,
    (err) => err instanceof SessionBridgeError && err.code === 'WORKSPACE_SWITCHED',
  );
  assert.equal(sessAGen3.generation, 3);
  assert.equal(sessAGen3.scope.workspaceId, 'ws-a');
  const okGen3 = await sessAGen3.call({ ns: 'storage.resources', method: 'search' });
  assert.equal(okGen3.echoed, 'storage.resources.search');
});

test('handles independent DataEngine vs FlowEngine outage degradation, reconnect, and no local bypass', async (t) => {
  const gw = await startDualEngineGatewayStub(t, { validToken: 'biz_tok_dual' });
  const legacy = await startDualEngineGatewayStub(t, { validToken: 'biz_tok_dual', legacyMode: true });
  let localFlowBypassCount = 0;

  const bridge = createGatewaySessionBridge({
    gatewayUrl: gw.url,
    serverUrl: legacy.url,
    entry: 'vscode',
    scope: { userId: 'pilot', workspaceId: 'ws-dual', taskId: 'task-dual', moduleId: 'unilab' },
    token: 'biz_tok_dual',
    operations: SAMPLE_OPS,
  });
  t.after(() => bridge.dispose());

  assert.equal((await bridge.refreshHealth()).mode, 'full');

  // 1. FlowEngine 独立中断：DataEngine 保持正常，FlowEngine 拒绝本地代跑
  gw.state.flowUp = false;
  const flowDown = await bridge.refreshHealth();
  assert.equal(flowDown.mode, 'data-only');
  assert.equal(flowDown.unidataengine.available, true);
  assert.equal(flowDown.uniflowengine.available, false);

  const dataOk = await bridge.session.call({ ns: 'storage.resources', method: 'search', params: { q: 'cell' } });
  assert.equal(dataOk.echoed, 'storage.resources.search');
  await assert.rejects(
    async () => {
      try {
        await bridge.session.call({ ns: 'flow', method: 'runCell', params: { operationId: 'cell-1' } });
      } catch (err) {
        // 确认外部调用方不会触发任何本地静默执行兜底
        assert.equal(localFlowBypassCount, 0);
        throw err;
      }
      localFlowBypassCount += 1;
    },
    (err) => err instanceof SessionBridgeError && err.code === 'ENGINE_UNAVAILABLE' && err.engine === 'uniflowengine',
  );
  assert.equal(localFlowBypassCount, 0);

  // 2. FlowEngine 恢复后重连回到 full 模式
  gw.state.flowUp = true;
  const reconnected = await bridge.reconnect();
  assert.equal(reconnected.mode, 'full');
  assert.equal(bridge.session.status, 'active');
  const flowOk = await bridge.session.call({ ns: 'flow', method: 'runCell', params: { operationId: 'cell-2' } });
  assert.equal(flowOk.echoed, 'flow.runCell');

  // 3. DataEngine 独立中断，FlowEngine 仍在线；且声明了 legacyCompatAllowed 的数据能力可降级走兼容 serverUrl
  gw.state.dataUp = false;
  const dataDown = await bridge.refreshHealth();
  assert.equal(dataDown.mode, 'full'); // data degraded via legacy-compat, flow healthy
  assert.equal(dataDown.unidataengine.status, 'degraded');
  assert.equal(dataDown.uniflowengine.status, 'healthy');

  const compatSearch = await bridge.session.call({ ns: 'storage.resources', method: 'search', params: { q: 'hi' } });
  assert.equal(compatSearch.echoed, 'dataset.queryConsole');
  assert.equal(legacy.state.rpcCalls.length, 1);

  // 未声明 legacyCompatAllowed 的写操作在网关 DataEngine 缺失时保持拒绝
  await assert.rejects(
    () => bridge.session.call({ ns: 'storage.resources', method: 'save', params: { id: 'x' } }),
    (err) => err instanceof SessionBridgeError && err.code === 'ENGINE_UNAVAILABLE',
  );

  // 纯无 legacy 兜底场景：DataEngine 宕机进入 flow-only，Flow 仍可用
  const noLegacyBridge = createGatewaySessionBridge({
    gatewayUrl: gw.url,
    entry: 'vscode',
    scope: { userId: 'pilot', workspaceId: 'ws-dual', taskId: 'task-dual', moduleId: 'unilab' },
    token: 'biz_tok_dual',
    operations: SAMPLE_OPS,
  });
  t.after(() => noLegacyBridge.dispose());
  const flowOnly = await noLegacyBridge.refreshHealth();
  assert.equal(flowOnly.mode, 'flow-only');
  assert.equal(flowOnly.unidataengine.available, false);
  assert.equal(flowOnly.uniflowengine.available, true);
  assert.equal(
    (await noLegacyBridge.session.call({ ns: 'flow', method: 'runCell', params: { operationId: 'cell-3' } })).echoed,
    'flow.runCell',
  );
  await assert.rejects(
    () => noLegacyBridge.session.call({ ns: 'storage.resources', method: 'search' }),
    (err) => err instanceof SessionBridgeError && err.code === 'ENGINE_UNAVAILABLE',
  );
});

test('reconciles unknown writes after reconnect/interruption without blind duplicate execution', async (t) => {
  let runCalls = 0;
  let reconcileMode = 'committed';
  const gw = await startDualEngineGatewayStub(t, {
    validToken: 'biz_tok_rec',
    onRpc: (body, _req, res, state) => {
      if (body.ns === 'flow' && body.method === 'runCell') {
        runCalls += 1;
        if (body.params.mode === 'drop-network') {
          res.socket.destroy();
          return true;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: body.id,
          ns: body.ns,
          method: body.method,
          ok: true,
          result: { operationId: body.params.operationId, status: 'unknown', reason: 'restart' },
          durationMs: 1,
        }));
        return true;
      }
      if (body.ns === 'flow' && body.method === 'reconcile') {
        state.reconcileCalls.push(body.params.operationId);
        if (reconcileMode === 'not_found') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: body.id,
            ns: body.ns,
            method: body.method,
            ok: false,
            error: { code: 'NOT_FOUND', message: 'no job' },
            durationMs: 1,
          }));
          return true;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: body.id,
          ns: body.ns,
          method: body.method,
          ok: true,
          result: {
            operationId: body.params.operationId,
            status: 'committed',
            receiptId: 'rcpt_confirmed_1',
            resultRef: 'res_1',
          },
          durationMs: 1,
        }));
        return true;
      }
      return false;
    },
  });

  const bridge = createGatewaySessionBridge({
    gatewayUrl: gw.url,
    entry: 'workflow',
    scope: { userId: 'pilot', workspaceId: 'ws-rec', taskId: 'task-rec', moduleId: 'unilab' },
    token: 'biz_tok_rec',
    operations: SAMPLE_OPS,
  });
  t.after(() => bridge.dispose());

  // 1. 返回 status='unknown' 进入对账台账；重复提交同 idempotencyKey 被拒绝，防止盲重放
  const res1 = await bridge.session.call(
    { ns: 'flow', method: 'runCell', params: { operationId: 'op-unk-1' }, idempotencyKey: 'op-unk-1' },
  );
  assert.equal(res1.status, 'unknown');
  await assert.rejects(
    () => bridge.session.call({ ns: 'flow', method: 'runCell', params: { operationId: 'op-unk-1' }, idempotencyKey: 'op-unk-1' }),
    (err) => err instanceof SessionBridgeError && err.code === 'CONFLICT' && err.reconcilable === true,
  );
  assert.equal(runCalls, 1);

  // 2. 重连自动触发只读对账，将状态收敛为 committed
  const recSummary = await bridge.reconnect({ reconcile: true });
  assert.equal(recSummary.reconciled.total, 1);
  assert.equal(recSummary.reconciled.committed, 1);
  assert.equal(recSummary.reconciled.records[0].receiptId, 'rcpt_confirmed_1');
  assert.equal(runCalls, 1);
  assert.deepEqual(gw.state.reconcileCalls, ['op-unk-1']);

  // 3. 传输中断写入转入 WRITE_OUTCOME_UNKNOWN 队列，对账返回 NOT_FOUND（已配置 notFoundMeansRejected）时收敛为 rejected
  reconcileMode = 'not_found';
  await assert.rejects(
    () => bridge.session.call({
      ns: 'flow',
      method: 'runCell',
      params: { operationId: 'op-drop-2', mode: 'drop-network' },
      idempotencyKey: 'op-drop-2',
    }),
    (err) => err instanceof SessionBridgeError && err.code === 'WRITE_OUTCOME_UNKNOWN' && err.reconcilable === true,
  );
  const rec2 = await bridge.session.reconcileWrite('op-drop-2');
  assert.equal(rec2.state, 'rejected');
  assert.equal(rec2.reason, 'not-committed');

  // 4. 切换工作区后旧写入记录不可在新作区对账
  bridge.switchWorkspace({ workspaceId: 'ws-other', taskId: 'task-other' });
  await assert.rejects(
    () => bridge.session.reconcileWrite('op-drop-2'),
    (err) => err instanceof SessionBridgeError && err.code === 'NOT_FOUND',
  );
});
