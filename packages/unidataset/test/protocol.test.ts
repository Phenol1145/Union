import { test, describe } from 'node:test';
import assert from 'node:assert';
import type { HostTarget, DatasetItem } from '../dist/index.js';
import {
  parseDatasetUri,
  buildDatasetUri,
  isDatasetUri,
  resolveReferenceSlice,
  BacklinkRegistry,
} from '../dist/index.js';

describe('protocol/reference URI & Backlinks', () => {
  test('parses and builds valid unidataset URIs with rich fragments', () => {
    // 1. Table cell fragment
    const uri1 = 'unidataset://tables/tbl_001#cell=r1:progress';
    const parsed1 = parseDatasetUri(uri1);
    assert.notStrictEqual(parsed1, null);
    assert.strictEqual(parsed1?.category, 'tables');
    assert.strictEqual(parsed1?.id, 'tbl_001');
    assert.deepStrictEqual(parsed1?.parsedFragment, {
      type: 'table-cell',
      rowId: 'r1',
      colKey: 'progress',
    });
    assert.strictEqual(
      buildDatasetUri('tables', 'tbl_001', { type: 'table-cell', rowId: 'r1', colKey: 'progress' }),
      uri1
    );

    // 2. Code range fragment
    const uri2 = 'unidataset://code/mathlib_comm#L10-L25';
    const parsed2 = parseDatasetUri(uri2);
    assert.notStrictEqual(parsed2, null);
    assert.strictEqual(parsed2?.category, 'code');
    assert.deepStrictEqual(parsed2?.parsedFragment, {
      type: 'code-range',
      startLine: 10,
      endLine: 25,
    });
    assert.strictEqual(
      buildDatasetUri('code', 'mathlib_comm', { type: 'code-range', startLine: 10, endLine: 25 }),
      uri2
    );

    // 3. Material temporal fragment
    const uri3 = 'unidataset://materials/lecture_video#t=12.5,45';
    const parsed3 = parseDatasetUri(uri3);
    assert.notStrictEqual(parsed3, null);
    assert.strictEqual(parsed3?.category, 'materials');
    assert.deepStrictEqual(parsed3?.parsedFragment, {
      type: 'material-temporal',
      startSec: 12.5,
      endSec: 45,
    });

    // 4. Graph node fragment
    const uri4 = 'unidataset://graphs/topology#node=node_root';
    const parsed4 = parseDatasetUri(uri4);
    assert.notStrictEqual(parsed4, null);
    assert.deepStrictEqual(parsed4?.parsedFragment, {
      type: 'graph-node',
      nodeId: 'node_root',
    });
  });

  test('rejects malformed URIs', () => {
    assert.strictEqual(parseDatasetUri('http://example.com'), null);
    assert.strictEqual(parseDatasetUri('unidataset://'), null);
    assert.strictEqual(parseDatasetUri('unidataset://unknown_cat/id'), null);
    assert.strictEqual(parseDatasetUri(''), null);
    assert.strictEqual(isDatasetUri('random-string'), false);
    assert.strictEqual(isDatasetUri('unidataset://code/id1'), true);
  });

  test('resolveReferenceSlice slices fine-grained data accurately', () => {
    const codeItem: DatasetItem<'code'> = {
      meta: {
        id: 'c1',
        category: 'code',
        title: 'Demo',
        version: 1,
        createdAt: 0,
        updatedAt: 0,
        schemaVersion: '1.0.0',
      },
      payload: {
        language: 'typescript',
        code: 'line 1\nline 2\nline 3\nline 4\nline 5',
        symbol: { name: 'myFunc', kind: 'function' },
      },
    };

    // Slice lines 2-4
    const resRange = resolveReferenceSlice(codeItem, { type: 'code-range', startLine: 2, endLine: 4 });
    assert.strictEqual(resRange.status, 'resolved');
    assert.deepStrictEqual(resRange.slice, {
      code: 'line 2\nline 3\nline 4',
      startLine: 2,
      endLine: 4,
    });

    // Slice symbol
    const resSymbol = resolveReferenceSlice(codeItem, { type: 'code-symbol', symbol: 'myFunc' });
    assert.strictEqual(resSymbol.status, 'resolved');

    // Slice nonexistent symbol -> broken
    const resBroken = resolveReferenceSlice(codeItem, { type: 'code-symbol', symbol: 'nonExistent' });
    assert.strictEqual(resBroken.status, 'broken');

    // Slice out-of-bounds code line range -> broken
    const resOutOfRange = resolveReferenceSlice(codeItem, { type: 'code-range', startLine: 100, endLine: 120 });
    assert.strictEqual(resOutOfRange.status, 'broken');

    const resNegativeRange = resolveReferenceSlice(codeItem, { type: 'code-range', startLine: 0, endLine: 2 });
    assert.strictEqual(resNegativeRange.status, 'broken');
  });

  test('BacklinkRegistry correctly indexes and updates relations', () => {
    const registry = new BacklinkRegistry();

    const host1: HostTarget = { app: 'unimap', docId: 'map_1', elementId: 'node_42' };
    const host2: HostTarget = { app: 'unidoc', docId: 'doc_1', elementId: 'block_99' };

    registry.register(host1, 'code', 'mathlib_comm');
    registry.register(host2, 'code', 'mathlib_comm');
    registry.register(host1, 'tables', 'tbl_001');

    const affected = registry.getAffectedHosts('code', 'mathlib_comm');
    assert.strictEqual(affected.length, 2);
    assert.deepStrictEqual(affected, [host1, host2]);

    const referencedByHost1 = registry.getReferencedDatasets(host1);
    assert.strictEqual(referencedByHost1.includes('code/mathlib_comm'), true);
    assert.strictEqual(referencedByHost1.includes('tables/tbl_001'), true);

    // Unregister host1 from code
    registry.unregister(host1, 'code', 'mathlib_comm');
    assert.strictEqual(registry.getAffectedHosts('code', 'mathlib_comm').length, 1);

    // Unregister host2 completely
    registry.unregister(host2);
    assert.strictEqual(registry.getAffectedHosts('code', 'mathlib_comm').length, 0);
  });
});
