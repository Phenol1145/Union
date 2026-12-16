import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  flattenSupervisionTree,
  resolveTabSpawnParent,
  resolveEnterSpawnParent,
  resolveShiftTabOutdentParent,
  resolveArrowNav,
  formatSupervisionUm,
} from '../src/supervisionTreeModel.ts';

const SAMPLE_NODES = [
  {
    slotId: 'root-a',
    name: 'Coordinator',
    status: 'RUNNING',
    epochNumber: 2,
    modelLabel: 'deepseek/deepseek-reasoner',
    epochCount: 2,
    mailboxCount: 1,
  },
  {
    slotId: 'child-a1',
    name: 'Planner',
    parentSlotId: 'root-a',
    status: 'IDLE',
    epochNumber: 1,
    modelLabel: 'deepseek/deepseek-chat',
    epochCount: 1,
  },
  {
    slotId: 'grand-a1',
    name: 'Reviewer',
    parentSlotId: 'child-a1',
    status: 'IDLE',
    epochNumber: 3,
    modelLabel: 'anthropic/claude-sonnet-4-5',
    epochCount: 3,
  },
  {
    slotId: 'child-a2',
    name: 'Verifier',
    parentSlotId: 'root-a',
    status: 'CRASHED',
    epochNumber: 1,
    modelLabel: 'openai/gpt-4o-mini',
    epochCount: 1,
  },
  {
    slotId: 'root-b',
    name: 'Observer',
    status: 'IDLE',
    epochNumber: 1,
    modelLabel: 'deepseek/deepseek-chat',
    epochCount: 1,
  },
];

describe('supervisionTreeModel', () => {
  it('flattens tree hierarchy with depth, parent/sibling links, hasChildren, and sequential index', () => {
    const rows = flattenSupervisionTree(SAMPLE_NODES);
    assert.deepEqual(
      rows.map((r) => ({
        slotId: r.node.slotId,
        depth: r.depth,
        parentSlotId: r.parentSlotId,
        prevSiblingSlotId: r.prevSiblingSlotId,
        nextSiblingSlotId: r.nextSiblingSlotId,
        hasChildren: r.hasChildren,
        collapsed: r.collapsed,
        index: r.index,
      })),
      [
        {
          slotId: 'root-a',
          depth: 0,
          parentSlotId: null,
          prevSiblingSlotId: null,
          nextSiblingSlotId: 'root-b',
          hasChildren: true,
          collapsed: false,
          index: 0,
        },
        {
          slotId: 'child-a1',
          depth: 1,
          parentSlotId: 'root-a',
          prevSiblingSlotId: null,
          nextSiblingSlotId: 'child-a2',
          hasChildren: true,
          collapsed: false,
          index: 1,
        },
        {
          slotId: 'grand-a1',
          depth: 2,
          parentSlotId: 'child-a1',
          prevSiblingSlotId: null,
          nextSiblingSlotId: null,
          hasChildren: false,
          collapsed: false,
          index: 2,
        },
        {
          slotId: 'child-a2',
          depth: 1,
          parentSlotId: 'root-a',
          prevSiblingSlotId: 'child-a1',
          nextSiblingSlotId: null,
          hasChildren: false,
          collapsed: false,
          index: 3,
        },
        {
          slotId: 'root-b',
          depth: 0,
          parentSlotId: null,
          prevSiblingSlotId: 'root-a',
          nextSiblingSlotId: null,
          hasChildren: false,
          collapsed: false,
          index: 4,
        },
      ]
    );
  });

  it('skips descendants when collapsedIds contains parent slotId', () => {
    const collapsed = new Set(['root-a']);
    const rows = flattenSupervisionTree(SAMPLE_NODES, collapsed);
    assert.deepEqual(
      rows.map((r) => ({ slotId: r.node.slotId, depth: r.depth, collapsed: r.collapsed, index: r.index })),
      [
        { slotId: 'root-a', depth: 0, collapsed: true, index: 0 },
        { slotId: 'root-b', depth: 0, collapsed: false, index: 1 },
      ]
    );
  });

  it('protects against self-loops and mutual parent cycles', () => {
    const cyclic = [
      { slotId: 'self', name: 'SelfLoop', parentSlotId: 'self', status: 'IDLE', epochNumber: 1, modelLabel: 'm1' },
      { slotId: 'cyc-1', name: 'Cycle1', parentSlotId: 'cyc-2', status: 'IDLE', epochNumber: 1, modelLabel: 'm1' },
      { slotId: 'cyc-2', name: 'Cycle2', parentSlotId: 'cyc-1', status: 'IDLE', epochNumber: 1, modelLabel: 'm1' },
    ];
    const rows = flattenSupervisionTree(cyclic);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map((r) => r.node.slotId), ['self', 'cyc-1', 'cyc-2']);
    assert.equal(rows[0].hasChildren, false);
    assert.equal(rows[1].depth, 0);
    assert.equal(rows[2].depth, 1);
  });

  it('resolves Tab (subordinate child) and Enter (new root on root node, sibling peer on non-root)', () => {
    const rows = flattenSupervisionTree(SAMPLE_NODES);
    assert.equal(resolveTabSpawnParent(rows, 'root-a'), 'root-a');
    assert.equal(resolveTabSpawnParent(rows, 'child-a1'), 'child-a1');
    assert.equal(resolveTabSpawnParent(rows, null), undefined);
    assert.equal(resolveTabSpawnParent(rows, 'missing'), undefined);

    // Enter on non-root nodes creates a sibling under the same parent
    assert.equal(resolveEnterSpawnParent(rows, 'child-a1'), 'root-a');
    assert.equal(resolveEnterSpawnParent(rows, 'grand-a1'), 'child-a1');
    // Enter on a root node creates a NEW ROOT session (parentSlotId = null)
    assert.equal(resolveEnterSpawnParent(rows, 'root-a'), null);
    assert.equal(resolveEnterSpawnParent(rows, 'root-b'), null);
    assert.equal(resolveEnterSpawnParent(rows, null), null);
    assert.equal(resolveEnterSpawnParent(rows, 'missing'), null);
  });

  it('resolves Shift+Tab outdent parent', () => {
    const rows = flattenSupervisionTree(SAMPLE_NODES);
    assert.deepEqual(resolveShiftTabOutdentParent(rows, 'root-a'), {
      canOutdent: false,
      newParentSlotId: null,
    });
    assert.deepEqual(resolveShiftTabOutdentParent(rows, 'child-a1'), {
      canOutdent: true,
      newParentSlotId: null,
    });
    assert.deepEqual(resolveShiftTabOutdentParent(rows, 'grand-a1'), {
      canOutdent: true,
      newParentSlotId: 'root-a',
    });
  });

  it('resolves ArrowUp / ArrowDown / ArrowLeft / ArrowRight navigation and folding', () => {
    const collapsed = new Set();
    let rows = flattenSupervisionTree(SAMPLE_NODES, collapsed);

    assert.deepEqual(resolveArrowNav(rows, 'root-a', 'up', collapsed), { nextSlotId: 'root-a' });
    assert.deepEqual(resolveArrowNav(rows, 'root-a', 'down', collapsed), { nextSlotId: 'child-a1' });
    assert.deepEqual(resolveArrowNav(rows, 'root-b', 'down', collapsed), { nextSlotId: 'root-b' });
    assert.deepEqual(resolveArrowNav(rows, null, 'down', collapsed), { nextSlotId: 'root-a' });
    assert.deepEqual(resolveArrowNav([], null, 'down', collapsed), { nextSlotId: null });

    assert.deepEqual(resolveArrowNav(rows, 'root-a', 'left', collapsed), {
      nextSlotId: 'root-a',
      toggleCollapseSlotId: 'root-a',
      collapse: true,
    });

    collapsed.add('root-a');
    rows = flattenSupervisionTree(SAMPLE_NODES, collapsed);
    assert.deepEqual(resolveArrowNav(rows, 'root-a', 'right', collapsed), {
      nextSlotId: 'root-a',
      toggleCollapseSlotId: 'root-a',
      collapse: false,
    });

    collapsed.delete('root-a');
    rows = flattenSupervisionTree(SAMPLE_NODES, collapsed);
    assert.deepEqual(resolveArrowNav(rows, 'root-a', 'right', collapsed), {
      nextSlotId: 'child-a1',
    });

    assert.deepEqual(resolveArrowNav(rows, 'grand-a1', 'left', collapsed), {
      nextSlotId: 'child-a1',
    });
  });

  it('formats 2-space indented .um-style hierarchical outline text', () => {
    const um = formatSupervisionUm(SAMPLE_NODES);
    assert.equal(
      um,
      [
        'Coordinator [RUNNING · Epoch #2 · deepseek/deepseek-reasoner]',
        '  Planner [IDLE · Epoch #1 · deepseek/deepseek-chat]',
        '    Reviewer [IDLE · Epoch #3 · anthropic/claude-sonnet-4-5]',
        '  Verifier [CRASHED · Epoch #1 · openai/gpt-4o-mini]',
        'Observer [IDLE · Epoch #1 · deepseek/deepseek-chat]',
      ].join('\n')
    );
  });
});
