import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';
import { makeTableItem, UniDatabase } from '../dist/db/index.js';
import { buildDatasetUri, parseDatasetUri } from '@uni/unidataset';

const formula = String.raw`\begin{pmatrix}a & b \\ c & d\end{pmatrix}`;
const code = 'def single(x):\r\n    return x + 1\r\n';
const codeType = { kind: 'code', language: 'python' } as const;
const formulaType = { kind: 'formula' } as const;

test('TableDB keeps raw source and per-cell types on disk, across both clients and through stable references', async t => {
  const base = await mkdtemp(join(tmpdir(), 'union-cell-'));
  const workspaceRoot = join(base, 'workspace');
  const gateway = await UniGateway.createDefault({
    workspaceRoot, materialsRoot: join(base, 'materials'), productRoot: join(base, 'product'),
    kernelsDbPath: join(base, 'test.sqlite'), registryPath: join(base, 'registry.json'),
  });
  t.after(async () => {
    await gateway.dispose();
    await rm(base, { recursive: true, force: true });
  });
  mountThinClientNamespaces(gateway);
  const client = UniGatewayClient.direct(gateway);
  const ref = { category: 'tables', id: '示例' };
  const row = {
    id: 'r:1', cells: { 'a:b': code, 'c#2': formula },
    cellTypes: { 'a:b': codeType, 'c#2': formulaType },
  };
  const data = {
    id: ref.id, name: 'Example', columns: [{ id: 'a:b', name: 'A' }, { id: 'c#2', name: 'B' }],
    rows: [row, { id: 'plain', cells: { 'a:b': 'plain', 'c#2': '' } }],
  };
  const save = (value: unknown) => client.call('dataset', 'save', { ...ref, data: value });
  await save(data);
  const filePath = 'UniMaterials/tables/示例.ustd';
  const mirror = JSON.parse(await readFile(join(workspaceRoot, filePath), 'utf8'));
  assert.deepEqual(mirror.data, data);
  assert.deepEqual(await client.call('dataset', 'read', ref), { ...data, filePath });
  const items = await client.call<Array<{ id: string }>>('dataset', 'list', { category: 'tables' });
  assert.deepEqual(items.find(item => item.id === ref.id), { ...data, filePath });

  const annotated = await client.call('dataset','list',{category:'tables',includeTensor:true});
  const binding = annotated.find(item=>item.id===ref.id).tensorBinding;
  assert.equal(binding.revision,1);
  const identity = binding.elements.find(e=>e.rowId===row.id && e.columnId==='a:b');
  assert.ok(identity.elementId);
  assert.doesNotMatch(JSON.stringify(binding),/def single|matrix|plain",("value"|\s*"value")/);
  const uri = 'unidataset://tables/%E7%A4%BA%E4%BE%8B#cell=r%3A1:a%3Ab';
  const source = await client.pointer.resolve({ uri });
  assert.equal(source.status, 'resolved');
  assert.equal(source.data, code);
  assert.deepEqual(source.cellType, codeType);
  const plain = await client.pointer.resolve({ uri: 'unidataset://tables/示例#cell=plain:a%3Ab' });
  assert.equal(plain.data, 'plain');
  assert.equal(plain.cellType, undefined);

  // The old position now contains unrelated content, and the source changed in place.
  const next = {
    ...data, columns: data.columns.slice().reverse(),
    rows: [data.rows[1], { ...row, cells: { ...row.cells, 'a:b': 'updated' } }],
  };
  await save(next);
  const enriched = await client.call('dataset','read',{...ref,includeTensor:true});
  assert.equal(enriched.tensorBinding.revision,2);
  assert.deepEqual(enriched.tensorBinding.elements.find(e=>e.elementId===identity.elementId),identity);
  assert.equal((await client.pointer.resolve({ uri })).data, 'updated');
  const math = await client.pointer.resolve({ uri: 'unidataset://tables/示例#cell=r%3A1:c%232' });
  assert.equal(math.data, formula);
  assert.deepEqual(math.cellType, formulaType);
  for (const invalid of [
    { ...next, rows: [data.rows[1]] },
    { ...next, columns: [data.columns[1]] },
    { ...next, rows: [row, row] },
    { ...next, columns: [data.columns[0], data.columns[0]] },
  ]) {
    await save(invalid);
    assert.equal((await client.pointer.resolve({ uri })).status, 'broken');
  }
});

test('cell URI splits encoded IDs once and accepts the legacy whole-coordinate encoding', () => {
  const selector = { type: 'table-cell', rowId: 'row:one', colKey: 'col:two#%' } as const;
  assert.deepEqual(parseDatasetUri(buildDatasetUri('tables', 'table', selector))?.parsedFragment, selector);
  assert.deepEqual(parseDatasetUri('unidataset://tables/t#cell=r1%3Ac1')?.parsedFragment,
    { type: 'table-cell', rowId: 'r1', colKey: 'c1' });
});

test('strong TableDB projection filters metadata with the corresponding cell values', async t => {
  const db = new UniDatabase();
  t.after(() => db.dispose());
  await db.saveTable(makeTableItem({
    id: 'typed', title: 'Example',
    columns: [{ key: 'a', label: 'Code' }, { key: 'b', label: 'Math' }],
    rows: [{ id: 'row', cells: { a: code, b: formula }, cellTypes: { a: codeType, b: formulaType } }],
  }));
  const table = await db.queryTable({ id: 'typed', columns: ['a'] });
  assert.deepEqual(table?.rows, [{ id: 'row', cells: { a: code }, cellTypes: { a: codeType } }]);
});
