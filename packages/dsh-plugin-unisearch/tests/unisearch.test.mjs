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
      res.end(JSON.stringify(response.payload));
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

test('Cordis plugin metadata and lifecycle mount/dispose all 3 UniSearch tools', () => {
  assert.equal(name, 'tool-unisearch');
  assert.deepEqual(inject, ['tools']);

  const harness = createMockCordisContext();
  apply(harness.ctx, { serverUrl: 'http://127.0.0.1:47290' });

  assert.deepEqual(harness.effectLabels, ['tool-unisearch']);
  assert.deepEqual([...harness.registered.keys()].sort(), [
    'unisearch_clip',
    'unisearch_fetch',
    'unisearch_web',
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
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-unisearch-test-'));
  try {
    writeFileSync(
      join(tempDir, 'active-server.json'),
      JSON.stringify({ serverUrl: 'http://127.0.0.1:48888/' }),
      'utf8',
    );

    assert.equal(
      resolveGatewayUrl({ serverUrl: 'http://127.0.0.1:43333/' }, { UNI_SERVER_URL: 'http://127.0.0.1:44444', UNI_STATE_DIR: tempDir }),
      'http://127.0.0.1:43333',
    );
    assert.equal(
      resolveGatewayUrl({}, { UNI_SERVER_URL: 'http://127.0.0.1:44444/', UNI_STATE_DIR: tempDir }),
      'http://127.0.0.1:44444',
    );
    assert.equal(
      resolveGatewayUrl({}, { UNI_STATE_DIR: tempDir }),
      'http://127.0.0.1:48888',
    );
    assert.equal(
      resolveGatewayUrl({}, { UNI_STATE_DIR: join(tempDir, 'missing') }),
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

test('UniSearch tools tag actor=agent and agentSlotId and invoke exact RPC methods', async () => {
  const prevSlotId = process.env.UNION_DSH_SLOT_ID;
  process.env.UNION_DSH_SLOT_ID = 'slot-alpha';

  const rpcServer = await startMockRpcServer((body) => {
    if (body.method === 'search.query') {
      return {
        payload: {
          jsonrpc: '2.0',
          id: body.id,
          result: { items: [{ title: 'DeepSeek Harness', url: 'https://example.com/dsh' }] },
        },
      };
    }
    if (body.method === 'search.fetch') {
      return {
        payload: {
          jsonrpc: '2.0',
          id: body.id,
          result: { url: body.params.url, markdown: '# Heading\nBody text' },
        },
      };
    }
    if (body.method === 'search.clip') {
      return {
        payload: {
          jsonrpc: '2.0',
          id: body.id,
          result: { clipped: true, materialId: 'mat-123' },
        },
      };
    }
    return {
      payload: {
        jsonrpc: '2.0',
        id: body.id,
        error: { code: -32601, message: `Unknown method ${body.method}` },
      },
    };
  });

  try {
    const harness = createMockCordisContext();
    apply(harness.ctx, { serverUrl: rpcServer.baseUrl, token: 'secret-search-token' });

    const webTool = harness.registered.get('unisearch_web');
    const webOut = await webTool.execute({ q: 'cordis plugin', limit: 5 });
    assert.equal(webOut.method, 'search.query');
    assert.equal(webOut.result.items.length, 1);
    const webBlocks = webTool.output.render({ q: 'cordis plugin' }, webOut);
    assert.equal(webBlocks[0].type, 'text');
    assert.match(webBlocks[0].text, /DeepSeek Harness/);

    const fetchTool = harness.registered.get('unisearch_fetch');
    const fetchOut = await fetchTool.execute({ url: 'https://example.com/dsh', maxChars: 4000 });
    assert.equal(fetchOut.method, 'search.fetch');
    assert.match(fetchOut.result.markdown, /# Heading/);

    const clipTool = harness.registered.get('unisearch_clip');
    const clipOut = await clipTool.execute({
      url: 'https://example.com/dsh',
      title: 'DSH Architecture',
      excerpt: 'Cordis plugin notes',
      tags: ['dsh', 'research'],
    });
    assert.equal(clipOut.method, 'search.clip');
    assert.equal(clipOut.result.materialId, 'mat-123');

    assert.equal(rpcServer.requests.length, 3);
    assert.equal(rpcServer.requests[0].headers.authorization, 'Bearer secret-search-token');
    assert.equal(rpcServer.requests[0].body.method, 'search.query');
    assert.deepEqual(rpcServer.requests[0].body.params, {
      q: 'cordis plugin',
      limit: 5,
      actor: 'agent',
      agentSlotId: 'slot-alpha',
    });

    assert.equal(rpcServer.requests[1].body.method, 'search.fetch');
    assert.deepEqual(rpcServer.requests[1].body.params, {
      url: 'https://example.com/dsh',
      mode: 'markdown',
      maxChars: 4000,
      actor: 'agent',
      agentSlotId: 'slot-alpha',
    });

    assert.equal(rpcServer.requests[2].body.method, 'search.clip');
    assert.deepEqual(rpcServer.requests[2].body.params, {
      url: 'https://example.com/dsh',
      title: 'DSH Architecture',
      excerpt: 'Cordis plugin notes',
      tags: ['dsh', 'research'],
      actor: 'agent',
      agentSlotId: 'slot-alpha',
    });

    harness.teardown();
  } finally {
    if (prevSlotId === undefined) delete process.env.UNION_DSH_SLOT_ID;
    else process.env.UNION_DSH_SLOT_ID = prevSlotId;
    await rpcServer.close();
  }
});

test('UniSearch tools fall back to config.agentSlotId and handle errors cleanly', async () => {
  const prevSlotId = process.env.UNION_DSH_SLOT_ID;
  delete process.env.UNION_DSH_SLOT_ID;

  const rpcServer = await startMockRpcServer((body) => {
    if (body.params?.q === 'fail-me') {
      return {
        statusCode: 502,
        payload: { error: { message: 'Upstream search unavailable' } },
      };
    }
    return {
      payload: {
        jsonrpc: '2.0',
        id: body.id,
        result: { items: [] },
      },
    };
  });

  try {
    const harness = createMockCordisContext();
    apply(harness.ctx, { serverUrl: rpcServer.baseUrl, agentSlotId: 'slot-from-config' });

    const webTool = harness.registered.get('unisearch_web');
    await webTool.execute({ q: 'hello' });
    assert.equal(rpcServer.requests[0].body.params.actor, 'agent');
    assert.equal(rpcServer.requests[0].body.params.agentSlotId, 'slot-from-config');

    await assert.rejects(() => webTool.execute({ q: 'fail-me' }), /Upstream search unavailable/);
    await assert.rejects(() => webTool.execute({ q: '' }), /non-empty string "q"/);

    const clipTool = harness.registered.get('unisearch_clip');
    await assert.rejects(() => clipTool.execute({ url: 'https://a.com', title: 'T', tags: [123] }), /array of strings/);

    harness.teardown();
  } finally {
    if (prevSlotId !== undefined) process.env.UNION_DSH_SLOT_ID = prevSlotId;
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
