/**
 * Dynamic DSH 43-Provider & Model Catalog Loader.
 *
 * Loads built-in providers and models dynamically from `@earendil-works/pi-ai/dist/providers/all.js`
 * inside the active DSH slot (`<dshHome>/slots/<activeSlot>/node_modules/@earendil-works/pi-ai/dist/providers/all.js`)
 * with an in-memory mtime/size cache and a graceful static fallback for core providers.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DshSlotId, DshSlotManager } from './dshKernel.js';

export const ZAI_CODING_CN_BASE_URL = 'https://open.bigmodel.cn/api/coding/paas/v4';
export const ZAI_CODING_CN_DEFAULT_MODEL = 'glm-5.3';

export interface DshModelCatalogItem {
  id: string;
  name: string;
  baseUrl: string;
  api: string;
}

export interface DshProviderCatalogItem {
  id: string;
  name: string;
  baseUrl: string;
  api: string;
  apiKeyEnvVar: string;
  models: DshModelCatalogItem[];
}

export interface DshCatalogResult {
  source: 'dsh-pi-ai' | 'fallback';
  providersCount: number;
  providers: DshProviderCatalogItem[];
}

export interface LoadDshProviderCatalogOptions {
  dshHome?: string;
  activeSlot?: DshSlotId;
  slotManager?: DshSlotManager;
  provider?: string;
  forceReload?: boolean;
}

interface RawPiAiModel {
  id?: unknown;
  name?: unknown;
  baseUrl?: unknown;
  api?: unknown;
}

interface PiAiAllModule {
  getBuiltinProviders?: () => unknown;
  getBuiltinModels?: (providerId: string) => unknown;
}

/** Normalize legacy provider aliases to canonical DSH provider IDs. */
export function normalizeDshProviderId(provider: string | undefined): string {
  const p = (provider ?? '').trim().toLowerCase();
  if (p === 'zhipuai-coding-plan' || p === 'zhipu-coding-plan' || p === 'zhipuai') {
    return 'zai-coding-cn';
  }
  return p;
}

const PROVIDER_ENV_VAR_MAP: Record<string, string> = {
  'amazon-bedrock': 'AWS_BEARER_TOKEN_BEDROCK',
  'ant-ling': 'ANT_LING_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  azure: 'AZURE_OPENAI_API_KEY',
  bailian: 'DASHSCOPE_API_KEY',
  baseten: 'BASETEN_API_KEY',
  cerebras: 'CEREBRAS_API_KEY',
  'cloudflare-ai-gateway': 'CLOUDFLARE_API_KEY',
  'cloudflare-workers-ai': 'CLOUDFLARE_API_KEY',
  dashscope: 'DASHSCOPE_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  fireworks: 'FIREWORKS_API_KEY',
  gemini: 'GEMINI_API_KEY',
  'github-copilot': 'COPILOT_GITHUB_TOKEN',
  google: 'GEMINI_API_KEY',
  'google-vertex': 'GOOGLE_CLOUD_API_KEY',
  groq: 'GROQ_API_KEY',
  huggingface: 'HF_TOKEN',
  'kimi-coding': 'MOONSHOT_API_KEY',
  meta: 'META_API_KEY',
  minimax: 'MINIMAX_API_KEY',
  'minimax-cn': 'MINIMAX_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  moonshotai: 'MOONSHOT_API_KEY',
  'moonshotai-cn': 'MOONSHOT_API_KEY',
  nvidia: 'NVIDIA_API_KEY',
  openai: 'OPENAI_API_KEY',
  'openai-codex': 'OPENAI_API_KEY',
  opencode: 'OPENCODE_API_KEY',
  'opencode-go': 'OPENCODE_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  qwen: 'DASHSCOPE_API_KEY',
  'qwen-token-plan': 'DASHSCOPE_API_KEY',
  'qwen-token-plan-cn': 'DASHSCOPE_API_KEY',
  'qwen-token-plan-individual': 'DASHSCOPE_API_KEY',
  'qwen-token-plan-individual-cn': 'DASHSCOPE_API_KEY',
  radius: 'RADIUS_API_KEY',
  together: 'TOGETHER_API_KEY',
  typesafe: 'TYPESAFE_API_KEY',
  'vercel-ai-gateway': 'AI_GATEWAY_API_KEY',
  xai: 'XAI_API_KEY',
  xiaomi: 'XIAOMI_API_KEY',
  'xiaomi-token-plan-ams': 'XIAOMI_TOKEN_PLAN_AMS_API_KEY',
  'xiaomi-token-plan-cn': 'XIAOMI_TOKEN_PLAN_CN_API_KEY',
  'xiaomi-token-plan-sgp': 'XIAOMI_TOKEN_PLAN_SGP_API_KEY',
  zai: 'ZAI_API_KEY',
  'zai-coding-cn': 'ZAI_API_KEY',
  zhipu: 'ZAI_API_KEY',
  'zhipuai-coding-plan': 'ZAI_API_KEY',
};

const PROVIDER_FALLBACK_ENV_VARS: Record<string, string[]> = {
  zai: ['ZAI_API_KEY', 'ZHIPUAI_API_KEY'],
  'zai-coding-cn': ['ZAI_API_KEY', 'ZHIPUAI_API_KEY', 'ZAI_CODING_CN_API_KEY'],
  zhipu: ['ZAI_API_KEY', 'ZHIPUAI_API_KEY'],
  'kimi-coding': ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
  'minimax-cn': ['MINIMAX_API_KEY', 'MINIMAX_CN_API_KEY'],
  'qwen-token-plan': ['DASHSCOPE_API_KEY', 'QWEN_TOKEN_PLAN_TEAM_API_KEY', 'QWEN_TOKEN_PLAN_API_KEY'],
  'qwen-token-plan-cn': ['DASHSCOPE_API_KEY', 'QWEN_TOKEN_PLAN_TEAM_CN_API_KEY', 'QWEN_TOKEN_PLAN_CN_API_KEY'],
  'qwen-token-plan-individual': [
    'DASHSCOPE_API_KEY',
    'QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY',
    'QWEN_TOKEN_PLAN_API_KEY',
  ],
  'qwen-token-plan-individual-cn': [
    'DASHSCOPE_API_KEY',
    'QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY',
    'QWEN_TOKEN_PLAN_CN_API_KEY',
  ],
};

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  'amazon-bedrock': 'Amazon Bedrock',
  'ant-ling': 'Ant Ling',
  anthropic: 'Anthropic',
  azure: 'Azure OpenAI',
  baseten: 'Baseten',
  cerebras: 'Cerebras',
  'cloudflare-ai-gateway': 'Cloudflare AI Gateway',
  'cloudflare-workers-ai': 'Cloudflare Workers AI',
  deepseek: 'DeepSeek',
  fireworks: 'Fireworks AI',
  'github-copilot': 'GitHub Copilot',
  google: 'Google Gemini',
  'google-vertex': 'Google Vertex AI',
  groq: 'Groq',
  huggingface: 'Hugging Face',
  'kimi-coding': 'Kimi Coding',
  meta: 'Meta',
  minimax: 'MiniMax',
  'minimax-cn': 'MiniMax (CN)',
  mistral: 'Mistral',
  moonshotai: 'Moonshot AI',
  'moonshotai-cn': 'Moonshot AI (CN)',
  nvidia: 'NVIDIA NIM',
  openai: 'OpenAI',
  'openai-codex': 'OpenAI Codex',
  opencode: 'OpenCode',
  'opencode-go': 'OpenCode Go',
  openrouter: 'OpenRouter',
  'qwen-token-plan': 'Qwen Token Plan',
  'qwen-token-plan-cn': 'Qwen Token Plan (CN)',
  'qwen-token-plan-individual': 'Qwen Token Plan Individual',
  'qwen-token-plan-individual-cn': 'Qwen Token Plan Individual (CN)',
  radius: 'Radius',
  together: 'Together AI',
  typesafe: 'Typesafe',
  'vercel-ai-gateway': 'Vercel AI Gateway',
  xai: 'xAI',
  xiaomi: 'Xiaomi',
  'xiaomi-token-plan-ams': 'Xiaomi Token Plan (AMS)',
  'xiaomi-token-plan-cn': 'Xiaomi Token Plan (CN)',
  'xiaomi-token-plan-sgp': 'Xiaomi Token Plan (SGP)',
  zai: 'Z.AI (GLM)',
  'zai-coding-cn': 'Z.AI Coding Plan (CN / GLM)',
};

const STATIC_PROVIDER_BASE_URLS: Record<string, string> = {
  anthropic: 'https://api.anthropic.com/v1',
  bailian: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  dashscope: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  deepseek: 'https://api.deepseek.com/v1',
  fireworks: 'https://api.fireworks.ai/inference/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  groq: 'https://api.groq.com/openai/v1',
  'kimi-coding': 'https://api.kimi.com/coding/v1',
  minimax: 'https://api.minimax.io/anthropic',
  'minimax-cn': 'https://api.minimaxi.com/anthropic',
  mistral: 'https://api.mistral.ai/v1',
  moonshotai: 'https://api.moonshot.ai/v1',
  'moonshotai-cn': 'https://api.moonshot.cn/v1',
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  'qwen-token-plan': 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
  'qwen-token-plan-cn': 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1',
  'qwen-token-plan-individual': 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
  'qwen-token-plan-individual-cn': 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1',
  together: 'https://api.together.ai/v1',
  xai: 'https://api.x.ai/v1',
  zai: 'https://api.z.ai/api/coding/paas/v4',
  'zai-coding-cn': ZAI_CODING_CN_BASE_URL,
  zhipu: ZAI_CODING_CN_BASE_URL,
};

const ZAI_CODING_CN_MODELS: DshModelCatalogItem[] = [
  {
    id: 'glm-5.3',
    name: 'GLM-5.3',
    baseUrl: ZAI_CODING_CN_BASE_URL,
    api: 'openai-completions',
  },
  {
    id: 'glm-5.4',
    name: 'GLM-5.4',
    baseUrl: ZAI_CODING_CN_BASE_URL,
    api: 'openai-completions',
  },
  {
    id: 'glm-5.3-flash',
    name: 'GLM-5.3-Flash',
    baseUrl: ZAI_CODING_CN_BASE_URL,
    api: 'openai-completions',
  },
  {
    id: 'glm-5.3-highspeed',
    name: 'GLM-5.3 Highspeed',
    baseUrl: ZAI_CODING_CN_BASE_URL,
    api: 'openai-completions',
  },
  {
    id: 'glm-4.7',
    name: 'GLM-4.7',
    baseUrl: ZAI_CODING_CN_BASE_URL,
    api: 'openai-completions',
  },
  {
    id: 'glm-4.6v',
    name: 'GLM-4.6V',
    baseUrl: ZAI_CODING_CN_BASE_URL,
    api: 'openai-completions',
  },
];

const FALLBACK_CATALOG_PROVIDERS: DshProviderCatalogItem[] = [
  {
    id: 'zai-coding-cn',
    name: PROVIDER_DISPLAY_NAMES['zai-coding-cn'],
    baseUrl: ZAI_CODING_CN_BASE_URL,
    api: 'openai-completions',
    apiKeyEnvVar: 'ZAI_API_KEY',
    models: ZAI_CODING_CN_MODELS,
  },
  {
    id: 'zai',
    name: PROVIDER_DISPLAY_NAMES.zai,
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
    api: 'openai-completions',
    apiKeyEnvVar: 'ZAI_API_KEY',
    models: [
      { id: 'glm-5.3', name: 'GLM-5.3', baseUrl: 'https://api.z.ai/api/coding/paas/v4', api: 'openai-completions' },
      { id: 'glm-5.4', name: 'GLM-5.4', baseUrl: 'https://api.z.ai/api/coding/paas/v4', api: 'openai-completions' },
      { id: 'glm-4.7', name: 'GLM-4.7', baseUrl: 'https://api.z.ai/api/coding/paas/v4', api: 'openai-completions' },
    ],
  },
  {
    id: 'deepseek',
    name: PROVIDER_DISPLAY_NAMES.deepseek,
    baseUrl: 'https://api.deepseek.com/v1',
    api: 'openai-completions',
    apiKeyEnvVar: 'DEEPSEEK_API_KEY',
    models: [
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', baseUrl: 'https://api.deepseek.com/v1', api: 'openai-completions' },
      { id: 'deepseek-chat', name: 'DeepSeek Chat', baseUrl: 'https://api.deepseek.com/v1', api: 'openai-completions' },
    ],
  },
  {
    id: 'anthropic',
    name: PROVIDER_DISPLAY_NAMES.anthropic,
    baseUrl: 'https://api.anthropic.com/v1',
    api: 'anthropic-messages',
    apiKeyEnvVar: 'ANTHROPIC_API_KEY',
    models: [
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', baseUrl: 'https://api.anthropic.com/v1', api: 'anthropic-messages' },
      { id: 'claude-opus-4-1', name: 'Claude Opus 4.1', baseUrl: 'https://api.anthropic.com/v1', api: 'anthropic-messages' },
    ],
  },
  {
    id: 'openai',
    name: PROVIDER_DISPLAY_NAMES.openai,
    baseUrl: 'https://api.openai.com/v1',
    api: 'openai-responses',
    apiKeyEnvVar: 'OPENAI_API_KEY',
    models: [
      { id: 'gpt-4.1', name: 'GPT-4.1', baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' },
      { id: 'gpt-4o', name: 'GPT-4o', baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' },
      { id: 'o3', name: 'o3', baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' },
    ],
  },
  {
    id: 'google',
    name: PROVIDER_DISPLAY_NAMES.google,
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    api: 'google-generative-ai',
    apiKeyEnvVar: 'GEMINI_API_KEY',
    models: [
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', api: 'google-generative-ai' },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', api: 'google-generative-ai' },
    ],
  },
  {
    id: 'qwen-token-plan-cn',
    name: PROVIDER_DISPLAY_NAMES['qwen-token-plan-cn'],
    baseUrl: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1',
    api: 'openai-completions',
    apiKeyEnvVar: 'DASHSCOPE_API_KEY',
    models: [
      {
        id: 'qwen3-coder-plus',
        name: 'Qwen3 Coder Plus',
        baseUrl: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1',
        api: 'openai-completions',
      },
      {
        id: 'qwen-max',
        name: 'Qwen Max',
        baseUrl: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1',
        api: 'openai-completions',
      },
    ],
  },
  {
    id: 'kimi-coding',
    name: PROVIDER_DISPLAY_NAMES['kimi-coding'],
    baseUrl: 'https://api.kimi.com/coding/v1',
    api: 'openai-completions',
    apiKeyEnvVar: 'MOONSHOT_API_KEY',
    models: [
      { id: 'k2p5', name: 'Kimi K2.5', baseUrl: 'https://api.kimi.com/coding/v1', api: 'openai-completions' },
    ],
  },
  {
    id: 'openrouter',
    name: PROVIDER_DISPLAY_NAMES.openrouter,
    baseUrl: 'https://openrouter.ai/api/v1',
    api: 'openai-completions',
    apiKeyEnvVar: 'OPENROUTER_API_KEY',
    models: [
      { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4 (OpenRouter)', baseUrl: 'https://openrouter.ai/api/v1', api: 'openai-completions' },
    ],
  },
];

/** Map any DSH provider id to its canonical API key environment variable name. */
export function resolveProviderApiKeyEnvVar(providerId: string): string {
  const normalized = normalizeDshProviderId(providerId);
  if (PROVIDER_ENV_VAR_MAP[normalized]) {
    return PROVIDER_ENV_VAR_MAP[normalized];
  }
  if (normalized.startsWith('qwen-token-plan')) return 'DASHSCOPE_API_KEY';
  if (normalized.startsWith('moonshotai')) return 'MOONSHOT_API_KEY';
  if (normalized.startsWith('minimax')) return 'MINIMAX_API_KEY';
  const slug = normalized.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return slug ? `${slug}_API_KEY` : 'DEEPSEEK_API_KEY';
}

/** Return ordered candidate environment variable names to check for a provider's API key. */
export function resolveProviderEnvVars(providerId: string): string[] {
  const normalized = normalizeDshProviderId(providerId);
  const candidates = PROVIDER_FALLBACK_ENV_VARS[normalized];
  if (candidates) return [...candidates];
  return [resolveProviderApiKeyEnvVar(normalized)];
}

/** Format a human-readable display name for a DSH provider id. */
export function formatDshProviderName(providerId: string): string {
  const normalized = normalizeDshProviderId(providerId);
  if (PROVIDER_DISPLAY_NAMES[normalized]) {
    return PROVIDER_DISPLAY_NAMES[normalized];
  }
  return normalized
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

interface CatalogCacheEntry {
  key: string;
  catalog: DshCatalogResult;
}

let cachedCatalogEntry: CatalogCacheEntry | null = null;

function cloneCatalog(result: DshCatalogResult): DshCatalogResult {
  return {
    source: result.source,
    providersCount: result.providers.length,
    providers: result.providers.map((p) => ({
      ...p,
      models: p.models.map((m) => ({ ...m })),
    })),
  };
}

function filterCatalog(result: DshCatalogResult, providerFilter?: string): DshCatalogResult {
  const cloned = cloneCatalog(result);
  const filter = providerFilter?.trim();
  if (!filter) return cloned;
  const normalized = normalizeDshProviderId(filter);
  const filtered = cloned.providers.filter((p) => p.id === normalized);
  return {
    source: cloned.source,
    providersCount: filtered.length,
    providers: filtered,
  };
}

function resolveDshHomeAndSlot(options: LoadDshProviderCatalogOptions): {
  dshHome: string;
  activeSlot: DshSlotId;
} {
  if (options.slotManager) {
    return {
      dshHome: options.dshHome?.trim()
        ? path.resolve(options.dshHome)
        : options.slotManager.resolveDshHome(),
      activeSlot: options.activeSlot ?? options.slotManager.readActiveSlotId(),
    };
  }
  const dshHome = options.dshHome?.trim()
    ? path.resolve(options.dshHome)
    : process.env.UNI_DSH_HOME?.trim()
      ? path.resolve(process.env.UNI_DSH_HOME.trim())
      : path.join(os.homedir(), '.union', 'dsh');
  if (options.activeSlot === 'slot-a' || options.activeSlot === 'slot-b') {
    return { dshHome, activeSlot: options.activeSlot };
  }
  let activeSlot: DshSlotId = 'slot-a';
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
  return { dshHome, activeSlot };
}

/** Synchronously resolve a provider's default base URL from the cached dynamic catalog or static defaults. */
export function resolveProviderBaseUrlSync(providerId: string): string | undefined {
  const normalized = normalizeDshProviderId(providerId);
  if (cachedCatalogEntry) {
    const found = cachedCatalogEntry.catalog.providers.find((p) => p.id === normalized);
    if (found?.baseUrl) return found.baseUrl;
  }
  return STATIC_PROVIDER_BASE_URLS[normalized];
}

/** Clear the in-memory provider catalog cache (primarily for tests). */
export function clearDshProviderCatalogCache(): void {
  cachedCatalogEntry = null;
}

/**
 * Dynamically load all built-in DSH providers and models from the active DSH slot's
 * `@earendil-works/pi-ai/dist/providers/all.js`, falling back to a static core catalog
 * when the DSH slot is not installed.
 */
export async function loadDshProviderCatalog(
  options: LoadDshProviderCatalogOptions = {}
): Promise<DshCatalogResult> {
  const { dshHome, activeSlot } = resolveDshHomeAndSlot(options);
  const allJsPath = path.join(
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

  if (fs.existsSync(allJsPath)) {
    let cacheKey = allJsPath;
    try {
      const st = fs.statSync(allJsPath);
      cacheKey = `${allJsPath}|${st.mtimeMs}|${st.size}`;
    } catch {
      cacheKey = allJsPath;
    }

    if (!options.forceReload && cachedCatalogEntry && cachedCatalogEntry.key === cacheKey) {
      return filterCatalog(cachedCatalogEntry.catalog, options.provider);
    }

    try {
      const modUrl = pathToFileURL(allJsPath).href;
      const mod = (await import(modUrl)) as PiAiAllModule;
      const rawProviders =
        typeof mod.getBuiltinProviders === 'function' ? mod.getBuiltinProviders() : [];
      const providerIds = Array.isArray(rawProviders)
        ? rawProviders.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        : [];

      if (providerIds.length > 0) {
        const providers: DshProviderCatalogItem[] = providerIds.map((pid) => {
          const rawModels =
            typeof mod.getBuiltinModels === 'function' ? mod.getBuiltinModels(pid) : [];
          const models: DshModelCatalogItem[] = Array.isArray(rawModels)
            ? (rawModels as RawPiAiModel[])
                .filter((m) => m && typeof m.id === 'string' && m.id.trim().length > 0)
                .map((m) => ({
                  id: String(m.id).trim(),
                  name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : String(m.id).trim(),
                  baseUrl: typeof m.baseUrl === 'string' ? m.baseUrl.trim() : '',
                  api: typeof m.api === 'string' ? m.api.trim() : '',
                }))
            : [];

          // Ensure glm-4.7 is also listed under zai-coding-cn for GLM Coding Plan compatibility
          if (pid === 'zai-coding-cn' && !models.some((m) => m.id === 'glm-4.7')) {
            models.push({
              id: 'glm-4.7',
              name: 'GLM-4.7',
              baseUrl: ZAI_CODING_CN_BASE_URL,
              api: 'openai-completions',
            });
          }

          const firstModel = models[0];
          const baseUrl =
            firstModel?.baseUrl || STATIC_PROVIDER_BASE_URLS[pid] || '';
          const api = firstModel?.api || '';

          return {
            id: pid,
            name: formatDshProviderName(pid),
            baseUrl,
            api,
            apiKeyEnvVar: resolveProviderApiKeyEnvVar(pid),
            models,
          };
        });

        const catalog: DshCatalogResult = {
          source: 'dsh-pi-ai',
          providersCount: providers.length,
          providers,
        };
        cachedCatalogEntry = { key: cacheKey, catalog };
        return filterCatalog(catalog, options.provider);
      }
    } catch {
      // Fall through to static fallback catalog
    }
  }

  const fallback: DshCatalogResult = {
    source: 'fallback',
    providersCount: FALLBACK_CATALOG_PROVIDERS.length,
    providers: FALLBACK_CATALOG_PROVIDERS,
  };
  return filterCatalog(fallback, options.provider);
}
