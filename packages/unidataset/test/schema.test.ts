import { test, describe } from 'node:test';
import assert from 'node:assert';
import type { DatasetItem } from '../dist/index.js';
import {
  validateDatasetItem,
  isDatasetItem,
  assertDatasetItem,
  computeContentHash,
  stableStringify,
} from '../dist/index.js';

describe('core/types & schema validation', () => {
  test('validates complete TableDataset', () => {
    const tableItem: DatasetItem<'tables'> = {
      meta: {
        id: 'tbl_001',
        category: 'tables',
        title: 'Project Status Table',
        version: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        schemaVersion: '1.0.0',
        tags: ['uni', 'table'],
      },
      payload: {
        columns: [
          { id: 'c1', key: 'task', label: 'Task Name', type: 'text' },
          { id: 'c2', key: 'progress', label: 'Progress', type: 'number' },
        ],
        rows: [
          { id: 'r1', cells: { task: 'Setup Hub', progress: 100 } },
          { id: 'r2', cells: { task: 'Write Tests', progress: 80 } },
        ],
        views: [{ id: 'v1', name: 'Default Table', type: 'table' }],
      },
    };

    const res = validateDatasetItem(tableItem);
    assert.strictEqual(res.valid, true);
    assert.strictEqual(res.errors.length, 0);
    assert.strictEqual(isDatasetItem(tableItem), true);
    assert.doesNotThrow(() => assertDatasetItem(tableItem));
  });

  test('validates complete GraphDataset', () => {
    const graphItem: DatasetItem<'graphs'> = {
      meta: {
        id: 'grp_001',
        category: 'graphs',
        title: 'Lean4 Mathlib Knowledge Graph',
        version: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        schemaVersion: '1.0.0',
      },
      payload: {
        nodes: [
          { id: 'n1', label: 'Nat.add_comm', category: 'theorem' },
          { id: 'n2', label: 'Nat.succ_add', category: 'lemma' },
        ],
        edges: [
          { id: 'e1', source: 'n2', target: 'n1', directed: true, kind: 'prerequisite' },
        ],
        clusters: [{ id: 'cl1', label: 'Arithmetic', nodeIds: ['n1', 'n2'] }],
      },
    };

    assert.strictEqual(validateDatasetItem(graphItem).valid, true);
  });

  test('validates complete CodeSliceDataset', () => {
    const codeItem: DatasetItem<'code'> = {
      meta: {
        id: 'code_001',
        category: 'code',
        title: 'Commutativity Theorem',
        version: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        schemaVersion: '1.0.0',
      },
      payload: {
        language: 'lean4',
        code: 'theorem add_comm (n m : Nat) : n + m = m + n := by sorry',
        symbol: {
          name: 'Nat.add_comm',
          kind: 'theorem',
          filePath: 'Mathlib/Data/Nat/Basic.lean',
          range: { startLine: 120, endLine: 122 },
        },
        docstring: 'Commutativity of natural addition',
      },
    };

    assert.strictEqual(validateDatasetItem(codeItem).valid, true);
  });

  test('validates complete LiteratureDataset', () => {
    const litItem: DatasetItem<'literature'> = {
      meta: {
        id: 'lit_001',
        category: 'literature',
        title: 'Attention Is All You Need',
        version: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        schemaVersion: '1.0.0',
      },
      payload: {
        citation: {
          title: 'Attention Is All You Need',
          authors: ['Vaswani et al.'],
          year: 2017,
          doi: '10.5555/3295222.3295349',
        },
        clips: [
          { id: 'clip_1', quote: 'The dominant sequence models...', page: 1 },
        ],
      },
    };

    assert.strictEqual(validateDatasetItem(litItem).valid, true);
  });

  test('validates complete DocDataset', () => {
    const docItem: DatasetItem<'docs'> = {
      meta: {
        id: 'doc_001',
        category: 'docs',
        title: 'Uni Architecture Overview',
        version: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        schemaVersion: '1.0.0',
      },
      payload: {
        format: 'markdown',
        content: '# Uni- Suite Architecture\n\nShared dataset hub for all applications.',
        toc: [{ id: 'h1', text: 'Uni- Suite Architecture', level: 1 }],
      },
    };

    assert.strictEqual(validateDatasetItem(docItem).valid, true);
  });

  test('validates complete MaterialDataset', () => {
    const matItem: DatasetItem<'materials'> = {
      meta: {
        id: 'mat_001',
        category: 'materials',
        title: 'Robotic Arm 3D Model',
        version: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        schemaVersion: '1.0.0',
      },
      payload: {
        mediaType: 'model3d',
        mimeType: 'model/gltf-binary',
        assetPath: 'assets/materials/arm.glb',
        fileSize: 4096000,
        checksum: 'abc123sha256',
        spatial: {
          boundingBox: { min: [-1, -1, -1], max: [1, 1, 1] },
          meshCount: 4,
        },
        elements: [
          { id: 'el_joint', name: 'BaseJoint', type: 'mesh' },
        ],
      },
    };

    assert.strictEqual(validateDatasetItem(matItem).valid, true);
  });

  test('rejects invalid or missing metadata and payload', () => {
    const invalidItem = {
      meta: {
        id: '', // Empty ID
        category: 'invalid_category',
        version: -1,
      },
      payload: null,
    };

    const res = validateDatasetItem(invalidItem);
    assert.strictEqual(res.valid, false);
    assert.strictEqual(res.errors.some((e) => e.path === 'meta.id'), true);
    assert.strictEqual(res.errors.some((e) => e.path === 'meta.category'), true);
    assert.strictEqual(res.errors.some((e) => e.path === 'meta.version'), true);
    assert.strictEqual(res.errors.some((e) => e.path === 'payload'), true);
    assert.throws(() => assertDatasetItem(invalidItem));
  });

  test('stableStringify and computeContentHash are deterministic across key order', () => {
    const objA = { z: 1, a: 2, nested: { y: 10, x: 20 } };
    const objB = { a: 2, z: 1, nested: { x: 20, y: 10 } };

    assert.strictEqual(stableStringify(objA), stableStringify(objB));
    assert.strictEqual(computeContentHash(objA), computeContentHash(objB));
  });
});
