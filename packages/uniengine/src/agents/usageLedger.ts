/**
 * UniEngine - LLM Usage & Cost Ledger Engine
 *
 * Tracks per-call LLM token consumption and USD cost in SQLite (`DbKernel`),
 * resolves model pricing via `llm_pricing_overrides` -> `@earendil-works/pi-ai`
 * built-in model cost -> built-in provider defaults, and provides time-series
 * bucketing and provider/model breakdown queries.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { IDbKernel } from '../kernels/db/index.js';
import { normalizeDshProviderId } from './dshCatalog.js';

export type UsageRange = '24h' | '7d' | '30d' | 'all';
export type UsageGroupBy = 'total' | 'provider' | 'model';
export type UsageMetric = 'cost' | 'tokens';

export interface TokenUsageCounts {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface ModelPricingRates {
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
  currency?: string;
}

export interface ModelPricing extends ModelPricingRates {
  key: string;
  currency: string;
  source: 'override' | 'pi-ai' | 'default';
  updatedAt?: number;
}

export interface UsageRecordInput {
  id?: string;
  ts?: number;
  slotId?: string | null;
  provider: string;
  modelId: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  costUsd?: number;
  durationMs?: number;
  source?: string;
}

export interface UsageLedgerRecord {
  id: string;
  ts: number;
  slotId: string | null;
  provider: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number;
  durationMs: number;
  source: string;
}

export interface UsageQueryInput {
  range?: UsageRange;
  groupBy?: UsageGroupBy;
  metric?: UsageMetric;
  provider?: string;
  modelId?: string;
  nowMs?: number;
}

export interface UsageSeriesItem {
  key: string;
  label: string;
  provider?: string;
  modelId?: string;
  values: number[];
  totalCostUsd: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  calls: number;
}

export interface UsageBreakdownRow {
  key: string;
  provider: string;
  modelId: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  totalCostUsd: number;
  pricing: ModelPricing;
}

export interface UsageSummary {
  totalCostUsd: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  calls: number;
}

export interface UsageQueryResult {
  range: UsageRange;
  groupBy: UsageGroupBy;
  metric: UsageMetric;
  bucketSizeMs: number;
  buckets: number[];
  series: UsageSeriesItem[];
  breakdown: UsageBreakdownRow[];
  summary: UsageSummary;
}

export interface SetPricingInput {
  key: string;
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM?: number;
  cacheWritePerM?: number;
  currency?: string;
}

export interface PricingSnapshot {
  overrides: ModelPricing[];
  defaults: ModelPricing[];
  resolved?: ModelPricing;
}

export interface HistoricalTelemetryFallbackSession {
  agentId: string;
  startedAtMs?: number;
  lastActiveMs?: number;
  provider?: string;
  modelId?: string;
  totalTokens?: { input?: number; output?: number; total?: number };
}

export interface UsageLedgerOptions {
  dshHome?: string;
  piAiPricingMap?: Map<string, ModelPricingRates>;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const USAGE_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS llm_usage_ledger (
    id TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    slot_id TEXT,
    provider TEXT NOT NULL,
    model_id TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    source TEXT DEFAULT 'live'
  )`,
  `CREATE INDEX IF NOT EXISTS idx_llm_usage_ledger_ts ON llm_usage_ledger(ts)`,
  `CREATE INDEX IF NOT EXISTS idx_llm_usage_ledger_provider ON llm_usage_ledger(provider)`,
  `CREATE INDEX IF NOT EXISTS idx_llm_usage_ledger_model ON llm_usage_ledger(model_id)`,
  `CREATE TABLE IF NOT EXISTS llm_pricing_overrides (
    key TEXT PRIMARY KEY,
    input_per_m REAL NOT NULL,
    output_per_m REAL NOT NULL,
    cache_read_per_m REAL NOT NULL DEFAULT 0,
    cache_write_per_m REAL NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    updated_at INTEGER NOT NULL
  )`,
];

/** Built-in fallback pricing table (USD per 1M tokens). */
export const DEFAULT_MODEL_PRICING: Readonly<Record<string, ModelPricingRates>> = {
  'deepseek/deepseek-chat': { inputPerM: 0.27, outputPerM: 1.1, cacheReadPerM: 0.07, cacheWritePerM: 0 },
  'deepseek/deepseek-reasoner': { inputPerM: 0.55, outputPerM: 2.19, cacheReadPerM: 0.14, cacheWritePerM: 0 },
  'deepseek/*': { inputPerM: 0.27, outputPerM: 1.1, cacheReadPerM: 0.07, cacheWritePerM: 0 },

  'zai-coding-cn/*': { inputPerM: 0.5, outputPerM: 2.0, cacheReadPerM: 0.1, cacheWritePerM: 0 },
  'zai/*': { inputPerM: 0.5, outputPerM: 2.0, cacheReadPerM: 0.1, cacheWritePerM: 0 },

  'anthropic/claude-sonnet-4-5': { inputPerM: 3.0, outputPerM: 15.0, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },
  'anthropic/claude-sonnet-4': { inputPerM: 3.0, outputPerM: 15.0, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },
  'anthropic/claude-opus-4-1': { inputPerM: 15.0, outputPerM: 75.0, cacheReadPerM: 1.5, cacheWritePerM: 18.75 },
  'anthropic/claude-opus-4': { inputPerM: 15.0, outputPerM: 75.0, cacheReadPerM: 1.5, cacheWritePerM: 18.75 },
  'anthropic/claude-haiku-3-5': { inputPerM: 0.8, outputPerM: 4.0, cacheReadPerM: 0.08, cacheWritePerM: 1.0 },
  'anthropic/*': { inputPerM: 3.0, outputPerM: 15.0, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },

  'openai/gpt-4.1': { inputPerM: 2.0, outputPerM: 8.0, cacheReadPerM: 0.5, cacheWritePerM: 0 },
  'openai/gpt-4o': { inputPerM: 2.5, outputPerM: 10.0, cacheReadPerM: 1.25, cacheWritePerM: 0 },
  'openai/gpt-4o-mini': { inputPerM: 0.15, outputPerM: 0.6, cacheReadPerM: 0.075, cacheWritePerM: 0 },
  'openai/o3': { inputPerM: 2.0, outputPerM: 8.0, cacheReadPerM: 0.5, cacheWritePerM: 0 },
  'openai/*': { inputPerM: 2.5, outputPerM: 10.0, cacheReadPerM: 1.25, cacheWritePerM: 0 },

  'google/gemini-2.5-pro': { inputPerM: 1.25, outputPerM: 10.0, cacheReadPerM: 0.31, cacheWritePerM: 0 },
  'google/gemini-2.5-flash': { inputPerM: 0.15, outputPerM: 0.6, cacheReadPerM: 0.0375, cacheWritePerM: 0 },
  'google/*': { inputPerM: 0.5, outputPerM: 2.0, cacheReadPerM: 0.125, cacheWritePerM: 0 },

  'qwen-token-plan-cn/*': { inputPerM: 0.4, outputPerM: 1.6, cacheReadPerM: 0.08, cacheWritePerM: 0 },
  'kimi-coding/*': { inputPerM: 0.6, outputPerM: 2.5, cacheReadPerM: 0.15, cacheWritePerM: 0 },
  'openrouter/*': { inputPerM: 2.0, outputPerM: 8.0, cacheReadPerM: 0.5, cacheWritePerM: 0 },
};

const FALLBACK_UNKNOWN_PRICING: ModelPricingRates = {
  inputPerM: 1.0,
  outputPerM: 3.0,
  cacheReadPerM: 0.25,
  cacheWritePerM: 0,
};

/** Pure helper: compute USD cost from token counts and per-1M-token rates. */
export function computeUsageCost(tokens: TokenUsageCounts, pricing: ModelPricingRates): number {
  const input = Math.max(0, Number(tokens.inputTokens) || 0);
  const output = Math.max(0, Number(tokens.outputTokens) || 0);
  const cacheRead = Math.max(0, Number(tokens.cacheReadTokens) || 0);
  const cacheWrite = Math.max(0, Number(tokens.cacheWriteTokens) || 0);

  const inputRate = Math.max(0, Number(pricing.inputPerM) || 0);
  const outputRate = Math.max(0, Number(pricing.outputPerM) || 0);
  const cacheReadRate = Math.max(0, Number(pricing.cacheReadPerM) || 0);
  const cacheWriteRate = Math.max(0, Number(pricing.cacheWritePerM) || 0);

  const raw =
    (input * inputRate +
      output * outputRate +
      cacheRead * cacheReadRate +
      cacheWrite * cacheWriteRate) /
    1_000_000;

  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.round(raw * 1e8) / 1e8;
}

export function normalizePricingKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx <= 0) {
    const prov = normalizeDshProviderId(trimmed);
    return prov ? `${prov}/*` : '';
  }
  const provider = normalizeDshProviderId(trimmed.slice(0, slashIdx));
  const model = trimmed.slice(slashIdx + 1).trim();
  if (!provider || !model) return '';
  return `${provider}/${model}`;
}

function roundUsd(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  return Math.round(val * 1e8) / 1e8;
}

function floorToBucket(ts: number, bucketSizeMs: number): number {
  return Math.floor(ts / bucketSizeMs) * bucketSizeMs;
}

function safeInt(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function safeRate(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 1e6) / 1e6;
}

function cleanModelField(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed || trimmed === '[object Object]') return '';
  return trimmed;
}

function splitProviderModelString(raw: string): { provider: string; modelId: string } {
  const trimmed = cleanModelField(raw);
  if (!trimmed) return { provider: '', modelId: '' };
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx > 0) {
    return {
      provider: trimmed.slice(0, slashIdx).trim(),
      modelId: trimmed.slice(slashIdx + 1).trim(),
    };
  }
  return { provider: '', modelId: trimmed };
}

/**
 * Parse `{ provider, modelId }` from a historical `agent_epochs.spec_json` + `usage_json`.
 * Handles both `spec.model` object (`{ provider, modelId }`) and string (`"provider/modelId"` or `"modelId"`).
 */
export function parseEpochModelSpec(
  spec: Record<string, unknown>,
  usage: Record<string, unknown> = {}
): { provider: string; modelId: string } {
  const modelCfg =
    spec.modelConfig && typeof spec.modelConfig === 'object' && !Array.isArray(spec.modelConfig)
      ? (spec.modelConfig as Record<string, unknown>)
      : {};

  let objProvider = '';
  let objModelId = '';
  let strProvider = '';
  let strModelId = '';

  const rawModel = spec.model;
  if (rawModel && typeof rawModel === 'object' && !Array.isArray(rawModel)) {
    const mObj = rawModel as Record<string, unknown>;
    objProvider = cleanModelField(mObj.provider);
    const rawObjModel = cleanModelField(mObj.modelId ?? mObj.id ?? mObj.model);
    if (rawObjModel) {
      const split = splitProviderModelString(rawObjModel);
      if (!objProvider && split.provider) {
        objProvider = split.provider;
      }
      objModelId = split.modelId || rawObjModel;
    }
  } else if (typeof rawModel === 'string') {
    const split = splitProviderModelString(rawModel);
    strProvider = split.provider;
    strModelId = split.modelId;
  }

  const specProvider = cleanModelField(spec.provider);
  const cfgProvider = cleanModelField(modelCfg.provider);
  const usageProvider = cleanModelField(usage.provider);

  const specModelSplit = splitProviderModelString(cleanModelField(spec.modelId));
  const cfgModelSplit = splitProviderModelString(cleanModelField(modelCfg.modelId ?? modelCfg.model));
  const usageModelSplit = splitProviderModelString(cleanModelField(usage.modelId ?? usage.model));

  const provider =
    objProvider ||
    specProvider ||
    cfgProvider ||
    strProvider ||
    specModelSplit.provider ||
    cfgModelSplit.provider ||
    usageProvider ||
    usageModelSplit.provider ||
    'unknown';

  const modelId =
    objModelId ||
    strModelId ||
    specModelSplit.modelId ||
    cfgModelSplit.modelId ||
    usageModelSplit.modelId ||
    'unknown';

  return { provider, modelId };
}

interface PiAiCostRaw {
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
}

interface PiAiModelRaw {
  id?: unknown;
  cost?: PiAiCostRaw;
}

interface PiAiAllModule {
  getBuiltinProviders?: () => unknown;
  getBuiltinModels?: (providerId: string) => unknown;
}

let cachedPiAiPricing: { key: string; map: Map<string, ModelPricingRates> } | null = null;

function resolvePiAiAllPath(dshHomeOverride?: string): string | null {
  const dshHome = dshHomeOverride?.trim()
    ? path.resolve(dshHomeOverride.trim())
    : process.env.UNI_DSH_HOME?.trim()
      ? path.resolve(process.env.UNI_DSH_HOME.trim())
      : path.join(os.homedir(), '.union', 'dsh');
  let activeSlot = 'slot-a';
  try {
    const activeFile = path.join(dshHome, 'active-slot.json');
    if (fs.existsSync(activeFile)) {
      const parsed = JSON.parse(fs.readFileSync(activeFile, 'utf8')) as { activeSlot?: unknown };
      if (parsed?.activeSlot === 'slot-a' || parsed?.activeSlot === 'slot-b') {
        activeSlot = parsed.activeSlot;
      }
    }
  } catch {
    activeSlot = 'slot-a';
  }
  const candidate = path.join(
    dshHome,
    'slots',
    activeSlot,
    'node_modules',
    '@earendil-works',
    'pi-ai',
    'dist',
    'providers',
    'all.js'
  );
  return fs.existsSync(candidate) ? candidate : null;
}

/** Dynamically load per-model pricing from `@earendil-works/pi-ai` if installed in active DSH slot. */
export async function loadPiAiModelPricing(dshHome?: string): Promise<Map<string, ModelPricingRates>> {
  const allJsPath = resolvePiAiAllPath(dshHome);
  if (!allJsPath) return new Map();

  let cacheKey = allJsPath;
  try {
    const st = fs.statSync(allJsPath);
    cacheKey = `${allJsPath}|${st.mtimeMs}|${st.size}`;
  } catch {
    cacheKey = allJsPath;
  }

  if (cachedPiAiPricing && cachedPiAiPricing.key === cacheKey) {
    return cachedPiAiPricing.map;
  }

  const map = new Map<string, ModelPricingRates>();
  try {
    const mod = (await import(pathToFileURL(allJsPath).href)) as PiAiAllModule;
    const providers =
      typeof mod.getBuiltinProviders === 'function' ? mod.getBuiltinProviders() : [];
    if (Array.isArray(providers)) {
      for (const rawPid of providers) {
        if (typeof rawPid !== 'string' || !rawPid.trim()) continue;
        const pid = normalizeDshProviderId(rawPid);
        const models =
          typeof mod.getBuiltinModels === 'function' ? mod.getBuiltinModels(rawPid) : [];
        if (!Array.isArray(models)) continue;
        for (const rawModel of models as PiAiModelRaw[]) {
          if (!rawModel || typeof rawModel.id !== 'string' || !rawModel.id.trim()) continue;
          const cost = rawModel.cost;
          if (!cost || typeof cost !== 'object') continue;
          const inputPerM = Number(cost.input);
          const outputPerM = Number(cost.output);
          if (!Number.isFinite(inputPerM) && !Number.isFinite(outputPerM)) continue;
          map.set(`${pid}/${rawModel.id.trim()}`, {
            inputPerM: Number.isFinite(inputPerM) && inputPerM >= 0 ? inputPerM : 0,
            outputPerM: Number.isFinite(outputPerM) && outputPerM >= 0 ? outputPerM : 0,
            cacheReadPerM:
              Number.isFinite(Number(cost.cacheRead)) && Number(cost.cacheRead) >= 0
                ? Number(cost.cacheRead)
                : 0,
            cacheWritePerM:
              Number.isFinite(Number(cost.cacheWrite)) && Number(cost.cacheWrite) >= 0
                ? Number(cost.cacheWrite)
                : 0,
          });
        }
      }
    }
  } catch {
    // Graceful fallback when pi-ai cannot be imported
  }

  cachedPiAiPricing = { key: cacheKey, map };
  return map;
}

interface LedgerRowSql {
  id: string;
  ts: number;
  slot_id: string | null;
  provider: string;
  model_id: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  total_tokens: number;
  cost_usd: number;
  duration_ms: number;
  source: string | null;
}

interface PricingOverrideRowSql {
  key: string;
  input_per_m: number;
  output_per_m: number;
  cache_read_per_m: number;
  cache_write_per_m: number;
  currency: string;
  updated_at: number;
}

export class UsageLedger {
  private readonly db: IDbKernel;
  private readonly dshHome?: string;
  private piAiPricingMap: Map<string, ModelPricingRates>;
  private piAiLoaded = false;
  private backfillAttempted = false;
  private purgedCorruptedOnInit = false;

  constructor(db: IDbKernel, options: UsageLedgerOptions = {}) {
    this.db = db;
    this.dshHome = options.dshHome;
    this.piAiPricingMap = options.piAiPricingMap
      ? new Map(options.piAiPricingMap)
      : new Map();
    if (options.piAiPricingMap) {
      this.piAiLoaded = true;
    }
    this.ensureSchema();
    this.purgedCorruptedOnInit = this.purgeCorruptedBackfillRows() > 0;
  }

  private ensureSchema(): void {
    for (const stmt of USAGE_SCHEMA_STATEMENTS) {
      this.db.sqlExec(stmt);
    }
  }

  /** Remove any legacy corrupted backfill rows where `model_id` was stringified as `[object Object]`. */
  private purgeCorruptedBackfillRows(): number {
    try {
      const res = this.db.sqlExec(
        `DELETE FROM llm_usage_ledger WHERE model_id = '[object Object]'`
      );
      return Number(res.changes) || 0;
    } catch {
      return 0;
    }
  }

  /** Lazily warm `@earendil-works/pi-ai` built-in model cost map once. */
  public async ensurePiAiPricingLoaded(): Promise<void> {
    if (this.piAiLoaded) return;
    this.piAiLoaded = true;
    const loaded = await loadPiAiModelPricing(this.dshHome);
    if (loaded.size > 0) {
      this.piAiPricingMap = loaded;
    }
  }

  /** List all user-configured pricing overrides from SQLite. */
  public listPricingOverrides(): ModelPricing[] {
    const rows = this.db.sqlQuery<PricingOverrideRowSql>(
      `SELECT key, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, currency, updated_at
       FROM llm_pricing_overrides
       ORDER BY key ASC`
    );
    return rows.map((r) => ({
      key: r.key,
      inputPerM: r.input_per_m,
      outputPerM: r.output_per_m,
      cacheReadPerM: r.cache_read_per_m,
      cacheWritePerM: r.cache_write_per_m,
      currency: r.currency || 'USD',
      source: 'override' as const,
      updatedAt: r.updated_at,
    }));
  }

  /** List built-in default pricing entries. */
  public listDefaultPricing(): ModelPricing[] {
    return Object.entries(DEFAULT_MODEL_PRICING).map(([key, rates]) => ({
      key,
      inputPerM: rates.inputPerM,
      outputPerM: rates.outputPerM,
      cacheReadPerM: rates.cacheReadPerM,
      cacheWritePerM: rates.cacheWritePerM,
      currency: 'USD',
      source: 'default' as const,
    }));
  }

  /**
   * Resolve pricing with priority:
   * 1. `llm_pricing_overrides` exact `provider/modelId`
   * 2. `llm_pricing_overrides` wildcard `provider/*`
   * 3. `@earendil-works/pi-ai` built-in model `cost`
   * 4. Built-in `DEFAULT_MODEL_PRICING` (`provider/modelId` -> `provider/*`) -> generic fallback
   */
  public resolvePricing(provider: string, modelId: string): ModelPricing {
    const normProvider = normalizeDshProviderId(provider) || 'unknown';
    const cleanModel = (modelId || '').trim() || 'unknown';
    const exactKey = `${normProvider}/${cleanModel}`;
    const wildcardKey = `${normProvider}/*`;

    const overrideRows = this.db.sqlQuery<PricingOverrideRowSql>(
      `SELECT key, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, currency, updated_at
       FROM llm_pricing_overrides
       WHERE key = ? OR key = ?`,
      [exactKey, wildcardKey]
    );
    const exactOverride = overrideRows.find((r) => r.key === exactKey);
    if (exactOverride) {
      return {
        key: exactOverride.key,
        inputPerM: exactOverride.input_per_m,
        outputPerM: exactOverride.output_per_m,
        cacheReadPerM: exactOverride.cache_read_per_m,
        cacheWritePerM: exactOverride.cache_write_per_m,
        currency: exactOverride.currency || 'USD',
        source: 'override',
        updatedAt: exactOverride.updated_at,
      };
    }
    const wildOverride = overrideRows.find((r) => r.key === wildcardKey);
    if (wildOverride) {
      return {
        key: wildOverride.key,
        inputPerM: wildOverride.input_per_m,
        outputPerM: wildOverride.output_per_m,
        cacheReadPerM: wildOverride.cache_read_per_m,
        cacheWritePerM: wildOverride.cache_write_per_m,
        currency: wildOverride.currency || 'USD',
        source: 'override',
        updatedAt: wildOverride.updated_at,
      };
    }

    const piAiRates = this.piAiPricingMap.get(exactKey);
    if (piAiRates) {
      return {
        key: exactKey,
        inputPerM: piAiRates.inputPerM,
        outputPerM: piAiRates.outputPerM,
        cacheReadPerM: piAiRates.cacheReadPerM,
        cacheWritePerM: piAiRates.cacheWritePerM,
        currency: 'USD',
        source: 'pi-ai',
      };
    }

    const exactDefault = DEFAULT_MODEL_PRICING[exactKey];
    if (exactDefault) {
      return {
        key: exactKey,
        inputPerM: exactDefault.inputPerM,
        outputPerM: exactDefault.outputPerM,
        cacheReadPerM: exactDefault.cacheReadPerM,
        cacheWritePerM: exactDefault.cacheWritePerM,
        currency: 'USD',
        source: 'default',
      };
    }

    const wildDefault = DEFAULT_MODEL_PRICING[wildcardKey];
    if (wildDefault) {
      return {
        key: wildcardKey,
        inputPerM: wildDefault.inputPerM,
        outputPerM: wildDefault.outputPerM,
        cacheReadPerM: wildDefault.cacheReadPerM,
        cacheWritePerM: wildDefault.cacheWritePerM,
        currency: 'USD',
        source: 'default',
      };
    }

    return {
      key: exactKey,
      inputPerM: FALLBACK_UNKNOWN_PRICING.inputPerM,
      outputPerM: FALLBACK_UNKNOWN_PRICING.outputPerM,
      cacheReadPerM: FALLBACK_UNKNOWN_PRICING.cacheReadPerM,
      cacheWritePerM: FALLBACK_UNKNOWN_PRICING.cacheWritePerM,
      currency: 'USD',
      source: 'default',
    };
  }

  public getPricingSnapshot(provider?: string, modelId?: string): PricingSnapshot {
    const overrides = this.listPricingOverrides();
    const defaults = this.listDefaultPricing();
    const resolved =
      provider && modelId ? this.resolvePricing(provider, modelId) : undefined;
    return { overrides, defaults, ...(resolved ? { resolved } : {}) };
  }

  /** Upsert a custom pricing override (`provider/modelId` or `provider/*`) and recalculate affected ledger rows. */
  public setPricing(input: SetPricingInput): ModelPricing {
    const key = normalizePricingKey(input.key);
    if (!key) {
      throw new Error(`Invalid pricing key: ${input.key}`);
    }
    const inputPerM = safeRate(input.inputPerM);
    const outputPerM = safeRate(input.outputPerM);
    const cacheReadPerM = safeRate(input.cacheReadPerM ?? 0);
    const cacheWritePerM = safeRate(input.cacheWritePerM ?? 0);
    const currency = (input.currency || 'USD').trim().toUpperCase() || 'USD';
    const updatedAt = Date.now();

    this.db.sqlExec(
      `INSERT INTO llm_pricing_overrides (key, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, currency, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         input_per_m = excluded.input_per_m,
         output_per_m = excluded.output_per_m,
         cache_read_per_m = excluded.cache_read_per_m,
         cache_write_per_m = excluded.cache_write_per_m,
         currency = excluded.currency,
         updated_at = excluded.updated_at`,
      [key, inputPerM, outputPerM, cacheReadPerM, cacheWritePerM, currency, updatedAt]
    );

    this.recalculateCostsForKey(key);

    return {
      key,
      inputPerM,
      outputPerM,
      cacheReadPerM,
      cacheWritePerM,
      currency,
      source: 'override',
      updatedAt,
    };
  }

  /** Delete a custom pricing override and recalculate affected ledger rows back to resolved defaults. */
  public deletePricing(rawKey: string): { deleted: boolean; key: string } {
    const key = normalizePricingKey(rawKey);
    if (!key) {
      throw new Error(`Invalid pricing key: ${rawKey}`);
    }
    const res = this.db.sqlExec(`DELETE FROM llm_pricing_overrides WHERE key = ?`, [key]);
    const deleted = Number(res.changes) > 0;
    if (deleted) {
      this.recalculateCostsForKey(key);
    }
    return { deleted, key };
  }

  private recalculateCostsForKey(key: string): void {
    const slashIdx = key.indexOf('/');
    if (slashIdx <= 0) return;
    const provider = key.slice(0, slashIdx);
    const model = key.slice(slashIdx + 1);
    const rows =
      model === '*'
        ? this.db.sqlQuery<LedgerRowSql>(
            `SELECT id, provider, model_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
             FROM llm_usage_ledger WHERE provider = ?`,
            [provider]
          )
        : this.db.sqlQuery<LedgerRowSql>(
            `SELECT id, provider, model_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
             FROM llm_usage_ledger WHERE provider = ? AND model_id = ?`,
            [provider, model]
          );

    if (rows.length === 0) return;
    this.db.transaction(() => {
      for (const row of rows) {
        const pricing = this.resolvePricing(row.provider, row.model_id);
        const costUsd = computeUsageCost(
          {
            inputTokens: row.input_tokens,
            outputTokens: row.output_tokens,
            cacheReadTokens: row.cache_read_tokens,
            cacheWriteTokens: row.cache_write_tokens,
          },
          pricing
        );
        this.db.sqlExec(`UPDATE llm_usage_ledger SET cost_usd = ? WHERE id = ?`, [costUsd, row.id]);
      }
    });
  }

  /** Record a single LLM usage event, computing USD cost automatically when omitted. */
  public recordUsage(entry: UsageRecordInput): UsageLedgerRecord {
    const provider = normalizeDshProviderId(entry.provider) || 'unknown';
    const modelId = (entry.modelId || '').trim() || 'unknown';
    const id =
      entry.id?.trim() ||
      `usg_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const ts =
      typeof entry.ts === 'number' && Number.isFinite(entry.ts) && entry.ts > 0
        ? Math.floor(entry.ts)
        : Date.now();
    const slotId = entry.slotId ? String(entry.slotId).trim() : null;
    const inputTokens = safeInt(entry.inputTokens);
    const outputTokens = safeInt(entry.outputTokens);
    const cacheReadTokens = safeInt(entry.cacheReadTokens);
    const cacheWriteTokens = safeInt(entry.cacheWriteTokens);
    const computedTotal = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
    const totalTokens =
      entry.totalTokens !== undefined ? Math.max(safeInt(entry.totalTokens), computedTotal) : computedTotal;
    const durationMs = safeInt(entry.durationMs);
    const source = (entry.source || 'live').trim() || 'live';

    let costUsd: number;
    if (typeof entry.costUsd === 'number' && Number.isFinite(entry.costUsd) && entry.costUsd >= 0) {
      costUsd = roundUsd(entry.costUsd);
    } else {
      const pricing = this.resolvePricing(provider, modelId);
      costUsd = computeUsageCost(
        { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
        pricing
      );
    }

    this.db.sqlExec(
      `INSERT OR REPLACE INTO llm_usage_ledger (
        id, ts, slot_id, provider, model_id,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        total_tokens, cost_usd, duration_ms, source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        ts,
        slotId,
        provider,
        modelId,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        totalTokens,
        costUsd,
        durationMs,
        source,
      ]
    );

    return {
      id,
      ts,
      slotId,
      provider,
      modelId,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens,
      costUsd,
      durationMs,
      source,
    };
  }

  /**
   * Backfill historical usage records from existing SQLite tables (`agent_epochs`, `agent_telemetry`,
   * `agent_sessions`) or in-memory telemetry sessions if `llm_usage_ledger` is currently empty
   * (or if corrupted `[object Object]` backfill rows were purged).
   */
  public backfillIfEmpty(telemetrySessions?: HistoricalTelemetryFallbackSession[]): number {
    const purgedNow = this.purgeCorruptedBackfillRows() > 0;
    const shouldRebackfillEpochs = this.purgedCorruptedOnInit || purgedNow;
    this.purgedCorruptedOnInit = false;

    if (this.backfillAttempted && !shouldRebackfillEpochs) return 0;
    const countRows = this.db.sqlQuery<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM llm_usage_ledger`
    );
    const isEmpty = (countRows[0]?.cnt ?? 0) === 0;
    if (!isEmpty && !shouldRebackfillEpochs) {
      this.backfillAttempted = true;
      return 0;
    }

    this.backfillAttempted = true;
    let inserted = 0;

    const existingTables = new Set(
      this.db
        .sqlQuery<{ name: string }>(
          `SELECT name FROM sqlite_master WHERE type = 'table'`
        )
        .map((r) => r.name)
    );

    // 1. Backfill from agent_epochs (SessionMetaEngine)
    if (existingTables.has('agent_epochs')) {
      try {
        const epochRows = this.db.sqlQuery<{
          epoch_id: string;
          slot_id: string;
          spec_json: string | null;
          usage_json: string | null;
          created_at: number;
        }>(
          `SELECT epoch_id, slot_id, spec_json, usage_json, created_at
           FROM agent_epochs
           WHERE usage_json IS NOT NULL AND usage_json != ''`
        );
        for (const row of epochRows) {
          try {
            const usage = JSON.parse(row.usage_json || '{}') as Record<string, unknown>;
            const inputTokens = safeInt(usage.inputTokens ?? usage.input ?? usage.promptTokens);
            const outputTokens = safeInt(usage.outputTokens ?? usage.output ?? usage.completionTokens);
            const cacheReadTokens = safeInt(usage.cacheReadTokens ?? usage.cacheRead);
            const cacheWriteTokens = safeInt(usage.cacheWriteTokens ?? usage.cacheWrite);
            const totalTokens = safeInt(usage.totalTokens ?? usage.total);
            if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + totalTokens <= 0) {
              continue;
            }
            const spec = row.spec_json ? (JSON.parse(row.spec_json) as Record<string, unknown>) : {};
            const { provider, modelId } = parseEpochModelSpec(spec, usage);
            this.recordUsage({
              id: `bf_epoch_${row.epoch_id}`,
              ts: row.created_at || Date.now(),
              slotId: row.slot_id,
              provider,
              modelId,
              inputTokens,
              outputTokens,
              cacheReadTokens,
              cacheWriteTokens,
              totalTokens: totalTokens || undefined,
              costUsd: typeof usage.costUsd === 'number' ? usage.costUsd : undefined,
              source: 'backfill:agent_epochs',
            });
            inserted += 1;
          } catch {
            // Skip malformed historical row
          }
        }
      } catch {
        // Ignore schema mismatch
      }
    }

    if (!isEmpty) {
      return inserted;
    }

    // 2. Backfill from legacy agent_telemetry / agent_sessions if present
    for (const tableName of ['agent_telemetry', 'agent_sessions'] as const) {
      if (!existingTables.has(tableName)) continue;
      try {
        const cols = new Set(
          this.db
            .sqlQuery<{ name: string }>(`PRAGMA table_info(${tableName})`)
            .map((c) => c.name)
        );
        const rows = this.db.sqlQuery<Record<string, unknown>>(
          `SELECT * FROM ${tableName} LIMIT 500`
        );
        for (let i = 0; i < rows.length; i += 1) {
          const r = rows[i];
          const inputTokens = safeInt(
            r.input_tokens ?? r.inputTokens ?? r.prompt_tokens
          );
          const outputTokens = safeInt(
            r.output_tokens ?? r.outputTokens ?? r.completion_tokens
          );
          const cacheReadTokens = safeInt(r.cache_read_tokens ?? r.cacheReadTokens);
          const cacheWriteTokens = safeInt(r.cache_write_tokens ?? r.cacheWriteTokens);
          const totalTokens = safeInt(r.total_tokens ?? r.totalTokens);
          if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + totalTokens <= 0) {
            continue;
          }
          const provider = String(r.provider ?? 'unknown');
          const modelId = String(r.model_id ?? r.modelId ?? r.model ?? 'unknown');
          const ts = Number(
            r.ts ?? r.timestamp ?? r.updated_at ?? r.created_at ?? r.last_active_ms ?? Date.now()
          );
          const idSuffix = String(r.id ?? r.agent_id ?? r.session_id ?? i);
          this.recordUsage({
            id: `bf_${tableName}_${idSuffix}`,
            ts: Number.isFinite(ts) && ts > 0 ? ts : Date.now(),
            slotId: cols.has('slot_id') && r.slot_id ? String(r.slot_id) : null,
            provider,
            modelId,
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
            totalTokens: totalTokens || undefined,
            source: `backfill:${tableName}`,
          });
          inserted += 1;
        }
      } catch {
        // Ignore schema mismatch
      }
    }

    // 3. Fallback to in-memory TelemetryCollector sessions if DB had no historical rows
    if (inserted === 0 && Array.isArray(telemetrySessions)) {
      for (const s of telemetrySessions) {
        const inputTokens = safeInt(s.totalTokens?.input);
        const outputTokens = safeInt(s.totalTokens?.output);
        const totalTokens = safeInt(s.totalTokens?.total);
        if (inputTokens + outputTokens + totalTokens <= 0) continue;
        this.recordUsage({
          id: `bf_tel_${s.agentId}`,
          ts: s.lastActiveMs || s.startedAtMs || Date.now(),
          slotId: s.agentId,
          provider: s.provider || 'unknown',
          modelId: s.modelId || 'unknown',
          inputTokens,
          outputTokens,
          totalTokens: totalTokens || undefined,
          source: 'backfill:telemetry',
        });
        inserted += 1;
      }
    }

    return inserted;
  }

  /** Query time-series buckets and per-provider/model breakdown. */
  public queryTimeSeries(input: UsageQueryInput = {}): UsageQueryResult {
    const range: UsageRange =
      input.range === '24h' || input.range === '7d' || input.range === '30d' || input.range === 'all'
        ? input.range
        : '7d';
    const groupBy: UsageGroupBy =
      input.groupBy === 'total' || input.groupBy === 'provider' || input.groupBy === 'model'
        ? input.groupBy
        : 'total';
    const metric: UsageMetric = input.metric === 'tokens' ? 'tokens' : 'cost';
    const nowMs =
      typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) && input.nowMs > 0
        ? Math.floor(input.nowMs)
        : Date.now();

    const filterProvider = input.provider?.trim()
      ? normalizeDshProviderId(input.provider.trim())
      : undefined;
    const filterModel = input.modelId?.trim() || undefined;

    const bucketSizeMs = range === '24h' ? HOUR_MS : DAY_MS;
    const endBucket = floorToBucket(nowMs, bucketSizeMs);

    let startTs: number | null = null;
    if (range === '24h') {
      startTs = endBucket - 23 * HOUR_MS;
    } else if (range === '7d') {
      startTs = endBucket - 6 * DAY_MS;
    } else if (range === '30d') {
      startTs = endBucket - 29 * DAY_MS;
    }

    const whereClauses: string[] = [];
    const params: Array<string | number> = [];
    if (startTs !== null) {
      whereClauses.push('ts >= ?');
      params.push(startTs);
    }
    if (filterProvider) {
      whereClauses.push('provider = ?');
      params.push(filterProvider);
    }
    if (filterModel) {
      whereClauses.push('model_id = ?');
      params.push(filterModel);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const rows = this.db.sqlQuery<LedgerRowSql>(
      `SELECT id, ts, slot_id, provider, model_id,
              input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
              total_tokens, cost_usd, duration_ms, source
       FROM llm_usage_ledger
       ${whereSql}
       ORDER BY ts ASC`,
      params
    );

    // Build contiguous bucket timestamps
    let startBucket: number;
    if (startTs !== null) {
      startBucket = startTs;
    } else if (rows.length > 0) {
      const earliestBucket = floorToBucket(rows[0].ts, bucketSizeMs);
      // Cap 'all' view to at most 365 daily buckets to keep SVG lightweight
      const minAllowed = endBucket - 364 * DAY_MS;
      startBucket = Math.max(earliestBucket, minAllowed);
      if (startBucket > endBucket) startBucket = endBucket;
    } else {
      startBucket = endBucket - 6 * DAY_MS;
    }

    const buckets: number[] = [];
    const bucketIndex = new Map<number, number>();
    for (let b = startBucket; b <= endBucket; b += bucketSizeMs) {
      bucketIndex.set(b, buckets.length);
      buckets.push(b);
    }
    if (buckets.length === 0) {
      bucketIndex.set(endBucket, 0);
      buckets.push(endBucket);
    }

    const summary: UsageSummary = {
      totalCostUsd: 0,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      calls: 0,
    };

    const seriesMap = new Map<string, UsageSeriesItem>();
    const breakdownMap = new Map<string, UsageBreakdownRow>();

    for (const r of rows) {
      const bTs = floorToBucket(r.ts, bucketSizeMs);
      const bIdx = bucketIndex.get(bTs);

      summary.totalCostUsd += r.cost_usd;
      summary.totalTokens += r.total_tokens;
      summary.inputTokens += r.input_tokens;
      summary.outputTokens += r.output_tokens;
      summary.cacheReadTokens += r.cache_read_tokens;
      summary.cacheWriteTokens += r.cache_write_tokens;
      summary.calls += 1;

      // Series aggregation
      let sKey: string;
      let sLabel: string;
      let sProvider: string | undefined;
      let sModelId: string | undefined;
      if (groupBy === 'total') {
        sKey = 'total';
        sLabel = '总计';
      } else if (groupBy === 'provider') {
        sKey = r.provider;
        sLabel = r.provider;
        sProvider = r.provider;
      } else {
        sKey = `${r.provider}/${r.model_id}`;
        sLabel = `${r.provider} / ${r.model_id}`;
        sProvider = r.provider;
        sModelId = r.model_id;
      }

      let seriesItem = seriesMap.get(sKey);
      if (!seriesItem) {
        seriesItem = {
          key: sKey,
          label: sLabel,
          ...(sProvider ? { provider: sProvider } : {}),
          ...(sModelId ? { modelId: sModelId } : {}),
          values: new Array<number>(buckets.length).fill(0),
          totalCostUsd: 0,
          totalTokens: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          calls: 0,
        };
        seriesMap.set(sKey, seriesItem);
      }

      if (bIdx !== undefined) {
        seriesItem.values[bIdx] += metric === 'cost' ? r.cost_usd : r.total_tokens;
      }
      seriesItem.totalCostUsd += r.cost_usd;
      seriesItem.totalTokens += r.total_tokens;
      seriesItem.inputTokens += r.input_tokens;
      seriesItem.outputTokens += r.output_tokens;
      seriesItem.cacheReadTokens += r.cache_read_tokens;
      seriesItem.cacheWriteTokens += r.cache_write_tokens;
      seriesItem.calls += 1;

      // Breakdown per provider/model
      const bkKey = `${r.provider}/${r.model_id}`;
      let bkRow = breakdownMap.get(bkKey);
      if (!bkRow) {
        bkRow = {
          key: bkKey,
          provider: r.provider,
          modelId: r.model_id,
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 0,
          totalCostUsd: 0,
          pricing: this.resolvePricing(r.provider, r.model_id),
        };
        breakdownMap.set(bkKey, bkRow);
      }
      bkRow.calls += 1;
      bkRow.inputTokens += r.input_tokens;
      bkRow.outputTokens += r.output_tokens;
      bkRow.cacheReadTokens += r.cache_read_tokens;
      bkRow.cacheWriteTokens += r.cache_write_tokens;
      bkRow.totalTokens += r.total_tokens;
      bkRow.totalCostUsd += r.cost_usd;
    }

    summary.totalCostUsd = roundUsd(summary.totalCostUsd);

    const series = Array.from(seriesMap.values())
      .map((item) => ({
        ...item,
        values:
          metric === 'cost'
            ? item.values.map((v) => roundUsd(v))
            : item.values.map((v) => Math.round(v)),
        totalCostUsd: roundUsd(item.totalCostUsd),
      }))
      .sort((a, b) =>
        metric === 'cost'
          ? b.totalCostUsd - a.totalCostUsd || b.totalTokens - a.totalTokens
          : b.totalTokens - a.totalTokens || b.totalCostUsd - a.totalCostUsd
      );

    const breakdown = Array.from(breakdownMap.values())
      .map((row) => ({
        ...row,
        totalCostUsd: roundUsd(row.totalCostUsd),
      }))
      .sort((a, b) => b.totalCostUsd - a.totalCostUsd || b.totalTokens - a.totalTokens);

    return {
      range,
      groupBy,
      metric,
      bucketSizeMs,
      buckets,
      series,
      breakdown,
      summary,
    };
  }
}
