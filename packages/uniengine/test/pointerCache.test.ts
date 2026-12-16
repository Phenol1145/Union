import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  PointerService,
  CacheService,
  buildUnifiedPointerUri,
  parseUnifiedPointerUri,
  isUnifiedPointerUri,
  entityToPointerUri,
  createInMemoryContentSource,
  computeAnchorFingerprint,
  fnv1aHash,
  PointerRegistry,
  MemoryHotCache,
  RelationIndexCache,
  SnapshotCache,
  InMemorySnapshotStore,
  TieredCacheService,
  estimateValueBytes,
} from '../dist/index.js';

const FILE_A = [
  'import { computeWidget } from "./widget";',
  'export function computeWidget(scale: number) {',
  '  const base = scale * 2;',
  '  return base + 1;',
  '}',
  'export const OTHER = 1;',
].join('\n');

describe('PointerService: 万物指针映射服务', () => {
  it('六大协议 URI 规范编解码双向可逆', () => {
    const cases: Array<[ReturnType<typeof buildUnifiedPointerUri>, string]> = [
      [buildUnifiedPointerUri('unimap', 'doc-1', { nodeId: 'node-9' }), 'unimap://doc/doc-1?node=node-9'],
      [buildUnifiedPointerUri('unimap', 'doc-1', { nodeId: 'root', tree: true }), 'unimap://doc/doc-1?tree=root'],
      [buildUnifiedPointerUri('unidataset', 'src/a.ts', { startLine: 2, endLine: 4 }), 'unidataset://code/src%2Fa.ts#L2-L4'],
      [buildUnifiedPointerUri('unidataset', 't1', { category: 'tables', cell: 'r1:c2' }), 'unidataset://tables/t1#cell=r1%3Ac2'],
      [buildUnifiedPointerUri('uniagent', 'agent-7', { memoryKey: 'mem/关键' }), 'uniagent://agent/agent-7#memory=mem%2F%E5%85%B3%E9%94%AE'],
      [buildUnifiedPointerUri('unipapers', 'paper-3', { page: 5, clip: 'clip-1' }), 'unipapers://paper/paper-3#page=5&clip=clip-1'],
      [buildUnifiedPointerUri('unidoc', 'doc-2', { block: 'blk-8' }), 'unidoc://doc/doc-2#block=blk-8'],
      [buildUnifiedPointerUri('unicard', 'card-4'), 'unicard://card/card-4'],
    ];
    for (const [uri, canonical] of cases) {
      assert.strictEqual(uri, canonical);
      const parsed = parseUnifiedPointerUri(uri);
      assert.ok(parsed, `parse 失败: ${uri}`);
    }

    // 解析结构与旧协议兼容
    const mapParsed = parseUnifiedPointerUri('unimap://doc/doc-1?node=node-9');
    assert.strictEqual(mapParsed!.protocol, 'unimap');
    assert.strictEqual(mapParsed!.containerId, 'doc-1');
    assert.strictEqual(mapParsed!.params.node, 'node-9');
    const legacy = parseUnifiedPointerUri('onelook://doc/doc-1?node=node-9');
    assert.strictEqual(legacy!.protocol, 'unimap');
    const dsParsed = parseUnifiedPointerUri('unidataset://code/src%2Fa.ts#L2-L4');
    assert.strictEqual(dsParsed!.category, 'code');
    assert.strictEqual(dsParsed!.containerId, 'src/a.ts');
    assert.strictEqual(dsParsed!.fragment, 'L2-L4');
    const agentParsed = parseUnifiedPointerUri('uniagent://agent/agent-7#memory=mem%2F%E5%85%B3%E9%94%AE');
    assert.strictEqual(agentParsed!.params.memory, 'mem/关键');

    // 非法输入
    assert.strictEqual(parseUnifiedPointerUri('unknown://x/y'), null);
    assert.strictEqual(parseUnifiedPointerUri('unidataset://onlycontainer'), null);
    assert.strictEqual(parseUnifiedPointerUri('unidoc://doc/'), null);
    assert.strictEqual(isUnifiedPointerUri('unicard://card/x'), true);
    assert.strictEqual(isUnifiedPointerUri('not-a-uri'), false);
  });

  it('登记与解析：pointerUri <-> 物理实体双向映射', () => {
    const source = createInMemoryContentSource({ 'src/a.ts': FILE_A });
    const registry = new PointerRegistry({ contentSource: source });

    const record = registry.register(
      { kind: 'file', id: 'src/a.ts:L2-L4', filePath: 'src/a.ts', startLine: 2, endLine: 4, symbolName: 'computeWidget' },
      { snapshot: { text: 'export function computeWidget...' } },
    );
    assert.strictEqual(record.uri, 'unidataset://code/src%2Fa.ts#L2-L4');
    assert.ok(record.fingerprint?.contentHash);
    assert.strictEqual(registry.telemetry.registrations, 1);

    const resolved = registry.resolve(record.uri);
    assert.strictEqual(resolved.ok, true);
    assert.strictEqual(resolved.entity?.filePath, 'src/a.ts');
    assert.strictEqual(resolved.entity?.startLine, 2);
    assert.strictEqual(resolved.entity?.endLine, 4);

    // 未登记指针
    const missing = registry.resolve('unicard://card/ghost');
    assert.strictEqual(missing.ok, false);
    assert.ok(missing.error);

    // 幂等更新而非重复登记
    registry.register({ kind: 'file', id: 'src/a.ts:L2-L4', filePath: 'src/a.ts', startLine: 2, endLine: 4 });
    assert.strictEqual(registry.size, 1);
    assert.strictEqual(registry.telemetry.updates, 1);
  });

  it('跨协议实体登记与默认编码规则', () => {
    const registry = new PointerRegistry();
    const fileUri = entityToPointerUri({ kind: 'file', id: 'f1', filePath: 'x/y.ts', startLine: 3, endLine: 8 });
    assert.strictEqual(fileUri, 'unidataset://code/x%2Fy.ts#L3-L8');

    const memRecord = registry.register({ kind: 'memory', id: 'mem-1', memoryNamespace: 'agent-1' });
    assert.strictEqual(memRecord.uri, 'uniagent://agent/agent-1#memory=mem-1');

    const domRecord = registry.register({ kind: 'dom', id: 'node-1', containerId: 'map-doc' });
    assert.strictEqual(domRecord.uri, 'unimap://doc/map-doc?node=node-1');

    const astRecord = registry.register({
      kind: 'ast',
      id: 'fn-foo',
      filePath: 'x/y.ts',
      astNodePath: 'Program>FunctionDecl#computeWidget',
    });
    assert.strictEqual(astRecord.uri, 'unidataset://code/x%2Fy.ts#ast=Program%3EFunctionDecl%23computeWidget');

    // 显式协议覆盖：AST 实体映射为 unidoc 块 / unipapers 页
    const docUri = entityToPointerUri({ kind: 'ast', id: 'blk-1', containerId: 'doc-9' }, 'unidoc');
    assert.strictEqual(docUri, 'unidoc://doc/doc-9#block=blk-1');
    const paperUri = entityToPointerUri({ kind: 'dom', id: 'clip-1', containerId: 'p-1', page: 2 }, 'unipapers');
    assert.strictEqual(paperUri, 'unipapers://paper/p-1#page=2&clip=clip-1');

    assert.strictEqual(registry.findByProtocol('uniagent').length, 1);
    assert.strictEqual(registry.findByProtocol('unimap').length, 1);
  });

  it('反向查找：依据物理实体反查 Pointer', () => {
    const registry = new PointerRegistry();
    registry.register({ kind: 'file', id: 'f1', filePath: 'src/a.ts', startLine: 1, endLine: 2, symbolName: 'alpha' });
    registry.register({ kind: 'file', id: 'f2', filePath: 'src/b.ts', startLine: 5, endLine: 6, symbolName: 'beta' });
    registry.register({ kind: 'memory', id: 'mem-1', memoryNamespace: 'agent-1' });

    assert.deepStrictEqual(registry.lookupPointers({ filePath: 'src/a.ts' }), ['unidataset://code/src%2Fa.ts#L1-L2']);
    assert.strictEqual(registry.lookupPointers({ kind: 'file' }).length, 2);
    assert.strictEqual(registry.lookupPointers({ kind: 'memory', memoryKey: 'mem-1' }).length, 1);
    assert.strictEqual(registry.lookupPointers({ symbolName: 'beta', filePath: 'src/b.ts' }).length, 1);
    assert.deepStrictEqual(registry.lookupPointers({ symbolName: 'beta', filePath: 'src/a.ts' }), []);
    assert.deepStrictEqual(registry.lookupPointers({ filePath: 'src/none.ts' }), []);
  });

  it('锚点自愈：行号偏移按指纹重定位 (context-shift)', () => {
    const source = createInMemoryContentSource({ 'src/a.ts': FILE_A });
    const registry = new PointerRegistry({ contentSource: source });
    const { uri } = registry.register(
      { kind: 'file', id: 'a:L2-L4', filePath: 'src/a.ts', startLine: 2, endLine: 4, symbolName: 'computeWidget' },
    );

    // 头部插入 3 行 → 锚定区域整体下移
    source.setFile('src/a.ts', ['// drift', '// drift', '// drift', ...FILE_A.split('\n')].join('\n'));

    const healed = registry.heal(uri);
    assert.strictEqual(healed.status, 'healed');
    assert.strictEqual(healed.strategy, 'context-shift');
    assert.strictEqual(healed.to?.startLine, 5);
    assert.strictEqual(healed.to?.endLine, 7);

    const resolved = registry.resolve(uri);
    assert.strictEqual(resolved.ok, true);
    assert.strictEqual(resolved.entity?.startLine, 5);
    const record = registry.getRecord(uri)!;
    assert.strictEqual(record.healedCount, 1);
    assert.ok(record.lastHeal);

    // 二次自愈应为 healthy
    const again = registry.heal(uri);
    assert.strictEqual(again.status, 'healthy');
    assert.strictEqual(again.strategy, 'exact');
    assert.strictEqual(registry.getRecord(uri)!.healedCount, 1);
  });

  it('锚点自愈：文件移动/重命名 (basename-match / alias)', () => {
    const source = createInMemoryContentSource({ 'src/a.ts': FILE_A });
    const registry = new PointerRegistry({ contentSource: source });
    const { uri } = registry.register(
      { kind: 'file', id: 'a:L2-L4', filePath: 'src/a.ts', startLine: 2, endLine: 4 },
    );

    // 同名文件移动到新目录
    assert.strictEqual(source.renameFile('src/a.ts', 'lib/deep/a.ts'), true);
    const moved = registry.heal(uri);
    assert.strictEqual(moved.status, 'healed');
    assert.strictEqual(moved.strategy, 'basename-match');
    assert.strictEqual(moved.to?.filePath, 'lib/deep/a.ts');
    assert.strictEqual(registry.resolve(uri).entity?.filePath, 'lib/deep/a.ts');

    // 不同名路径迁移：按历史别名路径
    const { uri: aliasUri } = registry.register(
      {
        kind: 'file',
        id: 'widget:L2-L4',
        filePath: 'lib/deep/a.ts',
        startLine: 2,
        endLine: 4,
        aliases: ['vault/renamed-widget.ts'],
      },
    );
    assert.strictEqual(source.renameFile('lib/deep/a.ts', 'vault/renamed-widget.ts'), true);
    const aliased = registry.heal(aliasUri);
    assert.strictEqual(aliased.status, 'healed');
    assert.strictEqual(aliased.strategy, 'alias');
    assert.strictEqual(aliased.to?.filePath, 'vault/renamed-widget.ts');
  });

  it('锚点自愈：内容改写后按符号语义重锚 (symbol) 与彻底失效 (broken)', () => {
    const source = createInMemoryContentSource({ 'src/a.ts': FILE_A });
    const registry = new PointerRegistry({ contentSource: source });
    const { uri } = registry.register(
      { kind: 'file', id: 'a:L2-L4', filePath: 'src/a.ts', startLine: 2, endLine: 4, symbolName: 'computeWidget' },
    );

    // 内容被改写但包裹符号仍在
    source.setFile(
      'src/a.ts',
      ['export function computeWidget(scale: number) {', '  return scale * 100;', '}', 'export const X = 2;'].join('\n'),
    );
    const symbolHeal = registry.heal(uri);
    assert.strictEqual(symbolHeal.status, 'healed');
    assert.strictEqual(symbolHeal.strategy, 'symbol');
    assert.strictEqual(symbolHeal.to?.startLine, 1);
    // 指纹已按新区域重算，再次自愈应为 healthy
    assert.strictEqual(registry.heal(uri).status, 'healthy');

    // 符号与内容彻底消失 → broken
    source.setFile('src/a.ts', 'export const NOTHING = true;\n');
    const broken = registry.heal(uri);
    assert.strictEqual(broken.status, 'broken');
    assert.ok(broken.reason);
    const failedResolve = registry.resolve(uri);
    assert.strictEqual(failedResolve.ok, false);
    assert.strictEqual(registry.telemetry.broken >= 1, true);

    // 文件删除且无候选 → broken
    source.deleteFile('src/a.ts');
    assert.strictEqual(registry.heal(uri).status, 'broken');
  });

  it('锚点自愈：DOM 语义定位与内存实体别名迁移', () => {
    const source = createInMemoryContentSource({
      'webview/index.html': '<main><div id="panel">面板关键文本</div></main>',
    });
    // 内存实体存在性：仅新 key 有效（模拟 key 重命名）
    const liveKeys = new Set(['memory:new-key']);
    const registry = new PointerRegistry({
      contentSource: source,
      exists: (e) => e.id === 'node-panel' || liveKeys.has(e.id),
    });

    // DOM：宿主文件迁移后按可见文本语义重定位
    const { uri: domUri } = registry.register({
      kind: 'dom',
      id: 'node-panel',
      containerId: 'webview',
      domSelector: '#panel',
      domText: '面板关键文本',
      filePath: 'webview/index.html',
    });
    source.renameFile('webview/index.html', 'webview/v2/shell.html');
    const domHeal = registry.heal(domUri);
    assert.strictEqual(domHeal.status, 'healed');
    assert.strictEqual(domHeal.strategy, 'semantic');
    assert.strictEqual(domHeal.to?.filePath, 'webview/v2/shell.html');

    // 内存实体：key 重命名后按别名自愈
    const { uri: memUri } = registry.register({
      kind: 'memory',
      id: 'memory:old-key',
      memoryNamespace: 'agent-1',
      aliases: ['memory:new-key'],
    });
    const memHeal = registry.heal(memUri);
    assert.strictEqual(memHeal.status, 'healed');
    assert.strictEqual(memHeal.strategy, 'alias');
    assert.strictEqual(memHeal.to?.id, 'memory:new-key');

    // healAll 批量收口
    const all = registry.healAll();
    assert.strictEqual(all.length, 2);
  });

  it('指纹与哈希纯函数', () => {
    assert.strictEqual(fnv1aHash(''), '811c9dc5');
    assert.strictEqual(fnv1aHash('hello'), fnv1aHash('hello'));
    assert.notStrictEqual(fnv1aHash('hello'), fnv1aHash('hellp'));

    const lines = FILE_A.split('\n');
    const fp1 = computeAnchorFingerprint(lines, 2, 4, 'computeWidget');
    const fp2 = computeAnchorFingerprint(lines, 2, 4, 'computeWidget');
    assert.deepStrictEqual(fp1, fp2);
    assert.strictEqual(fp1.lineCount, 3);
    assert.strictEqual(fp1.symbolName, 'computeWidget');
    // 空白漂移不影响指纹（归一化）
    const drifted = lines.slice(0);
    drifted[1] = '  export   function  computeWidget(scale: number)  {   ';
    const fp3 = computeAnchorFingerprint(drifted, 2, 4, 'computeWidget');
    assert.strictEqual(fp3.contentHash, fp1.contentHash);
  });
});

describe('CacheService: 全局分级缓存服务', () => {
  it('L1 LRU 淘汰与提权', () => {
    const hot = new MemoryHotCache({ maxSize: 3 });
    hot.set('a', 1);
    hot.set('b', 2);
    hot.set('c', 3);
    assert.strictEqual(hot.get('a'), 1); // a 提权
    hot.set('d', 4); // 淘汰最久未用的 b
    assert.strictEqual(hot.get('b'), undefined);
    assert.strictEqual(hot.get('a'), 1);
    assert.strictEqual(hot.get('c'), 3);
    assert.strictEqual(hot.get('d'), 4);

    const stats = hot.stats();
    assert.strictEqual(stats.evictions, 1);
    assert.strictEqual(stats.size, 3);
    assert.ok(stats.memoryBytes > 0);
    assert.ok(stats.hitRate > 0 && stats.hitRate < 1);
  });

  it('L1 TTL 过期回收', async () => {
    const hot = new MemoryHotCache({ ttlMs: 40 });
    hot.set('ephemeral', 'x', { ttlMs: 40 });
    hot.set('eternal', 'y', { ttlMs: 0 });
    assert.strictEqual(hot.get('ephemeral'), 'x');
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(hot.get('ephemeral'), undefined);
    assert.strictEqual(hot.get('eternal'), 'y');
    const stats = hot.stats();
    assert.strictEqual(stats.evictions, 1);
    assert.ok(stats.misses >= 1);
  });

  it('L1 AST/Dataset 内存引用直通：引用同一性与固定计账', () => {
    const hot = new MemoryHotCache();
    const ast = { type: 'Program', body: new Array(10000).fill({ type: 'NoOp' }) };
    hot.setAst('ast:doc-1', ast);
    const dataset = { rows: new Array(5000).fill([1, 2, 3]) };
    hot.setDataset('ds:table-1', dataset);

    assert.strictEqual(hot.get('ast:doc-1'), ast); // 零拷贝直通
    assert.strictEqual(hot.get('ds:table-1'), dataset);
    const stats = hot.stats();
    assert.strictEqual(stats.memoryBytes, 2 * 16); // 每个直通引用仅计 16B 句柄开销
    assert.ok(estimateValueBytes(ast) > 10000); // 本体账面远大于直通计账
  });

  it('L2 向量相似度 / 词频 / 图连通分量缓存与分域统计', () => {
    const rel = new RelationIndexCache({ maxSize: 4 });
    rel.setVectorResult('q:架构', [
      { uri: 'unidataset://code/a.ts#L1-L2', score: 0.92 },
      { uri: 'unimap://doc/d?node=n1', score: 0.71 },
    ]);
    rel.setTokenFrequencies('doc:1', { 缓存: 8, 指针: 5 });
    rel.setGraphComponents('graph:main', [['n1', 'n2'], ['n3']]);

    assert.deepStrictEqual(rel.getVectorResult('q:架构'), [
      { uri: 'unidataset://code/a.ts#L1-L2', score: 0.92 },
      { uri: 'unimap://doc/d?node=n1', score: 0.71 },
    ]);
    assert.deepStrictEqual(rel.getTokenFrequencies('doc:1'), { 缓存: 8, 指针: 5 });
    assert.deepStrictEqual(rel.getGraphComponents('graph:main'), [['n1', 'n2'], ['n3']]);
    assert.strictEqual(rel.getVectorResult('q:不存在'), undefined);

    const stats = rel.stats();
    assert.ok(stats.namespaces.vector);
    assert.ok(stats.namespaces.tokenfreq);
    assert.ok(stats.namespaces.graph);
    assert.strictEqual(stats.namespaces.vector.hits, 1);
    assert.strictEqual(stats.namespaces.vector.misses, 1);
    assert.strictEqual(stats.totals.size, 3);
    assert.ok(stats.totals.memoryBytes > 0);
  });

  it('L3 离线快照：Write-Through、脏标记与 flush', () => {
    const store = new InMemorySnapshotStore();
    const snap = new SnapshotCache({ store });

    snap.writeThrough('unimap://doc/d1?node=n1', { text: '节点快照', rev: 1 });
    assert.strictEqual(snap.isDirty('unimap://doc/d1?node=n1'), false);
    assert.deepStrictEqual(snap.readPersisted('unimap://doc/d1?node=n1'), { text: '节点快照', rev: 1 });

    // 标脏：内存新于持久层
    snap.markDirty('unimap://doc/d1?node=n1', { text: '节点快照', rev: 2 });
    assert.strictEqual(snap.isDirty('unimap://doc/d1?node=n1'), true);
    assert.deepStrictEqual(snap.readPersisted('unimap://doc/d1?node=n1'), { text: '节点快照', rev: 1 });
    assert.deepStrictEqual(snap.getSnapshot('unimap://doc/d1?node=n1'), { text: '节点快照', rev: 2 });

    // flush 落盘后脏标记清除
    assert.strictEqual(snap.flushDirty(), 1);
    assert.strictEqual(snap.isDirty('unimap://doc/d1?node=n1'), false);
    assert.deepStrictEqual(snap.readPersisted('unimap://doc/d1?node=n1'), { text: '节点快照', rev: 2 });
    assert.deepStrictEqual(snap.dirtyKeys(), []);

    // 不存在的键不可标脏
    assert.strictEqual(snap.markDirty('unicard://card/ghost'), false);

    const stats = snap.stats();
    assert.strictEqual(stats.snapshots, 1);
    assert.strictEqual(stats.dirty, 0);
    assert.strictEqual(stats.writes, 1);
    assert.strictEqual(stats.storeWrites, 2); // writeThrough 1 次 + flush 1 次
  });

  it('L3 离线兜底：进程重建后从持久层恢复快照', () => {
    const store = new InMemorySnapshotStore();
    const first = new SnapshotCache({ store });
    first.writeThrough('unidoc://doc/d?block=b1', { markdown: '# 离线标题' });

    // 模拟离线重建：新实例共享持久层
    const revived = new SnapshotCache({ store });
    assert.deepStrictEqual(revived.getSnapshot('unidoc://doc/d?block=b1'), { markdown: '# 离线标题' });
    const stats = revived.stats();
    assert.strictEqual(stats.storeLoads, 1); // 持久层兜底命中
    assert.strictEqual(stats.snapshots, 1);
  });

  it('TieredCacheService 三级统计遥测汇总', () => {
    const tiered = new TieredCacheService({
      l1: { maxSize: 2 },
      l2: { maxSize: 4 },
      l3: { store: new InMemorySnapshotStore() },
    });

    tiered.l1.setDirect('ast:x', { big: true });
    tiered.l1.set('k', 'v');
    tiered.l1.set('k2', 'v2');
    tiered.l1.set('k3', 'v3'); // maxSize=2 → 驱逐
    tiered.l2.setVectorResult('q1', [{ uri: 'u', score: 1 }]);
    tiered.l3.writeThrough('unicard://card/c1', { front: '问题', back: '答案' });
    tiered.l3.getSnapshot('unicard://card/c1');
    tiered.l1.get('k2'); // 命中（k2/k3 存活）
    tiered.l2.getVectorResult('q1'); // 命中
    tiered.l1.get('missing'); // 未命中

    const stats = tiered.stats();
    assert.strictEqual(stats.l1.evictions, 2); // maxSize=2，写入 4 条驱逐 2 条
    assert.strictEqual(stats.l1.size, 2);
    assert.strictEqual(stats.l2.namespaces.vector?.hits, 1);
    assert.strictEqual(stats.l3.reads, 1);
    assert.ok(stats.total.evictions >= 1);
    assert.ok(stats.total.memoryBytes > 0);
    assert.ok(stats.total.hitRate > 0 && stats.total.hitRate <= 1);
    assert.ok(stats.total.hits >= 2 && stats.total.misses >= 1);

    tiered.clearAll();
    assert.strictEqual(tiered.l1.size, 0);
    assert.strictEqual(tiered.l3.stats().snapshots, 0);
  });

  it('Pointer x Cache 联动：指针登记快照写穿 L3 并离线兜底', async () => {
    const source = createInMemoryContentSource({ 'src/a.ts': FILE_A });
    const registry = new PointerRegistry({ contentSource: source });
    const tiered = new TieredCacheService();

    const record = registry.register(
      { kind: 'file', id: 'a:L2-L4', filePath: 'src/a.ts', startLine: 2, endLine: 4, symbolName: 'computeWidget' },
      { snapshot: { text: 'export function computeWidget(scale: number) {' } },
    );
    tiered.l3.writeThrough(record.uri, record.snapshot!);

    // 源文件被删除（实时不可达）→ 快照仍可离线兜底
    source.deleteFile('src/a.ts');
    const offlineSnapshot = tiered.l3.getSnapshot(record.uri);
    assert.deepStrictEqual(offlineSnapshot, { text: 'export function computeWidget(scale: number) {' });

    const resolved = registry.resolve(record.uri);
    assert.strictEqual(resolved.ok, false); // 实时解析失败
    assert.ok(tiered.l3.getSnapshot(record.uri)); // 但离线快照仍在
  });
});

describe('子路径导出 (exports)', () => {
  it('pointer 与 cache 命名空间从包根可达', () => {
    assert.ok(PointerService.PointerRegistry);
    assert.ok(PointerService.buildUnifiedPointerUri);
    assert.ok(CacheService.TieredCacheService);
    assert.ok(CacheService.SnapshotCache);
  });
});
