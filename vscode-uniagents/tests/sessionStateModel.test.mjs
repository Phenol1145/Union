import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  createSessionStateModel,
  resolveSessionDisplayState,
} from '../src/sessionStateModel.ts';

describe('sessionStateModel.resolveSessionDisplayState', () => {
  it('returns active when non-archived session matches single activeSidebarSlotId', () => {
    assert.equal(
      resolveSessionDisplayState({ slotId: 'slot_1', archived: false, status: 'IDLE' }, 'slot_1'),
      'active'
    );
    assert.equal(
      resolveSessionDisplayState({ slotId: 'slot_2', archived: false, status: 'RUNNING' }, 'slot_2'),
      'active'
    );
  });

  it('supports multiple simultaneous active sessions via array or Set', () => {
    const activeArr = ['slot_1', 'slot_3'];
    assert.equal(resolveSessionDisplayState({ slotId: 'slot_1', archived: false }, activeArr), 'active');
    assert.equal(resolveSessionDisplayState({ slotId: 'slot_2', archived: false }, activeArr), 'silent');
    assert.equal(resolveSessionDisplayState({ slotId: 'slot_3', archived: false }, activeArr), 'active');

    const activeSet = new Set(['slot_a', 'slot_b']);
    assert.equal(resolveSessionDisplayState({ slotId: 'slot_a', archived: false }, activeSet), 'active');
    assert.equal(resolveSessionDisplayState({ slotId: 'slot_b', archived: false }, activeSet), 'active');
    assert.equal(resolveSessionDisplayState({ slotId: 'slot_c', archived: false }, activeSet), 'silent');
  });

  it('returns silent when non-archived session does not match activeSidebarSlotIds', () => {
    assert.equal(
      resolveSessionDisplayState({ slotId: 'slot_2', archived: false, status: 'IDLE' }, 'slot_1'),
      'silent'
    );
    assert.equal(
      resolveSessionDisplayState({ slotId: 'slot_2', archived: false, status: 'IDLE' }, []),
      'silent'
    );
    assert.equal(
      resolveSessionDisplayState({ slotId: 'slot_2', archived: false, status: 'IDLE' }, null),
      'silent'
    );
  });

  it('returns archived for archived sessions, lost-buffer entries, and ARCHIVED status even if id is in active list', () => {
    assert.equal(
      resolveSessionDisplayState({ slotId: 'slot_1', archived: true, status: 'IDLE' }, ['slot_1']),
      'archived'
    );
    assert.equal(
      resolveSessionDisplayState({ agentId: 'ag_1', inLostBuffer: true, status: 'TERMINATED' }, new Set(['ag_1'])),
      'archived'
    );
    assert.equal(
      resolveSessionDisplayState({ slotId: 'slot_1', source: 'lost_buffer' }, ['slot_1']),
      'archived'
    );
    assert.equal(
      resolveSessionDisplayState({ slotId: 'slot_1', status: 'ARCHIVED' }, ['slot_1']),
      'archived'
    );
  });

  it('factory source is self-contained for Webview injection via toString()', () => {
    const rebuilt = new Function('return (' + createSessionStateModel.toString() + ')();');
    const api = rebuilt();
    assert.equal(api.resolveSessionDisplayState({ slotId: 's1', archived: false }, ['s1', 's2']), 'active');
    assert.equal(api.resolveSessionDisplayState({ slotId: 's2', archived: false }, ['s1', 's2']), 'active');
    assert.equal(api.resolveSessionDisplayState({ slotId: 's3', archived: false }, ['s1', 's2']), 'silent');
    assert.equal(api.resolveSessionDisplayState({ slotId: 's3', archived: true }, ['s3']), 'archived');
  });
});
