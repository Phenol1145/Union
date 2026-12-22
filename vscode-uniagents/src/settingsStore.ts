import * as vscode from 'vscode';
import { gatewayClient } from './telemetryStore';

/**
 * DSH 原生 Provider + Model 配置与凭证存储
 *
 * 安全约定（CRITICAL）：
 * - API Key 绝不写入 settings.json / git / 任何明文 JSON
 *   —— 优先通过 agents.dsh.setCredential 写入 DSH 凭证库，或存放在 VSCode SecretStorage / 环境变量
 * - 下发 Webview 的数据仅含 configured / hasApiKey / apiKeyMask 脱敏元数据，绝不回显原始密钥
 */

export interface DshModelInfo {
  id: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
}

export interface DshProviderInfo {
  id: string;
  label: string;
  defaultBaseURL: string;
  envVar: string;
  configured: boolean;
  credentialSource?: string;
  apiKeyMask?: string;
  defaultModel: string;
  models: DshModelInfo[];
}

export interface ModelProfile {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  reasoningVariant: string;
  maxTokens: number;
  temperature: number;
  apiKeyEnvVar: string;
  systemPrompt: string;
}

/** 下发 Webview 的脱敏档案：只含 hasApiKey / apiKeyMask，不含任何原始密钥 */
export interface ModelProfileMasked extends ModelProfile {
  hasApiKey: boolean;
  apiKeyMask: string;
}

export interface ProviderPreset {
  label: string;
  baseUrl: string;
  model: string;
  apiKeyEnvVar: string;
  /** 探活/正式调用时的鉴权头风格 */
  keyHeader: 'bearer' | 'x-api-key';
}

export const PROVIDER_PRESETS: Record<string, ProviderPreset> = {
  'zai-coding-cn': {
    label: '智谱 GLM (Coding Plan CN)',
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    model: 'glm-4.7',
    apiKeyEnvVar: 'ZAI_CODING_CN_API_KEY',
    keyHeader: 'bearer',
  },
  'zhipuai-coding-plan': {
    label: '智谱 GLM (Coding Plan CN)',
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    model: 'glm-4.7',
    apiKeyEnvVar: 'ZAI_CODING_CN_API_KEY',
    keyHeader: 'bearer',
  },
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-reasoner',
    apiKeyEnvVar: 'DEEPSEEK_API_KEY',
    keyHeader: 'bearer',
  },
  'qwen-token-plan-cn': {
    label: '通义千问 Qwen (Token Plan CN)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3-coder-plus',
    apiKeyEnvVar: 'DASHSCOPE_API_KEY',
    keyHeader: 'bearer',
  },
  'kimi-coding': {
    label: 'Kimi Coding',
    baseUrl: 'https://api.kimi.com/coding/v1',
    model: 'kimi-for-coding',
    apiKeyEnvVar: 'KIMI_API_KEY',
    keyHeader: 'bearer',
  },
  google: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-pro',
    apiKeyEnvVar: 'GEMINI_API_KEY',
    keyHeader: 'bearer',
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKeyEnvVar: 'OPENAI_API_KEY',
    keyHeader: 'bearer',
  },
  'openai-compatible': {
    label: 'OpenAI 兼容端点',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKeyEnvVar: 'OPENAI_API_KEY',
    keyHeader: 'bearer',
  },
  anthropic: {
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-5',
    apiKeyEnvVar: 'ANTHROPIC_API_KEY',
    keyHeader: 'x-api-key',
  },
  bailian: {
    label: '阿里云百炼 (Bailian)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    apiKeyEnvVar: 'DASHSCOPE_API_KEY',
    keyHeader: 'bearer',
  },
  'ollama-local': {
    label: 'Ollama 本地',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen3:8b',
    apiKeyEnvVar: '',
    keyHeader: 'bearer',
  },
  custom: {
    label: '自定义',
    baseUrl: '',
    model: '',
    apiKeyEnvVar: 'UNI_LLM_API_KEY',
    keyHeader: 'bearer',
  },
};

/** 离线或旧版引擎不支持 agents.dsh.listProviders 时的内建 DSH Provider 兜底目录 */
export const FALLBACK_DSH_PROVIDERS: DshProviderInfo[] = [
  {
    id: 'zai-coding-cn',
    label: 'Z.AI Coding Plan (CN)',
    defaultBaseURL: 'https://open.bigmodel.cn/api/coding/paas/v4',
    envVar: 'ZAI_CODING_CN_API_KEY',
    configured: false,
    defaultModel: 'glm-4.7',
    models: [
      { id: 'glm-4.7', name: 'GLM-4.7' },
      { id: 'glm-4.5', name: 'GLM-4.5' },
      { id: 'glm-4.5-air', name: 'GLM-4.5 Air' },
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    defaultBaseURL: 'https://api.deepseek.com/v1',
    envVar: 'DEEPSEEK_API_KEY',
    configured: false,
    defaultModel: 'deepseek-reasoner',
    models: [
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
      { id: 'deepseek-chat', name: 'DeepSeek Chat' },
    ],
  },
  {
    id: 'qwen-token-plan-cn',
    label: 'Qwen Token Plan (CN)',
    defaultBaseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    envVar: 'DASHSCOPE_API_KEY',
    configured: false,
    defaultModel: 'qwen3-coder-plus',
    models: [
      { id: 'qwen3-coder-plus', name: 'Qwen3 Coder Plus' },
      { id: 'qwen-plus', name: 'Qwen Plus' },
      { id: 'qwen-max', name: 'Qwen Max' },
    ],
  },
  {
    id: 'kimi-coding',
    label: 'Kimi Coding',
    defaultBaseURL: 'https://api.kimi.com/coding/v1',
    envVar: 'KIMI_API_KEY',
    configured: false,
    defaultModel: 'kimi-for-coding',
    models: [
      { id: 'kimi-for-coding', name: 'Kimi for Coding' },
      { id: 'kimi-k2-thinking', name: 'Kimi K2 Thinking' },
    ],
  },
  {
    id: 'google',
    label: 'Google Gemini',
    defaultBaseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    envVar: 'GEMINI_API_KEY',
    configured: false,
    defaultModel: 'gemini-2.5-pro',
    models: [
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
    ],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    defaultBaseURL: 'https://api.openai.com/v1',
    envVar: 'OPENAI_API_KEY',
    configured: false,
    defaultModel: 'gpt-4o-mini',
    models: [
      { id: 'gpt-4o-mini', name: 'GPT-4o Mini' },
      { id: 'gpt-4o', name: 'GPT-4o' },
      { id: 'o3-mini', name: 'o3-mini' },
    ],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    defaultBaseURL: 'https://api.anthropic.com/v1',
    envVar: 'ANTHROPIC_API_KEY',
    configured: false,
    defaultModel: 'claude-sonnet-4-5',
    models: [
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
      { id: 'claude-opus-4-1', name: 'Claude Opus 4.1' },
    ],
  },
  {
    id: 'ollama-local',
    label: 'Ollama Local',
    defaultBaseURL: 'http://127.0.0.1:11434/v1',
    envVar: '',
    configured: false,
    defaultModel: 'qwen3:8b',
    models: [
      { id: 'qwen3:8b', name: 'Qwen3 8B' },
    ],
  },
];

/** 默认预设档案（与 package.json `uniagents.modelProfiles` 默认值保持一致） */
export const DEFAULT_MODEL_PROFILES: ModelProfile[] = [
  { id: 'default', name: 'OpenAI 兼容端点（默认）', provider: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', reasoningVariant: 'off', maxTokens: 4096, temperature: 0.7, apiKeyEnvVar: 'OPENAI_API_KEY', systemPrompt: '' },
  { id: 'zhipu-glm', name: '智谱 GLM（Coding Plan）', provider: 'zai-coding-cn', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', model: 'glm-4.7', reasoningVariant: 'medium', maxTokens: 8192, temperature: 0.7, apiKeyEnvVar: 'ZAI_CODING_CN_API_KEY', systemPrompt: '' },
  { id: 'anthropic-claude', name: 'Anthropic Claude', provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5', reasoningVariant: 'medium', maxTokens: 8192, temperature: 0.7, apiKeyEnvVar: 'ANTHROPIC_API_KEY', systemPrompt: '' },
  { id: 'bailian-qwen', name: '阿里云百炼 Qwen', provider: 'bailian', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', reasoningVariant: 'off', maxTokens: 8192, temperature: 0.7, apiKeyEnvVar: 'DASHSCOPE_API_KEY', systemPrompt: '' },
];

// ---------- DSH Provider 归一化与拉取 ----------

export function parseProviderModel(raw: string): { provider: string; modelId: string } | null {
  const s = (raw || '').trim();
  const slash = s.indexOf('/');
  if (slash <= 0 || slash >= s.length - 1) return null;
  const provider = s.slice(0, slash).trim();
  const modelId = s.slice(slash + 1).trim();
  if (!provider || !modelId) return null;
  return { provider, modelId };
}

function normalizeDshModels(raw: unknown): DshModelInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: DshModelInfo[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string') {
      const id = item.trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push({ id, name: id });
      }
    } else if (item && typeof item === 'object') {
      const r = item as Record<string, unknown>;
      const id =
        (typeof r.id === 'string' && r.id.trim()) ||
        (typeof r.modelId === 'string' && r.modelId.trim()) ||
        (typeof r.model === 'string' && r.model.trim()) ||
        '';
      if (id && !seen.has(id)) {
        seen.add(id);
        const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : id;
        out.push({
          id,
          name,
          ...(typeof r.reasoning === 'boolean' ? { reasoning: r.reasoning } : {}),
          ...(typeof r.contextWindow === 'number' ? { contextWindow: r.contextWindow } : {}),
        });
      }
    }
  }
  return out;
}

export function normalizeDshProvider(raw: unknown): DshProviderInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id =
    (typeof r.id === 'string' && r.id.trim()) ||
    (typeof r.provider === 'string' && r.provider.trim()) ||
    (typeof r.name === 'string' && r.name.trim()) ||
    '';
  if (!id) return null;
  const label =
    (typeof r.label === 'string' && r.label.trim()) ||
    (typeof r.displayName === 'string' && r.displayName.trim()) ||
    (typeof r.name === 'string' && r.name.trim()) ||
    id;
  const defaultBaseURL =
    (typeof r.defaultBaseURL === 'string' && r.defaultBaseURL.trim()) ||
    (typeof r.defaultBaseUrl === 'string' && r.defaultBaseUrl.trim()) ||
    (typeof r.baseUrl === 'string' && r.baseUrl.trim()) ||
    (typeof r.baseURL === 'string' && r.baseURL.trim()) ||
    PROVIDER_PRESETS[id]?.baseUrl ||
    '';
  let envVar = '';
  if (typeof r.envVar === 'string' && r.envVar.trim()) envVar = r.envVar.trim();
  else if (typeof r.apiKeyEnvVar === 'string' && r.apiKeyEnvVar.trim()) envVar = r.apiKeyEnvVar.trim();
  else if (Array.isArray(r.envVars) && typeof r.envVars[0] === 'string') envVar = r.envVars[0].trim();
  else envVar = PROVIDER_PRESETS[id]?.apiKeyEnvVar || '';

  const models = normalizeDshModels(r.models);
  const defaultModel =
    (typeof r.defaultModel === 'string' && r.defaultModel.trim()) ||
    (models[0]?.id ?? PROVIDER_PRESETS[id]?.model ?? '');
  if (defaultModel && !models.some(m => m.id === defaultModel)) {
    models.unshift({ id: defaultModel, name: defaultModel });
  }
  const configured = Boolean(r.configured ?? r.hasCredential ?? r.hasApiKey);
  const credentialSource =
    (typeof r.credentialSource === 'string' && r.credentialSource.trim()) ||
    (typeof r.source === 'string' && r.source.trim()) ||
    undefined;
  const apiKeyMask =
    (typeof r.apiKeyMask === 'string' && r.apiKeyMask.trim()) ||
    (typeof r.maskedKey === 'string' && r.maskedKey.trim()) ||
    undefined;

  return {
    id,
    label,
    defaultBaseURL,
    envVar,
    configured,
    ...(credentialSource ? { credentialSource } : {}),
    ...(apiKeyMask ? { apiKeyMask } : {}),
    defaultModel,
    models,
  };
}

export function sortDshProviders(providers: DshProviderInfo[]): DshProviderInfo[] {
  return [...providers].sort((a, b) => {
    if (a.configured !== b.configured) return a.configured ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
}

export interface SecretProbeOptions {
  /** Must be explicitly true for on-demand authorized credential lookup; startup/passive listing defaults to false. */
  allowSecretProbe?: boolean;
}

/** 从 UniDataEngine `agents.dsh.listProviders` 拉取全部 DSH Providers，离线或旧引擎时优雅回落 */
export async function fetchDshProviders(
  context?: vscode.ExtensionContext,
  options: SecretProbeOptions = {}
): Promise<{ providers: DshProviderInfo[]; fromDsh: boolean; error?: string }> {
  const allowSecretProbe = options.allowSecretProbe === true;
  try {
    const res = await gatewayClient().call<unknown>('agents.dsh', 'listProviders', {});
    const rawList = Array.isArray(res)
      ? res
      : res && typeof res === 'object'
        ? (Array.isArray((res as Record<string, unknown>).providers)
            ? ((res as Record<string, unknown>).providers as unknown[])
            : Array.isArray((res as Record<string, unknown>).items)
              ? ((res as Record<string, unknown>).items as unknown[])
              : [])
        : [];
    const normalized = rawList
      .map(normalizeDshProvider)
      .filter((p): p is DshProviderInfo => p !== null);
    if (normalized.length > 0) {
      if (context && allowSecretProbe) {
        for (const p of normalized) {
          if (!p.configured) {
            const localKey = await context.secrets.get(dshApiKeySecretKey(p.id));
            if (localKey && localKey.trim()) {
              p.configured = true;
              p.credentialSource = 'secret-storage';
              p.apiKeyMask = maskApiKey(localKey);
            }
          }
        }
      }
      return { providers: sortDshProviders(normalized), fromDsh: true };
    }
  } catch (err) {
    const fallback = await buildFallbackDshProviders(context, options);
    return { providers: fallback, fromDsh: false, error: errText(err) };
  }
  const fallback = await buildFallbackDshProviders(context, options);
  return { providers: fallback, fromDsh: false };
}

async function buildFallbackDshProviders(
  context?: vscode.ExtensionContext,
  options: SecretProbeOptions = {}
): Promise<DshProviderInfo[]> {
  const allowSecretProbe = options.allowSecretProbe === true;
  const list = FALLBACK_DSH_PROVIDERS.map(p => ({
    ...p,
    models: p.models.map(m => ({ ...m })),
  }));
  for (const p of list) {
    if (context && allowSecretProbe) {
      const localKey = await context.secrets.get(dshApiKeySecretKey(p.id));
      if (localKey && localKey.trim()) {
        p.configured = true;
        p.credentialSource = 'secret-storage';
        p.apiKeyMask = maskApiKey(localKey);
        continue;
      }
    }
    if (allowSecretProbe && p.envVar && process.env[p.envVar]?.trim()) {
      p.configured = true;
      p.credentialSource = 'env';
      p.apiKeyMask = maskApiKey(process.env[p.envVar]!);
    }
  }
  return sortDshProviders(list);
}

// ---------- 配置读写 ----------

export function readDefaultDshModel(): string {
  const val = vscode.workspace.getConfiguration('uniagents').get<string>('defaultModel');
  return typeof val === 'string' ? val.trim() : '';
}

export function writeDefaultDshModel(model: string): Thenable<void> {
  return vscode.workspace
    .getConfiguration('uniagents')
    .update('defaultModel', model.trim(), vscode.ConfigurationTarget.Global);
}

/** 宽松归一化：只保留白名单字段（任何外部传入的 apiKey 字段都会被丢弃） */
export function normalizeModelProfile(raw: unknown): ModelProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : '';
  if (!id) return null;
  const num = (v: unknown, fb: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fb;
  const rawProvider = typeof r.provider === 'string' && r.provider.trim() ? r.provider.trim() : 'openai-compatible';
  const provider = rawProvider === 'zhipuai-coding-plan' ? 'zai-coding-cn' : rawProvider;
  let baseUrl = typeof r.baseUrl === 'string' ? r.baseUrl.trim() : '';
  let apiKeyEnvVar = typeof r.apiKeyEnvVar === 'string' ? r.apiKeyEnvVar.trim() : '';
  if (provider === 'zai-coding-cn') {
    if (baseUrl === 'https://open.bigmodel.cn/api/paas/v4') {
      baseUrl = 'https://open.bigmodel.cn/api/coding/paas/v4';
    }
    if (apiKeyEnvVar === 'ZHIPUAI_API_KEY') {
      apiKeyEnvVar = 'ZAI_CODING_CN_API_KEY';
    }
  }
  return {
    id,
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : '未命名配置',
    provider,
    baseUrl,
    model: typeof r.model === 'string' ? r.model.trim() : '',
    reasoningVariant:
      typeof r.reasoningVariant === 'string' && r.reasoningVariant.trim() ? r.reasoningVariant.trim() : 'off',
    maxTokens: Math.max(1, Math.round(num(r.maxTokens, 4096))),
    temperature: Math.min(2, Math.max(0, num(r.temperature, 0.7))),
    apiKeyEnvVar,
    systemPrompt: typeof r.systemPrompt === 'string' ? r.systemPrompt : '',
  };
}

export function readModelProfiles(): ModelProfile[] {
  const raw = vscode.workspace.getConfiguration('uniagents').get<unknown[]>('modelProfiles');
  const profiles = (Array.isArray(raw) ? raw : [])
    .map(normalizeModelProfile)
    .filter((p): p is ModelProfile => p !== null);
  if (profiles.length === 0) return JSON.parse(JSON.stringify(DEFAULT_MODEL_PROFILES)) as ModelProfile[];
  return profiles;
}

export function writeModelProfiles(profiles: ModelProfile[]): Thenable<void> {
  return vscode.workspace
    .getConfiguration('uniagents')
    .update('modelProfiles', profiles, vscode.ConfigurationTarget.Global);
}

export function readActiveProfileId(): string {
  const id = vscode.workspace.getConfiguration('uniagents').get<string>('activeProfileId');
  return id && id.trim() ? id.trim() : 'default';
}

export function writeActiveProfileId(id: string): Thenable<void> {
  return vscode.workspace
    .getConfiguration('uniagents')
    .update('activeProfileId', id, vscode.ConfigurationTarget.Global);
}

export function nextProfileId(existing: ModelProfile[]): string {
  const used = new Set(existing.map(p => p.id));
  let n = existing.length + 1;
  while (used.has(`profile-${n}`)) n += 1;
  return `profile-${n}`;
}

// ---------- SecretStorage 密钥管理 ----------

export function apiKeySecretKey(profileId: string): string {
  return `uniagents.apiKey.${profileId}`;
}

export function dshApiKeySecretKey(providerId: string): string {
  return `uniagents.dshKey.${providerId}`;
}

/** 掩码显示：`sk-••••1234`（短密钥整体打码，绝不回显原文） */
export function maskApiKey(key: string): string {
  const k = (key || '').trim();
  if (!k) return '';
  if (k.length <= 8) return '••••••••';
  return `${k.slice(0, 3)}••••${k.slice(-4)}`;
}

/** 凭证解析顺序（仅当 allowSecretProbe=true 的按需授权路径才会读取 SecretStorage）：DSH Provider SecretStorage → Profile SecretStorage → 环境变量 */
export async function resolveApiKey(
  context: vscode.ExtensionContext,
  profile: ModelProfile,
  options: SecretProbeOptions = {}
): Promise<{ source: 'secret-storage' | 'env' | null; key: string | null; envVar?: string }> {
  if (options.allowSecretProbe === true) {
    const dshStored = await context.secrets.get(dshApiKeySecretKey(profile.provider));
    if (dshStored && dshStored.trim()) return { source: 'secret-storage', key: dshStored.trim() };
    const stored = await context.secrets.get(apiKeySecretKey(profile.id));
    if (stored && stored.trim()) return { source: 'secret-storage', key: stored.trim() };
  }
  const envVar = (profile.apiKeyEnvVar || '').trim();
  if (envVar && options.allowSecretProbe === true) {
    const val = process.env[envVar];
    if (val && val.trim()) return { source: 'env', key: val.trim(), envVar };
  }
  return { source: null, key: null };
}

/** 仅解析指定 Provider 的本地 SecretStorage 覆盖凭证（需显式 allowSecretProbe=true 按需授权） */
export async function resolveLocalProviderApiKey(
  context: vscode.ExtensionContext,
  providerId: string,
  options: SecretProbeOptions = {}
): Promise<string | null> {
  if (options.allowSecretProbe !== true) return null;
  const pid = (providerId || '').trim();
  if (!pid) return null;
  const dshStored = await context.secrets.get(dshApiKeySecretKey(pid));
  if (dshStored && dshStored.trim()) return dshStored.trim();
  const profiles = readModelProfiles();
  for (const p of profiles) {
    if (p.provider === pid) {
      const stored = await context.secrets.get(apiKeySecretKey(p.id));
      if (stored && stored.trim()) return stored.trim();
    }
  }
  return null;
}

// ---------- 接入就绪自检 ----------

export type SettingsCheckStepStatus = 'PASS' | 'WARN' | 'FAIL';

export interface SettingsCheckStep {
  id: 'server' | 'provider' | 'apiKey' | 'dshProvider';
  title: string;
  status: SettingsCheckStepStatus;
  detail: string;
  hint?: string;
}

export interface SettingsCheckResult {
  ranAtMs: number;
  profileId: string;
  profileName: string;
  steps: SettingsCheckStep[];
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface ProviderProbe {
  ok: boolean;
  latencyMs?: number;
  detail?: string;
  error?: string;
}

/** 探测只接受提供者和模型标识，端点与凭证由获授权的执行服务解析。 */
export async function probeProviderEndpoint(
  provider: string,
  modelId?: string,
  connected = true
): Promise<ProviderProbe> {
  const unavailable = { ok: false, error: '联网探测不可用，请检查 UniGateway、UniFlowEngine 和提供者授权。' };
  if (!connected) return unavailable;
  try {
    const result = await gatewayClient().call<ProviderProbe & { message?: string }>('agents.dsh', 'probeProvider', {
      provider,
      ...(modelId ? { modelId, model: modelId } : {}),
    });
    if (typeof result?.ok !== 'boolean') return unavailable;
    return {
      ok: result.ok,
      latencyMs: typeof result.latencyMs === 'number' ? result.latencyMs : undefined,
      detail: result.detail || result.message,
      error: result.ok ? undefined : result.error || result.message || result.detail || '连通性测试失败',
    };
  } catch {
    return unavailable;
  }
}

/**
 * 四步就绪自检：
 * 1. UniGateway /health
 * 2. DSH Provider 凭证就绪（agents.dsh.listProviders）
 * 3. 目标 Provider API Key / 凭证状态
 * 4. Provider 端点连通性（仅通过 agents.dsh.probeProvider）
 */
export async function runReadinessCheck(
  context: vscode.ExtensionContext,
  target: { provider: string; modelId?: string; baseUrl?: string; envVar?: string; label?: string }
): Promise<SettingsCheckResult> {
  const steps: SettingsCheckStep[] = [];
  const client = gatewayClient();

  // 1. UniGateway
  let serverOk = false;
  try {
    await client.ping(4000);
    serverOk = true;
    steps.push({
      id: 'server',
      title: 'UniGateway',
      status: 'PASS',
      detail: `已连接 ${client.currentServerUrl}（/health 正常）`,
    });
  } catch (err) {
    steps.push({
      id: 'server',
      title: 'UniGateway',
      status: 'FAIL',
      detail: `无法连接 ${client.currentServerUrl}：${errText(err)}`,
      hint: '检查 uniagents.serverUrl 配置，或先运行 uni server use 启动/切换活跃实例',
    });
  }

  // 2. DSH Providers 凭证目录（显式自检按需探测）
  const { providers, fromDsh } = await fetchDshProviders(context, { allowSecretProbe: true });
  const configuredProviders = providers.filter(p => p.configured);
  const matched = providers.find(p => p.id === target.provider);
  if (fromDsh) {
    steps.push({
      id: 'dshProvider',
      title: 'DSH Provider 目录',
      status: configuredProviders.length > 0 ? 'PASS' : 'WARN',
      detail:
        configuredProviders.length > 0
          ? `共 ${providers.length} 个 DSH Provider，已配置凭证 ${configuredProviders.length} 个（${configuredProviders.map(p => p.id).join(', ')}）`
          : `共 ${providers.length} 个 DSH Provider，当前尚无已配置凭证的 Provider`,
      ...(configuredProviders.length === 0 ? { hint: '在上方选择任意 Provider 并保存 API Key 到 DSH' } : {}),
    });
  } else {
    steps.push({
      id: 'dshProvider',
      title: 'DSH Provider 目录',
      status: serverOk ? 'WARN' : 'FAIL',
      detail: serverOk
        ? '当前引擎未提供 agents.dsh.listProviders，已回落至内建 Provider 目录'
        : '无法读取 DSH Provider 目录（依赖 UniGateway 连接）',
      hint: serverOk ? '升级 UniGateway 后可自动发现全部 34+ DSH Provider' : '先恢复 UniGateway 连接后重试',
    });
  }

  // 3. 目标 Provider API Key 凭证（显式自检按需探测）
  const localKey = await resolveLocalProviderApiKey(context, target.provider, { allowSecretProbe: true });
  const envVar = target.envVar || matched?.envVar || PROVIDER_PRESETS[target.provider]?.apiKeyEnvVar || '';
  const envKey = envVar ? process.env[envVar]?.trim() || null : null;
  if (matched?.configured) {
    steps.push({
      id: 'apiKey',
      title: 'API Key 凭证',
      status: 'PASS',
      detail: `DSH 已配置 ${target.provider} 凭证${matched.apiKeyMask ? `（${matched.apiKeyMask}）` : ''}`,
    });
  } else if (localKey) {
    steps.push({
      id: 'apiKey',
      title: 'API Key 凭证',
      status: 'PASS',
      detail: `VSCode SecretStorage 已保存（${maskApiKey(localKey)}）`,
    });
  } else if (envKey) {
    steps.push({
      id: 'apiKey',
      title: 'API Key 凭证',
      status: 'PASS',
      detail: `环境变量 ${envVar} 已提供（${maskApiKey(envKey)}）`,
    });
  } else {
    steps.push({
      id: 'apiKey',
      title: 'API Key 凭证',
      status: target.provider === 'ollama-local' ? 'WARN' : 'FAIL',
      detail: `未检测到 ${target.provider} 的 API Key 凭证`,
      hint: `在 DSH Providers & Models 面板保存 API Key，或设置环境变量 ${envVar || 'UNI_LLM_API_KEY'}`,
    });
  }

  // 4. 本机凭证仅用于上方的就绪提示。
  const probe = await probeProviderEndpoint(target.provider, target.modelId, serverOk);
  const latency = typeof probe.latencyMs === 'number' ? ` (${probe.latencyMs}ms)` : '';
  steps.push({
    id: 'provider',
    title: 'Provider Endpoint',
    status: probe.ok ? 'PASS' : 'FAIL',
    detail: probe.ok
      ? `${target.provider}${target.modelId ? '/' + target.modelId : ''} 连通正常${latency}${probe.detail ? ' · ' + probe.detail : ''}`
      : probe.error,
  });

  return {
    ranAtMs: Date.now(),
    profileId: target.provider,
    profileName: target.label || `${target.provider}${target.modelId ? '/' + target.modelId : ''}`,
    steps,
  };
}
