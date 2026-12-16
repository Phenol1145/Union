import { test, describe } from 'node:test';
import assert from 'node:assert';
import {
  UNIMAP_SHELF_CONTRACT_VERSION,
  UNIMAP_SHELF_ACTIONS,
  makeShelfReferenceUri,
  parseShelfReferenceUri,
  isShelfReferenceUri,
  isUnimapShelfAction,
  normalizeShelfSlotView,
  normalizeShelfState,
  normalizeKeyboardState,
  normalizeConsoleState,
  describeShelfScope,
} from '../dist/index.js';

describe('unimap shelf cache-reference contract', () => {
  test('contract version and action set are stable for external consumers (unidit)', () => {
    assert.strictEqual(typeof UNIMAP_SHELF_CONTRACT_VERSION, 'number');
    assert.deepStrictEqual([...UNIMAP_SHELF_ACTIONS], [
      'shelf-select',
      'shelf-paste-child',
      'shelf-paste-sibling',
      'shelf-replace',
      'shelf-release',
      'shelf-clear',
      'shelf-prev',
      'shelf-next',
    ]);
    assert.strictEqual(isUnimapShelfAction('shelf-paste-child'), true);
    assert.strictEqual(isUnimapShelfAction('shelf-nuke'), false);
    assert.strictEqual(isUnimapShelfAction(42), false);
  });

  test('shelf reference uri roundtrip (unimap:// and legacy onelook://)', () => {
    const uri = makeShelfReferenceUri('doc/首图', 'node-9');
    assert.strictEqual(uri, 'unimap://doc/doc%2F%E9%A6%96%E5%9B%BE?node=node-9');
    const parsed = parseShelfReferenceUri(uri);
    assert.deepStrictEqual(parsed, { documentId: 'doc/首图', nodeId: 'node-9' });

    const docOnly = makeShelfReferenceUri('abc');
    assert.strictEqual(docOnly, 'unimap://doc/abc');
    assert.deepStrictEqual(parseShelfReferenceUri(docOnly), { documentId: 'abc' });

    assert.deepStrictEqual(parseShelfReferenceUri('onelook://doc/legacy?node=n1'), {
      documentId: 'legacy',
      nodeId: 'n1',
    });

    assert.strictEqual(parseShelfReferenceUri('https://example.com/doc/x'), null);
    assert.strictEqual(parseShelfReferenceUri('unimap://doc/'), null);
    assert.strictEqual(parseShelfReferenceUri('unimap://doc/%E0%A4%A'), null);
    assert.strictEqual(isShelfReferenceUri(uri), true);
    assert.strictEqual(isShelfReferenceUri('not-a-uri'), false);
  });

  test('normalizeShelfSlotView keeps known fields and drops malformed entries', () => {
    const slot = normalizeShelfSlotView({
      id: 's1',
      text: '首节点',
      docName: 'MyMap',
      scope: 'tree',
      nodeCount: 7,
      ref: makeShelfReferenceUri('d1', 'n1'),
      futureField: { ignored: true },
    });
    assert.deepStrictEqual(slot, {
      id: 's1',
      text: '首节点',
      docName: 'MyMap',
      scope: 'tree',
      nodeCount: 7,
      ref: 'unimap://doc/d1?node=n1',
    });

    assert.strictEqual(normalizeShelfSlotView({ text: 'no-id' }), null);
    assert.strictEqual(normalizeShelfSlotView(null), null);
    assert.strictEqual(describeShelfScope('tree'), '树');
    assert.strictEqual(describeShelfScope(undefined), '节点');
  });

  test('normalizeShelfState clamps activeIndex and tolerates partial input', () => {
    const state = normalizeShelfState({
      items: [
        { id: 'a', text: 'A', docName: 'D' },
        { id: 'b', text: 'B', docName: 'D', scope: 'tree', nodeCount: 3 },
        'garbage',
      ],
      activeIndex: 99,
    });
    assert.ok(state);
    assert.strictEqual(state.items.length, 2);
    assert.strictEqual(state.items[0].scope, 'node');
    assert.strictEqual(state.activeIndex, 1);

    assert.strictEqual(normalizeShelfState({ items: 'nope' }), null);
    assert.strictEqual(normalizeShelfState(undefined), null);
  });

  test('normalizeKeyboardState validates unikeys console snapshots', () => {
    const kb = normalizeKeyboardState({
      mode: 'layout',
      pendingKeys: ['t', ''],
      hints: [
        { key: 'Tab', label: '插入表格（子级）' },
        { key: '', label: 'dropped' },
        'junk',
      ],
      treeSelection: { rootText: '根', count: 12 },
      message: '进入 layout',
    });
    assert.deepStrictEqual(kb, {
      mode: 'layout',
      pendingKeys: ['t'],
      hints: [{ key: 'Tab', label: '插入表格（子级）' }],
      treeSelection: { rootText: '根', count: 12 },
      message: '进入 layout',
    });

    const kbNullTree = normalizeKeyboardState({ mode: 'observe' });
    assert.deepStrictEqual(kbNullTree, {
      mode: 'observe',
      pendingKeys: [],
      hints: [],
      treeSelection: null,
      message: '',
    });

    assert.strictEqual(normalizeKeyboardState({ pendingKeys: [] }), null);
    assert.strictEqual(normalizeKeyboardState('x'), null);
  });

  test('normalizeConsoleState extracts only shelf/keyboard sub-contracts', () => {
    const consoleState = normalizeConsoleState({
      docName: 'ignored',
      shelf: { items: [{ id: 'a', text: 'A', docName: 'D' }], activeIndex: 0 },
      keyboard: { mode: 'editing' },
    });
    assert.ok(consoleState.shelf);
    assert.strictEqual(consoleState.shelf.items.length, 1);
    assert.ok(consoleState.keyboard);
    assert.strictEqual(consoleState.keyboard.mode, 'editing');

    assert.deepStrictEqual(normalizeConsoleState(null), {});
    assert.deepStrictEqual(normalizeConsoleState({ nope: 1 }), {});
  });
});
