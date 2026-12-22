import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DshManager,
  DshSlotManager,
  SessionMetaEngine,
  UniGateway,
  UniGatewayClient,
  ZAI_CODING_CN_BASE_URL,
  buildDshLlmEnv,
  clearDshProviderCatalogCache,
  loadDshProviderCatalog,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

test('loadDshProviderCatalog loads 43 providers from active DSH slot-a and falls back cleanly when missing', async () => {
  clearDshProviderCatalogCache();
  const defaultDshHome = process.env.UNI_DSH_HOME?.trim() || path.join(os.homedir(), '.union', 'dsh');
  const slotAPiAi = path.join(
    defaultDshHome,
    'slots',
    'slot-a',
    'node_modules',
    '@earendil-works',
    'pi-ai',
    'dist',
    'providers',
    'all.js'
  );

  if (fs.existsSync(slotAPiAi)) {
    const catalog = await loadDshProviderCatalog({ dshHome: defaultDshHome, activeSlot: 'slot-a' });
    assert.equal(catalog.source, 'dsh-pi-ai');
    assert.equal(catalog.providersCount, 43);
    assert.equal(catalog.providers.length, 43);

    const zaiCodingCn = catalog.providers.find((p) => p.id === 'zai-coding-cn');
    assert.ok(zaiCodingCn, 'zai-coding-cn provider should be present');
    assert.equal(zaiCodingCn.baseUrl, ZAI_CODING_CN_BASE_URL);
    assert.equal(zaiCodingCn.apiKeyEnvVar, 'ZAI_API_KEY');
    const modelIds = zaiCodingCn.models.map((m) => m.id);
    assert.ok(modelIds.includes('glm-5.3'), 'glm-5.3 should be listed');
    assert.ok(modelIds.includes('glm-5.4'), 'glm-5.4 should be listed');
    assert.ok(modelIds.includes('glm-4.7'), 'glm-4.7 should be listed');

    // Legacy alias filter zhipuai-coding-plan -> zai-coding-cn
    const filtered = await loadDshProviderCatalog({
      dshHome: defaultDshHome,
      activeSlot: 'slot-a',
      provider: 'zhipuai-coding-plan',
    });
    assert.equal(filtered.providersCount, 1);
    assert.equal(filtered.providers[0].id, 'zai-coding-cn');

    // DshManager.getProviderCatalog delegates to slot manager
    const manager = new DshManager(new DshSlotManager({ dshHome: defaultDshHome }));
    const viaManager = await manager.getProviderCatalog({ provider: 'deepseek' });
    assert.equal(viaManager.providersCount, 1);
    assert.equal(viaManager.providers[0].id, 'deepseek');
    assert.equal(viaManager.providers[0].apiKeyEnvVar, 'DEEPSEEK_API_KEY');
  }

  // Fallback when DSH slot is not installed
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-catalog-empty-'));
  try {
    const fallback = await loadDshProviderCatalog({ dshHome: emptyHome, activeSlot: 'slot-a' });
    assert.equal(fallback.source, 'fallback');
    assert.ok(fallback.providersCount >= 9);
    const zaiFallback = fallback.providers.find((p) => p.id === 'zai-coding-cn');
    assert.ok(zaiFallback);
    assert.equal(zaiFallback.baseUrl, ZAI_CODING_CN_BASE_URL);
    assert.equal(zaiFallback.apiKeyEnvVar, 'ZAI_API_KEY');
    assert.ok(zaiFallback.models.some((m) => m.id === 'glm-5.3'));
    assert.ok(zaiFallback.models.some((m) => m.id === 'glm-5.4'));
  } finally {
    fs.rmSync(emptyHome, { recursive: true, force: true });
  }
});

test('buildDshLlmEnv maps zai-coding-cn, legacy zhipuai-coding-plan, and extended providers', () => {
  const zaiEnv = buildDshLlmEnv({
    provider: 'zai-coding-cn',
    modelId: 'glm-5.3',
    apiKey: 'sk-zai-test-key',
  });
  assert.equal(zaiEnv.ZAI_API_KEY, 'sk-zai-test-key');
  assert.equal(zaiEnv.ZHIPUAI_API_KEY, 'sk-zai-test-key');
  assert.equal(zaiEnv.OPENAI_API_KEY, 'sk-zai-test-key');
  assert.equal(zaiEnv.OPENAI_BASE_URL, ZAI_CODING_CN_BASE_URL);
  assert.equal(zaiEnv.ZAI_BASE_URL, ZAI_CODING_CN_BASE_URL);
  assert.equal(zaiEnv.DSH_MODEL, 'zai-coding-cn/glm-5.3');

  const legacyEnv = buildDshLlmEnv({
    provider: 'zhipuai-coding-plan',
    modelId: 'glm-5.4',
    apiKey: 'sk-zhipu-test-key',
  });
  assert.equal(legacyEnv.ZAI_API_KEY, 'sk-zhipu-test-key');
  assert.equal(legacyEnv.ZHIPUAI_API_KEY, 'sk-zhipu-test-key');
  assert.equal(legacyEnv.OPENAI_API_KEY, 'sk-zhipu-test-key');
  assert.equal(legacyEnv.OPENAI_BASE_URL, ZAI_CODING_CN_BASE_URL);
  assert.equal(legacyEnv.ZAI_BASE_URL, ZAI_CODING_CN_BASE_URL);
  assert.equal(legacyEnv.DSH_MODEL, 'zai-coding-cn/glm-5.4');

  const kimiEnv = buildDshLlmEnv({
    provider: 'kimi-coding',
    modelId: 'k2p5',
    apiKey: 'sk-kimi-test',
  });
  assert.equal(kimiEnv.MOONSHOT_API_KEY, 'sk-kimi-test');
  assert.equal(kimiEnv.DSH_MODEL, 'kimi-coding/k2p5');

  const minimaxEnv = buildDshLlmEnv({
    provider: 'minimax-cn',
    modelId: 'MiniMax-M1',
    apiKey: 'sk-mm-test',
  });
  assert.equal(minimaxEnv.MINIMAX_API_KEY, 'sk-mm-test');

  const xaiEnv = buildDshLlmEnv({ provider: 'xai', modelId: 'grok-3', apiKey: 'sk-xai' });
  assert.equal(xaiEnv.XAI_API_KEY, 'sk-xai');

  const groqEnv = buildDshLlmEnv({ provider: 'groq', modelId: 'llama-3.3-70b', apiKey: 'sk-groq' });
  assert.equal(groqEnv.GROQ_API_KEY, 'sk-groq');

  const mistralEnv = buildDshLlmEnv({
    provider: 'mistral',
    modelId: 'mistral-large',
    apiKey: 'sk-mistral',
  });
  assert.equal(mistralEnv.MISTRAL_API_KEY, 'sk-mistral');

  const togetherEnv = buildDshLlmEnv({
    provider: 'together',
    modelId: 'meta-llama',
    apiKey: 'sk-together',
  });
  assert.equal(togetherEnv.TOGETHER_API_KEY, 'sk-together');

  const fireworksEnv = buildDshLlmEnv({
    provider: 'fireworks',
    modelId: 'fw-model',
    apiKey: 'sk-fw',
  });
  assert.equal(fireworksEnv.FIREWORKS_API_KEY, 'sk-fw');
});

test('SessionMetaEngine.transform persists activeEpoch.spec.model and deliver honors it over mismatched global llmConfig', async () => {
  const vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-transform-vault-'));
  const gateway = await UniGateway.createDefault({ vaultRoot, kernelsDbPath: ':memory:' });
  mountThinClientNamespaces(gateway);
  const client = UniGatewayClient.direct(gateway);

  let capturedUrl = '';
  let capturedModel = '';
  let selectedCredential = false;
  const engine = new SessionMetaEngine(gateway.services.kernels!, {
    mockMode: false,
    llmTransport: async (input, init) => {
      capturedUrl = String(input);
      selectedCredential = new Headers(init?.headers).get('authorization') === 'Bearer sk-zai-env-test';
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      capturedModel = body.model ?? '';
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'GLM Coding Plan OK' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    },
  });

  try {
    const { slot } = engine.spawnSlot({
      name: 'Model Transform Test',
      spec: {
        model: {
          provider: 'deepseek',
          modelId: 'deepseek-reasoner',
          thinking: 'medium',
        },
      },
    });

    const transformed = await engine.transform(slot.slotId, {
      specPatch: {
        model: {
          provider: 'zhipuai-coding-plan',
          modelId: 'glm-5.3',
          thinking: 'high',
        },
      },
      compactStrategy: 'identity',
    });

    assert.equal(transformed.activeEpoch.spec.model.provider, 'zai-coding-cn');
    assert.equal(transformed.activeEpoch.spec.model.modelId, 'glm-5.3');
    assert.equal(transformed.activeEpoch.spec.model.thinking, 'high');

    // Verify persistence across getSlot() and listSlots()
    const detail = engine.getSlot(slot.slotId);
    assert.equal(detail.activeEpoch.spec.model.provider, 'zai-coding-cn');
    assert.equal(detail.activeEpoch.spec.model.modelId, 'glm-5.3');
    assert.equal(detail.activeEpoch.spec.model.thinking, 'high');

    const listed = engine.listSlots().find((s) => s.slot.slotId === slot.slotId);
    assert.ok(listed);
    assert.equal(listed.activeEpoch.spec.model.provider, 'zai-coding-cn');
    assert.equal(listed.activeEpoch.spec.model.modelId, 'glm-5.3');

    // Deliver with a mismatched global llmConfig (deepseek) while ZAI_CODING_CN_API_KEY is in env:
    // activeEpoch.spec.model (zai-coding-cn/glm-5.3) must remain authoritative.
    const prevZaiKey = process.env.ZAI_CODING_CN_API_KEY;
    process.env.ZAI_CODING_CN_API_KEY = 'sk-zai-env-test';
    try {
      const delivered = await engine.deliver(slot.slotId, {
        content: 'Verify authoritative session model',
        awaitRun: true,
        llmConfig: {
          provider: 'deepseek',
          model: 'deepseek-reasoner',
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'sk-deepseek-global',
        },
      });
      assert.equal(capturedUrl, `${ZAI_CODING_CN_BASE_URL}/chat/completions`);
      assert.equal(capturedModel, 'glm-5.3');
      assert.equal(selectedCredential, true);
      const reply = delivered.activeEpoch.messages.find((m) => m.role === 'assistant');
      assert.equal(reply?.content, 'GLM Coding Plan OK');
    } finally {
      if (prevZaiKey === undefined) delete process.env.ZAI_CODING_CN_API_KEY;
      else process.env.ZAI_CODING_CN_API_KEY = prevZaiKey;
    }

    // Verify Gateway RPC agents.meta.dshCatalog
    const rpcCatalog = await client.agents.meta.dshCatalog({ provider: 'zai-coding-cn' });
    assert.equal(rpcCatalog.providersCount, 1);
    assert.equal(rpcCatalog.providers[0].id, 'zai-coding-cn');
    assert.equal(rpcCatalog.providers[0].baseUrl, ZAI_CODING_CN_BASE_URL);
  } finally {
    await engine.dispose();
    await gateway.dispose();
    fs.rmSync(vaultRoot, { recursive: true, force: true });
  }
});
