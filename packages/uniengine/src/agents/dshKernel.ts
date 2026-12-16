/**
 * DshKernelAdapter & DshSlotManager - Official @deepseek-ai/dsh Micro-Kernel Runtime Adapter
 *
 * Isolates all bare `node:fs` and `node:child_process` side effects from `sessionMeta.ts`
 * (mirroring how `cards/ankiBridge.ts` isolates `ankiWorker.py`):
 * - Blue/Green runtime slot management (`slot-a` / `slot-b` + `active-slot.json` + PID 0 auto-rollback)
 * - Whitelist Cordis profile patch (`<dshHome>/profiles/union-micro-kernel.cordis.patch.yml`)
 * - Headless micro-kernel turn execution (`dsh --profile headless --json ...`) with abort propagation
 */
import * as child_process from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DshManager,
  kernelPolicyToEnv,
  presetPluginEntries,
  splitPatchContent,
  type DshPreset,
  type KernelPolicy,
} from './dshManagement.js';
import {
  ZAI_CODING_CN_BASE_URL,
  normalizeDshProviderId,
} from './dshCatalog.js';
import {
  getProviderEnvVars,
  parseProviderModelRef,
  resolveProviderBaseUrl,
  resolveProviderCredential,
} from './dshProviders.js';

export type DshSlotId = 'slot-a' | 'slot-b';

export interface DshSlotProbeResult {
  slot: DshSlotId;
  healthy: boolean;
  version?: string;
  binaryPath?: string;
  packageJsonPath?: string;
  error?: string;
  probedAt: number;
}

export interface DshStatusSnapshot {
  engine: 'dsh-micro-kernel' | 'builtin-fallback';
  dshVersion?: string;
  activeSlot: DshSlotId;
  profile: 'union-micro-kernel';
  dshHome: string;
  binaryPath?: string;
  healthy: boolean;
  slots: Record<DshSlotId, DshSlotProbeResult>;
  lastProbeAt: number;
  forceBuiltin?: boolean;
}

export interface DshSwitchSlotResult {
  ok: boolean;
  rolledBack: boolean;
  activeSlot: DshSlotId;
  targetSlot: DshSlotId;
  error?: string;
  status: DshStatusSnapshot;
}

export interface DshSlotManagerOptions {
  dshHome?: string;
  dshBin?: string;
  probeTimeoutMs?: number;
}

export interface DshChunkEvent {
  type: 'thinking' | 'text' | 'tool_call' | 'tool_result' | 'status' | 'session' | 'final';
  content: string;
  toolName?: string;
  raw?: Record<string, unknown>;
}

export interface DshExecuteTurnInput {
  prompt: string;
  spec: {
    model: {
      provider: string;
      modelId: string;
      thinking?: 'off' | 'low' | 'medium' | 'high';
    };
    env?: {
      skills?: string[];
      plugins?: string[];
      mcpServers?: string[];
      tools?: string[];
    };
    kernelPolicy?: KernelPolicy;
    systemPrompt?: string;
  };
  systemPrompt?: string;
  workspaceRoot?: string;
  llmConfig?: {
    provider?: string;
    model?: string;
    baseUrl?: string;
    apiKey?: string;
    apiKeyEnvVar?: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
  };
  /** Explicit LLM environment variables forwarded to official DSH LLM adapter plugins (never logged). */
  llmEnv?: Record<string, string>;
  sessionId?: string;
  /** Optional DSH agent preset id (fixed at session creation); applied as model + plugin overlay. */
  presetId?: string;
  addDirs?: string[];
  permissionMode?: string;
  signal?: AbortSignal;
  onChunk?: (chunk: DshChunkEvent) => void;
}

export interface DshLlmEnvInput {
  provider?: string;
  modelId?: string;
  thinking?: 'off' | 'low' | 'medium' | 'high';
  baseUrl?: string;
  apiKey?: string;
  apiKeyEnvVar?: string;
  llmEnv?: Record<string, string>;
}

const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]*$/;

/**
 * Derive environment variables for official DSH LLM adapter plugins
 * (`@deepseek-ai/dsh-llm-deepseek-api-key`, `@deepseek-ai/dsh-llm-pi-ai`, etc.).
 * Values are forwarded strictly to the child process env and must never be logged.
 */
export function buildDshLlmEnv(input: DshLlmEnvInput): Record<string, string> {
  const out: Record<string, string> = {};
  const parsed = parseProviderModelRef(input.provider, input.modelId);
  const provider = normalizeDshProviderId(parsed.provider);
  const modelId = parsed.modelId;

  const apiKey = input.apiKey?.trim();
  const explicitBaseUrl = input.baseUrl?.trim();
  const baseUrl =
    explicitBaseUrl ||
    (provider === 'zai-coding-cn'
      ? resolveProviderBaseUrl(provider) ?? ZAI_CODING_CN_BASE_URL
      : provider && provider !== 'anthropic' && provider !== 'openai' && provider !== 'deepseek'
        ? resolveProviderBaseUrl(provider) ?? undefined
        : undefined);
  const apiKeyEnvVar = input.apiKeyEnvVar?.trim();

  const isZaiFamily = provider === 'zai' || provider === 'zai-coding-cn' || provider === 'zhipu';
  const isDashscopeFamily =
    provider === 'dashscope' ||
    provider === 'qwen' ||
    provider === 'bailian' ||
    provider.startsWith('qwen-token-plan');
  const isMoonshotFamily = provider === 'kimi-coding' || provider.startsWith('moonshotai');
  const isMinimaxFamily = provider.startsWith('minimax');

  if (apiKey) {
    if (apiKeyEnvVar && ENV_KEY_RE.test(apiKeyEnvVar)) {
      out[apiKeyEnvVar] = apiKey;
    }
    if (isZaiFamily) {
      out.ZAI_API_KEY = apiKey;
      out.ZHIPUAI_API_KEY = apiKey;
      out.ZAI_CODING_CN_API_KEY = apiKey;
      out.OPENAI_API_KEY = apiKey;
    } else if (provider === 'openai' || provider === 'openai-codex') {
      out.OPENAI_API_KEY = apiKey;
    } else if (provider === 'anthropic') {
      out.ANTHROPIC_API_KEY = apiKey;
    } else if (isDashscopeFamily) {
      out.DASHSCOPE_API_KEY = apiKey;
      out.OPENAI_API_KEY = apiKey;
      if (provider === 'qwen-token-plan-cn') {
        out.QWEN_TOKEN_PLAN_CN_API_KEY = apiKey;
        out.QWEN_TOKEN_PLAN_TEAM_CN_API_KEY = apiKey;
      } else if (provider === 'qwen-token-plan') {
        out.QWEN_TOKEN_PLAN_API_KEY = apiKey;
        out.QWEN_TOKEN_PLAN_TEAM_API_KEY = apiKey;
      } else if (provider === 'qwen-token-plan-individual-cn') {
        out.QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY = apiKey;
        out.QWEN_TOKEN_PLAN_CN_API_KEY = apiKey;
      } else if (provider === 'qwen-token-plan-individual') {
        out.QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY = apiKey;
        out.QWEN_TOKEN_PLAN_API_KEY = apiKey;
      }
    } else if (isMoonshotFamily) {
      out.MOONSHOT_API_KEY = apiKey;
      if (provider === 'kimi-coding') {
        out.KIMI_CODING_API_KEY = apiKey;
        out.KIMI_API_KEY = apiKey;
      }
    } else if (isMinimaxFamily) {
      out.MINIMAX_API_KEY = apiKey;
      if (provider === 'minimax-cn') {
        out.MINIMAX_CN_API_KEY = apiKey;
      }
    } else if (provider === 'google' || provider === 'gemini') {
      out.GEMINI_API_KEY = apiKey;
      out.GOOGLE_API_KEY = apiKey;
    } else if (provider === 'openrouter') {
      out.OPENROUTER_API_KEY = apiKey;
    } else if (provider === 'xai') {
      out.XAI_API_KEY = apiKey;
    } else if (provider === 'groq') {
      out.GROQ_API_KEY = apiKey;
    } else if (provider === 'mistral') {
      out.MISTRAL_API_KEY = apiKey;
    } else if (provider === 'together') {
      out.TOGETHER_API_KEY = apiKey;
    } else if (provider === 'fireworks') {
      out.FIREWORKS_API_KEY = apiKey;
    } else if (provider === 'deepseek' || !provider) {
      out.DEEPSEEK_API_KEY = apiKey;
    } else {
      const envVars = getProviderEnvVars(provider);
      const primaryEnvVar = envVars[0];
      if (primaryEnvVar && ENV_KEY_RE.test(primaryEnvVar)) {
        out[primaryEnvVar] = apiKey;
      } else {
        out.DEEPSEEK_API_KEY = apiKey;
      }
    }
  }

  if (baseUrl) {
    if (isZaiFamily) {
      out.OPENAI_BASE_URL = baseUrl;
      out.ZAI_BASE_URL = baseUrl;
    } else if (provider === 'anthropic') {
      out.ANTHROPIC_BASE_URL = baseUrl;
    } else if (provider === 'openai') {
      out.OPENAI_BASE_URL = baseUrl;
    } else if (provider === 'deepseek' || !provider) {
      out.DEEPSEEK_BASE_URL = baseUrl;
      out.OPENAI_BASE_URL = baseUrl;
    } else {
      out.OPENAI_BASE_URL = baseUrl;
    }
  }

  if (modelId) {
    out.DSH_MODEL = provider ? `${provider}/${modelId}` : modelId;
  }

  if (
    input.thinking === 'off' ||
    input.thinking === 'low' ||
    input.thinking === 'medium' ||
    input.thinking === 'high'
  ) {
    out.DSH_THINKING_LEVEL = input.thinking;
  }

  if (input.llmEnv) {
    for (const [k, v] of Object.entries(input.llmEnv)) {
      if (typeof k === 'string' && ENV_KEY_RE.test(k) && typeof v === 'string' && v.trim()) {
        out[k] = v.trim();
      }
    }
  }

  return out;
}

function collectSecretValues(
  apiKey: string | undefined,
  llmEnv: Record<string, string>
): string[] {
  const secrets = new Set<string>();
  if (apiKey && apiKey.trim().length >= 4) {
    secrets.add(apiKey.trim());
  }
  for (const [k, v] of Object.entries(llmEnv)) {
    if (/(?:KEY|TOKEN|SECRET)/i.test(k) && v.trim().length >= 4) {
      secrets.add(v.trim());
    }
  }
  return Array.from(secrets);
}

function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
}

export interface DshExecuteTurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
}

export interface DshExecuteTurnResult {
  sessionId?: string;
  thinkingText: string;
  text: string;
  toolCalls: Array<{ tool: string; input: unknown; callId?: string }>;
  usage?: DshExecuteTurnUsage;
  exitCode: number;
}

const UNION_MICRO_KERNEL_PATCH_YML = `# Union Micro-Kernel whitelist Cordis overlay over @deepseek-ai/dsh-headless
# Keeps standard context loop, R1 thinking + tool call output, and controlled FS/MCP,
# while explicitly disabling peripheral HMR, desktop account, and telemetry bloat.

- id: hmr
  disabled: true

- id: deepseek-account
  disabled: true

- id: credentials
  disabled: true

- id: authorization
  disabled: true

- id: otel
  disabled: true

- id: session-telemetry-otel
  disabled: true

- id: approval
  config:
    policy: never
`;

interface ProbeCacheEntry {
  key: string;
  result: DshSlotProbeResult;
}

function isJsEntryFile(filePath: string): boolean {
  return /\.(?:mjs|cjs|js)$/i.test(filePath);
}

function isValidSlotId(raw: unknown): raw is DshSlotId {
  return raw === 'slot-a' || raw === 'slot-b';
}

export class DshSlotManager {
  private readonly explicitHome?: string;
  private readonly explicitBin?: string;
  private readonly probeTimeoutMs: number;
  private readonly probeCache = new Map<DshSlotId, ProbeCacheEntry>();

  constructor(options: DshSlotManagerOptions = {}) {
    this.explicitHome = options.dshHome?.trim() || undefined;
    this.explicitBin = options.dshBin?.trim() || undefined;
    this.probeTimeoutMs =
      typeof options.probeTimeoutMs === 'number' && options.probeTimeoutMs > 0
        ? options.probeTimeoutMs
        : 5000;
  }

  public resolveDshHome(): string {
    if (this.explicitHome) return path.resolve(this.explicitHome);
    const envHome = process.env.UNI_DSH_HOME?.trim();
    if (envHome) return path.resolve(envHome);
    return path.join(os.homedir(), '.union', 'dsh');
  }

  public resolveExplicitBin(): string | undefined {
    if (this.explicitBin) return this.explicitBin;
    const envBin = process.env.UNI_DSH_BIN?.trim();
    return envBin || undefined;
  }

  public getProfilePatchPath(): string {
    return path.join(this.resolveDshHome(), 'profiles', 'union-micro-kernel.cordis.patch.yml');
  }

  /** Whitelisted base patch content (without the Union-managed preset section). */
  public static readonly BASE_PATCH_YML = UNION_MICRO_KERNEL_PATCH_YML;

  private readPatchSafe(patchPath: string): string | null {
    try {
      return fs.existsSync(patchPath) ? fs.readFileSync(patchPath, 'utf8') : null;
    } catch {
      return null;
    }
  }

  private writePatchAtomic(patchPath: string, content: string): void {
    fs.mkdirSync(path.dirname(patchPath), { recursive: true });
    const tmp = `${patchPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, patchPath);
  }

  private composePatch(section: string | null): string {
    return section ? `${UNION_MICRO_KERNEL_PATCH_YML}\n${section}` : UNION_MICRO_KERNEL_PATCH_YML;
  }

  public ensureUnionProfilePatch(): string {
    const patchPath = this.getProfilePatchPath();
    try {
      const existing = this.readPatchSafe(patchPath);
      const section = existing ? splitPatchContent(existing).section : null;
      const desired = this.composePatch(section);
      if (existing !== desired) {
        this.writePatchAtomic(patchPath, desired);
      }
    } catch {
      // Best-effort when dshHome is read-only or unavailable
    }
    return patchPath;
  }

  /** Replace the Union-managed preset section (null removes it). Returns false on write failure. */
  public writePresetSection(section: string | null): boolean {
    const patchPath = this.getProfilePatchPath();
    try {
      this.writePatchAtomic(patchPath, this.composePatch(section));
      return true;
    } catch {
      return false;
    }
  }

  /** Regenerate the whitelisted base patch; keeps the preset section unless `keepPresets` is false. */
  public resetUnionProfilePatch(keepPresets = true): boolean {
    const patchPath = this.getProfilePatchPath();
    const existing = this.readPatchSafe(patchPath);
    const section = keepPresets && existing ? splitPatchContent(existing).section : null;
    try {
      this.writePatchAtomic(patchPath, this.composePatch(section));
      return true;
    } catch {
      return false;
    }
  }

  /** Write the per-turn overlay patch inserting a preset's plugin rows; returns its path. */
  public writePresetOverlayPatch(preset: DshPreset): string | undefined {
    const entries = presetPluginEntries(preset);
    if (entries.length === 0) return undefined;
    const overlayPath = path.join(
      this.resolveDshHome(),
      'profiles',
      `union-preset-${preset.id}.cordis.patch.yml`
    );
    const lines = [
      `# Union per-turn overlay for DSH agent preset "${preset.id}" (generated; do not edit)`,
      '- insert:',
      ...entries.flatMap((e) => [
        `    - id: union-preset-${preset.id}-${e.id}`,
        `      name: ${JSON.stringify(e.name)}`,
      ]),
    ];
    const content = `${lines.join('\n')}\n`;
    try {
      if (this.readPatchSafe(overlayPath) !== content) {
        this.writePatchAtomic(overlayPath, content);
      }
      return overlayPath;
    } catch {
      return undefined;
    }
  }

  public readActiveSlotId(): DshSlotId {
    const activeFile = path.join(this.resolveDshHome(), 'active-slot.json');
    try {
      if (!fs.existsSync(activeFile)) return 'slot-a';
      const parsed = JSON.parse(fs.readFileSync(activeFile, 'utf8')) as {
        activeSlot?: unknown;
      };
      return isValidSlotId(parsed?.activeSlot) ? parsed.activeSlot : 'slot-a';
    } catch {
      return 'slot-a';
    }
  }

  private writeActiveSlotAtomic(slotId: DshSlotId, version?: string): void {
    const dshHome = this.resolveDshHome();
    fs.mkdirSync(dshHome, { recursive: true });
    const activeFile = path.join(dshHome, 'active-slot.json');
    const tmpFile = path.join(dshHome, `.active-slot.json.tmp.${process.pid}.${Date.now()}`);
    const payload = {
      activeSlot: slotId,
      version: version ?? null,
      profile: 'union-micro-kernel',
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(tmpFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpFile, activeFile);
  }

  public probeSlot(slotId: DshSlotId, options: { force?: boolean } = {}): DshSlotProbeResult {
    const dshHome = this.resolveDshHome();
    const probedAt = Date.now();
    const slotDir = path.join(dshHome, 'slots', slotId);
    const pkgJsonPath = path.join(slotDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
    const binJsPath = path.join(slotDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
    const dotBinPath = path.join(slotDir, 'node_modules', '.bin', 'dsh');
    const explicitBin = this.resolveExplicitBin();
    const currentActive = this.readActiveSlotId();

    let binaryPath: string | undefined;
    if (fs.existsSync(binJsPath)) {
      binaryPath = binJsPath;
    } else if (fs.existsSync(dotBinPath)) {
      binaryPath = dotBinPath;
    } else if (explicitBin && slotId === currentActive && fs.existsSync(explicitBin)) {
      binaryPath = explicitBin;
    }

    if (!binaryPath) {
      this.probeCache.delete(slotId);
      return {
        slot: slotId,
        healthy: false,
        packageJsonPath: fs.existsSync(pkgJsonPath) ? pkgJsonPath : undefined,
        error: `dsh binary not found for ${slotId} under ${slotDir}`,
        probedAt,
      };
    }

    let pkgVersion: string | undefined;
    const hasPkgJson = fs.existsSync(pkgJsonPath);
    if (hasPkgJson) {
      try {
        const rawPkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { version?: unknown };
        if (typeof rawPkg.version === 'string' && rawPkg.version.trim()) {
          pkgVersion = rawPkg.version.trim();
        }
      } catch (err) {
        return {
          slot: slotId,
          healthy: false,
          binaryPath,
          packageJsonPath: pkgJsonPath,
          error: `invalid package.json for ${slotId}: ${err instanceof Error ? err.message : String(err)}`,
          probedAt,
        };
      }
    }

    let statKey = '';
    try {
      const st = fs.statSync(binaryPath);
      statKey = `${dshHome}|${binaryPath}|${st.mtimeMs}|${st.size}|${pkgVersion ?? ''}`;
    } catch {
      statKey = `${dshHome}|${binaryPath}|${pkgVersion ?? ''}`;
    }

    if (!options.force) {
      const cached = this.probeCache.get(slotId);
      if (cached && cached.key === statKey) {
        return { ...cached.result };
      }
    }

    try {
      const env = { ...process.env, DSH_HOME: dshHome };
      const stdout = isJsEntryFile(binaryPath)
        ? child_process.execFileSync(process.execPath, [binaryPath, '--version'], {
            env,
            timeout: this.probeTimeoutMs,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        : child_process.execFileSync(binaryPath, ['--version'], {
            env,
            timeout: this.probeTimeoutMs,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });

      const lines = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const probedVersion = lines.length > 0 ? lines[lines.length - 1] : undefined;
      const version = pkgVersion ?? probedVersion;
      if (!version) {
        const failResult: DshSlotProbeResult = {
          slot: slotId,
          healthy: false,
          binaryPath,
          packageJsonPath: hasPkgJson ? pkgJsonPath : undefined,
          error: `dsh --version returned empty output for ${slotId}`,
          probedAt,
        };
        this.probeCache.set(slotId, { key: statKey, result: failResult });
        return { ...failResult };
      }

      const okResult: DshSlotProbeResult = {
        slot: slotId,
        healthy: true,
        version,
        binaryPath,
        packageJsonPath: hasPkgJson ? pkgJsonPath : undefined,
        probedAt,
      };
      this.probeCache.set(slotId, { key: statKey, result: okResult });
      return { ...okResult };
    } catch (err) {
      const failResult: DshSlotProbeResult = {
        slot: slotId,
        healthy: false,
        version: pkgVersion,
        binaryPath,
        packageJsonPath: hasPkgJson ? pkgJsonPath : undefined,
        error: `dsh --version probe failed for ${slotId}: ${err instanceof Error ? err.message : String(err)}`,
        probedAt,
      };
      this.probeCache.set(slotId, { key: statKey, result: failResult });
      return { ...failResult };
    }
  }

  public getStatus(options: { force?: boolean } = {}): DshStatusSnapshot {
    const dshHome = this.resolveDshHome();
    this.ensureUnionProfilePatch();

    const activeSlot = this.readActiveSlotId();
    const slotA = this.probeSlot('slot-a', options);
    const slotB = this.probeSlot('slot-b', options);
    const slots: Record<DshSlotId, DshSlotProbeResult> = {
      'slot-a': slotA,
      'slot-b': slotB,
    };

    const activeProbe = slots[activeSlot];
    const forceBuiltin = process.env.UNI_DSH_BACKEND === 'builtin';
    const healthy = activeProbe.healthy;
    const engine: DshStatusSnapshot['engine'] =
      healthy && !forceBuiltin ? 'dsh-micro-kernel' : 'builtin-fallback';

    return {
      engine,
      dshVersion: activeProbe.version,
      activeSlot,
      profile: 'union-micro-kernel',
      dshHome,
      binaryPath: activeProbe.binaryPath,
      healthy,
      slots,
      lastProbeAt: Date.now(),
      ...(forceBuiltin ? { forceBuiltin: true } : {}),
    };
  }

  public switchSlot(targetSlot: DshSlotId): DshSwitchSlotResult {
    if (!isValidSlotId(targetSlot)) {
      throw new Error(`Invalid DSH targetSlot: ${String(targetSlot)}`);
    }

    const previousSlot = this.readActiveSlotId();
    const probe = this.probeSlot(targetSlot, { force: true });

    if (!probe.healthy) {
      const status = this.getStatus();
      return {
        ok: false,
        rolledBack: true,
        activeSlot: previousSlot,
        targetSlot,
        error: probe.error ?? `Target slot ${targetSlot} is unhealthy`,
        status,
      };
    }

    this.writeActiveSlotAtomic(targetSlot, probe.version);
    const status = this.getStatus();
    return {
      ok: true,
      rolledBack: false,
      activeSlot: targetSlot,
      targetSlot,
      status,
    };
  }
}

export class DshKernelAdapter {
  private readonly slotManager: DshSlotManager;

  constructor(slotManager = new DshSlotManager()) {
    this.slotManager = slotManager;
  }

  public getSlotManager(): DshSlotManager {
    return this.slotManager;
  }

  public async executeTurn(input: DshExecuteTurnInput): Promise<DshExecuteTurnResult> {
    if (input.signal?.aborted) {
      throw new Error('ABORTED');
    }

    const status = this.slotManager.getStatus();
    if (status.engine !== 'dsh-micro-kernel' || !status.binaryPath) {
      throw new Error(
        `DSH micro-kernel unavailable (engine=${status.engine}, slot=${status.activeSlot}): ${
          status.slots[status.activeSlot]?.error ?? 'no binary found'
        }`
      );
    }

    const patchPath = this.slotManager.ensureUnionProfilePatch();
    const preset = input.presetId
      ? new DshManager(this.slotManager).resolvePreset(input.presetId)
      : undefined;
    if (input.presetId && !preset) {
      throw new Error(`DSH agent preset not found: ${input.presetId}`);
    }
    const overlayPath = preset ? this.slotManager.writePresetOverlayPatch(preset) : undefined;
    const args: string[] = ['--profile', 'headless', '--patch', patchPath];
    if (overlayPath) {
      args.push('--patch', overlayPath);
    }
    args.push('--json', '--approval-policy', 'never');

    if (input.sessionId) {
      args.push('--session-id', input.sessionId);
    }
    if (input.permissionMode) {
      args.push('--permission-mode', input.permissionMode);
    }
    if (input.addDirs && input.addDirs.length > 0) {
      for (const dir of input.addDirs) {
        if (dir && dir.trim()) {
          args.push('--add-dir', dir.trim());
        }
      }
    }

    const effectiveSystem = input.systemPrompt ?? input.spec.systemPrompt;
    const taskPrompt =
      effectiveSystem && effectiveSystem.trim()
        ? `${effectiveSystem.trim()}\n\n${input.prompt}`
        : input.prompt;
    args.push(taskPrompt);

    const turnProvider = input.llmConfig?.provider ?? input.spec.model?.provider;
    const turnModelId = input.llmConfig?.model ?? input.spec.model?.modelId;
    const parsedTurnModel = parseProviderModelRef(turnProvider, turnModelId);
    const resolvedCred =
      !input.llmConfig?.apiKey && parsedTurnModel.provider
        ? resolveProviderCredential(parsedTurnModel.provider, { dshHome: status.dshHome })
        : null;
    const resolvedBaseUrl =
      input.llmConfig?.baseUrl ??
      (parsedTurnModel.provider
        ? resolveProviderBaseUrl(parsedTurnModel.provider, { dshHome: status.dshHome }) ?? undefined
        : undefined);
    const resolvedApiKey = input.llmConfig?.apiKey ?? resolvedCred?.apiKey ?? undefined;

    const resolvedLlmEnv = buildDshLlmEnv({
      provider: parsedTurnModel.provider || turnProvider,
      modelId: parsedTurnModel.modelId || turnModelId,
      thinking: input.spec.model?.thinking,
      baseUrl: resolvedBaseUrl,
      apiKey: resolvedApiKey,
      apiKeyEnvVar: input.llmConfig?.apiKeyEnvVar ?? resolvedCred?.envVar ?? undefined,
      llmEnv: input.llmEnv,
    });
    const secretValues = collectSecretValues(resolvedApiKey, resolvedLlmEnv);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DSH_HOME: status.dshHome,
      ...resolvedLlmEnv,
    };
    if (preset) {
      // Model/env defaults were merged into the session spec at creation; the turn only
      // carries the preset identity and its plugin overlay.
      env.UNION_DSH_AGENT_PRESET = preset.id;
    }
    const effectiveKernelPolicy = input.spec.kernelPolicy ?? preset?.kernelPolicy;
    if (effectiveKernelPolicy) {
      Object.assign(env, kernelPolicyToEnv(effectiveKernelPolicy));
    }

    const binaryPath = status.binaryPath;
    const cmd = isJsEntryFile(binaryPath) ? process.execPath : binaryPath;
    const cmdArgs = isJsEntryFile(binaryPath) ? [binaryPath, ...args] : args;

    return new Promise<DshExecuteTurnResult>((resolve, reject) => {
      const child = child_process.spawn(cmd, cmdArgs, {
        cwd: input.workspaceRoot || process.cwd(),
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdoutBuf = '';
      let stderrBuf = '';
      let sessionId = input.sessionId;
      let thinkingText = '';
      let finalText = '';
      let turnUsage: DshExecuteTurnUsage | undefined;
      const streamedTextParts: string[] = [];
      const toolCalls: Array<{ tool: string; input: unknown; callId?: string }> = [];
      let aborted = false;
      let settled = false;

      const extractUsageObj = (raw: unknown): DshExecuteTurnUsage | undefined => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
        const u = raw as Record<string, unknown>;
        const num = (v: unknown): number => {
          const n = Number(v);
          return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
        };
        const inputTokens = num(u.inputTokens ?? u.input_tokens ?? u.promptTokens ?? u.prompt_tokens ?? u.input);
        const outputTokens = num(u.outputTokens ?? u.output_tokens ?? u.completionTokens ?? u.completion_tokens ?? u.output);
        const cacheReadTokens = num(u.cacheReadTokens ?? u.cache_read_tokens ?? u.cache_read_input_tokens ?? u.cacheRead);
        const cacheWriteTokens = num(u.cacheWriteTokens ?? u.cache_write_tokens ?? u.cache_creation_input_tokens ?? u.cacheWrite);
        const totalTokens = num(u.totalTokens ?? u.total_tokens ?? u.total);
        if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + totalTokens <= 0) {
          return undefined;
        }
        return {
          inputTokens,
          outputTokens,
          ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
          ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
          ...(totalTokens > 0 ? { totalTokens } : {}),
        };
      };

      const cleanupAbort = (): void => {
        if (input.signal) {
          input.signal.removeEventListener('abort', onAbort);
        }
      };

      const onAbort = (): void => {
        aborted = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        const killTimer = setTimeout(() => {
          try {
            if (child.exitCode === null && !child.killed) {
              child.kill('SIGKILL');
            }
          } catch {
            // ignore
          }
        }, 500);
        killTimer.unref?.();
      };

      if (input.signal) {
        input.signal.addEventListener('abort', onAbort, { once: true });
      }

      const handleLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          return;
        }
        const evType = typeof parsed.type === 'string' ? parsed.type : '';
        if (evType === 'session') {
          if (typeof parsed.sessionId === 'string') {
            sessionId = parsed.sessionId;
          }
          input.onChunk?.({
            type: 'session',
            content: sessionId ?? '',
            raw: parsed,
          });
        } else if (evType === 'thinking') {
          const text = String(parsed.text ?? parsed.content ?? '');
          thinkingText += text;
          input.onChunk?.({ type: 'thinking', content: text, raw: parsed });
        } else if (evType === 'text') {
          const text = String(parsed.text ?? parsed.content ?? '');
          streamedTextParts.push(text);
          input.onChunk?.({ type: 'text', content: text, raw: parsed });
        } else if (evType === 'tool_call') {
          const toolName = String(parsed.tool ?? parsed.name ?? '');
          const callId = typeof parsed.callId === 'string' ? parsed.callId : undefined;
          const toolInput = parsed.input;
          toolCalls.push({ tool: toolName, input: toolInput, callId });
          input.onChunk?.({
            type: 'tool_call',
            toolName,
            content: JSON.stringify(toolInput ?? {}),
            raw: parsed,
          });
        } else if (evType === 'tool_result') {
          input.onChunk?.({
            type: 'tool_result',
            content: String(parsed.result ?? ''),
            raw: parsed,
          });
        } else if (evType === 'status') {
          input.onChunk?.({
            type: 'status',
            content: String(parsed.phase ?? ''),
            raw: parsed,
          });
        } else if (evType === 'usage') {
          const extracted = extractUsageObj(parsed.usage ?? parsed);
          if (extracted) {
            turnUsage = extracted;
          }
        } else if (evType === 'final') {
          if (typeof parsed.sessionId === 'string') {
            sessionId = parsed.sessionId;
          }
          const extracted = extractUsageObj(parsed.usage);
          if (extracted) {
            turnUsage = extracted;
          }
          finalText = String(parsed.text ?? '');
          input.onChunk?.({ type: 'final', content: finalText, raw: parsed });
        }
      };

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdoutBuf += chunk;
        let nl = stdoutBuf.indexOf('\n');
        while (nl >= 0) {
          const line = stdoutBuf.slice(0, nl);
          stdoutBuf = stdoutBuf.slice(nl + 1);
          handleLine(line);
          nl = stdoutBuf.indexOf('\n');
        }
      });

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        if (stderrBuf.length < 16_384) {
          stderrBuf += chunk;
        }
      });

      child.once('error', (err) => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        reject(err);
      });

      child.once('exit', (code) => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        if (stdoutBuf.trim()) {
          handleLine(stdoutBuf);
          stdoutBuf = '';
        }
        if (aborted || input.signal?.aborted) {
          reject(new Error('ABORTED'));
          return;
        }
        const exitCode = code ?? 1;
        if (exitCode !== 0) {
          const safeStderr = redactSecrets(stderrBuf.trim(), secretValues);
          reject(
            new Error(
              `dsh process exited with code ${exitCode}${safeStderr ? `: ${safeStderr}` : ''}`
            )
          );
          return;
        }
        const text = finalText || streamedTextParts.join('');
        resolve({
          sessionId,
          thinkingText,
          text,
          toolCalls,
          ...(turnUsage ? { usage: turnUsage } : {}),
          exitCode,
        });
      });
    });
  }
}
