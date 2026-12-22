import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  SessionMetaEngine,
  UniGateway,
  buildDshLlmEnv,
  extractThinkBlocks,
} from '../dist/index.js';

async function withEnv<T>(
  patch: Record<string, string | undefined>,
  fn: () => Promise<T>
): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(patch)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe('Thinking intensity forwarding and <think> extraction', () => {
  it('1. extractThinkBlocks extracts single, multiple, case-insensitive, and empty <think> blocks', () => {
    const single = extractThinkBlocks('<think>\nStep 1\nStep 2\n</think>\n\nFinal answer.');
    assert.equal(single.thinking, 'Step 1\nStep 2');
    assert.equal(single.answer, 'Final answer.');

    const multi = extractThinkBlocks(
      '<THINK>First thought</THINK>Part A\n<think>Second thought</think>Part B'
    );
    assert.equal(multi.thinking, 'First thought\n\nSecond thought');
    assert.equal(multi.answer, 'Part A\nPart B');

    const emptyTag = extractThinkBlocks('<think>   </think>Plain response');
    assert.equal(emptyTag.thinking, '');
    assert.equal(emptyTag.answer, 'Plain response');

    const plain = extractThinkBlocks('No reasoning tags here');
    assert.equal(plain.thinking, '');
    assert.equal(plain.answer, 'No reasoning tags here');

    const empty = extractThinkBlocks('');
    assert.equal(empty.thinking, '');
    assert.equal(empty.answer, '');
  });

  it('2. SessionMetaEngine preserves thinking=low in spawnSlot() and transform()', async () => {
    const vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'uniengine-thinking-low-'));
    const gateway = await UniGateway.createDefault({ vaultRoot, kernelsDbPath: ':memory:' });
    const engine = new SessionMetaEngine(gateway.services.kernels!, { mockMode: true });

    try {
      const { slot, epoch } = engine.spawnSlot({
        name: 'Low Thinking Spawn',
        spec: {
          model: {
            provider: 'zai-coding-cn',
            modelId: 'glm-5.3',
            thinking: 'low',
          },
        },
      });
      assert.equal(epoch.spec.model.thinking, 'low');

      const toHigh = await engine.transform(slot.slotId, {
        specPatch: { model: { thinking: 'high' } },
        compactStrategy: 'identity',
      });
      assert.equal(toHigh.activeEpoch.spec.model.thinking, 'high');

      const backToLow = await engine.transform(slot.slotId, {
        specPatch: { model: { thinking: 'low' } },
        compactStrategy: 'identity',
      });
      assert.equal(backToLow.activeEpoch.spec.model.thinking, 'low');

      const detail = engine.getSlot(slot.slotId);
      assert.equal(detail.activeEpoch.spec.model.thinking, 'low');
    } finally {
      await engine.dispose();
      await gateway.dispose();
      fs.rmSync(vaultRoot, { recursive: true, force: true });
    }
  });

  it('3. WebKernel forwards thinking flags for Z.AI/GLM, Anthropic, and OpenAI reasoning models', async () => {
    const vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'uniengine-thinking-payload-'));
    const gateway = await UniGateway.createDefault({ vaultRoot, kernelsDbPath: ':memory:' });
    const capturedBodies: Array<{ url: string; body: Record<string, unknown> }> = [];

    const engine = new SessionMetaEngine(gateway.services.kernels!, {
      mockMode: false,
      llmTransport: async (input, init) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        capturedBodies.push({ url, body });

        if (url.includes('/messages')) {
          return new Response(
            JSON.stringify({
              content: [
                { type: 'thinking', thinking: 'Anthropic reasoning trace' },
                { type: 'text', text: 'Anthropic final answer' },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }

        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'OK' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });

    try {
      await withEnv(
        {
          ZAI_CODING_CN_API_KEY: 'sk-zai-test',
          ANTHROPIC_API_KEY: 'sk-ant-test',
          OPENAI_API_KEY: 'sk-openai-test',
          DEEPSEEK_API_KEY: 'sk-deepseek-test',
        },
        async () => {
          // 3a. Z.AI GLM with thinking=off -> thinking: { type: 'disabled' }
          const { slot: glmSlot } = engine.spawnSlot({
            name: 'GLM Off',
            spec: {
              model: { provider: 'zai-coding-cn', modelId: 'glm-5.3', thinking: 'off' },
            },
          });
          await engine.deliver(glmSlot.slotId, { content: 'hi glm off', awaitRun: true });
          const glmOffReq = capturedBodies.at(-1)!;
          assert.deepEqual(glmOffReq.body.thinking, { type: 'disabled' });

          // 3b. Z.AI GLM with thinking=low -> thinking: { type: 'enabled' }
          await engine.transform(glmSlot.slotId, {
            specPatch: { model: { thinking: 'low' } },
            compactStrategy: 'identity',
          });
          await engine.deliver(glmSlot.slotId, { content: 'hi glm low', awaitRun: true });
          const glmLowReq = capturedBodies.at(-1)!;
          assert.deepEqual(glmLowReq.body.thinking, { type: 'enabled' });

          // 3c. Anthropic with thinking=low -> thinking: { type: 'enabled', budget_tokens: 2048 }
          const { slot: antSlot } = engine.spawnSlot({
            name: 'Anthropic Thinking',
            spec: {
              model: {
                provider: 'anthropic',
                modelId: 'claude-sonnet-4-20250514',
                thinking: 'low',
              },
            },
          });
          await engine.deliver(antSlot.slotId, { content: 'hi claude low', awaitRun: true });
          const antLowReq = capturedBodies.at(-1)!;
          assert.deepEqual(antLowReq.body.thinking, { type: 'enabled', budget_tokens: 2048 });
          assert.ok(
            typeof antLowReq.body.max_tokens === 'number' && antLowReq.body.max_tokens > 2048
          );

          // 3d. Anthropic with thinking=high -> budget_tokens: 16384
          await engine.transform(antSlot.slotId, {
            specPatch: { model: { thinking: 'high' } },
            compactStrategy: 'identity',
          });
          await engine.deliver(antSlot.slotId, { content: 'hi claude high', awaitRun: true });
          const antHighReq = capturedBodies.at(-1)!;
          assert.deepEqual(antHighReq.body.thinking, { type: 'enabled', budget_tokens: 16384 });
          assert.ok(
            typeof antHighReq.body.max_tokens === 'number' && antHighReq.body.max_tokens > 16384
          );

          // 3e. Anthropic with thinking=off -> thinking omitted
          await engine.transform(antSlot.slotId, {
            specPatch: { model: { thinking: 'off' } },
            compactStrategy: 'identity',
          });
          await engine.deliver(antSlot.slotId, { content: 'hi claude off', awaitRun: true });
          const antOffReq = capturedBodies.at(-1)!;
          assert.equal(antOffReq.body.thinking, undefined);

          // 3f. OpenAI o3-mini with thinking=low -> reasoning_effort: 'low'
          const { slot: oaiSlot } = engine.spawnSlot({
            name: 'OpenAI Reasoning',
            spec: {
              model: { provider: 'openai', modelId: 'o3-mini', thinking: 'low' },
            },
          });
          await engine.deliver(oaiSlot.slotId, { content: 'hi o3', awaitRun: true });
          const oaiReq = capturedBodies.at(-1)!;
          assert.equal(oaiReq.body.reasoning_effort, 'low');

          // 3g. DeepSeek standard chat does not receive unknown reasoning_effort/thinking fields
          const { slot: dsSlot } = engine.spawnSlot({
            name: 'DeepSeek Safe',
            spec: {
              model: { provider: 'deepseek', modelId: 'deepseek-chat', thinking: 'medium' },
            },
          });
          await engine.deliver(dsSlot.slotId, { content: 'hi ds', awaitRun: true });
          const dsReq = capturedBodies.at(-1)!;
          assert.equal(dsReq.body.thinking, undefined);
          assert.equal(dsReq.body.reasoning_effort, undefined);
        }
      );
    } finally {
      await engine.dispose();
      await gateway.dispose();
      fs.rmSync(vaultRoot, { recursive: true, force: true });
    }
  });

  it('4. OpenAI-compatible response without reasoning_content splits inline <think>...</think> into thinking + assistant messages', async () => {
    const vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'uniengine-think-fallback-'));
    const gateway = await UniGateway.createDefault({ vaultRoot, kernelsDbPath: ':memory:' });
    let callCount = 0;

    const engine = new SessionMetaEngine(gateway.services.kernels!, {
      mockMode: false,
      llmTransport: async () => {
        callCount += 1;
        if (callCount === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content:
                      '<think>\nAnalyzing the equation carefully.\n2 + 2 = 4.\n</think>\n\nThe answer is 4.',
                  },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  reasoning_content: 'Structured reasoning field',
                  content: 'Structured answer field',
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });

    try {
      await withEnv({ ZAI_CODING_CN_API_KEY: 'sk-zai-test' }, async () => {
        const { slot } = engine.spawnSlot({
          name: 'Inline Think Fallback',
          spec: {
            model: { provider: 'zai-coding-cn', modelId: 'glm-5.3', thinking: 'medium' },
          },
        });

        const first = await engine.deliver(slot.slotId, { content: 'What is 2+2?', awaitRun: true });
        const thinkingMsgs1 = first.activeEpoch.messages.filter((m) => m.role === 'thinking');
        const assistantMsgs1 = first.activeEpoch.messages.filter((m) => m.role === 'assistant');
        assert.equal(thinkingMsgs1.length, 1);
        assert.equal(thinkingMsgs1[0].content, 'Analyzing the equation carefully.\n2 + 2 = 4.');
        assert.equal(assistantMsgs1.length, 1);
        assert.equal(assistantMsgs1[0].content, 'The answer is 4.');

        const second = await engine.deliver(slot.slotId, {
          content: 'Next turn',
          awaitRun: true,
        });
        const thinkingMsgs2 = second.activeEpoch.messages.filter((m) => m.role === 'thinking');
        const assistantMsgs2 = second.activeEpoch.messages.filter((m) => m.role === 'assistant');
        assert.equal(thinkingMsgs2.length, 2);
        assert.equal(thinkingMsgs2[1].content, 'Structured reasoning field');
        assert.equal(assistantMsgs2.length, 2);
        assert.equal(assistantMsgs2[1].content, 'Structured answer field');
      });
    } finally {
      await engine.dispose();
      await gateway.dispose();
      fs.rmSync(vaultRoot, { recursive: true, force: true });
    }
  });

  it('5. buildDshLlmEnv forwards DSH_THINKING_LEVEL for off/low/medium/high', () => {
    for (const level of ['off', 'low', 'medium', 'high'] as const) {
      const env = buildDshLlmEnv({
        provider: 'zai-coding-cn',
        modelId: 'glm-5.3',
        thinking: level,
      });
      assert.equal(env.DSH_THINKING_LEVEL, level);
    }

    const noThinking = buildDshLlmEnv({
      provider: 'deepseek',
      modelId: 'deepseek-reasoner',
    });
    assert.equal(noThinking.DSH_THINKING_LEVEL, undefined);
  });
});
