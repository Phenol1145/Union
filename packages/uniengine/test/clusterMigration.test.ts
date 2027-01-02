import test from 'node:test';
import assert from 'node:assert/strict';
import { createMindMapDocument, createMindMapNode, type MindMapNode } from '@uni/unimap-engine';
import { planClusterMigration } from '../dist/unidit/clusterMigration.js';

function map(id: string, source?: string) {
  const root = createMindMapNode({
    id: 'n', text: 'Same text', data: {
      note: 'same note',
      ...(source && { ref: { docId: source, nodeId: 'n', docName: 'old display name' } }),
    },
    children: [createMindMapNode({ id: 'child', text: 'Local ' + id, parentId: 'n' })],
  });
  const document = createMindMapDocument({ id, name: id, root });
  return { resourceId: 'file-' + id, document };
}

const ab = { id: 'umref:a:n::b:n', policy: 'two-way-lens', status: 'clean' };
const bc = { ...ab, id: 'umref:b:n::c:n' };

test('only explicit references merge, independent of order, local subtrees, layout and display', () => {
  const inputs = [map('c', 'b'), map('d'), map('a'), map('b', 'a')];
  const mirror = inputs[0].document.root;
  mirror.position = { x: 3, y: 2 };
  mirror.isExpanded = false;
  mirror.data!.entityView = { id: 'alternate' };
  const snap = structuredClone(inputs);
  const result = planClusterMigration(inputs, [bc, ab]);
  assert.deepEqual(result, {
    ready: [{
      key: 'a:n',
      members: [
        { resourceId: 'file-a', docId: 'a', nodeId: 'n' },
        { resourceId: 'file-b', docId: 'b', nodeId: 'n' },
        { resourceId: 'file-c', docId: 'c', nodeId: 'n' },
      ],
      bindingIds: [ab.id, bc.id], reasons: [],
    }],
    review: [],
  });
  assert.deepEqual(inputs, snap);
  assert.deepEqual(planClusterMigration([...inputs].reverse(), [ab,bc]), result);
});

test('a single protected link blocks the entire chain, including clean edges on either side', () => {
  const maps = [map('a'), map('b', 'a'), map('c', 'b'), map('d', 'c')];
  const links = [ab, { ...ab, id: 'umref:c:n::d:n' }];
  const checks: [typeof links, string][] = [
    [[], 'missing-policy'],
    [[{ ...bc, id: 'umref:c:n::b:n' }], 'missing-policy'],
    [[bc, bc], 'ambiguous-policy'],
  ];
  for (const policy of ['one-way-auto', 'one-way-manual', 'pinned', 'unknown']) {
    checks.push([[{ ...bc, policy }], 'policy:' + policy]);
  }
  for (const status of ['stale', 'conflict', 'pinned', 'detached']) {
    checks.push([[{ ...bc, status }], 'status:' + status]);
  }
  for (const [changes, reason] of checks) {
    const result = planClusterMigration(maps, [...links, ...changes]);
    assert.equal(result.ready.length, 0, reason);
    assert.equal(result.review.length, 1);
    assert.equal(result.review[0].members.length, 4);
    assert.ok(result.review[0].reasons.includes(reason), reason);
  }
});

test('conflicting content, styles and logical types never elect an authoritative copy', () => {
  const conflicts: Partial<MindMapNode>[] = [
    { text: 'edited' }, { style: { color: 'red' } }, { data: { note: 'diverged' } },
    { data: { valueType: 'text' } }, { data: { valueType: 'integer' } }, { data: { typeId: 'other' } },
    { data: { math: { display: true } } }, { data: { code: { language: 'ts' } } },
    { data: { table: { header: ['a'], rows: [['1']] } } },
  ];
  for (const {data,...other} of conflicts) {
    const a = map('a');
    Object.assign(a.document.root, other);
    Object.assign(a.document.root.data!, data);
    const result = planClusterMigration([a, map('b','a')], [ab]);
    assert.equal(result.ready.length, 0);
    assert.ok(result.review[0].reasons.includes('payload-conflict'));
  }
});

test('missing or ambiguous identities and malformed refs stay out of ready groups', () => {
  const duplicateNode = map('a');
  duplicateNode.document.root.children[0].id = 'n';
  const malformed = map('b','a');
  malformed.document.root.data!.ref!.nodeId = '';
  const cases: [ReturnType<typeof map>[],string][] = [
    [[map('b','a')], 'missing-member'],
    [[map('a'), map('a'), map('b','a')], 'ambiguous-member'],
    [[duplicateNode, map('b','a')], 'ambiguous-member'],
    [[map('a'), { ...map('b','a'), resourceId: 'file-a' }], 'ambiguous-member'],
    [[map('a'), malformed], 'invalid-reference'],
    [[map('a','a')], 'invalid-reference'],
    [[map('a:b'), map('b','a:b')], 'invalid-identity'],
  ];
  for (const [inputs,reason] of cases) {
    const {ready,review} = planClusterMigration(inputs, [ab]);
    assert.equal(ready.length, 0);
    assert.ok(review.some(g => g.reasons.includes(reason)), reason);
  }
});

test('a migrated member or a live query cannot be silently rebound', () => {
  for (const [data,reason] of [
    [{shared:{id:'existing'}}, 'already-shared'],
    [{query:{version:1,source:'algorithms',filter:{},view:'list'}}, 'unsupported-payload'],
  ] as const) {
    const inputs = [map('a'), map('b','a')];
    for (const item of inputs) Object.assign(item.document.root.data!, data);
    const {ready,review} = planClusterMigration(inputs,[ab]);
    assert.equal(ready.length,0);
    assert.ok(review[0].reasons.includes(reason));
  }
});

test('same-document bindings and cycles are visited exactly once without merging unrelated issues', () => {
  const a = map('a','b');
  const b = map('b','a');
  const x = map('x');
  x.document.root.children = [createMindMapNode({
    id: 'two', text: 'Same text', data: { note: 'same note', ref: { docId:'x', nodeId:'n' } },
  })];
  const plan = planClusterMigration([a,b,x,map('z','absent')],[
    ab,{...ab,id:'umref:b:n::a:n'},{...ab,id:'umref:x:n::x:two'},
  ]);
  assert.deepEqual(plan.ready.map(g=>g.key),['a:n','x:n']);
  assert.deepEqual(plan.ready.map(g=>g.bindingIds.length),[2,1]);
  assert.equal(plan.review.length,1);
});

test('an invalid sibling prevents a later document-wide index failure during migration', () => {
  for (const [id, reason] of [['child', 'ambiguous-member'], ['', 'invalid-identity']]) {
    const a = map('a');
    a.document.root.children.push(createMindMapNode({ id, text: 'Different local child' }));
    const plan = planClusterMigration([a, map('b', 'a')], [ab]);
    assert.equal(plan.ready.length, 0);
    assert.ok(plan.review[0].reasons.includes(reason));
  }
});
