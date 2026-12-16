import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  AssistantMessageEventStream,
  EventStream,
  createAssistantMessageEventStream,
  ToolCallArgumentsStream,
  parseStreamingJson,
  parseToolCallArguments,
  type AssistantMessage,
} from '../dist/index.js';

function message(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'unknown',
    provider: 'uni-local',
    model: 'm1',
    usage: {
      input: 1,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 3,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  };
}

describe('vendored event streams', () => {
  it('AssistantMessageEventStream 按序投递事件并以 result() 收束', async () => {
    const stream = createAssistantMessageEventStream();
    const partial = message('');
    const final = message('hello vendored');

    stream.push({ type: 'start', partial });
    stream.push({ type: 'text_start', contentIndex: 0, partial });
    stream.push({ type: 'text_delta', contentIndex: 0, delta: 'hello ', partial });
    stream.push({ type: 'text_delta', contentIndex: 0, delta: 'vendored', partial });
    stream.push({ type: 'text_end', contentIndex: 0, content: 'hello vendored', partial });
    stream.push({ type: 'done', reason: 'stop', message: final });

    const types: string[] = [];
    for await (const event of stream) types.push(event.type);
    assert.deepEqual(types, [
      'start',
      'text_start',
      'text_delta',
      'text_delta',
      'text_end',
      'done',
    ]);
    assert.strictEqual(await stream.result(), final);
    assert.ok(typeof final.durationMs === 'number'); // 流自身以单调时钟写回耗时
  });

  it('done 事件后 result() 即可解析（无需先迭代）', async () => {
    const stream = new AssistantMessageEventStream();
    const final = message('immediate');
    stream.push({ type: 'done', reason: 'stop', message: final });
    assert.strictEqual(await stream.result(), final);
  });

  it('error 事件以 error message 收束 result()', async () => {
    const stream = createAssistantMessageEventStream();
    const failed = { ...message(''), stopReason: 'error' as const, errorMessage: 'boom' };
    stream.push({ type: 'error', reason: 'error', error: failed });
    assert.strictEqual(await stream.result(), failed);
  });

  it('泛型 EventStream 可承载任意事件并在 agent_end 收束', async () => {
    const stream = new EventStream<string, string[]>(
      (event) => event === 'agent_end',
      () => ['done'],
    );
    stream.push('agent_start');
    stream.push('turn_start');
    stream.push('agent_end');
    const seen: string[] = [];
    for await (const event of stream) seen.push(event);
    assert.deepEqual(seen, ['agent_start', 'turn_start', 'agent_end']);
    assert.deepEqual(await stream.result(), ['done']);
  });

  it('ToolCallArgumentsStream 增量拼装工具参数 JSON 并以 finish() 终验', () => {
    const args = new ToolCallArgumentsStream();
    assert.deepStrictEqual(args.append('{"na'), {}); // 键未闭合：暂无数组成员
    assert.deepStrictEqual(args.append('me": "'), { name: '' }); // 值字符串开启
    assert.deepStrictEqual(args.append('pi", "count": 3}'), { name: 'pi', count: 3 });
    assert.strictEqual(args.text, '{"name": "pi", "count": 3}');
    const finished = args.finish();
    assert.strictEqual(finished.argumentsError, undefined);
    assert.deepStrictEqual(finished.arguments, { name: 'pi', count: 3 });
  });

  it('parseToolCallArguments 严格解析完整参数文本', () => {
    assert.deepStrictEqual(parseToolCallArguments('{"a": 1}').arguments, { a: 1 });
    assert.strictEqual(parseToolCallArguments('{"a": 1}').argumentsError, undefined);
    assert.deepStrictEqual(parseToolCallArguments(undefined).arguments, {});
    const malformed = parseToolCallArguments('{"a": 1,');
    assert.deepStrictEqual(malformed.arguments, {});
    assert.ok(malformed.argumentsError?.includes('Received arguments'));
  });

  it('parseStreamingJson 对截断 JSON 做挽救解析', () => {
    assert.deepStrictEqual(parseStreamingJson('{"a": 1,'), { a: 1 });
    assert.deepStrictEqual(parseStreamingJson('{"a": [1, 2'), { a: [1, 2] });
    assert.deepStrictEqual(parseStreamingJson('{"a": "he'), { a: 'he' });
    assert.deepStrictEqual(parseStreamingJson('{}'), {});
  });
});
