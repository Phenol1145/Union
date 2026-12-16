/**
 * UniEngine Gateway - LLM Usage & Cost Ledger RPC Namespace (`agents.usage.*`)
 *
 * Methods:
 * - `agents.usage.query`
 * - `agents.usage.record`
 * - `agents.usage.getPricing`
 * - `agents.usage.setPricing`
 * - `agents.usage.deletePricing`
 */
import {
  UsageLedger,
  type HistoricalTelemetryFallbackSession,
  type ModelPricing,
  type PricingSnapshot,
  type UsageGroupBy,
  type UsageLedgerRecord,
  type UsageMetric,
  type UsageQueryResult,
  type UsageRange,
} from '../agents/usageLedger.js';
import { DbKernel, type IDbKernel } from '../kernels/db/index.js';
import { GatewayError, type UniGateway } from './index.js';

function reqStr(p: Record<string, unknown>, key: string): string {
  const v = p[key];
  if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  throw GatewayError.invalidParams(`Parameter \`${key}\` must be a non-empty string`);
}

function optStr(p: Record<string, unknown>, key: string): string | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a string`);
  }
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optNum(p: Record<string, unknown>, key: string): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a finite number`);
  }
  return v;
}

function reqNum(p: Record<string, unknown>, key: string): number {
  const v = p[key];
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  throw GatewayError.invalidParams(`Parameter \`${key}\` must be a non-negative number`);
}

function mapErr(e: unknown): GatewayError {
  if (e instanceof GatewayError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  if (/invalid/i.test(msg)) return GatewayError.invalidParams(msg);
  return GatewayError.internal(msg);
}

/**
 * Mount `agents.usage.*` RPC namespace on a `UniGateway`.
 * Automatically binds to the active `gateway.services.kernels.db` (following `vault.switchVault`),
 * with an in-memory `DbKernel` fallback when the gateway is created in lightweight mode.
 */
export function mountUsageNamespaces(gateway: UniGateway): void {
  let cachedLedger: UsageLedger | null = null;
  let cachedDb: IDbKernel | null = null;
  let fallbackDb: DbKernel | null = null;

  const getLedger = (): UsageLedger => {
    const activeDb = gateway.services.kernels?.db;
    if (activeDb && !activeDb.isClosed()) {
      if (!cachedLedger || cachedDb !== activeDb) {
        cachedLedger = new UsageLedger(activeDb);
        cachedDb = activeDb;
      }
      return cachedLedger;
    }
    if (!fallbackDb || fallbackDb.isClosed()) {
      fallbackDb = new DbKernel({ path: ':memory:' });
    }
    if (!cachedLedger || cachedDb !== fallbackDb) {
      cachedLedger = new UsageLedger(fallbackDb);
      cachedDb = fallbackDb;
    }
    return cachedLedger;
  };

  gateway.onDispose(() => {
    cachedLedger = null;
    cachedDb = null;
    fallbackDb?.close();
    fallbackDb = null;
  });

  const collectTelemetryFallback = (): HistoricalTelemetryFallbackSession[] => {
    const agentsSvc = gateway.services.agents;
    if (!agentsSvc || typeof agentsSvc.getTelemetry !== 'function') return [];
    try {
      return (agentsSvc.getTelemetry().sessions ?? []).map((s) => ({
        agentId: s.agentId,
        startedAtMs: s.startedAtMs,
        lastActiveMs: s.lastActiveMs,
        totalTokens: s.totalTokens,
      }));
    } catch {
      return [];
    }
  };

  gateway.registerNamespace('agents.usage', {
    query: async (p): Promise<UsageQueryResult> => {
      try {
        const ledger = getLedger();
        await ledger.ensurePiAiPricingLoaded();
        ledger.backfillIfEmpty(collectTelemetryFallback());

        const rawRange = optStr(p, 'range');
        let range: UsageRange | undefined;
        if (rawRange !== undefined) {
          if (rawRange !== '24h' && rawRange !== '7d' && rawRange !== '30d' && rawRange !== 'all') {
            throw GatewayError.invalidParams(
              `Parameter \`range\` must be 24h | 7d | 30d | all, got: ${rawRange}`
            );
          }
          range = rawRange;
        }

        const rawGroupBy = optStr(p, 'groupBy');
        let groupBy: UsageGroupBy | undefined;
        if (rawGroupBy !== undefined) {
          if (rawGroupBy !== 'total' && rawGroupBy !== 'provider' && rawGroupBy !== 'model') {
            throw GatewayError.invalidParams(
              `Parameter \`groupBy\` must be total | provider | model, got: ${rawGroupBy}`
            );
          }
          groupBy = rawGroupBy;
        }

        const rawMetric = optStr(p, 'metric');
        let metric: UsageMetric | undefined;
        if (rawMetric !== undefined) {
          if (rawMetric !== 'cost' && rawMetric !== 'tokens') {
            throw GatewayError.invalidParams(
              `Parameter \`metric\` must be cost | tokens, got: ${rawMetric}`
            );
          }
          metric = rawMetric;
        }

        return ledger.queryTimeSeries({
          range,
          groupBy,
          metric,
          provider: optStr(p, 'provider'),
          modelId: optStr(p, 'modelId'),
          nowMs: optNum(p, 'nowMs'),
        });
      } catch (e) {
        throw mapErr(e);
      }
    },

    record: async (p): Promise<{ record: UsageLedgerRecord }> => {
      try {
        const ledger = getLedger();
        await ledger.ensurePiAiPricingLoaded();
        const provider = reqStr(p, 'provider');
        const modelId = reqStr(p, 'modelId');
        const record = ledger.recordUsage({
          id: optStr(p, 'id'),
          ts: optNum(p, 'ts'),
          slotId: optStr(p, 'slotId') ?? null,
          provider,
          modelId,
          inputTokens: optNum(p, 'inputTokens'),
          outputTokens: optNum(p, 'outputTokens'),
          cacheReadTokens: optNum(p, 'cacheReadTokens'),
          cacheWriteTokens: optNum(p, 'cacheWriteTokens'),
          totalTokens: optNum(p, 'totalTokens'),
          costUsd: optNum(p, 'costUsd'),
          durationMs: optNum(p, 'durationMs'),
          source: optStr(p, 'source'),
        });
        return { record };
      } catch (e) {
        throw mapErr(e);
      }
    },

    getPricing: async (p): Promise<PricingSnapshot> => {
      try {
        const ledger = getLedger();
        await ledger.ensurePiAiPricingLoaded();
        return ledger.getPricingSnapshot(optStr(p, 'provider'), optStr(p, 'modelId'));
      } catch (e) {
        throw mapErr(e);
      }
    },

    setPricing: async (p): Promise<{ pricing: ModelPricing }> => {
      try {
        const ledger = getLedger();
        await ledger.ensurePiAiPricingLoaded();
        const pricing = ledger.setPricing({
          key: reqStr(p, 'key'),
          inputPerM: reqNum(p, 'inputPerM'),
          outputPerM: reqNum(p, 'outputPerM'),
          cacheReadPerM: optNum(p, 'cacheReadPerM'),
          cacheWritePerM: optNum(p, 'cacheWritePerM'),
          currency: optStr(p, 'currency'),
        });
        return { pricing };
      } catch (e) {
        throw mapErr(e);
      }
    },

    deletePricing: async (p): Promise<{ deleted: boolean; key: string }> => {
      try {
        const ledger = getLedger();
        await ledger.ensurePiAiPricingLoaded();
        return ledger.deletePricing(reqStr(p, 'key'));
      } catch (e) {
        throw mapErr(e);
      }
    },
  });
}
