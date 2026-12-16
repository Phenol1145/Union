import test from 'node:test';
import { homedir } from 'node:os';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packagesDir = join(repoRoot, 'packages');

const ALL_PLUGINS = [
  {
    key: 'unilab',
    pkgName: '@union/dsh-plugin-unilab',
    pluginName: 'tool-unilab',
    tools: ['unilab_eval', 'unilab_notebook_run', 'unilab_traces'],
  },
  {
    key: 'unisearch',
    pkgName: '@union/dsh-plugin-unisearch',
    pluginName: 'tool-unisearch',
    tools: ['unisearch_clip', 'unisearch_fetch', 'unisearch_web'],
  },
  {
    key: 'unistorage',
    pkgName: '@union/dsh-plugin-unistorage',
    pluginName: 'tool-unistorage',
    tools: [
      'unistorage_meta_patch_field',
      'unistorage_mounts_list',
      'unistorage_system_tables_list',
      'unistorage_system_tables_query',
      'unistorage_views_list',
      'unistorage_views_query',
    ],
  },
  {
    key: 'unimanager',
    pkgName: '@union/dsh-plugin-unimanager',
    pluginName: 'tool-unimanager',
    tools: [
      'unimanager_cycle_list',
      'unimanager_issue_create',
      'unimanager_issue_list',
      'unimanager_issue_update',
      'unimanager_module_list',
      'unimanager_project_list',
    ],
  },
  {
    key: 'unimap',
    pkgName: '@union/dsh-plugin-unimap',
    pluginName: 'tool-unimap',
    tools: [
      'unimap_umt_get',
      'unimap_vault_list',
      'unimap_vault_read_text',
      'unimap_vault_write_text',
    ],
  },
  {
    key: 'unipapers',
    pkgName: '@union/dsh-plugin-unipapers',
    pluginName: 'tool-unipapers',
    tools: [
      'unipapers_dataset_get',
      'unipapers_materials_list',
      'unipapers_materials_search',
      'unipapers_pointer_search',
    ],
  },
  {
    key: 'unianki',
    pkgName: '@union/dsh-plugin-unianki',
    pluginName: 'tool-unianki',
    tools: [
      'unianki_get_queue',
      'unianki_list_decks',
      'unianki_upsert_note',
    ],
  },
  {
    key: 'unioffice',
    pkgName: '@union/dsh-plugin-unioffice',
    pluginName: 'tool-unioffice',
    tools: [
      'unioffice_convert',
      'unioffice_health',
      'unioffice_inspect',
    ],
  },
  {
    key: 'unidesign',
    pkgName: '@union/dsh-plugin-unidesign',
    pluginName: 'tool-unidesign',
    tools: [
      'unidesign_board_list',
      'unidesign_file_list',
      'unidesign_tokens_list',
    ],
  },
];

// Matches Extended_Pictographic (colored Unicode emojis) and regional indicator flags.
const COLORED_EMOJI_RE = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/u;

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git') continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (st.isFile()) {
      out.push(full);
    }
  }
  return out;
}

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
      res.writeHead(response.statusCode ?? 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response.payload));
    });
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

test('All 9 @union/dsh-plugin-* packages have valid manifests, JS syntax, Cordis exports, and zero emojis', async () => {
  const dshSlotModules = join(homedir(), '.union/dsh/slots/slot-a/node_modules/@deepseek-ai');
  const appBootPath = join(dshSlotModules, 'dsh-app-boot/lib/index.js');
  const dshToolsPath = join(dshSlotModules, 'dsh-tools/lib/types/index.js');
  const jsonSchemaPath = join(dshSlotModules, 'dsh-tools/lib/types/json-schema.js');
  const hasDshRuntime = existsSync(appBootPath) && existsSync(dshToolsPath) && existsSync(jsonSchemaPath);
  const appBoot = hasDshRuntime ? await import(pathToFileURL(appBootPath).href) : null;
  const dshTools = hasDshRuntime ? await import(pathToFileURL(dshToolsPath).href) : null;
  const jsonSchema = hasDshRuntime ? await import(pathToFileURL(jsonSchemaPath).href) : null;

  for (const spec of ALL_PLUGINS) {
    const pkgDir = join(packagesDir, `dsh-plugin-${spec.key}`);
    assert.equal(existsSync(pkgDir), true, `missing package directory ${pkgDir}`);

    // Installed standalone packages must contain the same native RPC client.
    const reference = readFileSync(join(packagesDir, 'dsh-plugin-unimap', 'src', 'rpc.js'), 'utf8');
    for (const dir of ['src', 'lib']) {
      assert.equal(readFileSync(join(pkgDir, dir, 'rpc.js'), 'utf8'), reference, spec.pkgName);
    }
    const manifestPath = join(pkgDir, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.name, spec.pkgName);
    assert.equal(manifest.type, 'module');
    assert.equal(manifest.main, 'lib/index.js');
    assert.equal(manifest.engines?.dsh, '>=0.2.0-rc.0 <1.0.0');
    assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml');
    assert.equal(manifest.dependencies, undefined, `${spec.pkgName} must be zero-dependency`);
    assert.equal(existsSync(join(pkgDir, 'cordis.patch.yml')), true);

    if (appBoot) {
      const compat = appBoot.evaluatePluginCompatibility(manifest, undefined, '0.2.2-rc.5');
      assert.equal(compat, undefined, `${spec.pkgName} incompatible with dsh@0.2.2-rc.5: ${JSON.stringify(compat)}`);
    }

    // Verify JS syntax and zero colored Unicode emojis across all files in the package.
    for (const file of walkFiles(pkgDir)) {
      if (file.endsWith('.js') || file.endsWith('.mjs')) {
        execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
      }
      const content = readFileSync(file, 'utf8');
      assert.equal(
        COLORED_EMOJI_RE.test(content),
        false,
        `colored Unicode emoji found in ${file}`,
      );
    }

    // Verify Cordis plugin exports and mount/dispose lifecycle.
    const mod = await import(pathToFileURL(join(pkgDir, 'lib', 'index.js')).href);
    assert.equal(mod.name, spec.pluginName);
    assert.deepEqual(mod.inject, ['tools']);
    assert.equal(typeof mod.apply, 'function');

    const harness = createMockCordisContext();
    mod.apply(harness.ctx, { serverUrl: 'http://127.0.0.1:47290' });
    assert.deepEqual(harness.effectLabels, [spec.pluginName]);
    assert.deepEqual([...harness.registered.keys()].sort(), [...spec.tools].sort());

    for (const def of harness.registered.values()) {
      assert.equal(typeof def.description, 'string');
      assert.equal(def.parameters.type, 'object');
      assert.equal(typeof def.execute, 'function');
      assert.equal(typeof def.output?.render, 'function');
      assert.equal(typeof def.presentCall, 'function');
      if (jsonSchema && dshTools) {
        jsonSchema.assertSupportedJsonSchema(def.parameters);
        jsonSchema.assertSupportedJsonSchema(def.output.schema);
        const projected = dshTools.projectToolSchema(def, true);
        assert.equal(projected.name, def.name);
      }
    }

    harness.teardown();
    assert.equal(harness.registered.size, 0);
  }
});

test('All 7 new DSH plugins invoke expected UniEngine RPC methods over POST /rpc', async () => {
  const rpcServer = await startMockRpcServer((body) => ({
    payload: {
      ok: true,
      ns: body.ns,
      method: body.method,
      id: body.id,
      result: { echoedMethod: body.ns + '.' + body.method, echoedParams: body.params },
    },
  }));

  const cases = [
    { key: 'unistorage', tool: 'unistorage_views_list', args: {}, expectedMethod: 'storage.views.list', expectedParams: {} },
    { key: 'unistorage', tool: 'unistorage_views_query', args: { viewId: 'all-files', limit: 20 }, expectedMethod: 'storage.views.query', expectedParams: { viewId: 'all-files', limit: 20 } },
    { key: 'unistorage', tool: 'unistorage_system_tables_list', args: {}, expectedMethod: 'storage.systemTables.list', expectedParams: {} },
    { key: 'unistorage', tool: 'unistorage_system_tables_query', args: { tableId: 'vault_files', search: 'demo', limit: 10 }, expectedMethod: 'storage.systemTables.query', expectedParams: { tableId: 'vault_files', search: 'demo', limit: 10 } },
    { key: 'unistorage', tool: 'unistorage_meta_patch_field', args: { physicalId: 'phy-1', field: 'status', value: 'reviewed' }, expectedMethod: 'storage.meta.patchField', expectedParams: { physicalId: 'phy-1', field: 'status', value: 'reviewed' } },
    { key: 'unistorage', tool: 'unistorage_mounts_list', args: { role: 'workspace' }, expectedMethod: 'storage.mounts.list', expectedParams: { role: 'workspace' } },

    { key: 'unimanager', tool: 'unimanager_project_list', args: {}, expectedMethod: 'manager.projectList', expectedParams: {} },
    { key: 'unimanager', tool: 'unimanager_issue_list', args: { projectKey: 'UNI', limit: 5 }, expectedMethod: 'manager.issueList', expectedParams: { projectKey: 'UNI', limit: 5 } },
    { key: 'unimanager', tool: 'unimanager_issue_create', args: { projectIdOrKey: 'UNI', title: 'Add matrix' }, expectedMethod: 'manager.issueCreate', expectedParams: { projectIdOrKey: 'UNI', title: 'Add matrix' } },
    { key: 'unimanager', tool: 'unimanager_issue_update', args: { idOrIdentifier: 'UNI-1', stateName: 'Done' }, expectedMethod: 'manager.issueUpdate', expectedParams: { idOrIdentifier: 'UNI-1', stateName: 'Done' } },
    { key: 'unimanager', tool: 'unimanager_cycle_list', args: { projectIdOrKey: 'UNI' }, expectedMethod: 'manager.cycleList', expectedParams: { projectIdOrKey: 'UNI' } },
    { key: 'unimanager', tool: 'unimanager_module_list', args: { projectIdOrKey: 'UNI' }, expectedMethod: 'manager.moduleList', expectedParams: { projectIdOrKey: 'UNI' } },

    { key: 'unimap', tool: 'unimap_vault_list', args: { dir: 'notes' }, expectedMethod: 'vault.list', expectedParams: { dir: 'notes' } },
    { key: 'unimap', tool: 'unimap_vault_read_text', args: { file: 'notes/demo.um' }, expectedMethod: 'vault.readText', expectedParams: { file: 'notes/demo.um' } },
    { key: 'unimap', tool: 'unimap_vault_write_text', args: { file: 'notes/demo.um', text: 'root' }, expectedMethod: 'vault.writeText', expectedParams: { file: 'notes/demo.um', text: 'root' } },
    { key: 'unimap', tool: 'unimap_umt_get', args: {}, expectedMethod: 'unidit.umt.get', expectedParams: {} },

    { key: 'unipapers', tool: 'unipapers_dataset_get', args: { category: 'literature', id: 'paper-1' }, expectedMethod: 'dataset.get', expectedParams: { category: 'literature', id: 'paper-1' } },
    { key: 'unipapers', tool: 'unipapers_materials_list', args: { assetType: 'paper', limit: 10 }, expectedMethod: 'materials.list', expectedParams: { assetType: 'paper', limit: 10 } },
    { key: 'unipapers', tool: 'unipapers_pointer_search', args: { query: 'attention', limit: 5 }, expectedMethod: 'pointer.search', expectedParams: { query: 'attention', limit: 5 } },
    { key: 'unipapers', tool: 'unipapers_materials_search', args: { query: 'transformer', limit: 5 }, expectedMethod: 'materials.search', expectedParams: { query: 'transformer', limit: 5 } },

    { key: 'unianki', tool: 'unianki_list_decks', args: {}, expectedMethod: 'cards.listDecks', expectedParams: {} },
    { key: 'unianki', tool: 'unianki_get_queue', args: { deckId: 'deck-1', limit: 20 }, expectedMethod: 'cards.getQueue', expectedParams: { deckId: 'deck-1', limit: 20 } },
    { key: 'unianki', tool: 'unianki_upsert_note', args: { modelId: 'basic', deckId: 'deck-1', fields: { Front: 'Q', Back: 'A' }, tags: ['review'] }, expectedMethod: 'cards.upsertNote', expectedParams: { modelId: 'basic', deckId: 'deck-1', fields: { Front: 'Q', Back: 'A' }, tags: ['review'] } },

    { key: 'unioffice', tool: 'unioffice_health', args: { force: true }, expectedMethod: 'office.health', expectedParams: { force: true } },
    { key: 'unioffice', tool: 'unioffice_inspect', args: { fileName: 'report.docx', path: '/tmp/report.docx' }, expectedMethod: 'office.inspect', expectedParams: { fileName: 'report.docx', path: '/tmp/report.docx' } },
    { key: 'unioffice', tool: 'unioffice_convert', args: { fileName: 'report.docx', targetFormat: 'pdf', path: '/tmp/report.docx' }, expectedMethod: 'office.convert', expectedParams: { fileName: 'report.docx', targetFormat: 'pdf', path: '/tmp/report.docx' } },

    { key: 'unidesign', tool: 'unidesign_file_list', args: {}, expectedMethod: 'design.fileList', expectedParams: {} },
    { key: 'unidesign', tool: 'unidesign_tokens_list', args: { fileId: 'file-1' }, expectedMethod: 'design.tokensList', expectedParams: { fileId: 'file-1' } },
    { key: 'unidesign', tool: 'unidesign_board_list', args: { fileId: 'file-1', pageId: 'page-1' }, expectedMethod: 'design.boardList', expectedParams: { fileId: 'file-1', pageId: 'page-1' } },
  ];

  try {
    const harnesses = new Map();
    for (const key of ['unistorage', 'unimanager', 'unimap', 'unipapers', 'unianki', 'unioffice', 'unidesign']) {
      const mod = await import(pathToFileURL(join(packagesDir, `dsh-plugin-${key}`, 'lib', 'index.js')).href);
      const harness = createMockCordisContext();
      mod.apply(harness.ctx, { serverUrl: rpcServer.baseUrl, token: 'matrix-test-token' });
      harnesses.set(key, harness);
    }

    for (const c of cases) {
      const tool = harnesses.get(c.key).registered.get(c.tool);
      assert.ok(tool, `missing tool ${c.tool}`);
      const out = await tool.execute(c.args);
      assert.equal(out.method, c.expectedMethod);
      assert.deepEqual(out.result, { echoedMethod: c.expectedMethod, echoedParams: c.expectedParams });
      const blocks = tool.output.render(c.args, out);
      assert.equal(blocks[0].type, 'text');
      assert.ok(blocks[0].text.includes(c.expectedMethod));
    }

    assert.equal(rpcServer.requests.length, cases.length);
    for (const [i, req] of rpcServer.requests.entries()) {
      const method = cases[i].expectedMethod;
      const dot = method.lastIndexOf('.');
      assert.equal(req.method, 'POST');
      assert.equal(req.body.ns, method.slice(0, dot));
      assert.equal(req.body.method, method.slice(dot + 1));
      assert.equal(typeof req.body.id, 'string');
      assert.equal(req.body.auth.token, 'matrix-test-token');
      assert.equal(req.url, '/rpc');
      assert.equal(req.headers.authorization, 'Bearer matrix-test-token');
    }

    for (const harness of harnesses.values()) {
      harness.teardown();
    }
  } finally {
    await rpcServer.close();
  }
});

test('All nine clients reject unsuccessful, redirected or mismatched responses without echoing credentials', async () => {
  for (const { key } of ALL_PLUGINS) {
    const { callGatewayRpc } = await import(pathToFileURL(join(packagesDir, 'dsh-plugin-' + key, 'lib/index.js')).href);
    const token = 'sentinel-' + key;
    const call = (respond) => callGatewayRpc('storage.views.list', {}, {
      config: { serverUrl: 'http://127.0.0.1:1', token },
      fetchImpl: async (_url, init) => {
        assert.equal(init.redirect, 'error');
        const { id, ns, method, auth } = JSON.parse(init.body);
        assert.equal(ns, 'storage.views');
        assert.equal(method, 'list');
        assert.ok(auth.token === token && init.headers.Authorization === 'Bearer ' + token);
        return respond({ id, ns, method, ok: true });
      },
    });
    for (const params of [null, [], 0, false, 'bad']) {
      await assert.rejects(callGatewayRpc('vault.info', params, {
        fetchImpl: () => assert.fail('invalid params must not leave the client'),
      }), /params object/);
    }
    assert.equal(await call(req => Response.json({ ...req, result: false })), false);
    for (const bad of [
      () => new Response(token, { status: 502 }),
      () => Response.json({ ok: false, error: { code: 'FORBIDDEN', message: token } }),
      () => Response.json(null),
      req => Response.json({ ...req, ok: 'false' }),
      req => Response.json({ ...req, error: 0 }),
      req => Response.json({ ...req, error: null }),
      req => Response.json({ ...req, ok: false }),
      req => Response.json({ ...req, method: 'wrong' }),
      req => Response.json({ ...req, ns: 'wrong' }),
      req => Response.json({ ...req, id: 'wrong' }),
      () => Response.json({ result: 'missing ok' }),
      () => { throw new Error(token); },
    ]) {
      await assert.rejects(call(bad), error => !error.message.includes(token), key);
    }
  }
});
