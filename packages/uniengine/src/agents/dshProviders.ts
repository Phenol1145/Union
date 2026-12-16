/**
 * DSH Native Provider & Model Catalog + ~/.dsh/.credentials.yaml Credential Resolution
 *
 * Dynamically discovers providers and models from the active DSH slot
 * (`@deepseek-ai/dsh-llm-pi-ai` + `@earendil-works/pi-ai`), merges with a rich
 * built-in fallback catalog, resolves credentials from process.env and DSH
 * `.credentials.yaml` (`refs:` section), and supports atomic credential updates
 * without touching other YAML sections (`version`, `records`, etc.).
 *
 * Security invariant: raw API keys are NEVER logged or included in public
 * summary/probe responses; only `{ configured, source, masked }` metadata is exposed.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface DshModelInfo {
  id: string;
  name: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  api?: string;
  baseUrl?: string;
}

export interface DshProviderInfo {
  id: string;
  label: string;
  defaultBaseURL: string | null;
  envVars: string[];
  configured: boolean;
  credentialSource: 'env' | 'dsh-credentials' | null;
  maskedKey: string | null;
  models: DshModelInfo[];
}

export interface ResolvedProviderCredential {
  apiKey: string | null;
  configured: boolean;
  source: 'env' | 'dsh-credentials' | null;
  envVar: string | null;
  masked: string | null;
}

export interface DshProvidersOptions {
  dshHome?: string;
  credentialsPaths?: string[];
  env?: Record<string, string | undefined>;
}

export interface DshProbeProviderResult {
  ok: boolean;
  status: number;
  latencyMs: number;
  message: string;
  providerId: string;
  modelId?: string;
  baseUrl?: string | null;
}

interface RawProviderSpec {
  id: string;
  label?: string;
  env: string[];
  defaultBaseURL?: string | null;
  models?: DshModelInfo[];
}

const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]*$/;

const PROVIDER_ALIASES: Record<string, string> = {
  'zhipuai-coding-plan': 'zai-coding-cn',
  'zhipu-coding': 'zai-coding-cn',
  'glm-coding': 'zai-coding-cn',
  zhipu: 'zai',
  zhipuai: 'zai',
  kimi: 'kimi-coding',
  qwen: 'qwen-token-plan-cn',
  dashscope: 'qwen-token-plan-cn',
  bailian: 'qwen-token-plan-cn',
  gemini: 'google',
};

/**
 * Extra credential env vars checked per canonical provider id (in addition to
 * PROVIDER_DATA.env), ordered by preference.
 */
const EXTRA_PROVIDER_ENV_VARS: Record<string, string[]> = {
  'zai-coding-cn': ['ZAI_CODING_CN_API_KEY', 'ZHIPUAI_API_KEY'],
  zai: ['ZAI_API_KEY', 'ZHIPUAI_API_KEY'],
  'kimi-coding': ['KIMI_CODING_API_KEY', 'KIMI_API_KEY'],
  google: ['GOOGLE_API_KEY', 'GEMINI_API_KEY'],
  'qwen-token-plan-cn': ['QWEN_TOKEN_PLAN_CN_API_KEY', 'DASHSCOPE_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  openrouter: ['OPENROUTER_API_KEY'],
  moonshot: ['MOONSHOT_API_KEY'],
  moonshotai: ['MOONSHOT_API_KEY'],
  'moonshotai-cn': ['MOONSHOT_API_KEY'],
  'minimax-cn': ['MINIMAX_CN_API_KEY', 'MINIMAX_API_KEY'],
  xai: ['XAI_API_KEY'],
  groq: ['GROQ_API_KEY'],
  mistral: ['MISTRAL_API_KEY'],
};

const PROVIDER_LABELS: Record<string, string> = {
  'zai-coding-cn': 'Zhipu GLM Coding Plan (CN)',
  zai: 'Z.AI / Zhipu GLM',
  deepseek: 'DeepSeek',
  'qwen-token-plan-cn': 'Qwen Token Plan (CN)',
  'qwen-token-plan': 'Qwen Token Plan (Global)',
  'kimi-coding': 'Kimi Coding',
  google: 'Google Gemini',
  'google-vertex': 'Google Vertex AI',
  openai: 'OpenAI',
  'openai-codex': 'OpenAI Codex',
  anthropic: 'Anthropic Claude',
  openrouter: 'OpenRouter',
  moonshot: 'Moonshot AI',
  moonshotai: 'Moonshot AI (Global)',
  'moonshotai-cn': 'Moonshot AI (CN)',
  'minimax-cn': 'MiniMax (CN)',
  minimax: 'MiniMax',
  xai: 'xAI Grok',
  groq: 'Groq',
  mistral: 'Mistral AI',
  azure: 'Azure OpenAI',
  'amazon-bedrock': 'Amazon Bedrock',
  fireworks: 'Fireworks AI',
  together: 'Together AI',
  cerebras: 'Cerebras',
  nvidia: 'NVIDIA NIM',
  huggingface: 'Hugging Face',
  'github-copilot': 'GitHub Copilot',
  xiaomi: 'Xiaomi MiMo',
  'xiaomi-token-plan-cn': 'Xiaomi Token Plan (CN)',
};

const BUILTIN_FALLBACK_PROVIDERS: RawProviderSpec[] = [
  {
    id: 'zai-coding-cn',
    label: 'Zhipu GLM Coding Plan (CN)',
    env: ['ZAI_CODING_CN_API_KEY', 'ZHIPUAI_API_KEY'],
    defaultBaseURL: 'https://open.bigmodel.cn/api/coding/paas/v4',
    models: [
      { id: 'glm-4.7', name: 'GLM-4.7', reasoning: true, contextWindow: 128000, maxTokens: 32768 },
      { id: 'glm-4.6', name: 'GLM-4.6', reasoning: true, contextWindow: 128000, maxTokens: 32768 },
      { id: 'glm-4.5', name: 'GLM-4.5', reasoning: true, contextWindow: 128000, maxTokens: 32768 },
      { id: 'glm-4.5-air', name: 'GLM-4.5 Air', reasoning: true, contextWindow: 128000, maxTokens: 16384 },
    ],
  },
  {
    id: 'zai',
    label: 'Z.AI / Zhipu GLM',
    env: ['ZAI_API_KEY', 'ZHIPUAI_API_KEY'],
    defaultBaseURL: 'https://api.z.ai/api/coding/paas/v4',
    models: [
      { id: 'glm-4.7', name: 'GLM-4.7', reasoning: true, contextWindow: 128000, maxTokens: 32768 },
      { id: 'glm-4.6', name: 'GLM-4.6', reasoning: true, contextWindow: 128000, maxTokens: 32768 },
      { id: 'glm-4.5', name: 'GLM-4.5', reasoning: true, contextWindow: 128000, maxTokens: 32768 },
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    env: ['DEEPSEEK_API_KEY'],
    defaultBaseURL: 'https://api.deepseek.com/v1',
    models: [
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner (R1)', reasoning: true, contextWindow: 128000, maxTokens: 65536 },
      { id: 'deepseek-chat', name: 'DeepSeek Chat (V3)', reasoning: false, contextWindow: 128000, maxTokens: 8192 },
    ],
  },
  {
    id: 'qwen-token-plan-cn',
    label: 'Qwen Token Plan (CN)',
    env: ['QWEN_TOKEN_PLAN_CN_API_KEY', 'DASHSCOPE_API_KEY'],
    defaultBaseURL: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    models: [
      { id: 'qwen3-coder-plus', name: 'Qwen3 Coder Plus', reasoning: true, contextWindow: 1000000, maxTokens: 65536 },
      { id: 'qwen3-max', name: 'Qwen3 Max', reasoning: true, contextWindow: 262144, maxTokens: 32768 },
      { id: 'qwen-plus', name: 'Qwen Plus', reasoning: true, contextWindow: 131072, maxTokens: 16384 },
    ],
  },
  {
    id: 'kimi-coding',
    label: 'Kimi Coding',
    env: ['KIMI_CODING_API_KEY', 'KIMI_API_KEY'],
    defaultBaseURL: 'https://api.kimi.com/coding/v1',
    models: [
      { id: 'kimi-for-coding', name: 'Kimi for Coding', reasoning: true, contextWindow: 262144, maxTokens: 32768 },
      { id: 'k2p5', name: 'Kimi K2.5', reasoning: true, contextWindow: 262144, maxTokens: 32768 },
    ],
  },
  {
    id: 'google',
    label: 'Google Gemini',
    env: ['GOOGLE_API_KEY', 'GEMINI_API_KEY'],
    defaultBaseURL: 'https://generativelanguage.googleapis.com/v1beta',
    models: [
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', reasoning: true, contextWindow: 1048576, maxTokens: 65536 },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', reasoning: true, contextWindow: 1048576, maxTokens: 65536 },
    ],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    env: ['OPENAI_API_KEY'],
    defaultBaseURL: 'https://api.openai.com/v1',
    models: [
      { id: 'gpt-4.1', name: 'GPT-4.1', reasoning: false, contextWindow: 1047576, maxTokens: 32768 },
      { id: 'o3', name: 'o3', reasoning: true, contextWindow: 200000, maxTokens: 100000 },
      { id: 'gpt-4o', name: 'GPT-4o', reasoning: false, contextWindow: 128000, maxTokens: 16384 },
    ],
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    env: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
    defaultBaseURL: 'https://api.anthropic.com',
    models: [
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', reasoning: true, contextWindow: 200000, maxTokens: 64000 },
      { id: 'claude-opus-4-1', name: 'Claude Opus 4.1', reasoning: true, contextWindow: 200000, maxTokens: 32000 },
    ],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    env: ['OPENROUTER_API_KEY'],
    defaultBaseURL: 'https://openrouter.ai/api/v1',
    models: [
      { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4 (OpenRouter)', reasoning: true, contextWindow: 200000, maxTokens: 64000 },
      { id: 'deepseek/deepseek-r1', name: 'DeepSeek R1 (OpenRouter)', reasoning: true, contextWindow: 128000, maxTokens: 32768 },
    ],
  },
  {
    id: 'moonshot',
    label: 'Moonshot AI',
    env: ['MOONSHOT_API_KEY'],
    defaultBaseURL: 'https://api.moonshot.cn/v1',
    models: [
      { id: 'kimi-k2-0905-preview', name: 'Kimi K2 Preview', reasoning: false, contextWindow: 256000, maxTokens: 32768 },
    ],
  },
  {
    id: 'minimax-cn',
    label: 'MiniMax (CN)',
    env: ['MINIMAX_CN_API_KEY', 'MINIMAX_API_KEY'],
    defaultBaseURL: 'https://api.minimaxi.com/anthropic',
    models: [
      { id: 'MiniMax-M1', name: 'MiniMax M1', reasoning: true, contextWindow: 1000000, maxTokens: 40000 },
    ],
  },
  {
    id: 'xai',
    label: 'xAI Grok',
    env: ['XAI_API_KEY'],
    defaultBaseURL: 'https://api.x.ai/v1',
    models: [
      { id: 'grok-3', name: 'Grok 3', reasoning: true, contextWindow: 131072, maxTokens: 32768 },
    ],
  },
  {
    id: 'groq',
    label: 'Groq',
    env: ['GROQ_API_KEY'],
    defaultBaseURL: 'https://api.groq.com/openai/v1',
    models: [
      { id: 'llama-3.3-70b-versatile', name: 'Llama 3.3 70B Versatile', reasoning: false, contextWindow: 128000, maxTokens: 32768 },
    ],
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    env: ['MISTRAL_API_KEY'],
    defaultBaseURL: 'https://api.mistral.ai/v1',
    models: [
      { id: 'mistral-large-latest', name: 'Mistral Large', reasoning: false, contextWindow: 128000, maxTokens: 32768 },
    ],
  },
];

export function normalizeProviderId(raw?: string): string {
  const cleaned = String(raw ?? '').trim().toLowerCase();
  if (!cleaned) return '';
  return PROVIDER_ALIASES[cleaned] ?? cleaned;
}

export function parseProviderModelRef(
  provider?: string,
  modelId?: string
): { provider: string; modelId: string } {
  let rawProvider = String(provider ?? '').trim();
  let rawModel = String(modelId ?? '').trim();
  const slashIdx = rawModel.indexOf('/');
  if (slashIdx > 0) {
    const prefix = rawModel.slice(0, slashIdx).trim();
    const rest = rawModel.slice(slashIdx + 1).trim();
    if (!rawProvider) {
      rawProvider = prefix;
      rawModel = rest;
    } else if (normalizeProviderId(prefix) === normalizeProviderId(rawProvider)) {
      rawModel = rest;
    }
  }
  return {
    provider: normalizeProviderId(rawProvider),
    modelId: rawModel,
  };
}

export function maskApiKey(apiKey: string | null | undefined): string | null {
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!trimmed) return null;
  if (trimmed.length <= 4) return '****';
  if (trimmed.length <= 8) return `****${trimmed.slice(-4)}`;
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return JSON.parse(trimmed) as string;
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  // Strip inline comment preceded by whitespace
  const commentIdx = trimmed.search(/\s+#/);
  return (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
}

function formatYamlScalar(value: string): string {
  if (
    /[\s:#"'`{}\[\],&*!|>%@?\\]/.test(value) ||
    /^(?:true|false|null|yes|no|on|off|~|-?\d+(?:\.\d+)?)$/i.test(value)
  ) {
    return JSON.stringify(value);
  }
  return value;
}

/**
 * Safely parse the top-level `refs:` key-value map from a DSH `.credentials.yaml` file.
 * Zero external dependencies; ignores all other sections (`version`, `records`, etc.).
 */
export function parseDshCredentialsRefs(yamlText: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!yamlText) return out;
  const lines = yamlText.split(/\r?\n/);
  let inRefs = false;
  let refsIndent = -1;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = line.length - line.trimStart().length;
    if (!inRefs) {
      if (indent === 0 && /^refs\s*:\s*(?:#.*)?$/.test(trimmed)) {
        inRefs = true;
        refsIndent = -1;
      }
      continue;
    }

    if (indent === 0) {
      // Entered next top-level section (e.g. `records:`)
      break;
    }

    if (refsIndent < 0) {
      refsIndent = indent;
    }
    if (indent !== refsIndent) {
      continue;
    }

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const rawVal = trimmed.slice(colonIdx + 1);
    const val = unquoteYamlScalar(rawVal);
    if (ENV_KEY_RE.test(key) && val) {
      out[key] = val;
    }
  }
  return out;
}

/**
 * Update or remove `refs.<envVar>` inside a DSH `.credentials.yaml` string while
 * preserving `version`, `records`, comments, and all other `refs` entries intact.
 */
export function updateDshCredentialsYaml(
  existingYaml: string,
  envVar: string,
  apiKey: string | null
): string {
  const cleanKey = envVar.trim();
  if (!ENV_KEY_RE.test(cleanKey)) {
    throw new Error(`Invalid credential envVar name: ${envVar}`);
  }
  const cleanVal = typeof apiKey === 'string' ? apiKey.trim() : '';
  const hasTrailingNewline = !existingYaml || existingYaml.endsWith('\n');
  const rawLines = existingYaml ? existingYaml.replace(/\r\n/g, '\n').split('\n') : [];
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  let refsHeaderIdx = -1;
  let refsEmptyInline = false;
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (line.length > 0 && (line[0] === ' ' || line[0] === '\t')) continue;
    const trimmed = line.trim();
    if (/^refs\s*:\s*(?:#.*)?$/.test(trimmed)) {
      refsHeaderIdx = i;
      break;
    }
    if (/^refs\s*:\s*\{\s*\}\s*(?:#.*)?$/.test(trimmed)) {
      refsHeaderIdx = i;
      refsEmptyInline = true;
      break;
    }
  }

  if (refsHeaderIdx < 0) {
    if (!cleanVal) {
      return existingYaml || '';
    }
    const newEntry = `  ${cleanKey}: ${formatYamlScalar(cleanVal)}`;
    if (rawLines.length === 0) {
      return `version: 1\nrefs:\n${newEntry}\n`;
    }
    const versionIdx = rawLines.findIndex(
      (l) => l.length > 0 && l[0] !== ' ' && l[0] !== '\t' && /^version\s*:/.test(l.trim())
    );
    const insertAt = versionIdx >= 0 ? versionIdx + 1 : 0;
    const prefix = versionIdx >= 0 ? ['refs:', newEntry] : ['version: 1', 'refs:', newEntry];
    rawLines.splice(insertAt, 0, ...prefix);
    return rawLines.join('\n') + (hasTrailingNewline ? '\n' : '');
  }

  if (refsEmptyInline) {
    if (!cleanVal) {
      return existingYaml;
    }
    rawLines[refsHeaderIdx] = 'refs:';
    rawLines.splice(refsHeaderIdx + 1, 0, `  ${cleanKey}: ${formatYamlScalar(cleanVal)}`);
    return rawLines.join('\n') + (hasTrailingNewline ? '\n' : '');
  }

  // Locate span of lines belonging to `refs:` block
  let blockEndIdx = rawLines.length;
  let lastEntryIdx = refsHeaderIdx;
  let indentStr = '  ';
  let existingEntryIdx = -1;

  for (let i = refsHeaderIdx + 1; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      blockEndIdx = i;
      break;
    }
    const currentIndent = line.slice(0, indent);
    if (lastEntryIdx === refsHeaderIdx) {
      indentStr = currentIndent;
    }
    lastEntryIdx = i;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx > 0 && trimmed.slice(0, colonIdx).trim() === cleanKey) {
      existingEntryIdx = i;
    }
  }

  if (cleanVal) {
    const formattedLine = `${indentStr}${cleanKey}: ${formatYamlScalar(cleanVal)}`;
    if (existingEntryIdx >= 0) {
      rawLines[existingEntryIdx] = formattedLine;
    } else {
      const insertAt = lastEntryIdx >= refsHeaderIdx ? lastEntryIdx + 1 : blockEndIdx;
      rawLines.splice(insertAt, 0, formattedLine);
    }
  } else if (existingEntryIdx >= 0) {
    rawLines.splice(existingEntryIdx, 1);
  }

  return rawLines.join('\n') + (hasTrailingNewline ? '\n' : '');
}

export function defaultDshCredentialsPaths(dshHome?: string): string[] {
  const home = os.homedir();
  const resolvedDshHome =
    dshHome?.trim() || process.env.UNI_DSH_HOME?.trim() || path.join(home, '.union', 'dsh');
  const paths = [
    path.join(home, '.dsh', '.credentials.yaml'),
    path.join(resolvedDshHome, '.credentials.yaml'),
  ];
  return Array.from(new Set(paths.map((p) => path.resolve(p))));
}

export function readDshCredentialsRefs(credentialsPaths?: string[]): Record<string, string> {
  const paths = credentialsPaths ?? defaultDshCredentialsPaths();
  const merged: Record<string, string> = {};
  // Reverse so earlier paths (e.g. ~/.dsh/.credentials.yaml) take precedence
  for (let i = paths.length - 1; i >= 0; i--) {
    const p = paths[i];
    try {
      if (!fs.existsSync(p)) continue;
      const content = fs.readFileSync(p, 'utf8');
      const parsed = parseDshCredentialsRefs(content);
      Object.assign(merged, parsed);
    } catch {
      // Ignore unreadable or missing credential file
    }
  }
  return merged;
}

export function setDshCredential(
  envVar: string,
  apiKey: string,
  options: { credentialsPath?: string } = {}
): {
  ok: true;
  envVar: string;
  configured: boolean;
  masked: string | null;
  credentialsPath: string;
} {
  const cleanEnvVar = String(envVar ?? '').trim();
  if (!ENV_KEY_RE.test(cleanEnvVar)) {
    throw new Error(`Invalid credential envVar: ${String(envVar)}`);
  }
  const cleanApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const targetPath = path.resolve(
    options.credentialsPath?.trim() || path.join(os.homedir(), '.dsh', '.credentials.yaml')
  );

  let existing = '';
  try {
    if (fs.existsSync(targetPath)) {
      existing = fs.readFileSync(targetPath, 'utf8');
    }
  } catch {
    existing = '';
  }

  const updated = updateDshCredentialsYaml(existing, cleanEnvVar, cleanApiKey || null);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, updated, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);

  return {
    ok: true,
    envVar: cleanEnvVar,
    configured: Boolean(cleanApiKey),
    masked: maskApiKey(cleanApiKey),
    credentialsPath: targetPath,
  };
}

function resolveActiveDshSlotDir(dshHome?: string): string | null {
  const root = path.resolve(
    dshHome?.trim() || process.env.UNI_DSH_HOME?.trim() || path.join(os.homedir(), '.union', 'dsh')
  );
  let activeSlot = 'slot-a';
  try {
    const activeSlotPath = path.join(root, 'active-slot.json');
    if (fs.existsSync(activeSlotPath)) {
      const parsed = JSON.parse(fs.readFileSync(activeSlotPath, 'utf8')) as {
        activeSlot?: unknown;
      };
      if (parsed.activeSlot === 'slot-a' || parsed.activeSlot === 'slot-b') {
        activeSlot = parsed.activeSlot;
      }
    }
  } catch {
    // default slot-a
  }
  const candidates = [activeSlot, activeSlot === 'slot-a' ? 'slot-b' : 'slot-a'];
  for (const slot of candidates) {
    const dir = path.join(root, 'slots', slot);
    if (fs.existsSync(path.join(dir, 'node_modules'))) {
      return dir;
    }
  }
  return null;
}

/**
 * Parse `PROVIDER_DATA = { ... };` from `@deepseek-ai/dsh-llm-pi-ai/lib/index.js`
 * without executing arbitrary code.
 */
function loadDynamicProviderData(slotDir: string): Record<string, { env: string[]; defaultBaseURL?: string }> {
  const filePath = path.join(
    slotDir,
    'node_modules',
    '@deepseek-ai',
    'dsh-llm-pi-ai',
    'lib',
    'index.js'
  );
  if (!fs.existsSync(filePath)) return {};

  try {
    const text = fs.readFileSync(filePath, 'utf8');
    const marker = 'PROVIDER_DATA = {';
    const startIdx = text.indexOf(marker);
    if (startIdx < 0) return {};

    // Find matching closing brace for PROVIDER_DATA object
    const openBraceIdx = startIdx + marker.length - 1;
    let depth = 0;
    let inString: string | null = null;
    let escaped = false;
    let endBraceIdx = -1;
    for (let i = openBraceIdx; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === inString) {
          inString = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        inString = ch;
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          endBraceIdx = i;
          break;
        }
      }
    }
    if (endBraceIdx < 0) return {};

    const objLiteral = text.slice(openBraceIdx, endBraceIdx + 1);
    // Convert unquoted JS object keys (`env:`, `defaultBaseURL:`, `baseURLEnv:`) to valid JSON
    const jsonText = objLiteral
      .replace(/([{,\s])([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g, '$1"$2":')
      .replace(/,\s*([}\]])/g, '$1');

    const parsed = JSON.parse(jsonText) as Record<
      string,
      { env?: unknown; defaultBaseURL?: unknown }
    >;
    const out: Record<string, { env: string[]; defaultBaseURL?: string }> = {};
    for (const [id, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue;
      const env = Array.isArray(entry.env)
        ? entry.env.filter((x): x is string => typeof x === 'string' && ENV_KEY_RE.test(x))
        : [];
      const defaultBaseURL =
        typeof entry.defaultBaseURL === 'string' && entry.defaultBaseURL.trim()
          ? entry.defaultBaseURL.trim()
          : undefined;
      out[id] = { env, ...(defaultBaseURL ? { defaultBaseURL } : {}) };
    }
    return out;
  } catch {
    return {};
  }
}

function loadDynamicPiAiModels(slotDir: string): Map<string, { models: DshModelInfo[]; baseUrl?: string }> {
  const result = new Map<string, { models: DshModelInfo[]; baseUrl?: string }>();
  const dataDir = path.join(
    slotDir,
    'node_modules',
    '@earendil-works',
    'pi-ai',
    'dist',
    'providers',
    'data'
  );
  if (!fs.existsSync(dataDir)) return result;

  let files: string[];
  try {
    files = fs.readdirSync(dataDir).filter((f) => f.endsWith('.json'));
  } catch {
    return result;
  }

  for (const file of files) {
    const providerId = file.slice(0, -'.json'.length);
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8')) as Record<
        string,
        Record<string, Record<string, unknown>>
      >;
      const models: DshModelInfo[] = [];
      const seen = new Set<string>();
      let discoveredBaseUrl: string | undefined;

      for (const [apiName, group] of Object.entries(raw)) {
        if (!group || typeof group !== 'object') continue;
        for (const [key, item] of Object.entries(group)) {
          if (!item || typeof item !== 'object') continue;
          const isChat = key.startsWith('chat:') || item.type === 'chat' || !item.type;
          if (!isChat) continue;
          const id = typeof item.id === 'string' ? item.id.trim() : '';
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const baseUrl =
            typeof item.baseUrl === 'string' && item.baseUrl.trim() ? item.baseUrl.trim() : undefined;
          if (!discoveredBaseUrl && baseUrl) {
            discoveredBaseUrl = baseUrl;
          }
          models.push({
            id,
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id,
            ...(typeof item.reasoning === 'boolean' ? { reasoning: item.reasoning } : {}),
            ...(typeof item.contextWindow === 'number' ? { contextWindow: item.contextWindow } : {}),
            ...(typeof item.maxTokens === 'number' ? { maxTokens: item.maxTokens } : {}),
            ...(typeof item.api === 'string' ? { api: item.api } : { api: apiName }),
            ...(baseUrl ? { baseUrl } : {}),
          });
        }
      }

      result.set(providerId, { models, baseUrl: discoveredBaseUrl });
    } catch {
      // Skip malformed provider JSON
    }
  }

  return result;
}

function dedupeStrings(items: string[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  return out;
}

function mergeModels(primary: DshModelInfo[], fallback: DshModelInfo[]): DshModelInfo[] {
  const seen = new Set<string>();
  const out: DshModelInfo[] = [];
  for (const m of [...primary, ...fallback]) {
    if (!m.id || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

function formatProviderLabel(id: string): string {
  if (PROVIDER_LABELS[id]) return PROVIDER_LABELS[id];
  return id
    .split('-')
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join(' ');
}

function buildMergedCatalog(options: DshProvidersOptions = {}): Map<string, RawProviderSpec> {
  const catalog = new Map<string, RawProviderSpec>();

  // 1. Seed built-in fallback
  for (const entry of BUILTIN_FALLBACK_PROVIDERS) {
    catalog.set(entry.id, {
      id: entry.id,
      label: entry.label,
      env: [...entry.env],
      defaultBaseURL: entry.defaultBaseURL ?? null,
      models: entry.models ? entry.models.map((m) => ({ ...m })) : [],
    });
  }

  // 2. Overlay dynamic DSH slot catalog (PROVIDER_DATA + pi-ai models)
  const slotDir = resolveActiveDshSlotDir(options.dshHome);
  if (slotDir) {
    const dynamicProviders = loadDynamicProviderData(slotDir);
    const dynamicModels = loadDynamicPiAiModels(slotDir);

    const allDynamicIds = new Set<string>([
      ...Object.keys(dynamicProviders),
      ...dynamicModels.keys(),
    ]);

    for (const id of allDynamicIds) {
      const existing = catalog.get(id);
      const dynProv = dynamicProviders[id];
      const dynMod = dynamicModels.get(id);

      const extraEnv = EXTRA_PROVIDER_ENV_VARS[id] ?? [];
      const env = dedupeStrings([
        ...extraEnv,
        ...(dynProv?.env ?? []),
        ...(existing?.env ?? []),
      ]);

      // Keep built-in /v1 normalization for deepseek if dynamic omits /v1, otherwise prefer dynamic
      let defaultBaseURL =
        dynProv?.defaultBaseURL ?? dynMod?.baseUrl ?? existing?.defaultBaseURL ?? null;
      if (id === 'deepseek' && defaultBaseURL === 'https://api.deepseek.com') {
        defaultBaseURL = 'https://api.deepseek.com/v1';
      }

      const models = mergeModels(dynMod?.models ?? [], existing?.models ?? []);

      catalog.set(id, {
        id,
        label: existing?.label ?? formatProviderLabel(id),
        env,
        defaultBaseURL,
        models,
      });
    }
  }

  // Ensure EXTRA_PROVIDER_ENV_VARS are always included for known providers
  for (const [id, spec] of catalog.entries()) {
    const extra = EXTRA_PROVIDER_ENV_VARS[id];
    if (extra) {
      spec.env = dedupeStrings([...extra, ...spec.env]);
    }
  }

  return catalog;
}

export function getProviderEnvVars(
  providerId: string,
  options: DshProvidersOptions = {}
): string[] {
  const canonical = normalizeProviderId(providerId);
  if (!canonical) return [];
  const catalog = buildMergedCatalog(options);
  const spec = catalog.get(canonical);
  const extra = EXTRA_PROVIDER_ENV_VARS[canonical] ?? [];
  const combined = dedupeStrings([...extra, ...(spec?.env ?? [])]);
  if (combined.length > 0) return combined;
  const fallbackVar = `${canonical.replace(/[^a-z0-9]+/gi, '_').toUpperCase()}_API_KEY`;
  return ENV_KEY_RE.test(fallbackVar) ? [fallbackVar] : [];
}

export function resolveProviderBaseUrl(
  providerId: string,
  options: DshProvidersOptions = {}
): string | null {
  const canonical = normalizeProviderId(providerId);
  if (!canonical) return null;
  const catalog = buildMergedCatalog(options);
  return catalog.get(canonical)?.defaultBaseURL ?? null;
}

export function resolveProviderCredential(
  providerId: string,
  options: DshProvidersOptions = {}
): ResolvedProviderCredential {
  const canonical = normalizeProviderId(providerId);
  if (!canonical) {
    return { apiKey: null, configured: false, source: null, envVar: null, masked: null };
  }

  const envVars = getProviderEnvVars(canonical, options);
  const envMap = options.env ?? process.env;

  // 1. Check process.env first
  for (const envVar of envVars) {
    const raw = envMap[envVar]?.trim();
    if (raw) {
      return {
        apiKey: raw,
        configured: true,
        source: 'env',
        envVar,
        masked: maskApiKey(raw),
      };
    }
  }

  // 2. Check ~/.dsh/.credentials.yaml & ~/.union/dsh/.credentials.yaml refs
  const credPaths = options.credentialsPaths ?? defaultDshCredentialsPaths(options.dshHome);
  const refs = readDshCredentialsRefs(credPaths);
  for (const envVar of envVars) {
    const raw = refs[envVar]?.trim();
    if (raw) {
      return {
        apiKey: raw,
        configured: true,
        source: 'dsh-credentials',
        envVar,
        masked: maskApiKey(raw),
      };
    }
  }

  return {
    apiKey: null,
    configured: false,
    source: null,
    envVar: envVars[0] ?? null,
    masked: null,
  };
}

export function listDshProviders(options: DshProvidersOptions = {}): DshProviderInfo[] {
  const catalog = buildMergedCatalog(options);
  const envMap = options.env ?? process.env;
  const credPaths = options.credentialsPaths ?? defaultDshCredentialsPaths(options.dshHome);
  const refs = readDshCredentialsRefs(credPaths);

  const providers: DshProviderInfo[] = [];
  for (const spec of catalog.values()) {
    let configured = false;
    let credentialSource: 'env' | 'dsh-credentials' | null = null;
    let maskedKey: string | null = null;

    for (const envVar of spec.env) {
      const val = envMap[envVar]?.trim();
      if (val) {
        configured = true;
        credentialSource = 'env';
        maskedKey = maskApiKey(val);
        break;
      }
    }
    if (!configured) {
      for (const envVar of spec.env) {
        const val = refs[envVar]?.trim();
        if (val) {
          configured = true;
          credentialSource = 'dsh-credentials';
          maskedKey = maskApiKey(val);
          break;
        }
      }
    }

    providers.push({
      id: spec.id,
      label: spec.label ?? formatProviderLabel(spec.id),
      defaultBaseURL: spec.defaultBaseURL ?? null,
      envVars: spec.env,
      configured,
      credentialSource,
      maskedKey,
      models: spec.models ?? [],
    });
  }

  // Sort: configured providers first, then alphabetical by id
  providers.sort((a, b) => {
    if (a.configured !== b.configured) {
      return a.configured ? -1 : 1;
    }
    return a.id.localeCompare(b.id);
  });

  return providers;
}

export function listDshProvidersSummary(options: DshProvidersOptions = {}): {
  providers: DshProviderInfo[];
  defaultProvider: string;
  defaultModel: string;
} {
  const providers = listDshProviders(options);
  const preferredOrder = [
    'deepseek',
    'zai-coding-cn',
    'qwen-token-plan-cn',
    'kimi-coding',
    'google',
    'openai',
    'anthropic',
  ];
  let chosen =
    preferredOrder
      .map((id) => providers.find((p) => p.id === id && p.configured))
      .find(Boolean) ??
    providers.find((p) => p.configured) ??
    providers.find((p) => p.id === 'deepseek') ??
    providers[0];

  const defaultProvider = chosen?.id ?? 'deepseek';
  const defaultModel = chosen?.models[0]?.id ?? 'deepseek-reasoner';
  return { providers, defaultProvider, defaultModel };
}

function redactSecret(text: string, secret: string | null): string {
  if (!secret || secret.length < 4) return text;
  return text.split(secret).join('[REDACTED]');
}

export async function probeDshProvider(
  input: {
    providerId: string;
    modelId?: string;
    timeoutMs?: number;
  } & DshProvidersOptions
): Promise<DshProbeProviderResult> {
  const canonical = normalizeProviderId(input.providerId);
  if (!canonical) {
    return {
      ok: false,
      status: 0,
      latencyMs: 0,
      message: 'Missing providerId',
      providerId: '',
    };
  }

  const baseUrl = resolveProviderBaseUrl(canonical, input);
  const cred = resolveProviderCredential(canonical, input);

  if (!baseUrl) {
    return {
      ok: false,
      status: 0,
      latencyMs: 0,
      message: `No defaultBaseURL configured for provider ${canonical}`,
      providerId: canonical,
      modelId: input.modelId,
      baseUrl: null,
    };
  }

  if (!cred.apiKey) {
    return {
      ok: false,
      status: 0,
      latencyMs: 0,
      message: `No API key configured for provider ${canonical} (expected ${cred.envVar ?? 'API_KEY'})`,
      providerId: canonical,
      modelId: input.modelId,
      baseUrl,
    };
  }

  const trimmedBase = baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = { Accept: 'application/json' };
  let probeUrl = `${trimmedBase}/models`;

  if (canonical === 'anthropic' || trimmedBase.endsWith('/anthropic')) {
    probeUrl = `${trimmedBase}/v1/models`;
    headers['x-api-key'] = cred.apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (canonical === 'google') {
    headers['x-goog-api-key'] = cred.apiKey;
  } else {
    headers['Authorization'] = `Bearer ${cred.apiKey}`;
  }

  const timeoutMs =
    typeof input.timeoutMs === 'number' && input.timeoutMs > 0 ? input.timeoutMs : 8000;
  const startMs = Date.now();
  try {
    const response = await fetch(probeUrl, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Math.max(0, Date.now() - startMs);
    if (response.ok) {
      return {
        ok: true,
        status: response.status,
        latencyMs,
        message: `Connected to ${canonical} (${response.status} OK)`,
        providerId: canonical,
        modelId: input.modelId,
        baseUrl,
      };
    }
    let detail = response.statusText || `HTTP ${response.status}`;
    try {
      const bodyText = (await response.text()).slice(0, 200);
      if (bodyText.trim()) {
        detail = `${response.status}: ${bodyText.trim()}`;
      }
    } catch {
      // ignore
    }
    return {
      ok: false,
      status: response.status,
      latencyMs,
      message: redactSecret(detail, cred.apiKey),
      providerId: canonical,
      modelId: input.modelId,
      baseUrl,
    };
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - startMs);
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 0,
      latencyMs,
      message: redactSecret(rawMsg, cred.apiKey),
      providerId: canonical,
      modelId: input.modelId,
      baseUrl,
    };
  }
}
