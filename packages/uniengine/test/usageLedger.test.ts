import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DbKernel,
  UsageLedger,
  computeUsageCost,
  UniGateway,
  mountUsageNamespaces,
  createEngineKernels,
  type ModelPricingRates,
} from '../dist/index.js';

describe('LLM Cost & Usage Ledger (UsageLedger)', () => {
  it('computes token cost accurately via computeUsageCost', () => {
    const cost = computeUsageCost(
      {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cacheReadTokens: 2_000_000,
        cacheWriteTokens: 100_000,
      },
      {
        inputPerM: 3.0,
        outputPerM: 15.0,
        cacheReadPerM: 0.3,
        cacheWritePerM: 3.75,
      }
    );
    // 3.0 + 7.5 + 0.6 + 0.375 = 11.475
    assert.equal(cost, 11.475);

    // Zero and negative inputs stay safe
    assert.equal(
      computeUsageCost(
        { inputTokens: -100, outputTokens: 0 },
        { inputPerM: 2, outputPerM: 8, cacheReadPerM: 0, cacheWritePerM: 0 }
      ),
      0
    );
  });

  it('resolves pricing by priority: exact override -> wildcard override -> pi-ai -> built-in defaults', () => {
    const db = new DbKernel({ path: ':memory:' });
    const piAiMap = new Map<string, ModelPricingRates>([
      [
        'openai/gpt-4.1',
        { inputPerM: 1.9, outputPerM: 7.6, cacheReadPerM: 0.45, cacheWritePerM: 0 },
      ],
    ]);
    const ledger = new UsageLedger(db, { piAiPricingMap: piAiMap });

    // 1. pi-ai takes precedence over built-in defaults
    const pPiAi = ledger.resolvePricing('openai', 'gpt-4.1');
    assert.equal(pPiAi.source, 'pi-ai');
    assert.equal(pPiAi.inputPerM, 1.9);

    // 2. Built-in default when not in pi-ai
    const pDefault = ledger.resolvePricing('deepseek', 'deepseek-chat');
    assert.equal(pDefault.source, 'default');
    assert.equal(pDefault.inputPerM, 0.27);
    assert.equal(pDefault.outputPerM, 1.1);

    // 3. Wildcard override beats pi-ai & defaults
    ledger.setPricing({
      key: 'openai/*',
      inputPerM: 1.0,
      outputPerM: 4.0,
      cacheReadPerM: 0.2,
    });
    const pWild = ledger.resolvePricing('openai', 'gpt-4.1');
    assert.equal(pWild.source, 'override');
    assert.equal(pWild.key, 'openai/*');
    assert.equal(pWild.inputPerM, 1.0);

    // 4. Exact override beats wildcard override
    ledger.setPricing({
      key: 'openai/gpt-4.1',
      inputPerM: 0.5,
      outputPerM: 2.0,
    });
    const pExact = ledger.resolvePricing('openai', 'gpt-4.1');
    assert.equal(pExact.source, 'override');
    assert.equal(pExact.key, 'openai/gpt-4.1');
    assert.equal(pExact.inputPerM, 0.5);

    // 5. Deleting exact override falls back to wildcard override
    const del = ledger.deletePricing('openai/gpt-4.1');
    assert.equal(del.deleted, true);
    assert.equal(ledger.resolvePricing('openai', 'gpt-4.1').key, 'openai/*');

    db.close();
  });

  it('recalculates existing ledger costs when pricing overrides are set or deleted', () => {
    const db = new DbKernel({ path: ':memory:' });
    const ledger = new UsageLedger(db);
    const now = Date.UTC(2026, 10, 30, 12, 0, 0);

    const rec = ledger.recordUsage({
      ts: now,
      provider: 'zai-coding-cn',
      modelId: 'glm-5.3',
      inputTokens: 1_000_000,
      outputTokens: 500_000,
    });
    // Default zai-coding-cn/*: 0.5 * 1 + 2.0 * 0.5 = 1.5
    assert.equal(rec.costUsd, 1.5);

    // Set Coding Plan subscription override to $0
    ledger.setPricing({
      key: 'zai-coding-cn/*',
      inputPerM: 0,
      outputPerM: 0,
      cacheReadPerM: 0,
      cacheWritePerM: 0,
    });

    const afterZero = ledger.queryTimeSeries({ range: '7d', groupBy: 'provider', nowMs: now });
    assert.equal(afterZero.summary.totalCostUsd, 0);
    assert.equal(afterZero.breakdown[0].pricing.source, 'override');
    assert.equal(afterZero.breakdown[0].totalCostUsd, 0);

    // Delete override -> restores default cost
    ledger.deletePricing('zai-coding-cn/*');
    const afterRestore = ledger.queryTimeSeries({ range: '7d', groupBy: 'provider', nowMs: now });
    assert.equal(afterRestore.summary.totalCostUsd, 1.5);

    db.close();
  });

  it('buckets time series accurately for 24h, 7d, 30d by total, provider, and model', () => {
    const db = new DbKernel({ path: ':memory:' });
    const ledger = new UsageLedger(db);
    const now = Date.UTC(2026, 10, 30, 15, 30, 0);
    const HOUR = 3_600_000;
    const DAY = 86_400_000;

    // 2 hours ago: deepseek/deepseek-chat
    ledger.recordUsage({
      ts: now - 2 * HOUR,
      provider: 'deepseek',
      modelId: 'deepseek-chat',
      inputTokens: 100_000,
      outputTokens: 50_000,
    });
    // 1 hour ago: anthropic/claude-sonnet-4-5
    ledger.recordUsage({
      ts: now - 1 * HOUR,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      inputTokens: 200_000,
      outputTokens: 100_000,
      cacheReadTokens: 50_000,
    });
    // 3 days ago: openai/gpt-4.1
    ledger.recordUsage({
      ts: now - 3 * DAY,
      provider: 'openai',
      modelId: 'gpt-4.1',
      inputTokens: 500_000,
      outputTokens: 100_000,
    });
    // 15 days ago: deepseek/deepseek-reasoner
    ledger.recordUsage({
      ts: now - 15 * DAY,
      provider: 'deepseek',
      modelId: 'deepseek-reasoner',
      inputTokens: 400_000,
      outputTokens: 200_000,
    });

    // 24h hourly buckets (24 slots), only the 2 recent calls included
    const q24h = ledger.queryTimeSeries({
      range: '24h',
      groupBy: 'total',
      metric: 'tokens',
      nowMs: now,
    });
    assert.equal(q24h.buckets.length, 24);
    assert.equal(q24h.summary.calls, 2);
    assert.equal(q24h.series.length, 1);
    assert.equal(q24h.series[0].key, 'total');
    assert.equal(q24h.series[0].values.reduce((a, b) => a + b, 0), 500_000);

    // 7d daily buckets (7 slots), grouped by provider -> 3 providers
    const q7d = ledger.queryTimeSeries({
      range: '7d',
      groupBy: 'provider',
      metric: 'cost',
      nowMs: now,
    });
    assert.equal(q7d.buckets.length, 7);
    assert.equal(q7d.summary.calls, 3);
    assert.equal(q7d.series.length, 3);
    assert.ok(q7d.series.some((s) => s.key === 'anthropic'));
    assert.ok(q7d.series.some((s) => s.key === 'openai'));
    assert.ok(q7d.series.some((s) => s.key === 'deepseek'));

    // 30d daily buckets (30 slots), grouped by model -> 4 distinct models
    const q30d = ledger.queryTimeSeries({
      range: '30d',
      groupBy: 'model',
      metric: 'cost',
      nowMs: now,
    });
    assert.equal(q30d.buckets.length, 30);
    assert.equal(q30d.summary.calls, 4);
    assert.equal(q30d.series.length, 4);
    assert.equal(q30d.breakdown.length, 4);

    db.close();
  });

  it('backfills historical usage from agent_epochs when ledger is empty', () => {
    const db = new DbKernel({ path: ':memory:' });
    const now = Date.UTC(2026, 10, 30, 10, 0, 0);

    db.sqlExec(`
      CREATE TABLE agent_epochs (
        epoch_id TEXT PRIMARY KEY,
        slot_id TEXT NOT NULL,
        spec_json TEXT,
        usage_json TEXT,
        created_at INTEGER NOT NULL
      )
    `);
    db.sqlExec(
      `INSERT INTO agent_epochs (epoch_id, slot_id, spec_json, usage_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        'ep_hist_1',
        'slot_1',
        JSON.stringify({ provider: 'deepseek', model: 'deepseek-chat' }),
        JSON.stringify({ inputTokens: 100_000, outputTokens: 25_000 }),
        now,
      ]
    );

    const ledger = new UsageLedger(db);
    const count = ledger.backfillIfEmpty();
    assert.equal(count, 1);

    const q = ledger.queryTimeSeries({ range: '7d', groupBy: 'model', nowMs: now });
    assert.equal(q.summary.calls, 1);
    assert.equal(q.summary.inputTokens, 100_000);
    assert.equal(q.summary.outputTokens, 25_000);
    assert.equal(q.breakdown[0].provider, 'deepseek');
    assert.equal(q.breakdown[0].modelId, 'deepseek-chat');

    db.close();
  });

  it('exposes agents.usage.* RPC namespace via UniGateway', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uni-usage-rpc-'));
    const kernels = createEngineKernels({
      dbPath: path.join(tmpDir, 'kernels.db'),
      vaultRoot: tmpDir,
    });
    const gateway = new UniGateway({ services: { kernels } });
    mountUsageNamespaces(gateway);

    try {
      const now = Date.UTC(2026, 10, 30, 14, 0, 0);

      // 1. Record usage via RPC
      const recRes = await gateway.handle({
        id: 'req-1',
        ns: 'agents.usage',
        method: 'record',
        params: {
          ts: now,
          provider: 'anthropic',
          modelId: 'claude-sonnet-4-5',
          inputTokens: 100_000,
          outputTokens: 50_000,
          cacheReadTokens: 20_000,
          durationMs: 1200,
        },
      });
      assert.equal(recRes.ok, true);
      const record = (recRes.result as { record: { costUsd: number; totalTokens: number } }).record;
      assert.equal(record.totalTokens, 170_000);
      assert.ok(record.costUsd > 0);

      // 2. Query via RPC
      const queryRes = await gateway.handle({
        id: 'req-2',
        ns: 'agents.usage',
        method: 'query',
        params: { range: '24h', groupBy: 'model', metric: 'cost', nowMs: now },
      });
      assert.equal(queryRes.ok, true);
      const qData = queryRes.result as {
        buckets: number[];
        series: Array<{ key: string }>;
        summary: { calls: number; totalTokens: number };
      };
      assert.equal(qData.buckets.length, 24);
      assert.equal(qData.summary.calls, 1);
      assert.equal(qData.series[0].key, 'anthropic/claude-sonnet-4-5');

      // 3. Set & Get Pricing via RPC
      const setPriceRes = await gateway.handle({
        id: 'req-3',
        ns: 'agents.usage',
        method: 'setPricing',
        params: {
          key: 'anthropic/claude-sonnet-4-5',
          inputPerM: 2.0,
          outputPerM: 10.0,
          cacheReadPerM: 0.2,
        },
      });
      assert.equal(setPriceRes.ok, true);

      const getPriceRes = await gateway.handle({
        id: 'req-4',
        ns: 'agents.usage',
        method: 'getPricing',
        params: { provider: 'anthropic', modelId: 'claude-sonnet-4-5' },
      });
      assert.equal(getPriceRes.ok, true);
      const pricingData = getPriceRes.result as {
        overrides: Array<{ key: string }>;
        resolved?: { inputPerM: number; source: string };
      };
      assert.equal(pricingData.overrides.length, 1);
      assert.equal(pricingData.resolved?.inputPerM, 2.0);
      assert.equal(pricingData.resolved?.source, 'override');

      // 4. Delete Pricing via RPC
      const delRes = await gateway.handle({
        id: 'req-5',
        ns: 'agents.usage',
        method: 'deletePricing',
        params: { key: 'anthropic/claude-sonnet-4-5' },
      });
      assert.equal(delRes.ok, true);
      assert.equal((delRes.result as { deleted: boolean }).deleted, true);

      // 5. Reject invalid range
      const badRes = await gateway.handle({
        id: 'req-6',
        ns: 'agents.usage',
        method: 'query',
        params: { range: 'invalid-range' },
      });
      assert.equal(badRes.ok, false);
      assert.equal(badRes.error?.code, 'INVALID_PARAMS');
    } finally {
      await gateway.dispose();
      kernels.dispose();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
