import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DbKernel,
  SessionMetaEngine,
  UsageLedger,
  UniGateway,
  composeSessionSystemPrompt,
  createEngineKernels,
  stripYamlFrontmatter,
  type DshKernelAdapter,
  type SessionMetaUsageRecordedEvent,
  type WebTransport,
} from '../dist/index.js';

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Wave 2A: UsageLedger Backfill + Live Recording + Prompt Composer', () => {
  it('1. usageLedger backfill parses spec.model object and string formats and purges [object Object] rows', () => {
    const db = new DbKernel({ path: ':memory:' });
    const now = Date.UTC(2026, 10, 30, 12, 0, 0);

    db.sqlExec(`
      CREATE TABLE agent_epochs (
        epoch_id TEXT PRIMARY KEY,
        slot_id TEXT NOT NULL,
        spec_json TEXT,
        usage_json TEXT,
        created_at INTEGER NOT NULL
      )
    `);

    // Epoch 1: SessionMetaEngine format where spec.model is an object
    db.sqlExec(
      `INSERT INTO agent_epochs (epoch_id, slot_id, spec_json, usage_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        'ep_obj_1',
        'slot_zai',
        JSON.stringify({
          model: { provider: 'zai-coding-cn', modelId: 'glm-5.3', thinking: 'medium' },
          env: { skills: [], plugins: [], mcpServers: [], tools: [] },
        }),
        JSON.stringify({ promptTokens: 200_000, completionTokens: 50_000, totalTokens: 250_000 }),
        now - 3600_000,
      ]
    );

    // Epoch 2: string "provider/modelId" format
    db.sqlExec(
      `INSERT INTO agent_epochs (epoch_id, slot_id, spec_json, usage_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        'ep_str_2',
        'slot_oai',
        JSON.stringify({ model: 'openai/gpt-4.1' }),
        JSON.stringify({ inputTokens: 100_000, outputTokens: 20_000 }),
        now - 1800_000,
      ]
    );

    // Pre-seed corrupted [object Object] backfill row alongside a valid live row
    const seedLedger = new UsageLedger(db);
    seedLedger.recordUsage({
      id: 'bf_epoch_ep_obj_1',
      ts: now - 3600_000,
      slotId: 'slot_zai',
      provider: 'unknown',
      modelId: '[object Object]',
      inputTokens: 200_000,
      outputTokens: 50_000,
      source: 'backfill:agent_epochs',
    });
    seedLedger.recordUsage({
      id: 'live_row_keep',
      ts: now,
      slotId: 'slot_live',
      provider: 'deepseek',
      modelId: 'deepseek-chat',
      inputTokens: 10_000,
      outputTokens: 5_000,
      source: 'live:webkernel',
    });

    // Re-init UsageLedger: should purge [object Object] and re-backfill cleanly
    const ledger = new UsageLedger(db);
    const corruptedAfterInit = db.sqlQuery<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM llm_usage_ledger WHERE model_id = '[object Object]'`
    );
    assert.equal(corruptedAfterInit[0]?.cnt, 0);

    const inserted = ledger.backfillIfEmpty();
    assert.equal(inserted, 2);

    const q = ledger.queryTimeSeries({ range: '24h', groupBy: 'model', nowMs: now });
    assert.equal(q.summary.calls, 3);
    assert.ok(
      q.breakdown.every((b) => b.modelId !== '[object Object]'),
      'no corrupted [object Object] rows may remain'
    );

    const zaiRow = q.breakdown.find(
      (b) => b.provider === 'zai-coding-cn' && b.modelId === 'glm-5.3'
    );
    assert.ok(zaiRow, 'expected zai-coding-cn/glm-5.3 row');
    assert.equal(zaiRow.inputTokens, 200_000);
    assert.equal(zaiRow.outputTokens, 50_000);

    const oaiRow = q.breakdown.find((b) => b.provider === 'openai' && b.modelId === 'gpt-4.1');
    assert.ok(oaiRow, 'expected openai/gpt-4.1 row');
    assert.equal(oaiRow.inputTokens, 100_000);
    assert.equal(oaiRow.outputTokens, 20_000);

    const liveRow = q.breakdown.find(
      (b) => b.provider === 'deepseek' && b.modelId === 'deepseek-chat'
    );
    assert.ok(liveRow, 'existing live row must be preserved');
    assert.equal(liveRow.inputTokens, 10_000);

    db.close();
  });

  it('2. composeSessionSystemPrompt assembles SYSTEM.md -> SOUL.md -> WORLD.md -> SKILL.md -> baseSystemPrompt in exact order', () => {
    const tmpDir = makeTmpDir('uni-prompt-composer-');
    try {
      const materialsRoot = path.join(tmpDir, 'materials');
      const workspaceRoot = path.join(tmpDir, 'workspace');
      const homeDir = path.join(tmpDir, 'home');

      // Identity with SYSTEM.md, SOUL.md, WORLD.md, plus disabled EXTRA.md
      const identityDir = path.join(materialsRoot, 'Identities', 'research-lead');
      fs.mkdirSync(identityDir, { recursive: true });
      fs.writeFileSync(
        path.join(identityDir, 'identity.json'),
        JSON.stringify(
          {
            id: 'research-lead',
            name: 'Research Lead',
            order: ['SYSTEM.md', 'SOUL.md', 'WORLD.md', 'EXTRA.md'],
            enabledFiles: {
              'SYSTEM.md': true,
              'SOUL.md': true,
              'WORLD.md': true,
              'EXTRA.md': false,
            },
          },
          null,
          2
        ),
        'utf8'
      );
      fs.writeFileSync(path.join(identityDir, 'SYSTEM.md'), 'SYS_PART: Core directives.', 'utf8');
      fs.writeFileSync(path.join(identityDir, 'SOUL.md'), 'SOUL_PART: Concise and rigorous.', 'utf8');
      fs.writeFileSync(path.join(identityDir, 'WORLD.md'), 'WORLD_PART: Union OS context.', 'utf8');
      fs.writeFileSync(path.join(identityDir, 'EXTRA.md'), 'DISABLED_PART: Must not appear.', 'utf8');

      // Skill 1 in Materials Vault (with YAML frontmatter)
      const skill1Dir = path.join(materialsRoot, 'Skills', 'paper-review');
      fs.mkdirSync(skill1Dir, { recursive: true });
      fs.writeFileSync(
        path.join(skill1Dir, 'SKILL.md'),
        [
          '---',
          'name: paper-review',
          'description: Academic review checklist',
          '---',
          'SKILL1_BODY: Check methodology and ablations.',
        ].join('\n'),
        'utf8'
      );

      // Skill 2 in home ~/.agents/skills
      const skill2Dir = path.join(homeDir, '.agents', 'skills', 'code-audit');
      fs.mkdirSync(skill2Dir, { recursive: true });
      fs.writeFileSync(
        path.join(skill2Dir, 'SKILL.md'),
        '---\nname: code-audit\n---\nSKILL2_BODY: Verify invariants.',
        'utf8'
      );

      const composed = composeSessionSystemPrompt({
        materialsRoot,
        workspaceRoot,
        homeDir,
        identityId: 'research-lead',
        skills: ['union-micro-kernel', 'paper-review', 'code-audit', 'nonexistent-skill'],
        baseSystemPrompt: 'BASE_PART: Follow user instructions.',
      });

      const prompt = composed.systemPrompt;
      const idxSys = prompt.indexOf('SYS_PART: Core directives.');
      const idxSoul = prompt.indexOf('SOUL_PART: Concise and rigorous.');
      const idxWorld = prompt.indexOf('WORLD_PART: Union OS context.');
      const idxSkill1 = prompt.indexOf('## Skill: paper-review');
      const idxSkill1Body = prompt.indexOf('SKILL1_BODY: Check methodology and ablations.');
      const idxSkill2 = prompt.indexOf('## Skill: code-audit');
      const idxSkill2Body = prompt.indexOf('SKILL2_BODY: Verify invariants.');
      const idxBase = prompt.indexOf('BASE_PART: Follow user instructions.');

      assert.ok(idxSys >= 0, 'SYSTEM.md included');
      assert.ok(idxSoul > idxSys, 'SOUL.md follows SYSTEM.md');
      assert.ok(idxWorld > idxSoul, 'WORLD.md follows SOUL.md');
      assert.ok(idxSkill1 > idxWorld, 'Skill 1 follows WORLD.md');
      assert.ok(idxSkill1Body > idxSkill1, 'Skill 1 body included');
      assert.ok(idxSkill2 > idxSkill1Body, 'Skill 2 follows Skill 1');
      assert.ok(idxSkill2Body > idxSkill2, 'Skill 2 body included');
      assert.ok(idxBase > idxSkill2Body, 'baseSystemPrompt follows skills');

      assert.equal(prompt.includes('DISABLED_PART'), false, 'disabled fragment omitted');
      assert.equal(prompt.includes('description: Academic review checklist'), false, 'frontmatter stripped');
      assert.equal(prompt.includes('union-micro-kernel'), false, 'placeholder skill skipped');

      assert.deepEqual(
        composed.sources.map((s) => `${s.kind}:${s.id}`),
        [
          'identity:research-lead/SYSTEM.md',
          'identity:research-lead/SOUL.md',
          'identity:research-lead/WORLD.md',
          'skill:paper-review',
          'skill:code-audit',
          'base:systemPrompt',
        ]
      );

      // Verify frontmatter helper directly and bounded skill truncation
      assert.equal(stripYamlFrontmatter('---\na: 1\n---\nhello').trim(), 'hello');
      const bounded = composeSessionSystemPrompt({
        materialsRoot,
        workspaceRoot,
        homeDir,
        skills: ['paper-review'],
        maxSkillChars: 24,
      });
      assert.ok(bounded.systemPrompt.includes('[... truncated]'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('3. SessionMetaEngine wires resolveSystemPrompt and emits onUsageRecorded for both WebKernel SSE and DSH turns', async () => {
    const tmpDir = makeTmpDir('uni-meta-wire-');
    const kernels = createEngineKernels({
      dbPath: path.join(tmpDir, 'kernels.db'),
      vaultRoot: tmpDir,
    });

    try {
      const capturedWebBodies: Array<Record<string, unknown>> = [];
      const capturedDshPrompts: string[] = [];
      const usageEvents: SessionMetaUsageRecordedEvent[] = [];

      const sseTransport: WebTransport = async (url, init) => {
        if (typeof init?.body === 'string') {
          capturedWebBodies.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        const ssePayload = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello from WebKernel' } }] })}`,
          '',
          `data: ${JSON.stringify({
            choices: [],
            usage: { prompt_tokens: 320, completion_tokens: 80, total_tokens: 400 },
          })}`,
          '',
          'data: [DONE]',
          '',
        ].join('\n');
        return new Response(ssePayload, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      };

      // Part A: WebKernel SSE turn
      const webEngine = new SessionMetaEngine(kernels, {
        mockMode: false,
        llmTransport: sseTransport,
        resolveSystemPrompt: (spec) =>
          `COMPOSED_IDENTITY::${spec.env.identityId ?? 'none'}::${spec.systemPrompt ?? ''}`,
        onUsageRecorded: (ev) => usageEvents.push(ev),
      });

      const webSlot = webEngine.spawnSlot({
        name: 'web-worker',
        spec: {
          model: { provider: 'deepseek', modelId: 'deepseek-chat' },
          env: { identityId: 'coder-v1', skills: ['paper-review'] },
          systemPrompt: 'Base web prompt',
        },
      });

      await webEngine.deliver(webSlot.slot.slotId, {
        content: 'Ping WebKernel',
        awaitRun: true,
        llmConfig: { baseUrl: 'https://mock.local/v1', apiKey: 'test-key' },
      });

      assert.equal(capturedWebBodies.length, 1);
      const sentMessages = capturedWebBodies[0]?.messages as Array<{ role: string; content: string }>;
      assert.equal(sentMessages[0]?.role, 'system');
      assert.equal(sentMessages[0]?.content, 'COMPOSED_IDENTITY::coder-v1::Base web prompt');

      assert.equal(usageEvents.length, 1);
      assert.equal(usageEvents[0]?.slotId, webSlot.slot.slotId);
      assert.equal(usageEvents[0]?.provider, 'deepseek');
      assert.equal(usageEvents[0]?.modelId, 'deepseek-chat');
      assert.equal(usageEvents[0]?.inputTokens, 320);
      assert.equal(usageEvents[0]?.outputTokens, 80);
      assert.equal(usageEvents[0]?.source, 'live:webkernel');

      // Part B: DSH turn
      const mockSlotManager = {
        resolveDshHome: () => tmpDir,
        getStatus: () => ({
          engine: 'dsh-micro-kernel',
          activeSlot: 'slot-a',
          profile: 'union-micro-kernel',
          dshHome: tmpDir,
          binaryPath: '/mock/dsh',
          healthy: true,
          slots: {},
          lastProbeAt: Date.now(),
        }),
      };
      const mockDshAdapter = {
        getSlotManager: () => mockSlotManager,
        executeTurn: async (input: { systemPrompt?: string }) => {
          capturedDshPrompts.push(input.systemPrompt ?? '');
          return {
            thinkingText: '',
            text: 'Hello from DSH',
            toolCalls: [],
            usage: { inputTokens: 150, outputTokens: 45, cacheReadTokens: 20, totalTokens: 215 },
            exitCode: 0,
          };
        },
      } as unknown as DshKernelAdapter;

      const dshEngine = new SessionMetaEngine(kernels, {
        mockMode: false,
        dshSlotManager: mockSlotManager as unknown as ConstructorParameters<typeof SessionMetaEngine>[1]['dshSlotManager'],
        dshAdapter: mockDshAdapter,
        resolveSystemPrompt: (spec) =>
          `COMPOSED_DSH::${spec.env.identityId ?? 'none'}::${spec.systemPrompt ?? ''}`,
        onUsageRecorded: (ev) => usageEvents.push(ev),
      });

      const dshSlot = dshEngine.spawnSlot({
        name: 'dsh-worker',
        spec: {
          model: { provider: 'zai-coding-cn', modelId: 'glm-5.3' },
          env: { identityId: 'dsh-id-1' },
          systemPrompt: 'Base DSH prompt',
        },
      });

      await dshEngine.deliver(dshSlot.slot.slotId, {
        content: 'Ping DSH',
        awaitRun: true,
      });

      assert.equal(capturedDshPrompts.length, 1);
      assert.equal(capturedDshPrompts[0], 'COMPOSED_DSH::dsh-id-1::Base DSH prompt');

      assert.equal(usageEvents.length, 2);
      assert.equal(usageEvents[1]?.slotId, dshSlot.slot.slotId);
      assert.equal(usageEvents[1]?.provider, 'zai-coding-cn');
      assert.equal(usageEvents[1]?.modelId, 'glm-5.3');
      assert.equal(usageEvents[1]?.inputTokens, 150);
      assert.equal(usageEvents[1]?.outputTokens, 45);
      assert.equal(usageEvents[1]?.cacheReadTokens, 20);
      assert.equal(usageEvents[1]?.source, 'live:dsh');
    } finally {
      kernels.dispose();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('4. UniGateway wires live usage recording to UsageLedger and exposes agents.meta.previewPrompt RPC', async () => {
    const tmpDir = makeTmpDir('uni-gateway-wave2a-');
    const materialsRoot = path.join(tmpDir, 'materials');
    const workspaceRoot = path.join(tmpDir, 'workspace');
    fs.mkdirSync(path.join(materialsRoot, 'Identities', 'alpha'), { recursive: true });
    fs.writeFileSync(
      path.join(materialsRoot, 'Identities', 'alpha', 'SYSTEM.md'),
      'ALPHA_SYSTEM_PROMPT',
      'utf8'
    );
    fs.mkdirSync(path.join(materialsRoot, 'Skills', 'demo-skill'), { recursive: true });
    fs.writeFileSync(
      path.join(materialsRoot, 'Skills', 'demo-skill', 'SKILL.md'),
      '---\nname: demo-skill\n---\nDEMO_SKILL_CONTENT',
      'utf8'
    );
    fs.mkdirSync(workspaceRoot, { recursive: true });

    const kernels = createEngineKernels({
      dbPath: path.join(tmpDir, 'kernels.db'),
      vaultRoot: workspaceRoot,
    });

    const sseTransport: WebTransport = async () =>
      new Response(
        [
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Gateway live reply' } }] })}`,
          '',
          `data: ${JSON.stringify({
            choices: [],
            usage: { prompt_tokens: 500, completion_tokens: 120, total_tokens: 620 },
          })}`,
          '',
          'data: [DONE]',
          '',
        ].join('\n'),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );

    const sessionMeta = new SessionMetaEngine(kernels, {
      mockMode: false,
      llmTransport: sseTransport,
    });

    const gateway = await UniGateway.createDefault({
      vaultRoot: workspaceRoot,
      materialsRoot,
      kernels,
      sessionMeta,
    });

    try {
      // 1. Test agents.meta.previewPrompt RPC
      const previewRes = await gateway.handle({
        id: 'req-preview',
        ns: 'agents.meta',
        method: 'previewPrompt',
        params: {
          identityId: 'alpha',
          skills: ['demo-skill'],
          systemPrompt: 'EXTRA_BASE',
        },
      });
      assert.equal(previewRes.ok, true);
      const preview = previewRes.result as {
        systemPrompt: string;
        sources: Array<{ kind: string; id: string }>;
      };
      assert.ok(preview.systemPrompt.includes('ALPHA_SYSTEM_PROMPT'));
      assert.ok(preview.systemPrompt.includes('## Skill: demo-skill'));
      assert.ok(preview.systemPrompt.includes('DEMO_SKILL_CONTENT'));
      assert.ok(preview.systemPrompt.includes('EXTRA_BASE'));
      assert.equal(preview.sources.length, 3);

      // 2. Test live LLM turn automatically records into UsageLedger via agents.usage.query
      const spawned = sessionMeta.spawnSlot({
        name: 'gw-worker',
        spec: {
          model: { provider: 'deepseek', modelId: 'deepseek-chat' },
        },
      });
      await sessionMeta.deliver(spawned.slot.slotId, {
        content: 'Run live turn',
        awaitRun: true,
        llmConfig: { baseUrl: 'https://mock.local/v1', apiKey: 'test-key' },
      });

      const usageRes = await gateway.handle({
        id: 'req-usage',
        ns: 'agents.usage',
        method: 'query',
        params: { range: '24h', groupBy: 'model', metric: 'tokens' },
      });
      assert.equal(usageRes.ok, true);
      const usageData = usageRes.result as {
        summary: { calls: number; inputTokens: number; outputTokens: number };
        breakdown: Array<{ provider: string; modelId: string }>;
      };
      assert.equal(usageData.summary.calls, 1);
      assert.equal(usageData.summary.inputTokens, 500);
      assert.equal(usageData.summary.outputTokens, 120);
      assert.equal(usageData.breakdown[0]?.provider, 'deepseek');
      assert.equal(usageData.breakdown[0]?.modelId, 'deepseek-chat');
    } finally {
      await gateway.dispose();
      kernels.dispose();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('5. sessionMeta.ts maintains strict zero-bare-node:fs and zero-bare-fetch boundary', () => {
    const srcPath = path.resolve(
      path.dirname(new URL(import.meta.url).pathname),
      '../src/agents/sessionMeta.ts'
    );
    const source = fs.readFileSync(srcPath, 'utf8');
    assert.ok(
      !/from\s+['"]node:fs(?:\/promises)?['"]|require\(['"]node:fs/.test(source),
      'sessionMeta.ts must NOT import node:fs or node:fs/promises'
    );
    assert.ok(
      !/\b(?:globalThis\.)?fetch\s*\(/.test(source),
      'sessionMeta.ts must NOT call bare fetch()'
    );
  });
});
