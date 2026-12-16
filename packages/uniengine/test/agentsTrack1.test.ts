import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILTIN_DEFAULT_PRESET,
  BUILTIN_DEFAULT_PRESET_ID,
  DshKernelAdapter,
  DshManagementError,
  DshManager,
  DshSlotManager,
  PRESET_SECTION_BEGIN,
  PRESET_SECTION_END,
  SessionMetaEngine,
  SessionMetaError,
  UniGateway,
  UniGatewayClient,
  checkKernelPolicyAction,
  computeWordCloud,
  kernelPolicyToEnv,
  tokenizeForWordCloud,
  type KernelPolicy,
} from '../dist/index.js';

async function mkTmp(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe('Track 1: Built-in preset, Real LLM via WebKernel, KernelPolicy, and CJK/EN WordCloud', () => {
  it('1. default-union built-in preset, corrupt YAML fallback recovery, indestructible delete, and plugin tree metadata', async () => {
    const dshHome = await mkTmp('uni-t1-dsh-');
    try {
      const slots = new DshSlotManager({ dshHome });
      const mgr = new DshManager(slots);

      // Fresh dshHome -> default-union is guaranteed and defaultId falls back to default-union
      const fresh = mgr.listPresets();
      assert.equal(fresh.defaultId, BUILTIN_DEFAULT_PRESET_ID);
      assert.equal(fresh.presets.length, 1);
      assert.equal(fresh.presets[0]?.id, 'default-union');
      assert.equal(fresh.presets[0]?.name, 'Union 默认助手');
      assert.equal(fresh.presets[0]?.builtin, true);
      assert.equal(fresh.presets[0]?.model, 'deepseek/deepseek-reasoner');
      assert.deepEqual(fresh.presets[0]?.plugins, ['@union/dsh-plugin-unilab', '@union/dsh-plugin-unisearch']);
      assert.deepEqual(fresh.presets[0]?.mcpServers, ['uni-mcp']);
      assert.deepEqual(fresh.presets[0]?.tools, ['vault_read', 'pointer_query']);
      assert.deepEqual(fresh.presets[0]?.kernelPolicy, BUILTIN_DEFAULT_PRESET.kernelPolicy);

      // Indestructible: deletePreset('default-union') throws clear error
      assert.throws(
        () => mgr.deletePreset('default-union'),
        (err: unknown) =>
          err instanceof DshManagementError &&
          err.code === 'INVALID_PARAMS' &&
          err.message.includes('default-union')
      );

      // Corrupt YAML in preset section -> never crashes, returns default-union + recoveredFromFallback: true
      const patchPath = slots.getProfilePatchPath();
      await fs.mkdir(path.dirname(patchPath), { recursive: true });
      await fs.writeFile(
        patchPath,
        `${DshSlotManager.BASE_PATCH_YML}\n${PRESET_SECTION_BEGIN}\n- insert:\n    - id: preset-broken\n      name: '@deepseek-ai/dsh-agent-preset'\n      config: {BROKEN_JSON_HERE\n${PRESET_SECTION_END}\n`,
        'utf8'
      );
      const recovered = mgr.listPresets();
      assert.equal(recovered.recoveredFromFallback, true);
      assert.equal(recovered.defaultId, 'default-union');
      assert.equal(recovered.presets.length, 1);
      assert.equal(recovered.presets[0]?.id, 'default-union');

      // Completely corrupt YAML file without preset markers -> also recovers cleanly
      await fs.writeFile(patchPath, '::: {{{ not valid yaml at all\n', 'utf8');
      const recovered2 = mgr.listPresets();
      assert.equal(recovered2.recoveredFromFallback, true);
      assert.equal(recovered2.defaultId, 'default-union');

      // Plugin tree metadata: children (dependencies) and tools
      const profileDir = path.join(dshHome, 'profiles', 'headless');
      await fs.mkdir(path.join(profileDir, 'node_modules', '@union', 'dsh-plugin-unilab'), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(profileDir, 'package.json'),
        JSON.stringify({
          name: 'dsh-profile-headless',
          dependencies: { '@union/dsh-plugin-unilab': '^1.0.0' },
          dsh: { profile: { bundles: ['@union/dsh-plugin-unilab'] } },
        }),
        'utf8'
      );
      await fs.writeFile(
        path.join(profileDir, 'node_modules', '@union', 'dsh-plugin-unilab', 'package.json'),
        JSON.stringify({
          name: '@union/dsh-plugin-unilab',
          version: '1.2.0',
          description: 'UniLab notebook bridge',
          dependencies: { '@union/lab-kernel': '^0.4.0', '@union/plot-helper': '^0.1.0' },
          dsh: { tools: ['lab_exec', 'lab_inspect'] },
          exports: { './tools/lab_plot': './dist/tools/plot.js' },
        }),
        'utf8'
      );
      const plugins = mgr.listPlugins();
      const labPlugin = plugins.plugins.find((p) => p.name === '@union/dsh-plugin-unilab');
      assert.ok(labPlugin);
      assert.deepEqual(labPlugin.children, ['@union/lab-kernel', '@union/plot-helper']);
      assert.deepEqual(labPlugin.tools, ['lab_exec', 'lab_inspect', 'lab_plot']);
    } finally {
      await fs.rm(dshHome, { recursive: true, force: true });
    }
  });

  it('2. Real LLM via WebKernel: OpenAI-compatible (DeepSeek reasoner), Anthropic, AbortSignal, GanttSpans, and honest missing-key message', async () => {
    const vaultRoot = await mkTmp('uni-t1-llm-');
    const savedKeys = {
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
    };
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.DASHSCOPE_API_KEY;

    const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    let abortObserved = false;

    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
    });

    try {
      const engine = new SessionMetaEngine(gateway.services.kernels!, {
        mockMode: false,
        llmTransport: async (input, init) => {
          const url = String(input);
          const headers = (init?.headers ?? {}) as Record<string, string>;
          const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
          capturedRequests.push({ url, headers, body });

          if (url.includes('/abort-test/')) {
            return new Promise<Response>((_resolve, reject) => {
              const onAbort = (): void => {
                abortObserved = true;
                reject(new Error('Aborted by signal'));
              };
              if (init?.signal?.aborted) {
                onAbort();
                return;
              }
              init?.signal?.addEventListener('abort', onAbort, { once: true });
            });
          }

          if (url.endsWith('/messages')) {
            return new Response(
              JSON.stringify({
                content: [
                  { type: 'thinking', thinking: 'Claude chain of thought' },
                  { type: 'text', text: 'Anthropic real reply OK' },
                ],
                usage: { input_tokens: 120, output_tokens: 45 },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }

          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    reasoning_content: 'DeepSeek step-by-step reasoning',
                    content: 'DeepSeek real reply OK',
                    tool_calls: [
                      {
                        id: 'call_1',
                        function: { name: 'vault_read', arguments: '{"path":"README.md"}' },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 210, completion_tokens: 85, total_tokens: 295 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        },
      });

      // 2a. Missing API key -> honest assistant message (not fake completion)
      const { slot: noKeySlot } = engine.spawnSlot({
        name: 'No Key Slot',
        spec: { model: { provider: 'deepseek', modelId: 'deepseek-chat' } },
      });
      const noKeyRes = await engine.deliver(noKeySlot.slotId, {
        content: 'Hello without key',
        awaitRun: true,
      });
      const noKeyAssistant = noKeyRes.activeEpoch.messages.find((m) => m.role === 'assistant');
      assert.ok(noKeyAssistant);
      assert.ok(noKeyAssistant.content.includes('DEEPSEEK_API_KEY'));
      assert.ok(!noKeyAssistant.content.includes('已完成指令'));
      assert.equal(capturedRequests.length, 0);

      // 2b. OpenAI-compatible (DeepSeek reasoner): parses content, reasoning_content, usage, tool_calls, ganttSpans
      const { slot: dsSlot } = engine.spawnSlot({
        name: 'DeepSeek Slot',
        spec: {
          model: { provider: 'deepseek', modelId: 'deepseek-reasoner' },
          systemPrompt: 'You are Union Agent.',
        },
      });
      const dsRes = await engine.deliver(dsSlot.slotId, {
        content: 'Analyze architecture',
        awaitRun: true,
        llmConfig: { apiKey: 'sk-deepseek-test' },
      });
      assert.equal(capturedRequests.length, 1);
      assert.equal(capturedRequests[0]!.url, 'https://api.deepseek.com/v1/chat/completions');
      assert.equal(capturedRequests[0]!.headers['Authorization'], 'Bearer sk-deepseek-test');
      assert.equal(capturedRequests[0]!.body.model, 'deepseek-reasoner');

      const dsMsgs = dsRes.activeEpoch.messages;
      assert.ok(dsMsgs.some((m) => m.role === 'thinking' && m.content === 'DeepSeek step-by-step reasoning'));
      const dsAssistant = dsMsgs.find((m) => m.role === 'assistant');
      assert.equal(dsAssistant?.content, 'DeepSeek real reply OK');
      assert.deepEqual(dsAssistant?.usage, { promptTokens: 210, completionTokens: 85, totalTokens: 295 });
      assert.deepEqual(dsRes.activeEpoch.usage, { promptTokens: 210, completionTokens: 85, totalTokens: 295 });

      const spans = dsRes.activeEpoch.ganttSpans ?? [];
      assert.equal(spans.length, 3);
      assert.deepEqual(
        spans.map((s) => s.track),
        ['context', 'reasoning', 'tool']
      );
      assert.deepEqual(
        spans.map((s) => s.stepIndex),
        [0, 1, 2]
      );
      assert.equal(spans[0]!.tokens, 210);
      assert.equal(spans[1]!.tokens, 85);

      // 2c. Anthropic provider: POST /messages + x-api-key + usage + thinking
      const { slot: claudeSlot } = engine.spawnSlot({
        name: 'Anthropic Slot',
        spec: {
          model: { provider: 'anthropic', modelId: 'claude-3-7-sonnet' },
          systemPrompt: 'Be concise.',
        },
      });
      const claudeRes = await engine.deliver(claudeSlot.slotId, {
        content: 'Summarize findings',
        awaitRun: true,
        llmConfig: { apiKey: 'sk-ant-test' },
      });
      const antReq = capturedRequests[1]!;
      assert.equal(antReq.url, 'https://api.anthropic.com/v1/messages');
      assert.equal(antReq.headers['x-api-key'], 'sk-ant-test');
      assert.equal(antReq.body.system, 'Be concise.');
      assert.ok(claudeRes.activeEpoch.messages.some((m) => m.role === 'thinking' && m.content === 'Claude chain of thought'));
      assert.ok(claudeRes.activeEpoch.messages.some((m) => m.role === 'assistant' && m.content === 'Anthropic real reply OK'));
      assert.deepEqual(claudeRes.activeEpoch.usage, { promptTokens: 120, completionTokens: 45, totalTokens: 165 });

      // 2d. AbortSignal forwarding on immediate stop
      const { slot: abortSlot } = engine.spawnSlot({ name: 'Abort Slot' });
      await engine.deliver(abortSlot.slotId, {
        content: 'Long running HTTP request',
        llmConfig: { baseUrl: 'https://api.deepseek.test/abort-test/v1', apiKey: 'sk-abort' },
      });
      await new Promise((r) => setTimeout(r, 20));
      const stopRes = await engine.stop(abortSlot.slotId, { urgency: 'immediate', reason: 'user_cancel' });
      assert.equal(abortObserved, true, 'AbortSignal should abort in-flight HTTP request');
      assert.equal(stopRes.status, 'IDLE');
      assert.ok(
        stopRes.activeEpoch.messages.some((m) => m.aborted === true && m.content.includes('[aborted by immediate stop]'))
      );
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
      for (const [k, v] of Object.entries(savedKeys)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('3. KernelPolicy checkKernelPolicyAction enforcement, metaSpawnSlot/metaTransform propagation, and DSH env propagation', async () => {
    const strictPolicy: KernelPolicy = {
      enabled: false,
      kernelId: 'python-sandbox',
      persistentSession: false,
      allowBash: false,
      allowNetwork: false,
      allowFileWrite: false,
    };

    assert.equal(checkKernelPolicyAction(strictPolicy, 'kernel_exec').allowed, false);
    assert.equal(checkKernelPolicyAction(strictPolicy, 'bash').allowed, false);
    assert.equal(checkKernelPolicyAction(strictPolicy, 'network').allowed, false);
    assert.equal(checkKernelPolicyAction(strictPolicy, 'file_write').allowed, false);

    const openPolicy: KernelPolicy = {
      enabled: true,
      kernelId: 'python-default',
      persistentSession: true,
      allowBash: true,
      allowNetwork: false,
      allowFileWrite: true,
    };
    assert.equal(checkKernelPolicyAction(openPolicy, 'kernel_exec').allowed, true);
    assert.equal(checkKernelPolicyAction(openPolicy, 'bash').allowed, true);
    assert.equal(checkKernelPolicyAction(openPolicy, 'network').allowed, false);
    assert.equal(checkKernelPolicyAction(openPolicy, 'file_write').allowed, true);

    assert.deepEqual(kernelPolicyToEnv(openPolicy), {
      UNION_AGENT_KERNEL_ENABLED: '1',
      UNION_AGENT_KERNEL_ID: 'python-default',
      UNION_AGENT_KERNEL_PERSISTENT: '1',
      UNION_AGENT_ALLOW_BASH: '1',
      UNION_AGENT_ALLOW_NETWORK: '0',
      UNION_AGENT_ALLOW_FILE_WRITE: '1',
    });

    // Gateway metaSpawnSlot & metaTransform propagation + self escalation guard
    const vaultRoot = await mkTmp('uni-t1-kp-');
    const dshHome = await mkTmp('uni-t1-kp-dsh-');
    const gateway = await UniGateway.createDefault({ vaultRoot, kernelsDbPath: ':memory:' });
    const client = UniGatewayClient.direct(gateway, { client: 't1-kp-test' });
    try {
      const spawned = await client.agents.metaSpawnSlot({
        name: 'Kernel Policy Slot',
        spec: { kernelPolicy: strictPolicy },
      });
      assert.deepEqual(spawned.epoch.spec.kernelPolicy, strictPolicy);

      // actor: 'self' without approval cannot escalate allowBash false -> true
      await assert.rejects(
        () =>
          gateway.services.sessionMeta!.transform(spawned.slot.slotId, {
            specPatch: { kernelPolicy: { allowBash: true } },
            actor: 'self',
          }),
        (err: unknown) => err instanceof SessionMetaError && err.code === 'APPROVAL_REQUIRED'
      );

      // user transform updates kernelPolicy
      const tx = await client.agents.metaTransform({
        slotId: spawned.slot.slotId,
        specPatch: { kernelPolicy: { enabled: true, allowBash: true } },
      });
      assert.equal(tx.activeEpoch.spec.kernelPolicy?.enabled, true);
      assert.equal(tx.activeEpoch.spec.kernelPolicy?.allowBash, true);
      assert.equal(tx.activeEpoch.spec.kernelPolicy?.allowNetwork, false);

      // DshKernelAdapter.executeTurn env propagation
      const pkgDir = path.join(dshHome, 'slots', 'slot-a', 'node_modules', '@deepseek-ai', 'dsh');
      await fs.mkdir(path.join(pkgDir, 'lib'), { recursive: true });
      await fs.writeFile(
        path.join(pkgDir, 'package.json'),
        JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2', type: 'module' })
      );
      await fs.writeFile(
        path.join(pkgDir, 'lib', 'bin.js'),
        `
import fs from 'node:fs';
import path from 'node:path';
if (process.argv.includes('--version')) { console.log('0.2.2'); process.exit(0); }
const out = {
  UNION_AGENT_KERNEL_ENABLED: process.env.UNION_AGENT_KERNEL_ENABLED,
  UNION_AGENT_KERNEL_ID: process.env.UNION_AGENT_KERNEL_ID,
  UNION_AGENT_KERNEL_PERSISTENT: process.env.UNION_AGENT_KERNEL_PERSISTENT,
  UNION_AGENT_ALLOW_BASH: process.env.UNION_AGENT_ALLOW_BASH,
  UNION_AGENT_ALLOW_NETWORK: process.env.UNION_AGENT_ALLOW_NETWORK,
  UNION_AGENT_ALLOW_FILE_WRITE: process.env.UNION_AGENT_ALLOW_FILE_WRITE,
};
fs.writeFileSync(path.join(process.env.DSH_HOME, 'env-dump.json'), JSON.stringify(out));
console.log(JSON.stringify({ type: 'final', text: 'ok' }));
`
      );
      const adapter = new DshKernelAdapter(new DshSlotManager({ dshHome }));
      const turnRes = await adapter.executeTurn({
        prompt: 'test kernel policy env',
        spec: {
          model: { provider: 'deepseek', modelId: 'deepseek-reasoner' },
          kernelPolicy: openPolicy,
        },
      });
      assert.equal(turnRes.text, 'ok');
      const dumped = JSON.parse(await fs.readFile(path.join(dshHome, 'env-dump.json'), 'utf8'));
      assert.deepEqual(dumped, kernelPolicyToEnv(openPolicy));
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
      await fs.rm(dshHome, { recursive: true, force: true });
    }
  });

  it('4. Upgraded CJK/EN wordcloud tokenizer & agents.wordCloud RPC', async () => {
    const tokens = tokenizeForWordCloud(
      'The Agent uses DeepSeek reasoner for 甘特图与词云分析，并且重构了微内核架构。'
    );
    // English stopwords filtered, meaningful words kept
    assert.ok(!tokens.includes('the'));
    assert.ok(!tokens.includes('for'));
    assert.ok(tokens.includes('agent'));
    assert.ok(tokens.includes('deepseek'));
    assert.ok(tokens.includes('reasoner'));
    // CJK phrases & bigrams extracted, function chars stripped
    assert.ok(tokens.includes('甘特图'));
    assert.ok(tokens.includes('词云分析'));
    assert.ok(tokens.includes('微内核') || tokens.includes('内核'));

    const items = computeWordCloud([
      'DeepSeek 微内核 甘特图',
      'DeepSeek 甘特图 监督树',
      'DeepSeek 微内核 词云',
    ]);
    assert.equal(items[0]?.word, 'deepseek');
    assert.equal(items[0]?.count, 3);
    assert.equal(items[0]?.weight, 1);
    assert.equal(items[0]?.text, 'deepseek');
    assert.equal(items[0]?.value, 3);
    assert.ok(items.every((item, idx) => idx === 0 || items[idx - 1]!.count >= item.count));

    // Gateway RPC agents.wordCloud
    const vaultRoot = await mkTmp('uni-t1-wc-');
    const gateway = await UniGateway.createDefault({ vaultRoot, kernelsDbPath: ':memory:' });
    const client = UniGatewayClient.direct(gateway, { client: 't1-wc-test' });
    try {
      const rpcRes = await client.call<{
        items: Array<{ word: string; count: number; weight: number }>;
      }>('agents', 'wordCloud', {
        texts: ['监督树 监督树 甘特图', 'WebKernel WebKernel WebKernel'],
      });
      assert.equal(rpcRes.items[0]?.word, 'webkernel');
      assert.equal(rpcRes.items[0]?.count, 3);
      assert.equal(rpcRes.items[0]?.weight, 1);
      assert.equal(rpcRes.items[1]?.word, '监督树');
      assert.equal(rpcRes.items[1]?.count, 2);
      assert.ok(rpcRes.items[1]!.weight > 0.6 && rpcRes.items[1]!.weight < 0.7);
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });
});
