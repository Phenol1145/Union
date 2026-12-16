import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  apply,
  inject,
  name,
  resolveGatewayToken,
  resolveGatewayUrl,
} from '../lib/index.js';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function createMockCordisContext() {
  const registered = new Map();
  const effectCleanups = [];
  const effectLabels = [];

  const ctx = {
    tools: {
      register(definition) {
        assert.equal(typeof definition.name, 'string');
        assert.equal(registered.has(definition.name), false, `duplicate tool ${definition.name}`);
        registered.set(definition.name, definition);
        return () => {
          registered.delete(definition.name);
        };
      },
    },
    effect(execute, label) {
      effectLabels.push(label);
      const cleanup = execute();
      effectCleanups.push(cleanup);
      return cleanup;
    },
  };

  return {
    ctx,
    registered,
    effectLabels,
    teardown() {
      for (const cleanup of effectCleanups.splice(0).reverse()) {
        if (typeof cleanup === 'function') cleanup();
      }
    },
  };
}

async function startMockRpcServer(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody ? JSON.parse(rawBody) : {};
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      });
      const response = handler(body, req);
      const statusCode = response.statusCode ?? 200;
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: body.id, ns: body.ns, method: body.method, ok: !response.payload.error,
        ...response.payload,
      }));
    });
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    requests,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

test('Cordis plugin metadata and lifecycle mount/dispose all 3 UniLab tools', () => {
  assert.equal(name, 'tool-unilab');
  assert.deepEqual(inject, ['tools']);

  const harness = createMockCordisContext();
  apply(harness.ctx, { serverUrl: 'http://127.0.0.1:47290' });

  assert.deepEqual(harness.effectLabels, ['tool-unilab']);
  assert.deepEqual([...harness.registered.keys()].sort(), [
    'unilab_eval',
    'unilab_notebook_run',
    'unilab_traces',
  ]);

  for (const def of harness.registered.values()) {
    assert.equal(typeof def.description, 'string');
    assert.equal(def.parameters.type, 'object');
    assert.equal(typeof def.execute, 'function');
    assert.equal(typeof def.output?.render, 'function');
    assert.equal(typeof def.presentCall, 'function');
  }

  harness.teardown();
  assert.equal(harness.registered.size, 0);
});

test('Gateway URL and Bearer token resolution priority', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-unilab-test-'));
  try {
    writeFileSync(
      join(tempDir, 'active-server.json'),
      JSON.stringify({ url: 'http://127.0.0.1:49999/' }),
      'utf8',
    );

    assert.equal(
      resolveGatewayUrl({ serverUrl: 'http://127.0.0.1:41111/' }, { UNI_SERVER_URL: 'http://127.0.0.1:42222', UNI_STATE_DIR: tempDir }),
      'http://127.0.0.1:41111',
    );
    assert.equal(
      resolveGatewayUrl({}, { UNI_SERVER_URL: 'http://127.0.0.1:42222/', UNI_STATE_DIR: tempDir }),
      'http://127.0.0.1:42222',
    );
    assert.equal(
      resolveGatewayUrl({}, { UNI_STATE_DIR: tempDir }),
      'http://127.0.0.1:49999',
    );
    assert.equal(
      resolveGatewayUrl({}, { UNI_STATE_DIR: join(tempDir, 'nonexistent') }),
      'http://127.0.0.1:47290',
    );

    assert.equal(
      resolveGatewayToken({ token: 'cfg-token' }, { UNION_GATEWAY_TOKEN: 'env-token' }),
      'cfg-token',
    );
    assert.equal(
      resolveGatewayToken({}, { UNION_GATEWAY_TOKEN: 'env-token' }),
      'env-token',
    );
    assert.equal(resolveGatewayToken({}, {}), undefined);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('UniLab tools invoke UniEngine Gateway RPC methods with exact params and render cleanly', async () => {
  const rpcServer = await startMockRpcServer((body) => {
    if (body.ns === 'lab.ptc' && body.method === 'exec') {
      return { payload: { result: { stdout: '42\n', stderr: '', status: 'ok', sessionId: body.params.sessionId } } };
    }
    if (body.ns === 'lab' && body.method === 'listTraces') {
      return { payload: { result: { traces: [{ id: 'tr-1', code: 'print(42)' }] } } };
    }
    if (body.ns === 'lab' && body.method === 'openNotebook') {
      return { payload: { result: { cells: [
        { cellType: 'markdown', source: 'Intro' },
        { cellType: 'code', source: 'print(1)' },
        { cellType: 'code', source: 'print(2)' },
      ] } } };
    }
    if (body.ns === 'lab' && body.method === 'executeCell') {
      return { payload: { result: { ok: true, cellIndex: body.params.cellIndex } } };
    }
    return {
      payload: {
        error: { code: 'METHOD_NOT_FOUND', message: `Unknown method ${body.method}` },
      },
    };
  });

  try {
    const harness = createMockCordisContext();
    apply(harness.ctx, { serverUrl: rpcServer.baseUrl, token: 'secret-lab-token' });

    const evalTool = harness.registered.get('unilab_eval');
    const evalOut = await evalTool.execute({ code: 'print(42)', sessionId: 'sess-1', timeoutMs: 5000 });
    assert.equal(evalOut.method, 'lab.ptc.exec');
    assert.equal(evalOut.result.stdout, '42\n');
    const evalBlocks = evalTool.output.render({ code: 'print(42)' }, evalOut);
    assert.equal(evalBlocks[0].type, 'text');
    assert.match(evalBlocks[0].text, /"stdout": "42\\n"/);

    const tracesTool = harness.registered.get('unilab_traces');
    const tracesOut = await tracesTool.execute({ limit: 10 });
    assert.equal(tracesOut.method, 'lab.listTraces');
    assert.equal(tracesOut.result.traces.length, 1);

    const nbTool = harness.registered.get('unilab_notebook_run');
    const nbOut = await nbTool.execute({ path: 'notebooks/demo.ipynb', cellIndex: 2 });
    assert.equal(nbOut.method, 'lab.executeCell');
    assert.equal(nbOut.result.cellIndex, 2);

    assert.equal(rpcServer.requests.length, 4);
    assert.equal(rpcServer.requests[0].url, '/rpc');
    assert.equal(rpcServer.requests[0].headers.authorization, 'Bearer secret-lab-token');
    assert.equal(rpcServer.requests[0].body.ns, 'lab.ptc');
    assert.equal(rpcServer.requests[0].body.method, 'exec');
    assert.equal(rpcServer.requests[0].body.auth.token, 'secret-lab-token');
    assert.deepEqual(rpcServer.requests[0].body.params, { code: 'print(42)', sessionId: 'sess-1', timeoutMs: 5000 });

    assert.equal(rpcServer.requests[1].body.method, 'listTraces');
    assert.deepEqual(rpcServer.requests[1].body.params, { limit: 10 });

    assert.equal(rpcServer.requests[2].body.method, 'openNotebook');
    assert.deepEqual(rpcServer.requests[2].body.params, { relPath: 'notebooks/demo.ipynb' });
    assert.equal(rpcServer.requests[3].body.method, 'executeCell');
    assert.deepEqual(rpcServer.requests[3].body.params, {
      sessionId: 'nb:notebooks/demo.ipynb', code: 'print(2)', language: 'python', cellIndex: 2,
    });
    const full = await nbTool.execute({ path: 'notebooks/demo.ipynb' });
    assert.deepEqual(full.result.outputs.map(o => o.cellIndex), [1, 2]);
    await assert.rejects(nbTool.execute({ path: 'notebooks/demo.ipynb', cellIndex: 0 }), /No executable/);
    await assert.rejects(nbTool.execute({ path: '../demo.ipynb' }), /Vault-relative/);
    assert.equal(rpcServer.requests.filter(r => r.body.method === 'executeCell').length, 3);

    harness.teardown();
  } finally {
    await rpcServer.close();
  }
});

test('UniLab stops before any later code cell on failed or malformed execution', async () => {
  let result;
  const rpcServer = await startMockRpcServer(body => ({
    payload: { result: body.method === 'openNotebook' ? {
      cells: ['first', 'second'].map(source => ({ cellType: 'code', source })),
    } : result },
  }));
  const harness = createMockCordisContext();
  try {
    apply(harness.ctx, { serverUrl: rpcServer.baseUrl });
    const run = () => harness.registered.get('unilab_notebook_run').execute({ path: 'demo.ipynb' });
    result = { ok: false };
    assert.equal((await run()).result.ok, false);
    result = { ok: 'false' };
    await assert.rejects(run(), /Invalid UniLab cell response/);
    result = null;
    await assert.rejects(run(), /Invalid UniLab cell response/);
    const calls = rpcServer.requests.filter(r => r.body.method === 'executeCell');
    assert.deepEqual(calls.map(r => r.body.params.code), ['first', 'first', 'first']);
  } finally {
    harness.teardown();
    await rpcServer.close();
  }
});

test('UniLab tools surface Gateway RPC and validation errors cleanly', async () => {
  const rpcServer = await startMockRpcServer((body) => ({
    payload: {
      error: { code: 'CONFLICT', message: 'Kernel busy' },
    },
  }));

  try {
    const harness = createMockCordisContext();
    apply(harness.ctx, { serverUrl: rpcServer.baseUrl });

    const evalTool = harness.registered.get('unilab_eval');
    await assert.rejects(() => evalTool.execute({ code: '1/0' }), /HTTP 200, CONFLICT/);
    await assert.rejects(() => evalTool.execute({ code: '   ' }), /non-empty string "code"/);

    const nbTool = harness.registered.get('unilab_notebook_run');
    await assert.rejects(() => nbTool.execute({ path: 'a.ipynb', cellIndex: -1 }), /non-negative integer/);

    harness.teardown();
  } finally {
    await rpcServer.close();
  }
});

test('Manifest and tool schemas satisfy DSH 0.2.2-rc.5 compatibility rules', async () => {
  const manifest = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.type, 'module');
  assert.equal(manifest.engines?.dsh, '>=0.2.0-rc.0 <1.0.0');
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml');
  assert.equal(manifest.dependencies, undefined);
  assert.equal(existsSync(join(pkgRoot, 'cordis.patch.yml')), true);

  const dshSlotModules = join(homedir(), '.union/dsh/slots/slot-a/node_modules/@deepseek-ai');
  const appBootPath = join(dshSlotModules, 'dsh-app-boot/lib/index.js');
  const dshToolsPath = join(dshSlotModules, 'dsh-tools/lib/types/index.js');
  const jsonSchemaPath = join(dshSlotModules, 'dsh-tools/lib/types/json-schema.js');

  if (existsSync(appBootPath) && existsSync(dshToolsPath) && existsSync(jsonSchemaPath)) {
    const appBoot = await import(pathToFileURL(appBootPath).href);
    const dshTools = await import(pathToFileURL(dshToolsPath).href);
    const jsonSchema = await import(pathToFileURL(jsonSchemaPath).href);

    const compat = appBoot.evaluatePluginCompatibility(manifest, undefined, '0.2.2-rc.5');
    assert.equal(compat, undefined, `expected compatible with dsh@0.2.2-rc.5, got ${JSON.stringify(compat)}`);

    const harness = createMockCordisContext();
    apply(harness.ctx, {});
    for (const def of harness.registered.values()) {
      jsonSchema.assertSupportedJsonSchema(def.parameters);
      jsonSchema.assertSupportedJsonSchema(def.output.schema);
      const projected = dshTools.projectToolSchema(def, true);
      assert.equal(projected.name, def.name);
    }
    harness.teardown();
  }
});
