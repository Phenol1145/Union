import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  Type,
  validateToolArguments,
  type Tool,
  type ToolCall,
} from '../dist/index.js';

function call(args: unknown, name = 'test_tool'): ToolCall {
  return { type: 'toolCall', id: 'call_1', name, arguments: args as never };
}

describe('vendored pi-schema tool argument validation', () => {
  const tool: Tool = {
    name: 'test_tool',
    description: 'schema validation target',
    parameters: Type.Object({
      query: Type.String(),
      limit: Type.Optional(Type.Number()),
      tags: Type.Optional(Type.Array(Type.String())),
    }) as never,
  };

  it('合法参数通过并保持原值', () => {
    const args = validateToolArguments(tool, call({ query: 'pi', limit: 5 }));
    assert.deepStrictEqual(args, { query: 'pi', limit: 5 });
  });

  it('类型强制收编：字符串 "42" → 数字 42，单值 → 数组', () => {
    const coerced = validateToolArguments(tool, call({ query: 'pi', limit: '42' }));
    assert.strictEqual(coerced.limit, 42);
    const wrapped = validateToolArguments(tool, call({ query: 'pi', tags: 'single' }));
    assert.deepStrictEqual(wrapped.tags, ['single']);
  });

  it('缺少必填字段时抛出格式化校验错误', () => {
    assert.throws(() => validateToolArguments(tool, call({})), /query/i);
    assert.throws(() => validateToolArguments(tool, call({ limit: 3 })), /Validation failed for tool "test_tool"/);
  });

  it('原生 JSON Schema（非 typebox）同样可校验', () => {
    const plain: Tool = {
      name: 'plain_tool',
      description: 'plain json schema tool',
      parameters: {
        type: 'object',
        properties: { count: { type: 'number' } },
        required: ['count'],
        additionalProperties: false,
      },
    };
    assert.strictEqual(validateToolArguments(plain, call({ count: 1 }, 'plain_tool')).count, 1);
    assert.throws(() => validateToolArguments(plain, call({ count: 'not-a-number' }, 'plain_tool')));
  });

  it('带 format 校验的 schema（email/uuid）由 vendored formats 驱动', () => {
    const formatted: Tool = {
      name: 'formatted_tool',
      description: 'format checks',
      parameters: {
        type: 'object',
        properties: { email: { type: 'string', format: 'email' } },
        required: ['email'],
      },
    };
    assert.strictEqual(
      validateToolArguments(formatted, call({ email: 'a@b.com' }, 'formatted_tool')).email,
      'a@b.com',
    );
    assert.throws(() => validateToolArguments(formatted, call({ email: 'not-an-email' }, 'formatted_tool')));
  });

  it('argumentsError 的 toolCall 直接失败', () => {
    const broken = call({});
    broken.argumentsError = 'invalid JSON in arguments';
    assert.throws(() => validateToolArguments(tool, broken), /invalid JSON in arguments/);
  });
});
