import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createEngineKernels } from '../dist/kernels/index.js';
import { SessionMetaEngine, type SessionMetaStreamDeltaEvent } from '../dist/agents/sessionMeta.js';
import { UniGateway } from '../dist/gateway/index.js';

function createSseResponse(chunks: string[], contentType = 'text/event-stream; charset=utf-8'): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': contentType },
  });
}

async function waitForSlotIdle(
  engine: SessionMetaEngine,
  slotId: string,
  timeoutMs = 3000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = engine.getSlot(slotId);
    const status = detail?.slot?.status;
    if (status === 'IDLE' || status === 'STOPPED' || status === 'CRASHED') {
      return;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for slot ${slotId} to become IDLE`);
}

test('OpenAI/GLM SSE streaming emits thinking + text deltas, accumulates tool_calls and usage', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uni-stream-openai-'));
  let capturedBody: Record<string, unknown> | null = null;

  const kernels = createEngineKernels({
    dbPath: ':memory:',
    vaultRoot: tmpDir,
  });

  const deltas: SessionMetaStreamDeltaEvent[] = [];
  const engine = new SessionMetaEngine(kernels, {
    mockMode: false,
    onStreamDelta: (ev) => deltas.push(ev),
    llmConfig: {
      provider: 'zai-coding-cn',
      modelId: 'glm-4.7',
      baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
      apiKey: 'test-glm-key',
    },
    llmTransport: async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return createSseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"First, "}}]}\n\n',
        'data: {"choices":[{"delta":{"reasoning_content":"analyze the equation."}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"The answer is "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"**42**."}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"calc","arguments":"{\\"x\\":"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"42}"}}]}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":35,"total_tokens":155}}\n\n',
        'data: [DONE]\n\n',
      ]);
    },
  });

  try {
    const { slot } = engine.spawnSlot({
      name: 'GLM Stream Worker',
      spec: {
        model: { provider: 'zai-coding-cn', modelId: 'glm-4.7', thinking: 'medium' },
      },
    });

    await engine.deliver(slot.slotId, { content: 'What is the answer?' });
    await waitForSlotIdle(engine, slot.slotId);

    assert.equal(capturedBody?.stream, true);
    assert.deepEqual(capturedBody?.stream_options, { include_usage: true });

    const thinkingDeltas = deltas.filter((d) => d.kind === 'thinking').map((d) => d.delta);
    const textDeltas = deltas.filter((d) => d.kind === 'text' && !d.done).map((d) => d.delta);
    const doneEvents = deltas.filter((d) => d.done === true);

    assert.deepEqual(thinkingDeltas, ['First, ', 'analyze the equation.']);
    assert.deepEqual(textDeltas, ['The answer is ', '**42**.']);
    assert.equal(doneEvents.length, 1);

    const inspect = engine.getSlot(slot.slotId);
    const msgs = inspect.activeEpoch.messages;
    const thinkingMsg = msgs.find((m) => m.role === 'thinking');
    const assistantMsg = msgs.find((m) => m.role === 'assistant');

    assert.equal(thinkingMsg?.content, 'First, analyze the equation.');
    assert.equal(assistantMsg?.content, 'The answer is **42**.');
    assert.deepEqual(assistantMsg?.usage, {
      promptTokens: 120,
      completionTokens: 35,
      totalTokens: 155,
    });
    const toolSpan = inspect.activeEpoch.ganttSpans?.find((s) => s.track === 'tool');
    assert.ok(toolSpan && toolSpan.label.includes('calc'));
  } finally {
    engine.dispose();
    kernels.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Anthropic SSE streaming emits thinking_delta + text_delta and accumulates usage', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uni-stream-anthropic-'));
  let capturedBody: Record<string, unknown> | null = null;

  const kernels = createEngineKernels({
    dbPath: ':memory:',
    vaultRoot: tmpDir,
  });

  const deltas: SessionMetaStreamDeltaEvent[] = [];
  const engine = new SessionMetaEngine(kernels, {
    mockMode: false,
    onStreamDelta: (ev) => deltas.push(ev),
    llmConfig: {
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'test-ant-key',
    },
    llmTransport: async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return createSseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":80,"output_tokens":1}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Step 1: check."}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello "}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Claude!"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":24}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]);
    },
  });

  try {
    const { slot } = engine.spawnSlot({
      name: 'Anthropic Stream Worker',
      spec: {
        model: { provider: 'anthropic', modelId: 'claude-sonnet-4-5', thinking: 'low' },
      },
    });

    await engine.deliver(slot.slotId, { content: 'Say hi' });
    await waitForSlotIdle(engine, slot.slotId);

    assert.equal(capturedBody?.stream, true);
    assert.deepEqual(
      deltas.filter((d) => d.kind === 'thinking').map((d) => d.delta),
      ['Step 1: check.']
    );
    assert.deepEqual(
      deltas.filter((d) => d.kind === 'text' && !d.done).map((d) => d.delta),
      ['Hello ', 'Claude!']
    );
    assert.equal(deltas.filter((d) => d.done === true).length, 1);

    const inspect = engine.getSlot(slot.slotId);
    const thinkingMsg = inspect.activeEpoch.messages.find((m) => m.role === 'thinking');
    const assistantMsg = inspect.activeEpoch.messages.find((m) => m.role === 'assistant');
    assert.equal(thinkingMsg?.content, 'Step 1: check.');
    assert.equal(assistantMsg?.content, 'Hello Claude!');
    assert.deepEqual(assistantMsg?.usage, {
      promptTokens: 80,
      completionTokens: 24,
      totalTokens: 104,
    });
  } finally {
    engine.dispose();
    kernels.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Non-SSE JSON fallback parses application/json response gracefully and emits done event', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uni-stream-fallback-'));
  const kernels = createEngineKernels({
    dbPath: ':memory:',
    vaultRoot: tmpDir,
  });

  const deltas: SessionMetaStreamDeltaEvent[] = [];
  const engine = new SessionMetaEngine(kernels, {
    mockMode: false,
    onStreamDelta: (ev) => deltas.push(ev),
    llmConfig: {
      provider: 'openai',
      modelId: 'gpt-4o-mini',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test-key',
    },
    llmTransport: async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                reasoning_content: 'Fallback reasoning',
                content: 'Fallback JSON reply',
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }
      ),
  });

  try {
    const { slot } = engine.spawnSlot({
      name: 'Fallback Worker',
      spec: { model: { provider: 'openai', modelId: 'gpt-4o-mini', thinking: 'off' } },
    });

    await engine.deliver(slot.slotId, { content: 'Ping' });
    await waitForSlotIdle(engine, slot.slotId);

    const inspect = engine.getSlot(slot.slotId);
    assert.equal(inspect.activeEpoch.messages.find((m) => m.role === 'thinking')?.content, 'Fallback reasoning');
    assert.equal(inspect.activeEpoch.messages.find((m) => m.role === 'assistant')?.content, 'Fallback JSON reply');
    assert.equal(deltas.filter((d) => d.done === true).length, 1);
  } finally {
    engine.dispose();
    kernels.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('UniGateway broadcasts agents.stream.delta events for SessionMetaEngine streaming', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uni-stream-gateway-'));
  const kernels = createEngineKernels({
    dbPath: ':memory:',
    vaultRoot: tmpDir,
  });
  const sessionMeta = new SessionMetaEngine(kernels, {
    mockMode: false,
    llmConfig: {
      provider: 'openai',
      modelId: 'gpt-4o-mini',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test-gw-key',
    },
    llmTransport: async () =>
      createSseResponse([
        'data: {"choices":[{"delta":{"content":"Streamed "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"via WS"}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
  });

  const gateway = await UniGateway.createDefault({
    vaultRoot: tmpDir,
    kernelsDbPath: ':memory:',
    sessionMeta,
  });

  const gwEvents: Array<Record<string, unknown>> = [];
  const off = gateway.onGatewayEvent((ev) => gwEvents.push(ev));

  try {
    const { slot } = sessionMeta.spawnSlot({
      name: 'Gateway Stream Worker',
      spec: { model: { provider: 'openai', modelId: 'gpt-4o-mini', thinking: 'off' } },
    });
    await sessionMeta.deliver(slot.slotId, { content: 'Go' });
    await waitForSlotIdle(sessionMeta, slot.slotId);

    const streamEvs = gwEvents.filter((e) => e.type === 'agents.stream.delta');
    assert.equal(streamEvs.length, 3);
    assert.equal(streamEvs[0].delta, 'Streamed ');
    assert.equal(streamEvs[1].delta, 'via WS');
    assert.equal(streamEvs[2].done, true);
    assert.equal(streamEvs[0].slotId, slot.slotId);
  } finally {
    off();
    gateway.dispose();
    kernels.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sessionMeta.ts maintains strict boundary: zero bare node:fs and zero bare fetch', () => {
  const srcPath = path.resolve(import.meta.dirname, '../src/agents/sessionMeta.ts');
  const src = fs.readFileSync(srcPath, 'utf8');
  assert.ok(!/from\s+['"]node:fs['"]/.test(src), 'sessionMeta.ts must not import node:fs');
  assert.ok(!/\bglobalThis\.fetch\b|\bfetch\s*\(/.test(src), 'sessionMeta.ts must not call bare fetch');
});
