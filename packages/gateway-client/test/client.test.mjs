import assert from 'node:assert/strict';
import * as http from 'node:http';
import {
  createGatewayRemoteClient,
  discoverActiveServer,
  GatewayClientError,
  normalizeServerUrl,
  DEFAULT_UNIENGINE_SERVER_URL,
} from '../dist/index.js';

function startStubGateway() {
  const calls = [];
  const authHeaders = [];
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        service: 'uniengine-gateway',
        version: '0.1.0',
        vaultRoot: '/tmp/ws',
        workspaceRoot: '/tmp/ws',
        materialsRoot: '/tmp/ws-materials',
        productRoot: '/tmp/ws-product',
        ts: Date.now(),
      }));
      return;
    }
    if (req.method === 'POST' && req.url === '/rpc') {
      authHeaders.push(req.headers.authorization ?? null);
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body);
        calls.push(parsed);
        if (parsed.ns === 'vault' && parsed.method === 'read') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: parsed.id, ns: 'vault', method: 'read', ok: true, result: { app: 'Unimap', document: { name: 'x' } }, durationMs: 1 }));
          return;
        }
        if (
          (parsed.ns === 'vault' && ['syncPointers', 'categorizeFile'].includes(parsed.method)) ||
          (parsed.ns === 'dataset' && ['read', 'queryConsole'].includes(parsed.method)) ||
          (parsed.ns === 'materials' && [
            'info', 'ingest', 'list', 'search', 'get', 'updateMeta', 'delete',
            'attach', 'annotate', 'listAnnotations', 'deleteAnnotation',
            'exportBibliography', 'exportAnnotationsProduct', 'importFolder',
            'syncZotero', 'migrateLegacyDatasets',
            'tagCreate', 'tagUpdate', 'tagDelete', 'tagAssign', 'tagUnassign', 'tagTree',
            'collectionCreate', 'collectionUpdate', 'collectionDelete',
            'collectionAddItems', 'collectionRemoveItems', 'collectionTree',
            'smartCollectionCreate', 'smartCollectionDelete', 'smartCollectionEval',
          ].includes(parsed.method)) ||
          (parsed.ns === 'pointer' && [
            'createAtom', 'resolvePointer', 'compose', 'decompose',
            'whereUsed', 'ancestors', 'link', 'cypher', 'sql',
            'canonicalize', 'compareCanonical', 'findEquivalent',
            'listProjections', 'project',
          ].includes(parsed.method)) ||
          (parsed.ns === 'server' && ['info'].includes(parsed.method)) ||
          (parsed.ns === 'product' && ['info', 'list', 'read', 'bake'].includes(parsed.method)) ||
          (parsed.ns === 'unidit' && [
            'extract', 'bind', 'listBindings', 'checkStale', 'sync',
            'pushBack', 'detach', 'exportSidecar', 'listClusters',
            'propagateUnimap', 'updatePolicy',
            'listShelf', 'stageShelf', 'pinShelf', 'removeShelf', 'clearShelf',
          ].includes(parsed.method)) ||
          (parsed.ns === 'ptc' && [
            'execute', 'health', 'listSessions', 'inspectVars', 'resetSession', 'closeSession',
          ].includes(parsed.method)) ||
          (parsed.ns === 'lab' && [
            'health', 'listTraces', 'recordTrace', 'clearTraces', 'analytics',
            'listNotebooks', 'openNotebook', 'saveNotebook', 'executeCell', 'exportTracesAsNotebook',
          ].includes(parsed.method)) ||
          (parsed.ns === 'quote' && [
            'resolveDoi', 'resolveArxiv', 'formatCitation', 'upsertPaper',
            'createExcerpt', 'getPaper', 'listExcerpts', 'exportBibtex', 'health',
          ].includes(parsed.method)) ||
          (parsed.ns === 'office' && [
            'parseDocument', 'indexToPointers',
          ].includes(parsed.method)) ||
          (['cards', 'anki'].includes(parsed.ns) && [
            'backendInfo', 'listDecks', 'listLectures', 'upsertLecture', 'deleteLecture',
            'setNoteLectures', 'addNotesToLecture', 'removeNotesFromLecture',
            'listModels', 'upsertModel', 'deleteModel', 'upsertNote',
            'importApkg', 'exportApkg', 'optimizeFsrs',
          ].includes(parsed.method)) ||
          (parsed.ns === 'agents' && [
            'metaListSlots', 'metaGetSlot', 'metaSpawnSlot', 'metaDeliver',
            'metaStop', 'metaCompact', 'metaTransform', 'metaFork',
            'metaSimulateCrash', 'metaPid0Status', 'metaPid0Repair',
          ].includes(parsed.method)) ||
          (parsed.ns === 'agents.meta' && [
            'dshInfo', 'dshProbe', 'dshSwitchSlot',
            'renameSlot', 'reparentSlot', 'exportSupervisionUm', 'syncSupervisionFromUm',
          ].includes(parsed.method)) ||
          (parsed.ns === 'agents.dsh' && [
            'status', 'probe', 'switchSlot', 'rollback', 'install', 'update', 'doctor',
          ].includes(parsed.method)) ||
          (parsed.ns === 'agents.dsh.presets' && ['list', 'upsert', 'delete', 'setDefault'].includes(parsed.method)) ||
          (parsed.ns === 'agents.dsh.plugins' && ['list', 'install', 'remove', 'setEnabled'].includes(parsed.method)) ||
          (parsed.ns === 'agents.dsh.skills' && ['list'].includes(parsed.method)) ||
          (parsed.ns === 'agents.dsh.patch' && ['get', 'reset'].includes(parsed.method)) ||
          (parsed.ns === 'design' && [
            'health', 'info', 'fileCreate', 'fileGet', 'fileList', 'fileDelete',
            'pageUpsert', 'pageList', 'boardUpsert', 'boardGet', 'boardList', 'boardDelete',
            'boardRenderSvg', 'boardImportSvg', 'componentUpsert', 'componentList',
            'componentInstantiate', 'tokensList', 'tokensGet', 'tokensSet',
            'tokensResolve', 'tokensProject', 'tokensContrast', 'whereUsed',
            'penpotConfigure', 'penpotStatus', 'penpotPull', 'penpotPush', 'bake',
          ].includes(parsed.method)) ||
          (parsed.ns === 'manager' && [
            'health', 'info', 'projectCreate', 'projectGet', 'projectList', 'projectUpdate',
            'issueCreate', 'issueGet', 'issueList', 'issueUpdate', 'issueDelete', 'issueBulkUpdate',
            'commentAdd', 'commentList', 'cycleCreate', 'cycleList', 'cycleUpdate', 'cycleBurndown',
            'moduleCreate', 'moduleList', 'moduleUpdate', 'moduleSummary',
            'milestoneCreate', 'milestoneList', 'milestoneUpdate',
            'linkAdd', 'linkRemove', 'linkGraph', 'blockingChain',
            'agentDispatch', 'planeConfigure', 'planeStatus', 'planeSync', 'planeWebhook', 'bake',
          ].includes(parsed.method))
        ) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: parsed.id,
            ns: parsed.ns,
            method: parsed.method,
            ok: true,
            result: { echoedNs: parsed.ns, echoedMethod: parsed.method, params: parsed.params },
            durationMs: 1,
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: parsed.id, ns: parsed.ns, method: parsed.method, ok: false, error: { code: 'NOT_FOUND', message: 'stub miss' }, durationMs: 1 }));
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, calls, authHeaders })));
}

const tests = [];
const t = (name, fn) => tests.push({ name, fn });

t('normalizeServerUrl 补全协议并推导 ws 端点', () => {
  const a = normalizeServerUrl('127.0.0.1:47290');
  assert.equal(a.httpBase, 'http://127.0.0.1:47290');
  assert.equal(a.wsUrl, 'ws://127.0.0.1:47290/ws');
  const b = normalizeServerUrl('https://engine.lan:9000/');
  assert.equal(b.httpBase, 'https://engine.lan:9000');
  assert.equal(b.wsUrl, 'wss://engine.lan:9000/ws');
  const c = normalizeServerUrl('');
  assert.equal(c.httpBase, DEFAULT_UNIENGINE_SERVER_URL);
});

t('ping 命中 /health 并透传 workspaceRoot / materialsRoot / productRoot', async () => {
  const { server, port } = await startStubGateway();
  const client = createGatewayRemoteClient({ serverUrl: `http://127.0.0.1:${port}` });
  const health = await client.ping();
  assert.equal(health.ok, true);
  assert.equal(health.service, 'uniengine-gateway');
  assert.equal(health.workspaceRoot, '/tmp/ws');
  assert.equal(health.materialsRoot, '/tmp/ws-materials');
  assert.equal(health.productRoot, '/tmp/ws-product');
  const matInfo = await client.materials.info();
  assert.equal(matInfo.echoedMethod, 'info');
  const srvInfo = await client.server.info();
  assert.equal(srvInfo.echoedNs, 'server');
  client.dispose();
  await new Promise(r => server.close(r));
});

t('vault.read 走 /rpc 线协议并解包 result', async () => {
  const { server, port, calls } = await startStubGateway();
  const client = createGatewayRemoteClient({ serverUrl: `http://127.0.0.1:${port}`, client: 'test-client' });
  const wrapper = await client.vault.read({ file: 'docs/a.um' });
  assert.equal(wrapper.app, 'Unimap');
  assert.equal(calls[0].ns, 'vault');
  assert.equal(calls[0].method, 'read');
  assert.equal(calls[0].params.file, 'docs/a.um');
  assert.equal(calls[0].client, 'test-client');
  client.dispose();
  await new Promise(r => server.close(r));
});

t('错误响应转为 GatewayClientError 携带错误码', async () => {
  const { server, port } = await startStubGateway();
  const client = createGatewayRemoteClient({ serverUrl: `http://127.0.0.1:${port}` });
  await assert.rejects(
    () => client.vault.delete({ file: 'ghost.um' }),
    (err) => err instanceof GatewayClientError && err.code === 'NOT_FOUND'
  );
  client.dispose();
  await new Promise(r => server.close(r));
});

t('只解包与请求一致的网关响应，保留 false、null 和无返回值', async () => {
  let respond;
  const client = createGatewayRemoteClient({
    serverUrl: 'http://127.0.0.1:1',
    fetchFn: async (_url, init) => {
      const { id, ns, method } = JSON.parse(init.body);
      return respond({ id, ns, method, ok: true });
    },
  });
  try {
    for (const result of [false, null, undefined]) {
      respond = req => Response.json({ ...req, result });
      assert.equal(await client.call('vault', 'info'), result);
    }
    for (const invalid of [
      () => new Response('bad JSON'),
      () => Response.json(null),
      () => Response.json([]),
      req => Response.json({ ...req, ok: 'false' }),
      req => Response.json({ ...req, ok: undefined }),
      req => Response.json({ ...req, id: 'other' }),
      req => Response.json({ ...req, ns: 'other' }),
      req => Response.json({ ...req, method: 'other' }),
      req => Response.json({ ...req, error: null }),
      req => Response.json({ ...req, error: { code: 'INTERNAL', message: 'bad' } }),
      req => Response.json({ ...req, ok: false, error: { code: 42 } }),
    ]) {
      respond = invalid;
      await assert.rejects(
        client.request('vault', 'info'),
        err => err instanceof GatewayClientError && err.code === 'INTERNAL'
      );
    }
  } finally {
    client.dispose();
  }
});

t('服务端不可达时抛 NETWORK_ERROR', async () => {
  const client = createGatewayRemoteClient({ serverUrl: 'http://127.0.0.1:1', timeoutMs: 1500 });
  await assert.rejects(
    () => client.vault.list({}),
    (err) => err instanceof GatewayClientError && err.code === 'NETWORK_ERROR'
  );
  client.dispose();
});

t('Phase 1 + Phase 2 全部新增 RPC 方法（pointer / vault.syncPointers / dataset.read / ptc）与 Bearer 鉴权', async () => {
  const { server, port, calls, authHeaders } = await startStubGateway();
  const client = createGatewayRemoteClient({
    serverUrl: `http://127.0.0.1:${port}`,
    token: 'tok-phase2',
    client: 'mcp-test',
  });
  try {
    const expectedCalls = [
      () => client.vault.syncPointers({ ignore: ['tmp'] }),
      () => client.vault.categorizeFile({ relPath: 'notes/arch.md' }),
      () => client.dataset.read({ category: 'tables', id: 't1' }),
      () => client.dataset.queryConsole({ mode: 'sql', query: 'SELECT id FROM nodes LIMIT 5' }),
      () => client.materials.ingest({ sourceType: 'text', payload: 'hello' }),
      () => client.materials.search({ query: 'hello', includeSubtags: true }),
      () => client.materials.tagTree(),
      () => client.materials.exportBibliography({ format: 'bibtex' }),
      () => client.materials.exportAnnotationsProduct({ materialId: 'ptr:1' }),
      () => client.pointer.createAtom({ kind: 'note', label: 'A' }),
      () => client.pointer.resolvePointer({ idOrAlias: 'ptr:1' }),
      () => client.pointer.compose({ kind: 'bundle', label: 'B', members: ['ptr:1'] }),
      () => client.pointer.decompose({ idOrAlias: 'ptr:2', depth: 'full' }),
      () => client.pointer.whereUsed({ idOrAlias: 'ptr:1' }),
      () => client.pointer.ancestors({ idOrAlias: 'ptr:1', maxDepth: 4 }),
      () => client.pointer.link({ src: 'ptr:1', dst: 'ptr:2', relType: 'CITES' }),
      () => client.pointer.cypher({ query: 'MATCH (n) RETURN n LIMIT 5' }),
      () => client.pointer.sql({ sql: 'SELECT id FROM nodes' }),
      () => client.pointer.canonicalize({ kind: 'markdown', content: '# Hi' }),
      () => client.pointer.compareCanonical({ a: 'hashA', b: 'hashB' }),
      () => client.pointer.findEquivalent({ canonicalHash: 'hashA' }),
      () => client.pointer.listProjections({ idOrAlias: 'ptr:1' }),
      () => client.pointer.project({ idOrAlias: 'ptr:1', projection: 'card' }),
      () => client.product.info(),
      () => client.product.list({ relDir: '' }),
      () => client.product.read({ relPath: 'out.md' }),
      () => client.product.bake({ targetType: 'workspace_file', file: 'docs/guide.md', refreshBindings: true, stripUniditMarkers: true }),
      () => client.unidit.extract({ vaultRelPath: 'src/auth.ts', symbol: 'verifyToken' }),
      () => client.unidit.bind({ srcVaultRelPath: 'src/auth.ts', dstRelPath: 'docs/guide.md' }),
      () => client.unidit.listBindings({ dstRelPath: 'docs/guide.md' }),
      () => client.unidit.checkStale({ dstRelPath: 'docs/guide.md' }),
      () => client.unidit.sync({ dstRelPath: 'docs/guide.md', dryRun: true }),
      () => client.unidit.pushBack({ bindingId: 'b_1' }),
      () => client.unidit.detach({ bindingId: 'b_1' }),
      () => client.unidit.exportSidecar({ dstRelPath: 'docs/guide.md' }),
      () => client.unidit.listClusters(),
      () => client.unidit.propagateUnimap({ file: 'a.um' }),
      () => client.unidit.updatePolicy({ bindingId: 'b_1', policy: 'pinned' }),
      () => client.unidit.listShelf({ tier: 'all' }),
      () => client.unidit.stageShelf({ kind: 'unimap.node', label: 'Node A' }),
      () => client.unidit.pinShelf({ id: 'shelf_1', pinned: true }),
      () => client.unidit.removeShelf({ id: 'shelf_1' }),
      () => client.unidit.clearShelf({ tier: 'current' }),
      () => client.ptc.execute({ language: 'node', code: 'console.log(42)' }),
      () => client.ptc.health(),
      () => client.ptc.listSessions(),
      () => client.ptc.inspectVars({ sessionId: 'default' }),
      () => client.ptc.resetSession({ sessionId: 'default' }),
      () => client.ptc.closeSession({ sessionId: 'default' }),
      () => client.lab.health(),
      () => client.lab.listTraces({ source: 'ptc', limit: 20 }),
      () => client.lab.recordTrace({ source: 'mcp', toolName: 'union_lab_traces', ok: true, durationMs: 5 }),
      () => client.lab.clearTraces({ source: 'mcp' }),
      () => client.lab.analytics({ source: 'ptc' }),
      () => client.lab.listNotebooks(),
      () => client.lab.openNotebook({ relPath: 'demo.ipynb' }),
      () => client.lab.saveNotebook({ relPath: 'demo.ipynb', notebook: { nbformat: 4, nbformatMinor: 5, metadata: {}, cells: [] } }),
      () => client.lab.executeCell({ code: '1 + 1', sessionId: 'nb:demo' }),
      () => client.lab.exportTracesAsNotebook({ target: 'product', outRelPath: 'traces.ipynb' }),
      () => client.quote.resolveDoi({ doi: '10.1145/3292500.3330701' }),
      () => client.quote.resolveArxiv({ arxivId: '1706.03762' }),
      () => client.quote.formatCitation({ paper: { title: 'Attention Is All You Need' }, style: 'apa' }),
      () => client.quote.upsertPaper({ paper: { title: 'Attention Is All You Need' } }),
      () => client.quote.createExcerpt({ paper: { title: 'Attention Is All You Need' }, quoteText: 'Self-attention' }),
      () => client.quote.getPaper({ idOrAlias: 'arxiv:1706.03762' }),
      () => client.quote.listExcerpts({ query: 'attention', limit: 10 }),
      () => client.quote.exportBibtex({ targetVaultPath: 'references.bib' }),
      () => client.quote.health(),
      () => client.office.parseDocument({ filePath: 'reports/q1.docx' }),
      () => client.office.indexToPointers({ filePath: 'reports/q1.docx' }),
      () => client.cards.backendInfo(),
      () => client.anki.backendInfo(),
      () => client.anki.listDecks(),
      () => client.anki.listLectures(),
      () => client.anki.upsertLecture({ name: 'CS101::L1', description: 'Intro' }),
      () => client.anki.deleteLecture({ id: 'lec_1' }),
      () => client.anki.setNoteLectures({ noteId: 'n_1', lectureIds: ['lec_1'] }),
      () => client.anki.addNotesToLecture({ lectureId: 'lec_1', noteIds: ['n_1'] }),
      () => client.anki.removeNotesFromLecture({ lectureId: 'lec_1', noteIds: ['n_1'] }),
      () => client.anki.listModels(),
      () => client.anki.upsertModel({ name: 'Custom', fields: ['F1'], templates: [{ front: '{{F1}}', back: '{{F1}}' }] }),
      () => client.anki.deleteModel({ id: 'mod_1' }),
      () => client.anki.upsertNote({ modelId: 'basic', lectureIds: ['lec_1'], fields: { Front: 'Q', Back: 'A' } }),
      () => client.anki.importApkg({ filePath: 'deck.apkg' }),
      () => client.anki.exportApkg({ outPath: 'deck.apkg' }),
      () => client.anki.optimizeFsrs({}),
      () => client.agents.metaListSlots(),
      () => client.agents.metaGetSlot({ slotId: 'slot_1' }),
      () => client.agents.metaSpawnSlot({ name: 'Root' }),
      () => client.agents.metaDeliver({ slotId: 'slot_1', content: 'hi', urgency: 'step' }),
      () => client.agents.metaStop({ slotId: 'slot_1', urgency: 'step' }),
      () => client.agents.metaCompact({ sourceId: 'slot_1', strategy: 'pointer_fold' }),
      () => client.agents.metaTransform({ slotId: 'slot_1', specPatch: { model: { modelId: 'deepseek-chat' } } }),
      () => client.agents.metaFork({ sourceId: 'slot_1', name: 'Forked' }),
      () => client.agents.metaSimulateCrash({ slotId: 'slot_1', reason: 'oom' }),
      () => client.agents.metaPid0Status(),
      () => client.agents.metaPid0Repair({ slotId: 'slot_1', action: 'recover' }),
      () => client.agents.meta.dshInfo(),
      () => client.agents.meta.dshProbe({ slot: 'slot-a' }),
      () => client.agents.meta.dshSwitchSlot({ targetSlot: 'slot-b' }),
      () => client.agents.meta.renameSlot({ slotId: 'slot_1', name: 'Renamed' }),
      () => client.agents.meta.reparentSlot({ slotId: 'slot_2', parentSlotId: 'slot_1' }),
      () => client.agents.meta.exportSupervisionUm(),
      () => client.agents.meta.syncSupervisionFromUm({ umText: 'Root\n  Child' }),
      () => client.agents.dsh.status(),
      () => client.agents.dsh.probe({ slot: 'slot-b' }),
      () => client.agents.dsh.switchSlot({ targetSlot: 'slot-b' }),
      () => client.agents.dsh.rollback(),
      () => client.agents.dsh.install({ version: '1.2.3' }),
      () => client.agents.dsh.update({ checkOnly: true }),
      () => client.agents.dsh.doctor(),
      () => client.agents.dsh.presets.list(),
      () => client.agents.dsh.presets.upsert({ preset: { id: 'p1', name: 'P1' } }),
      () => client.agents.dsh.presets.delete({ id: 'p1' }),
      () => client.agents.dsh.presets.setDefault({ id: 'p1' }),
      () => client.agents.dsh.plugins.list(),
      () => client.agents.dsh.plugins.install({ spec: 'foo' }),
      () => client.agents.dsh.plugins.remove({ name: 'foo' }),
      () => client.agents.dsh.plugins.setEnabled({ name: 'foo', enabled: true }),
      () => client.agents.dsh.skills.list(),
      () => client.agents.dsh.patch.get(),
      () => client.agents.dsh.patch.reset({ all: true }),
      () => client.design.health(),
      () => client.design.fileCreate({ name: 'UI Kit' }),
      () => client.design.boardUpsert({ fileId: 'f1', pageId: 'p1', name: 'B1', width: 800, height: 600 }),
      () => client.design.tokensSet({ fileId: 'f1', name: 'Default', tokens: { color: { bg: { $value: '#fff' } } } }),
      () => client.design.tokensGet({ idOrSlugOrPtr: 'default', fileId: 'f1' }),
      () => client.design.bake({ fileId: 'f1' }),
      () => client.manager.health(),
      () => client.manager.projectCreate({ key: 'UNI', name: 'Union' }),
      () => client.manager.issueCreate({ projectIdOrKey: 'UNI', title: 'Task 1' }),
      () => client.manager.issueList({ projectKey: 'UNI' }),
      () => client.manager.linkAdd({ srcIdOrAlias: 'UNI-1', dstIdOrAlias: 'UNI-2', relType: 'BLOCKS' }),
      () => client.manager.agentDispatch({ issueIdOrIdentifier: 'UNI-1' }),
      () => client.manager.bake({ projectIdOrKey: 'UNI', kind: 'report' }),
    ];
    for (const invoke of expectedCalls) {
      await invoke();
    }
    assert.deepEqual(
      calls.map(c => `${c.ns}.${c.method}`),
      [
        'vault.syncPointers',
        'vault.categorizeFile',
        'dataset.read',
        'dataset.queryConsole',
        'materials.ingest',
        'materials.search',
        'materials.tagTree',
        'materials.exportBibliography',
        'materials.exportAnnotationsProduct',
        'pointer.createAtom',
        'pointer.resolvePointer',
        'pointer.compose',
        'pointer.decompose',
        'pointer.whereUsed',
        'pointer.ancestors',
        'pointer.link',
        'pointer.cypher',
        'pointer.sql',
        'pointer.canonicalize',
        'pointer.compareCanonical',
        'pointer.findEquivalent',
        'pointer.listProjections',
        'pointer.project',
        'product.info',
        'product.list',
        'product.read',
        'product.bake',
        'unidit.extract',
        'unidit.bind',
        'unidit.listBindings',
        'unidit.checkStale',
        'unidit.sync',
        'unidit.pushBack',
        'unidit.detach',
        'unidit.exportSidecar',
        'unidit.listClusters',
        'unidit.propagateUnimap',
        'unidit.updatePolicy',
        'unidit.listShelf',
        'unidit.stageShelf',
        'unidit.pinShelf',
        'unidit.removeShelf',
        'unidit.clearShelf',
        'ptc.execute',
        'ptc.health',
        'ptc.listSessions',
        'ptc.inspectVars',
        'ptc.resetSession',
        'ptc.closeSession',
        'lab.health',
        'lab.listTraces',
        'lab.recordTrace',
        'lab.clearTraces',
        'lab.analytics',
        'lab.listNotebooks',
        'lab.openNotebook',
        'lab.saveNotebook',
        'lab.executeCell',
        'lab.exportTracesAsNotebook',
        'quote.resolveDoi',
        'quote.resolveArxiv',
        'quote.formatCitation',
        'quote.upsertPaper',
        'quote.createExcerpt',
        'quote.getPaper',
        'quote.listExcerpts',
        'quote.exportBibtex',
        'quote.health',
        'office.parseDocument',
        'office.indexToPointers',
        'cards.backendInfo',
        'anki.backendInfo',
        'anki.listDecks',
        'anki.listLectures',
        'anki.upsertLecture',
        'anki.deleteLecture',
        'anki.setNoteLectures',
        'anki.addNotesToLecture',
        'anki.removeNotesFromLecture',
        'anki.listModels',
        'anki.upsertModel',
        'anki.deleteModel',
        'anki.upsertNote',
        'anki.importApkg',
        'anki.exportApkg',
        'anki.optimizeFsrs',
        'agents.metaListSlots',
        'agents.metaGetSlot',
        'agents.metaSpawnSlot',
        'agents.metaDeliver',
        'agents.metaStop',
        'agents.metaCompact',
        'agents.metaTransform',
        'agents.metaFork',
        'agents.metaSimulateCrash',
        'agents.metaPid0Status',
        'agents.metaPid0Repair',
        'agents.meta.dshInfo',
        'agents.meta.dshProbe',
        'agents.meta.dshSwitchSlot',
        'agents.meta.renameSlot',
        'agents.meta.reparentSlot',
        'agents.meta.exportSupervisionUm',
        'agents.meta.syncSupervisionFromUm',
        'agents.dsh.status',
        'agents.dsh.probe',
        'agents.dsh.switchSlot',
        'agents.dsh.rollback',
        'agents.dsh.install',
        'agents.dsh.update',
        'agents.dsh.doctor',
        'agents.dsh.presets.list',
        'agents.dsh.presets.upsert',
        'agents.dsh.presets.delete',
        'agents.dsh.presets.setDefault',
        'agents.dsh.plugins.list',
        'agents.dsh.plugins.install',
        'agents.dsh.plugins.remove',
        'agents.dsh.plugins.setEnabled',
        'agents.dsh.skills.list',
        'agents.dsh.patch.get',
        'agents.dsh.patch.reset',
        'design.health',
        'design.fileCreate',
        'design.boardUpsert',
        'design.tokensSet',
        'design.tokensGet',
        'design.bake',
        'manager.health',
        'manager.projectCreate',
        'manager.issueCreate',
        'manager.issueList',
        'manager.linkAdd',
        'manager.agentDispatch',
        'manager.bake',
      ]
    );
    assert.ok(calls.every(c => c.auth?.token === 'tok-phase2'));
    assert.ok(authHeaders.every(h => h === 'Bearer tok-phase2'));

    const discovered = await discoverActiveServer(`http://127.0.0.1:${port}`);
    assert.equal(discovered.url, `http://127.0.0.1:${port}`);
    assert.equal(discovered.source, 'explicit');
  } finally {
    client.dispose();
    await new Promise(r => server.close(r));
  }
});

let failed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`✔ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`✖ ${name}\n  ${err && err.stack ? err.stack : err}`);
  }
}
if (failed > 0) process.exit(1);
