import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  SessionMetaEngine,
  UniGateway,
  UniGatewayClient,
  buildDshLlmEnv,
  listDshProviders,
  listDshProvidersSummary,
  normalizeProviderId,
  parseDshCredentialsRefs,
  parseProviderModelRef,
  probeDshProvider,
  resolveProviderBaseUrl,
  resolveProviderCredential,
  setDshCredential,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

async function createTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

// Exercise dynamic model discovery independently of a developer's installed slots.
async function trialCatalog(root: string): Promise<string> {
  const directory = path.join(root,'slots','slot-a','node_modules','@earendil-works',
    'pi-ai','dist','providers','data');
  await fs.mkdir(directory,{recursive:true});
  for (let i=0; i<20; i++) {
    await fs.writeFile(path.join(directory, 'trial-' + i + '.json'),
      JSON.stringify({trial:{chat:{id:'example-' + i, type:'chat'}}}));
  }
  return root;
}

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

describe('DSH Native Provider Catalog, Credentials & Slot-First Execution', () => {
  it('1. listDshProviders discovers 30+ providers with models and sorts configured providers first', async () => {
    const tmpDir = await createTempDir('uni-dsh-creds-');
    try {
      const credPath = path.join(tmpDir, '.credentials.yaml');
      await fs.writeFile(
        credPath,
        [
          'version: 1',
          'refs:',
          '  ZAI_CODING_CN_API_KEY: test-zai-key-12345678',
          '  KIMI_CODING_API_KEY: test-kimi-key-87654321',
          '',
        ].join('\n'),
        'utf8'
      );

      const providers = listDshProviders({
        dshHome: await trialCatalog(tmpDir),
        credentialsPaths: [credPath],
        env: {},
      });

      assert.ok(
        providers.length >= 30,
        `expected 30+ discovered providers from DSH slot, got ${providers.length}`
      );

      const byId = new Map(providers.map((p) => [p.id, p]));
      for (const required of [
        'zai-coding-cn',
        'deepseek',
        'qwen-token-plan-cn',
        'kimi-coding',
        'google',
      ]) {
        const entry = byId.get(required);
        assert.ok(entry, `provider ${required} should be discovered`);
        assert.ok(entry.models.length > 0, `provider ${required} should include models`);
      }

      const zai = byId.get('zai-coding-cn')!;
      assert.equal(zai.defaultBaseURL, 'https://open.bigmodel.cn/api/coding/paas/v4');
      assert.equal(zai.configured, true);
      assert.equal(zai.credentialSource, 'dsh-credentials');
      assert.equal(zai.maskedKey, 'test...5678');
      assert.ok(zai.models.some((m) => m.id === 'glm-4.7'));
      assert.ok(zai.models.some((m) => m.id === 'glm-4.6'));

      const kimi = byId.get('kimi-coding')!;
      assert.equal(kimi.configured, true);
      assert.equal(kimi.credentialSource, 'dsh-credentials');

      // Configured providers must come before unconfigured providers
      const firstUnconfiguredIdx = providers.findIndex((p) => !p.configured);
      assert.ok(firstUnconfiguredIdx >= 2, 'configured providers should be sorted first');
      for (let i = 0; i < firstUnconfiguredIdx; i++) {
        assert.equal(providers[i].configured, true);
      }
      for (let i = firstUnconfiguredIdx; i < providers.length; i++) {
        assert.equal(providers[i].configured, false);
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('2. normalizes provider aliases and provider/modelId references', () => {
    assert.equal(normalizeProviderId('zhipuai-coding-plan'), 'zai-coding-cn');
    assert.equal(normalizeProviderId('zhipu-coding'), 'zai-coding-cn');
    assert.equal(normalizeProviderId('glm-coding'), 'zai-coding-cn');
    assert.equal(normalizeProviderId('zhipu'), 'zai');
    assert.equal(normalizeProviderId('zhipuai'), 'zai');
    assert.equal(normalizeProviderId('kimi'), 'kimi-coding');
    assert.equal(normalizeProviderId('qwen'), 'qwen-token-plan-cn');
    assert.equal(normalizeProviderId('dashscope'), 'qwen-token-plan-cn');
    assert.equal(normalizeProviderId('bailian'), 'qwen-token-plan-cn');
    assert.equal(normalizeProviderId('gemini'), 'google');

    assert.deepEqual(parseProviderModelRef(undefined, 'zhipuai-coding-plan/glm-4.7'), {
      provider: 'zai-coding-cn',
      modelId: 'glm-4.7',
    });
    assert.deepEqual(parseProviderModelRef('zhipuai-coding-plan', 'glm-4.7'), {
      provider: 'zai-coding-cn',
      modelId: 'glm-4.7',
    });
    assert.equal(
      resolveProviderBaseUrl('zhipuai-coding-plan'),
      'https://open.bigmodel.cn/api/coding/paas/v4'
    );
  });

  it('3. safely reads and atomically writes refs: in .credentials.yaml while preserving records:', async () => {
    const tmpDir = await createTempDir('uni-dsh-yaml-');
    try {
      const credPath = path.join(tmpDir, '.credentials.yaml');
      const initialYaml = [
        'version: 1',
        'refs:',
        '  DEEPSEEK_API_KEY: sk-ds-initial-1111',
        '  GOOGLE_API_KEY: ggl-initial-2222',
        'records:',
        '  client-connection/browser-session:',
        '    kind: token',
        '    payload:',
        '      version: 1',
        '      secret: keep-this-record-intact',
        '  deepseek-account-platform/device:',
        '    kind: device',
        '    payload:',
        '      id: dev-0001',
        '',
      ].join('\n');
      await fs.writeFile(credPath, initialYaml, 'utf8');

      // Add a new credential
      const setRes = setDshCredential('ZAI_CODING_CN_API_KEY', 'zai-secret-abcd9999', {
        credentialsPath: credPath,
      });
      assert.equal(setRes.ok, true);
      assert.equal(setRes.envVar, 'ZAI_CODING_CN_API_KEY');
      assert.equal(setRes.configured, true);
      assert.equal(setRes.masked, 'zai-...9999');

      // Update an existing credential
      setDshCredential('DEEPSEEK_API_KEY', 'sk-ds-updated-3333', {
        credentialsPath: credPath,
      });

      const afterUpdate = await fs.readFile(credPath, 'utf8');
      assert.ok(afterUpdate.includes('records:'));
      assert.ok(afterUpdate.includes('keep-this-record-intact'));
      assert.ok(afterUpdate.includes('id: dev-0001'));

      const parsedRefs = parseDshCredentialsRefs(afterUpdate);
      assert.equal(parsedRefs.DEEPSEEK_API_KEY, 'sk-ds-updated-3333');
      assert.equal(parsedRefs.ZAI_CODING_CN_API_KEY, 'zai-secret-abcd9999');
      assert.equal(parsedRefs.GOOGLE_API_KEY, 'ggl-initial-2222');

      // Multi-env fallback checks
      const googleCred = resolveProviderCredential('google', {
        credentialsPaths: [credPath],
        env: {},
      });
      assert.equal(googleCred.configured, true);
      assert.equal(googleCred.source, 'dsh-credentials');
      assert.equal(googleCred.envVar, 'GOOGLE_API_KEY');
      assert.equal(googleCred.masked, 'ggl-...2222');

      // Remove credential when empty string passed
      const rmRes = setDshCredential('ZAI_CODING_CN_API_KEY', '', {
        credentialsPath: credPath,
      });
      assert.equal(rmRes.configured, false);
      assert.equal(rmRes.masked, null);

      const afterRemove = await fs.readFile(credPath, 'utf8');
      const parsedAfterRemove = parseDshCredentialsRefs(afterRemove);
      assert.equal(parsedAfterRemove.ZAI_CODING_CN_API_KEY, undefined);
      assert.equal(parsedAfterRemove.DEEPSEEK_API_KEY, 'sk-ds-updated-3333');
      assert.ok(afterRemove.includes('keep-this-record-intact'));
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('4. metaTransform updates slot model to zai-coding-cn/glm-4.7 and slot-first execution uses zai-coding-cn endpoint', async () => {
    const tmpDir = await createTempDir('uni-dsh-slot-first-');
    try {
      const capturedRequests: Array<{ url: string; body: Record<string, unknown>; auth?: string }> = [];

      const gateway = await UniGateway.createDefault({
        vaultRoot: tmpDir,
        kernelsDbPath: ':memory:',
      });
      const kernels = gateway.services.kernels!;
      const engine = new SessionMetaEngine(kernels, {
        llmTransport: async (url, init) => {
          const parsedBody =
            typeof init.body === 'string'
              ? (JSON.parse(init.body) as Record<string, unknown>)
              : {};
          const authHeader =
            init.headers && typeof init.headers === 'object'
              ? (init.headers as Record<string, string>).Authorization
              : undefined;
          capturedRequests.push({
            url,
            body: parsedBody,
            auth: authHeader,
          });
          return {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              choices: [
                {
                  message: {
                    content: `Reply from ${String(parsedBody.model)}`,
                  },
                },
              ],
            }),
          };
        },
        llmConfig: {
          provider: 'deepseek',
          model: 'deepseek-reasoner',
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'ds-default-fallback-key',
        },
      });
      gateway.services.sessionMeta = engine;
      mountThinClientNamespaces(gateway);

      try {
        await withEnv(
          {
            UNI_DSH_BACKEND: 'builtin',
            UNI_DSH_HOME: await trialCatalog(tmpDir),
            ZAI_CODING_CN_API_KEY: 'zai-env-test-key-4747',
          },
          async () => {
            const client = new UniGatewayClient((req) => gateway.handle(req));

            const spawned = await client.agents.metaSpawnSlot({
              name: 'Model Switch Agent',
              spec: {
                model: {
                  provider: 'deepseek',
                  modelId: 'deepseek-reasoner',
                },
              },
            });

            const slotId = spawned.slot.slotId;
            assert.equal(spawned.epoch.spec.model.provider, 'deepseek');
            assert.equal(spawned.epoch.spec.model.modelId, 'deepseek-reasoner');

            // Transform using alias + provider/modelId string
            const transformed = await client.agents.metaTransform({
              slotId,
              specPatch: {
                model: {
                  provider: 'zhipuai-coding-plan',
                  modelId: 'zai-coding-cn/glm-4.7',
                },
              },
            });

            assert.equal(transformed.activeEpoch.spec.model.provider, 'zai-coding-cn');
            assert.equal(transformed.activeEpoch.spec.model.modelId, 'glm-4.7');

            // Verify persisted slot reflects new model
            const reloaded = await client.agents.metaGetSlot({ slotId });
            assert.equal(reloaded.activeEpoch.spec.model.provider, 'zai-coding-cn');
            assert.equal(reloaded.activeEpoch.spec.model.modelId, 'glm-4.7');

            // Verify resolveEffectiveLlmConfig uses slot-first zai-coding-cn/glm-4.7 even when defaultLlmConfig is deepseek
            const effective = engine.resolveEffectiveLlmConfig(slotId, {
              provider: 'deepseek',
              model: 'deepseek-reasoner',
              baseUrl: 'https://api.deepseek.com/v1',
              apiKey: 'ds-default-fallback-key',
            });
            assert.equal(effective.provider, 'zai-coding-cn');
            assert.equal(effective.modelId, 'glm-4.7');
            assert.equal(effective.baseUrl, 'https://open.bigmodel.cn/api/coding/paas/v4');
            assert.equal(effective.configured, true);
            assert.equal(effective.source, 'env');
            assert.equal(effective.masked, 'zai-...4747');

            // Deliver without overrideSlotModel: MUST execute against zai-coding-cn/glm-4.7!
            await client.agents.metaDeliver({
              slotId,
              content: 'Verify GLM-4.7 execution',
              urgency: 'turn',
              awaitRun: true,
              llmConfig: {
                provider: 'deepseek',
                model: 'deepseek-reasoner',
                baseUrl: 'https://api.deepseek.com/v1',
                apiKey: 'ds-default-fallback-key',
              },
            });

            assert.equal(capturedRequests.length, 1);
            assert.equal(
              capturedRequests[0].url,
              'https://open.bigmodel.cn/api/coding/paas/v4/chat/completions'
            );
            assert.equal(capturedRequests[0].body.model, 'glm-4.7');
            assert.equal(capturedRequests[0].auth, 'Bearer zai-env-test-key-4747');

            // Explicit overrideSlotModel: true should still allow per-turn override
            const overridden = engine.resolveEffectiveLlmConfig(slotId, {
              provider: 'deepseek',
              model: 'deepseek-chat',
              baseUrl: 'https://api.deepseek.com/v1',
              apiKey: 'ds-override-key',
              overrideSlotModel: true,
            });
            assert.equal(overridden.provider, 'deepseek');
            assert.equal(overridden.modelId, 'deepseek-chat');
            assert.equal(overridden.baseUrl, 'https://api.deepseek.com/v1');

            // Gateway RPC agents.dsh.listProviders returns catalog without raw keys
            const rpcList = await client.agents.dsh.listProviders();
            assert.ok(rpcList.providers.length >= 30);
            assert.ok(rpcList.defaultProvider);
            assert.ok(rpcList.defaultModel);
            assert.ok(!JSON.stringify(rpcList).includes('zai-env-test-key-4747'));

            // Gateway RPC agents.dsh.probeProvider reports missing credential cleanly without leaking keys
            const probeUnconfigured = await probeDshProvider({
              providerId: 'xai',
              credentialsPaths: [path.join(tmpDir, 'nonexistent.yaml')],
              env: {},
            });
            assert.equal(probeUnconfigured.ok, false);
            assert.equal(probeUnconfigured.status, 0);
            assert.ok(probeUnconfigured.message.includes('XAI_API_KEY'));

            // buildDshLlmEnv maps zai-coding-cn, qwen-token-plan-cn, kimi-coding, google cleanly
            const zaiEnv = buildDshLlmEnv({
              provider: 'zhipuai-coding-plan',
              modelId: 'glm-4.7',
              apiKey: 'zai-key-1234',
            });
            assert.equal(zaiEnv.ZAI_CODING_CN_API_KEY, 'zai-key-1234');
            assert.equal(zaiEnv.OPENAI_BASE_URL, 'https://open.bigmodel.cn/api/coding/paas/v4');
            assert.equal(zaiEnv.DSH_MODEL, 'zai-coding-cn/glm-4.7');

            const summary = listDshProvidersSummary({
              credentialsPaths: [path.join(tmpDir, 'nonexistent.yaml')],
              env: { ZAI_CODING_CN_API_KEY: 'zai-key-1234' },
            });
            assert.equal(summary.defaultProvider, 'zai-coding-cn');
          }
        );
      } finally {
        await gateway.dispose();
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
