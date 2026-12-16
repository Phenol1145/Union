import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  createInitialSystemMessage,
  getCurrentSystemMessage,
  getCurrentSystemPrompt,
  getCurrentTools,
  getToolStateChanges,
  normalizeContext,
  toToolDeclaration,
  declarationsEqual,
  type SystemMessage,
  type Tool,
} from '../dist/index.js';

const toolA: Tool = { name: 'tool_a', description: 'A', parameters: { type: 'object', properties: {} } };
const toolB: Tool = { name: 'tool_b', description: 'B', parameters: { type: 'object', properties: {} } };

describe('vendored transcript helpers', () => {
  it('createInitialSystemMessage：prompt 与工具合并进 leading system message', () => {
    const msg = createInitialSystemMessage('Be helpful.', [toolA]);
    assert.strictEqual(msg?.role, 'system');
    assert.strictEqual(msg?.content, 'Be helpful.');
    assert.deepStrictEqual(msg?.toolsAdded?.map((t) => t.name), ['tool_a']);
    assert.strictEqual(createInitialSystemMessage(undefined, undefined), undefined);
    assert.strictEqual(createInitialSystemMessage('', []), undefined);
  });

  it('normalizeContext 折叠 systemPrompt/tools 为 TranscriptContext', () => {
    const ctx = normalizeContext({ systemPrompt: 'sp', messages: [], tools: [toolA] });
    const messages = ctx.messages as SystemMessage[];
    assert.strictEqual(messages.length, 1);
    assert.strictEqual(messages[0].role, 'system');
    assert.strictEqual(messages[0].content, 'sp');
  });

  it('getCurrentTools 按 toolsAdded/toolsRemoved 顺序回放', () => {
    const sys1: SystemMessage = { role: 'system', content: '', toolsAdded: [toolA, toolB], timestamp: 0 };
    const sys2: SystemMessage = { role: 'system', content: '', toolsRemoved: [{ name: 'tool_a' }], timestamp: 1 };
    assert.deepStrictEqual(getCurrentTools([sys1, sys2]).map((t) => t.name), ['tool_b']);
  });

  it('getCurrentSystemPrompt 回放 content 与 sections', () => {
    const base: SystemMessage = { role: 'system', content: 'base prompt', timestamp: 0 };
    const patch: SystemMessage = {
      role: 'system',
      content: 'extra instruction',
      sections: { rules: 'rule text' },
      timestamp: 1,
    };
    const prompt = getCurrentSystemPrompt([base, patch]);
    assert.ok(prompt.includes('base prompt'));
    assert.ok(prompt.includes('extra instruction'));
    assert.ok(prompt.includes('rule text'));
    assert.strictEqual(getCurrentSystemMessage([]), undefined);
  });

  it('toToolDeclaration 剥离执行面字段，declarationsEqual 精确比较', () => {
    const decl = toToolDeclaration({ ...toolA, ...({ execute: () => {} } as never) } as never);
    assert.deepStrictEqual(Object.keys(decl).sort(), ['description', 'name', 'parameters']);
    assert.strictEqual(declarationsEqual(toolA, { ...toolA }), true);
    assert.strictEqual(declarationsEqual(toolA, { ...toolA, description: 'changed' }), false);
  });

  it('getToolStateChanges：新增 / 移除 / 定义变更（remove+add）', () => {
    const changedB: Tool = { ...toolB, description: 'B v2' };
    const changes = getToolStateChanges([toolA, toolB], [toolA, changedB]);
    assert.deepStrictEqual(changes.toolsAdded.map((t) => t.name), ['tool_b']);
    assert.deepStrictEqual(changes.toolsRemoved.map((t) => t.name), ['tool_b']);

    const removal = getToolStateChanges([toolA], []);
    assert.deepStrictEqual(removal.toolsAdded, []);
    assert.deepStrictEqual(removal.toolsRemoved.map((t) => t.name), ['tool_a']);

    const noop = getToolStateChanges([toolA], [toolA]);
    assert.strictEqual(noop.toolsAdded.length, 0);
    assert.strictEqual(noop.toolsRemoved.length, 0);
  });
});
