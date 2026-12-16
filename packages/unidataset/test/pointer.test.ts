import { test, describe } from 'node:test';
import assert from 'node:assert';
import type { UniPointer } from '../dist/pointer/index.js';
import {
  UNI_POINTER_KINDS,
  fromMapNode,
  fromMapTree,
  fromTableCell,
  fromTableSlice,
  fromLiteratureClip,
  fromCodeSlice,
  fromUnidocBlock,
  parsePointerUri,
  isPointerUri,
  isUniPointer,
  normalizeUniPointer,
  describePointerKind,
  resolvePointerTarget,
  makeMapPointerUri,
  makeTableCellPointerUri,
  makeLiteratureClipPointerUri,
  makeCodeSlicePointerUri,
  makeUnidocBlockPointerUri,
} from '../dist/pointer/index.js';
import {
  normalizeShelfSlotView,
  normalizeShelfState,
  describeShelfSlotBadge,
} from '../dist/index.js';
import { MemoryVaultFs } from '../dist/fs/memoryVaultFs.js';

function firstLine60(text: string): string {
  return (text || '').split('\n')[0].slice(0, 60);
}

describe('uni pointer constructors', () => {
  test('fromMapNode builds map_node pointer with unimap uri, snapshot and anchor', () => {
    const p = fromMapNode('doc/首图', 'node-9', '我的导图', '中心主题\n第二行', { deep: 1 }, { color: '#f00' });
    assert.strictEqual(p.kind, 'map_node');
    assert.strictEqual(p.uri, 'unimap://doc/doc%2F%E9%A6%96%E5%9B%BE?node=node-9');
    assert.strictEqual(p.title, '中心主题');
    assert.strictEqual(p.containerName, '我的导图');
    assert.strictEqual(p.containerId, 'doc/首图');
    assert.deepStrictEqual(p.snapshot, { text: '中心主题\n第二行', data: { deep: 1 }, style: { color: '#f00' } });
    assert.deepStrictEqual(p.anchor, { nodeId: 'node-9' });
    assert.ok(Number.isFinite(p.timestamp));
  });

  test('fromMapTree builds map_tree pointer carrying nodeCount snapshot', () => {
    const p = fromMapTree('d1', 'root-1', '导图A', '根节点', 7);
    assert.strictEqual(p.kind, 'map_tree');
    assert.strictEqual(p.uri, 'unimap://doc/d1?tree=root-1');
    assert.deepStrictEqual(p.snapshot, { text: '根节点', nodeCount: 7 });
    assert.deepStrictEqual(p.anchor, { nodeId: 'root-1' });
  });

  test('fromTableCell builds table_cell pointer with cell coordinate anchor', () => {
    const p = fromTableCell('t1', '实验数据', 'r1:c2', 3.14);
    assert.strictEqual(p.kind, 'table_cell');
    assert.strictEqual(p.uri, 'unidataset://tables/t1#cell=r1:c2');
    assert.strictEqual(p.title, '3.14');
    assert.deepStrictEqual(p.anchor, { cell: 'r1:c2' });
    assert.deepStrictEqual(p.snapshot, { coord: 'r1:c2', value: 3.14 });
  });

  test('fromTableSlice builds table_slice pointer over arbitrary table fragment', () => {
    const p = fromTableSlice('t1', '实验数据', 'view=v2', '看板视图');
    assert.strictEqual(p.kind, 'table_slice');
    assert.strictEqual(p.uri, 'unidataset://tables/t1#view=v2');
  });

  test('fromLiteratureClip builds literature_clip pointer with page + rects anchor', () => {
    const rects = [[0.1, 0.2, 0.8, 0.3]];
    const p = fromLiteratureClip('paper-42', 'Attention Is All You Need', 'Transformer 抛弃了循环结构', 5, rects);
    assert.strictEqual(p.kind, 'literature_clip');
    assert.strictEqual(p.uri, 'unidataset://literature/paper-42#page=5');
    assert.deepStrictEqual(p.anchor, { pageIndex: 5, rects });
    assert.strictEqual(p.snapshot?.quote, 'Transformer 抛弃了循环结构');
  });

  test('fromCodeSlice accepts array and string line ranges', () => {
    const arr = fromCodeSlice('c1', 'theorem_add_comm', 'lean', [10, 25], 'theorem add_comm');
    assert.strictEqual(arr.kind, 'code_slice');
    assert.strictEqual(arr.uri, 'unidataset://code/c1#L10-L25');
    assert.deepStrictEqual(arr.anchor, { range: 'L10-L25' });
    assert.deepStrictEqual(arr.snapshot, { language: 'lean', code: 'theorem add_comm', startLine: 10, endLine: 25 });

    const str = fromCodeSlice('c1', 'helper', 'ts', '7', 'const x = 1');
    assert.strictEqual(str.uri, 'unidataset://code/c1#L7');
    assert.strictEqual(str.snapshot?.endLine, undefined);

    const cn = fromCodeSlice('c1', 'h', 'ts', 'L3~L9', 'x');
    assert.strictEqual(cn.uri, 'unidataset://code/c1#L3-L9');
  });

  test('fromUnidocBlock builds unidoc_block pointer', () => {
    const p = fromUnidocBlock('doc-7', '论文笔记', 'blk-1', 'heading', '第一章\n正文');
    assert.strictEqual(p.kind, 'unidoc_block');
    assert.strictEqual(p.uri, 'unidoc://doc/doc-7#block=blk-1');
    assert.strictEqual(p.title, '第一章');
    assert.deepStrictEqual(p.anchor, { nodeId: 'blk-1' });
    assert.deepStrictEqual(p.snapshot, { text: '第一章\n正文', blockType: 'heading', blockId: 'blk-1' });
  });
});

describe('uni pointer uri roundtrip', () => {
  test('parsePointerUri decodes every protocol family', () => {
    const cases: Array<[string, ReturnType<typeof parsePointerUri>]> = [
      ['unimap://doc/d1?node=n1', { protocol: 'unimap', kind: 'map_node', containerId: 'd1', params: { node: 'n1' } }],
      ['unimap://doc/d1?tree=r1', { protocol: 'unimap', kind: 'map_tree', containerId: 'd1', params: { tree: 'r1' } }],
      ['unidataset://tables/t1#cell=r1:c2', {
        protocol: 'unidataset', kind: 'table_cell', containerId: 't1', category: 'tables',
        params: { cell: 'r1:c2' }, fragment: 'cell=r1:c2',
      }],
      ['unidataset://tables/t1#view=v2', {
        protocol: 'unidataset', kind: 'table_slice', containerId: 't1', category: 'tables',
        params: { view: 'v2' }, fragment: 'view=v2',
      }],
      ['unidataset://literature/p1#page=3', {
        protocol: 'unidataset', kind: 'literature_clip', containerId: 'p1', category: 'literature',
        params: { page: '3' }, fragment: 'page=3',
      }],
      ['unidataset://code/c1#L2-L8', {
        protocol: 'unidataset', kind: 'code_slice', containerId: 'c1', category: 'code',
        params: { raw: 'L2-L8' }, fragment: 'L2-L8',
      }],
      ['unidoc://doc/d1#block=b1', {
        protocol: 'unidoc', kind: 'unidoc_block', containerId: 'd1',
        params: { block: 'b1' }, fragment: 'block=b1',
      }],
    ];
    for (const [uri, expected] of cases) {
      const parsed = parsePointerUri(uri);
      assert.ok(parsed, `should parse ${uri}`);
      assert.deepStrictEqual(parsed, expected, `parsed shape of ${uri}`);
      assert.strictEqual(isPointerUri(uri), true);
    }
  });

  test('make/parse helpers roundtrip through uri', () => {
    assert.strictEqual(parsePointerUri(makeMapPointerUri('d 1', 'n/1'))?.params.node, 'n/1');
    assert.strictEqual(parsePointerUri(makeTableCellPointerUri('t1', 'r 1:c 2'))?.params.cell, 'r 1:c 2');
    assert.strictEqual(parsePointerUri(makeLiteratureClipPointerUri('p1', 9))?.params.page, '9');
    assert.strictEqual(parsePointerUri(makeCodeSlicePointerUri('c1', 4, 12))?.fragment, 'L4-L12');
    assert.strictEqual(parsePointerUri(makeUnidocBlockPointerUri('d1', 'b 1'))?.params.block, 'b 1');
  });

  test('legacy onelook:// map uris are accepted; garbage rejected', () => {
    assert.strictEqual(parsePointerUri('onelook://doc/legacy?node=n1')?.containerId, 'legacy');
    assert.strictEqual(parsePointerUri('https://example.com/x'), null);
    assert.strictEqual(parsePointerUri('unimap://doc/'), null);
    assert.strictEqual(parsePointerUri('unidataset://graphs/g1#node=x'), null);
    assert.strictEqual(parsePointerUri(''), null);
    assert.strictEqual(isPointerUri('not-a-uri'), false);
  });

  test('constructed pointer uri always roundtrips to its own kind', () => {
    const pointers: UniPointer[] = [
      fromMapNode('d1', 'n1', 'D', 't'),
      fromMapTree('d1', 'r1', 'D', 't', 3),
      fromTableCell('t1', 'T', 'r1:c2', 'v'),
      fromTableSlice('t1', 'T', 'view=v9', 'V'),
      fromLiteratureClip('p1', 'P', 'q', 2, [[0, 0, 1, 1]]),
      fromCodeSlice('c1', 'S', 'ts', [1, 5], 'code'),
      fromUnidocBlock('d1', 'Doc', 'b1', 'para', 'text'),
    ];
    for (const p of pointers) {
      const parsed = parsePointerUri(p.uri);
      assert.ok(parsed, `uri parses: ${p.uri}`);
      assert.strictEqual(parsed.kind, p.kind, `kind matches for ${p.uri}`);
    }
  });
});

describe('uni pointer serialization & guards', () => {
  test('isUniPointer validates shape strictly', () => {
    const p = fromTableCell('t1', 'T', 'r1:c2', 'v');
    assert.strictEqual(isUniPointer(p), true);
    assert.strictEqual(isUniPointer(null), false);
    assert.strictEqual(isUniPointer('x'), false);
    assert.strictEqual(isUniPointer({ ...p, kind: 'galaxy' }), false);
    assert.strictEqual(isUniPointer({ ...p, uri: '' }), false);
    assert.strictEqual(isUniPointer({ ...p, timestamp: NaN }), false);
    assert.strictEqual(isUniPointer({ ...p, title: 42 }), false);
  });

  test('JSON serialization roundtrip preserves payload & keeps guard passing', () => {
    const p = fromLiteratureClip('p1', '论文', '摘录文本\n第二行', 4, [[0, 0, 0.5, 0.5]]);
    const revived = JSON.parse(JSON.stringify(p)) as UniPointer;
    assert.deepStrictEqual(revived, p);
    assert.strictEqual(isUniPointer(revived), true);
    assert.strictEqual(revived.snapshot?.quote, '摘录文本\n第二行');
    assert.strictEqual(firstLine60(String(revived.snapshot?.quote)), '摘录文本');
  });

  test('structured-clone style copy passes normalizeUniPointer with only known fields', () => {
    const p = fromMapNode('d1', 'n1', 'D', '文本');
    const normalized = normalizeUniPointer({ ...p, extraFutureField: 'ignored' });
    assert.ok(normalized);
    assert.deepStrictEqual(normalized, p);

    // 最小合法指针（无快照/锚点）也应通过归一化
    const minimal = normalizeUniPointer({ uri: 'unimap://doc/d?node=n', kind: 'map_node', title: 't', containerName: 'c', timestamp: 1 });
    assert.deepStrictEqual(minimal, { uri: 'unimap://doc/d?node=n', kind: 'map_node', title: 't', containerName: 'c', timestamp: 1 });
    assert.strictEqual(normalizeUniPointer(undefined), null);
  });

  test('describePointerKind covers all kinds with display labels', () => {
    assert.strictEqual(UNI_POINTER_KINDS.length, 7);
    assert.strictEqual(describePointerKind('map_node'), '导图节点');
    assert.strictEqual(describePointerKind('map_tree'), '导图树');
    assert.strictEqual(describePointerKind('table_cell'), '数据表');
    assert.strictEqual(describePointerKind('table_slice'), '数据表切片');
    assert.strictEqual(describePointerKind('literature_clip'), '文献摘录');
    assert.strictEqual(describePointerKind('code_slice'), '代码切片');
    assert.strictEqual(describePointerKind('unidoc_block'), '文档活块');
  });
});

describe('resolvePointerTarget against vault fs', () => {
  test('resolves table cell from live vault dataset and slices the fragment', async () => {
    const vault = new MemoryVaultFs();
    await vault.writeText('.unidataset/datasets/tables/t1.json', JSON.stringify({
      meta: { id: 't1', category: 'tables', title: '实验数据', version: 1, createdAt: 1, updatedAt: 1, schemaVersion: '1.0.0' },
      payload: {
        columns: [{ id: 'c2', key: 'c2', label: 'B', type: 'text' }],
        rows: [{ id: 'r1', cells: { c2: 'live-value' } }],
      },
    }));
    const pointer = fromTableCell('t1', '实验数据', 'r1:c2', 'snapshot-value');
    const result = await resolvePointerTarget(pointer, vault);
    assert.strictEqual(result.status, 'resolved');
    assert.strictEqual(result.source, 'vault');
    assert.strictEqual(result.data, 'live-value');
    assert.strictEqual((result.meta as Record<string, unknown>)?.title, '实验数据');
  });

  test('falls back to snapshot when dataset file is missing (offline)', async () => {
    const vault = new MemoryVaultFs();
    const pointer = fromTableCell('t-missing', '表', 'r1:c2', 'snapshot-value');
    const result = await resolvePointerTarget(pointer, vault);
    assert.strictEqual(result.status, 'offline');
    assert.strictEqual(result.source, 'snapshot');
    assert.strictEqual((result.data as Record<string, unknown>)?.value, 'snapshot-value');
  });

  test('reports not-found when neither vault nor snapshot available', async () => {
    const vault = new MemoryVaultFs();
    const pointer: UniPointer = { ...fromTableCell('t-x', '表', 'r1:c2', 'v'), snapshot: undefined };
    const result = await resolvePointerTarget(pointer, vault);
    assert.strictEqual(result.status, 'not-found');
    assert.ok(result.error);
  });

  test('broken anchor in live dataset prefers snapshot then reports broken', async () => {
    const vault = new MemoryVaultFs();
    await vault.writeText('.unidataset/datasets/tables/t1.json', JSON.stringify({
      meta: { id: 't1', category: 'tables', title: 'T', version: 1, createdAt: 1, updatedAt: 1, schemaVersion: '1.0.0' },
      payload: { columns: [], rows: [] },
    }));
    const withSnapshot = await resolvePointerTarget(fromTableCell('t1', 'T', 'r9:c9', 's'), vault);
    assert.strictEqual(withSnapshot.status, 'offline');

    const noSnapshot: UniPointer = { ...fromTableCell('t1', 'T', 'r9:c9', 's'), snapshot: undefined };
    const broken = await resolvePointerTarget(noSnapshot, vault);
    assert.strictEqual(broken.status, 'broken');
    assert.strictEqual(broken.source, 'vault');
  });

  test('document pointers resolve via anchor.file, else fall back to snapshot', async () => {
    const vault = new MemoryVaultFs();
    await vault.writeText('maps/d1.olook', '{"nodes":[]}');

    const withFile: UniPointer = {
      ...fromMapNode('d1', 'n1', 'D', '节点文本'),
      anchor: { file: 'maps/d1.olook', nodeId: 'n1' },
    };
    const live = await resolvePointerTarget(withFile, vault);
    assert.strictEqual(live.status, 'resolved');
    assert.strictEqual(live.source, 'vault');
    assert.strictEqual((live.data as Record<string, unknown>)?.file, 'maps/d1.olook');

    const offline = await resolvePointerTarget(fromUnidocBlock('d2', 'Doc', 'b1', 'para', '文本'), vault);
    assert.strictEqual(offline.status, 'offline');
    assert.strictEqual(offline.source, 'snapshot');
    assert.strictEqual((offline.data as Record<string, unknown>)?.blockType, 'para');
  });

  test('unparseable uri yields broken result without throwing', async () => {
    const vault = new MemoryVaultFs();
    const bogus: UniPointer = { ...fromMapNode('d', 'n', 'D', 't'), uri: 'galaxy://nowhere' };
    const result = await resolvePointerTarget(bogus, vault);
    assert.strictEqual(result.status, 'broken');
    assert.ok(result.error?.includes('unparseable'));
  });
});

describe('shelf contract carries universal pointers with backward compatibility', () => {
  test('normalizeShelfSlotView keeps valid pointer and drops invalid ones', () => {
    const slot = normalizeShelfSlotView({
      id: 's1',
      text: '3.14',
      docName: '实验数据',
      scope: 'node',
      pointer: fromTableCell('t1', '实验数据', 'r1:c2', 3.14),
    });
    assert.ok(slot);
    assert.ok(slot.pointer);
    assert.strictEqual(slot.pointer.kind, 'table_cell');
    assert.strictEqual(slot.pointer.uri, 'unidataset://tables/t1#cell=r1:c2');
    assert.strictEqual(isUniPointer(slot.pointer), true);

    const invalid = normalizeShelfSlotView({
      id: 's2',
      text: 'x',
      docName: 'y',
      pointer: { uri: '', kind: 'map_node', title: 't', containerName: 'c', timestamp: 1 },
    });
    assert.ok(invalid);
    assert.strictEqual(invalid.pointer, undefined);
  });

  test('legacy slots without pointer still normalize unchanged', () => {
    const slot = normalizeShelfSlotView({ id: 'a', text: 'A', docName: 'D', scope: 'tree', nodeCount: 5 });
    assert.deepStrictEqual(slot, { id: 'a', text: 'A', docName: 'D', scope: 'tree', nodeCount: 5 });

    const state = normalizeShelfState({
      items: [
        { id: 'a', text: 'A', docName: 'D' },
        { id: 'b', text: 'B', docName: 'D', pointer: fromLiteratureClip('p1', '论文', '摘录', 1) },
      ],
      activeIndex: 1,
    });
    assert.ok(state);
    assert.strictEqual(state.items[0].pointer, undefined);
    assert.strictEqual(state.items[1].pointer?.kind, 'literature_clip');
  });

  test('describeShelfSlotBadge prefers pointer kind label and falls back to scope', () => {
    assert.strictEqual(describeShelfSlotBadge({ pointer: fromMapNode('d', 'n', 'D', 't') }), '导图节点');
    assert.strictEqual(describeShelfSlotBadge({ pointer: fromMapTree('d', 'r', 'D', 't', 9), scope: 'tree' }), '导图树');
    assert.strictEqual(describeShelfSlotBadge({ pointer: fromUnidocBlock('d', 'D', 'b', 'para', 't') }), '文档活块');
    assert.strictEqual(describeShelfSlotBadge({ scope: 'tree' }), '树');
    assert.strictEqual(describeShelfSlotBadge({}), '节点');
  });
});
