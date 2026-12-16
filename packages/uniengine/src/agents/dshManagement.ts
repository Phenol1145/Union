/**
 * DSH preset / plugin / skill / kernel management (Union-owned side effects).
 *
 * - Agent presets are persisted as official `@deepseek-ai/dsh-agent-preset` declaration rows
 *   (plus a `@deepseek-ai/dsh-agent-preset-registry` row carrying `config.default`) inside a
 *   Union-managed section of `<dshHome>/profiles/union-micro-kernel.cordis.patch.yml`.
 *   The headless one-shot profile composes no preset roster, so the rows stay `disabled: true`
 *   there; Union applies the selected preset per turn (model + plugin overlay patch).
 * - Plugins are managed on the Union DSH profile (`headless`) by forwarding to
 *   `dsh plugin --profile headless <pnpm args>` and by editing `dsh.profile.bundles`.
 * - Skills are discovered from the same roots `@deepseek-ai/dsh-skill-filesystem` scans.
 * - Kernel install / update / doctor implement Blue/Green upgrades into the inactive slot.
 */
import * as child_process from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DshSlotId, DshSlotManager, DshSlotProbeResult, DshSwitchSlotResult } from './dshKernel.js';
import {
  loadDshProviderCatalog,
  type DshCatalogResult,
} from './dshCatalog.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface KernelPolicy {
  enabled: boolean;
  kernelId?: string;
  persistentSession: boolean;
  allowBash: boolean;
  allowNetwork: boolean;
  allowFileWrite: boolean;
}

export type KernelPolicyAction = 'kernel_exec' | 'bash' | 'network' | 'file_write';

export interface KernelPolicyCheckResult {
  allowed: boolean;
  action: KernelPolicyAction;
  reason?: string;
}

export const DEFAULT_KERNEL_POLICY: KernelPolicy = {
  enabled: true,
  kernelId: 'python-default',
  persistentSession: true,
  allowBash: true,
  allowNetwork: true,
  allowFileWrite: true,
};

export function normalizeKernelPolicy(raw: unknown, fallback: KernelPolicy = DEFAULT_KERNEL_POLICY): KernelPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback };
  }
  const r = raw as Record<string, unknown>;
  const kernelId =
    typeof r.kernelId === 'string' && r.kernelId.trim()
      ? r.kernelId.trim()
      : fallback.kernelId;
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : fallback.enabled,
    ...(kernelId ? { kernelId } : {}),
    persistentSession:
      typeof r.persistentSession === 'boolean' ? r.persistentSession : fallback.persistentSession,
    allowBash: typeof r.allowBash === 'boolean' ? r.allowBash : fallback.allowBash,
    allowNetwork: typeof r.allowNetwork === 'boolean' ? r.allowNetwork : fallback.allowNetwork,
    allowFileWrite:
      typeof r.allowFileWrite === 'boolean' ? r.allowFileWrite : fallback.allowFileWrite,
  };
}

export function checkKernelPolicyAction(
  policy: KernelPolicy | undefined,
  action: KernelPolicyAction
): KernelPolicyCheckResult {
  const p = policy ?? DEFAULT_KERNEL_POLICY;
  switch (action) {
    case 'kernel_exec':
      return p.enabled
        ? { allowed: true, action }
        : { allowed: false, action, reason: 'Kernel execution denied: kernelPolicy.enabled is false' };
    case 'bash':
      return p.allowBash
        ? { allowed: true, action }
        : { allowed: false, action, reason: 'Bash execution denied: kernelPolicy.allowBash is false' };
    case 'network':
      return p.allowNetwork
        ? { allowed: true, action }
        : { allowed: false, action, reason: 'Network access denied: kernelPolicy.allowNetwork is false' };
    case 'file_write':
      return p.allowFileWrite
        ? { allowed: true, action }
        : { allowed: false, action, reason: 'File write denied: kernelPolicy.allowFileWrite is false' };
    default:
      return { allowed: false, action, reason: `Unknown kernelPolicy action: ${String(action)}` };
  }
}

export function kernelPolicyToEnv(policy: KernelPolicy | undefined): Record<string, string> {
  const p = policy ?? DEFAULT_KERNEL_POLICY;
  return {
    UNION_AGENT_KERNEL_ENABLED: p.enabled ? '1' : '0',
    UNION_AGENT_KERNEL_ID: p.kernelId ?? '',
    UNION_AGENT_KERNEL_PERSISTENT: p.persistentSession ? '1' : '0',
    UNION_AGENT_ALLOW_BASH: p.allowBash ? '1' : '0',
    UNION_AGENT_ALLOW_NETWORK: p.allowNetwork ? '1' : '0',
    UNION_AGENT_ALLOW_FILE_WRITE: p.allowFileWrite ? '1' : '0',
  };
}

export interface DshPreset {
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  model?: string;
  skills?: string[];
  plugins?: string[];
  mcpServers?: string[];
  tools?: string[];
  kernelPolicy?: KernelPolicy;
}

export type DshAgentPreset = DshPreset;

export const BUILTIN_DEFAULT_PRESET_ID = 'default-union';

export const BUILTIN_DEFAULT_PRESET: DshPreset = {
  id: BUILTIN_DEFAULT_PRESET_ID,
  name: 'Union 默认助手',
  description: '内置开箱即用的 Union 默认助手预设（不可删除）',
  builtin: true,
  model: 'deepseek/deepseek-reasoner',
  skills: [],
  plugins: ['@union/dsh-plugin-unilab', '@union/dsh-plugin-unisearch'],
  mcpServers: ['uni-mcp'],
  tools: ['vault_read', 'pointer_query'],
  kernelPolicy: {
    enabled: true,
    kernelId: 'python-default',
    persistentSession: true,
    allowBash: true,
    allowNetwork: true,
    allowFileWrite: true,
  },
};

export interface DshPresetList {
  presets: DshPreset[];
  defaultId?: string;
  patchPath: string;
  recoveredFromFallback?: boolean;
}

export interface DshPluginEntry {
  name: string;
  version?: string;
  enabled: boolean;
  source: 'bundle' | 'package';
  category?: 'core' | 'llm-adapter' | 'plugin';
  official?: boolean;
  description?: string;
  children?: string[];
  tools?: string[];
}

export interface DshPluginList {
  profile: string;
  profileDir: string;
  plugins: DshPluginEntry[];
}

export interface DshSkillEntry {
  name: string;
  description?: string;
  source: string;
  path?: string;
}

export interface DshOpResult {
  ok: boolean;
  log?: string;
  error?: string;
}

export interface DshDoctorCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface DshDoctorReport {
  ok: boolean;
  slot: DshSlotId;
  checks: DshDoctorCheck[];
}

export interface DshInstallResult {
  ok: boolean;
  slot: DshSlotId;
  version: string;
  installedVersion?: string;
  probe?: DshSlotProbeResult;
  activated: boolean;
  switch?: DshSwitchSlotResult;
  log?: string;
  error?: string;
}

export type DshUpdateStep = 'resolve' | 'install' | 'probe' | 'doctor' | 'activate';

export interface DshUpdateResult {
  ok: boolean;
  currentVersion?: string;
  targetVersion?: string;
  channel: string;
  upToDate: boolean;
  updateAvailable: boolean;
  checkOnly: boolean;
  slot?: DshSlotId;
  installed: boolean;
  activated: boolean;
  failedStep?: DshUpdateStep;
  probe?: DshSlotProbeResult;
  doctor?: DshDoctorReport;
  switch?: DshSwitchSlotResult;
  log?: string;
  error?: string;
  rollbackHint: string;
}

export class DshManagementError extends Error {
  constructor(
    public readonly code: 'INVALID_PARAMS' | 'NOT_FOUND' | 'UNAVAILABLE',
    message: string
  ) {
    super(message);
    this.name = 'DshManagementError';
  }
}

export const UNION_DSH_PROFILE = 'headless';
export const DSH_PACKAGE_NAME = '@deepseek-ai/dsh';
const PRESET_ROW_PLUGIN = '@deepseek-ai/dsh-agent-preset';
const REGISTRY_ROW_PLUGIN = '@deepseek-ai/dsh-agent-preset-registry';
const REGISTRY_ROW_ID = 'union-agent-preset-registry';
export const PRESET_SECTION_BEGIN = '# >>> union-agent-presets (managed by Union: UniAgents dashboard / `ue dsh presets`)';
export const PRESET_SECTION_END = '# <<< union-agent-presets';
const PROTECTED_BUNDLES = new Set(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless']);
const PRESET_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const LOG_LIMIT = 16_384;

// ---------------------------------------------------------------------------
// Preset section (de)serialization
// ---------------------------------------------------------------------------

function cleanList(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const v = item.trim();
    if (v && !out.includes(v)) out.push(v);
  }
  return out.length > 0 ? out : undefined;
}

function cleanText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim();
  return v || undefined;
}

/** Validate and normalize a preset coming from RPC / CLI input. */
export function normalizePreset(raw: unknown): DshPreset {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DshManagementError('INVALID_PARAMS', '`preset` 必须为对象');
  }
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  if (!PRESET_ID_RE.test(id)) {
    throw new DshManagementError(
      'INVALID_PARAMS',
      `无效预设 id: ${JSON.stringify(r.id ?? '')}（仅允许小写字母、数字与连字符，且不能以连字符开头）`
    );
  }
  const preset: DshPreset = { id, name: cleanText(r.name) ?? id };
  if (id === BUILTIN_DEFAULT_PRESET_ID || r.builtin === true) {
    preset.builtin = true;
  }
  const description = cleanText(r.description);
  if (description) preset.description = description;
  const model = cleanText(r.model);
  if (model) preset.model = model;
  for (const key of ['skills', 'plugins', 'mcpServers', 'tools'] as const) {
    const list = cleanList(r[key]);
    if (list) preset[key] = list;
  }
  if (r.kernelPolicy && typeof r.kernelPolicy === 'object' && !Array.isArray(r.kernelPolicy)) {
    preset.kernelPolicy = normalizeKernelPolicy(r.kernelPolicy);
  }
  return preset;
}

interface PresetState {
  presets: DshPreset[];
  defaultId?: string;
  recoveredFromFallback?: boolean;
}

function pluginRowId(pkg: string, index: number): string {
  const slug = pkg
    .replace(/^@[^/]+\//, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'plugin'}-${index + 1}`;
}

/** Child Cordis entries derived from a preset's plugin package list. */
export function presetPluginEntries(preset: DshPreset): Array<{ id: string; name: string }> {
  return (preset.plugins ?? []).map((pkg, idx) => ({ id: pluginRowId(pkg, idx), name: pkg }));
}

/** Render the Union-managed preset section (YAML; JSON flow maps are valid YAML 1.2). */
export function renderPresetSection(state: PresetState): string | null {
  if (state.presets.length === 0 && !state.defaultId) return null;
  const lines: string[] = [
    PRESET_SECTION_BEGIN,
    '# Rows follow the @deepseek-ai/dsh-agent-preset schema (id, name, description, order, plugins).',
    '# The headless one-shot profile composes no preset roster, so rows stay disabled here;',
    '# Union records the selected preset at session creation and overlays it per turn.',
    '# `config.union` carries Union-side fields (model, skills, mcpServers, tools).',
    '- insert:',
    `    - id: ${REGISTRY_ROW_ID}`,
    `      name: '${REGISTRY_ROW_PLUGIN}'`,
    '      disabled: true',
  ];
  if (state.defaultId) {
    lines.push(`      config: ${JSON.stringify({ default: state.defaultId })}`);
  }
  state.presets.forEach((preset, order) => {
    const config: Record<string, unknown> = {
      id: preset.id,
      name: preset.name,
      ...(preset.description ? { description: preset.description } : {}),
      order: order + 1,
      plugins: presetPluginEntries(preset),
    };
    const union: Record<string, unknown> = {};
    if (preset.model) union.model = preset.model;
    if (preset.builtin) union.builtin = true;
    for (const key of ['skills', 'plugins', 'mcpServers', 'tools'] as const) {
      if (preset[key] && preset[key]!.length > 0) union[key] = preset[key];
    }
    if (preset.kernelPolicy) union.kernelPolicy = preset.kernelPolicy;
    if (Object.keys(union).length > 0) config.union = union;
    lines.push(`    - id: preset-${preset.id}`);
    lines.push(`      name: '${PRESET_ROW_PLUGIN}'`);
    lines.push('      disabled: true');
    lines.push(`      config: ${JSON.stringify(config)}`);
  });
  lines.push(PRESET_SECTION_END);
  return `${lines.join('\n')}\n`;
}

/** Split a patch file into the base part and the Union-managed preset section. */
export function splitPatchContent(content: string): { base: string; section: string | null } {
  const begin = content.indexOf(PRESET_SECTION_BEGIN);
  if (begin < 0) return { base: content, section: null };
  const endIdx = content.indexOf(PRESET_SECTION_END, begin);
  const end = endIdx < 0 ? content.length : endIdx + PRESET_SECTION_END.length;
  let section = content.slice(begin, end);
  if (!section.endsWith('\n')) section += '\n';
  const base = (content.slice(0, begin) + content.slice(end)).replace(/\n{2,}$/, '\n');
  return { base, section };
}

/** Parse the Union-managed preset section; throws on malformed rows. */
export function parsePresetSection(section: string | null): PresetState {
  const state: PresetState = { presets: [] };
  if (!section) return state;
  let current: { id?: string; name?: string; config?: Record<string, unknown> } | null = null;
  const rows: Array<{ id?: string; name?: string; config?: Record<string, unknown> }> = [];
  for (const rawLine of section.split(/\r?\n/)) {
    const rowStart = /^\s*-\s+id:\s*(.+?)\s*$/.exec(rawLine);
    if (rowStart) {
      current = { id: rowStart[1].replace(/^['"]|['"]$/g, '') };
      rows.push(current);
      continue;
    }
    if (!current) continue;
    const nameMatch = /^\s+name:\s*(.+?)\s*$/.exec(rawLine);
    if (nameMatch) {
      current.name = nameMatch[1].replace(/^['"]|['"]$/g, '');
      continue;
    }
    const configMatch = /^\s+config:\s*(.+?)\s*$/.exec(rawLine);
    if (configMatch) {
      const parsed = JSON.parse(configMatch[1]) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        current.config = parsed as Record<string, unknown>;
      } else {
        throw new Error('Malformed preset config row');
      }
    }
  }
  const ordered: Array<{ order: number; preset: DshPreset }> = [];
  for (const row of rows) {
    if (row.name === REGISTRY_ROW_PLUGIN) {
      const def = row.config?.default;
      if (typeof def === 'string' && def.trim()) state.defaultId = def.trim();
      continue;
    }
    if (row.name !== PRESET_ROW_PLUGIN || !row.config) continue;
    const cfg = row.config;
    const union = (cfg.union && typeof cfg.union === 'object' ? cfg.union : {}) as Record<string, unknown>;
    const declaredPlugins = Array.isArray(cfg.plugins)
      ? (cfg.plugins as unknown[])
          .map((entry) =>
            entry && typeof entry === 'object' ? (entry as { name?: unknown }).name : undefined
          )
          .filter((n): n is string => typeof n === 'string' && !!n)
      : [];
    try {
      const preset = normalizePreset({
        id: cfg.id,
        name: cfg.name,
        description: cfg.description,
        builtin: union.builtin,
        model: union.model,
        skills: union.skills,
        plugins: union.plugins ?? declaredPlugins,
        mcpServers: union.mcpServers,
        tools: union.tools,
        kernelPolicy: union.kernelPolicy,
      });
      ordered.push({ order: typeof cfg.order === 'number' ? cfg.order : ordered.length + 1, preset });
    } catch {
      // skip malformed declaration rows
    }
  }
  ordered.sort((a, b) => a.order - b.order);
  state.presets = ordered.map((o) => o.preset);
  return state;
}

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------

export interface DshCommandResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

function isJsEntry(p: string): boolean {
  return /\.(?:mjs|cjs|js)$/i.test(p);
}

/** Run a command asynchronously with timeout; `.js` entries are run through the current Node. */
export function runCommand(
  cmd: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }
): Promise<DshCommandResult> {
  const realCmd = isJsEntry(cmd) ? process.execPath : cmd;
  const realArgs = isJsEntry(cmd) ? [cmd, ...args] : args;
  return new Promise((resolve) => {
    child_process.execFile(
      realCmd,
      realArgs,
      {
        cwd: options.cwd,
        env: options.env ?? process.env,
        timeout: options.timeoutMs,
        maxBuffer: 32 * 1024 * 1024,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        const out = String(stdout ?? '');
        const errOut = String(stderr ?? '');
        if (err) {
          const e = err as NodeJS.ErrnoException & { code?: unknown; killed?: boolean; signal?: string };
          const timedOut = e.killed && e.signal === 'SIGTERM';
          resolve({
            ok: false,
            code: typeof e.code === 'number' ? e.code : null,
            stdout: out,
            stderr: errOut,
            error: timedOut ? `timeout after ${options.timeoutMs}ms` : e.message,
          });
          return;
        }
        resolve({ ok: true, code: 0, stdout: out, stderr: errOut });
      }
    );
  });
}

function combineLog(res: DshCommandResult): string | undefined {
  const text = [res.stdout.trim(), res.stderr.trim(), res.error ? `error: ${res.error}` : '']
    .filter(Boolean)
    .join('\n');
  if (!text) return undefined;
  return text.length > LOG_LIMIT ? `${text.slice(0, LOG_LIMIT)}\n...[truncated]` : text;
}

function readJsonFile<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// Semver helpers (minimal)
// ---------------------------------------------------------------------------

interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  pre: Array<string | number>;
  raw: string;
}

export function parseVersion(raw: string): ParsedVersion | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw.trim());
  if (!m) return undefined;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [],
    raw: raw.trim(),
  };
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return a.localeCompare(b);
  for (const k of ['major', 'minor', 'patch'] as const) {
    if (pa[k] !== pb[k]) return pa[k] - pb[k];
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const n = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < n; i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    if (typeof x === 'number') return -1;
    if (typeof y === 'number') return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function prereleaseId(version: string): string | undefined {
  const pv = parseVersion(version);
  if (!pv || pv.pre.length === 0) return undefined;
  const first = pv.pre[0];
  return typeof first === 'string' ? first : String(first);
}

/** Check a node version against a simple engines range (`>=x.y.z`, `^x`, `x.y.z`, `||` unions). */
export function satisfiesNodeRange(nodeVersion: string, range: string): boolean | undefined {
  const v = nodeVersion.replace(/^v/, '');
  const alternatives = range.split('||').map((s) => s.trim()).filter(Boolean);
  if (alternatives.length === 0) return undefined;
  let understood = false;
  for (const alt of alternatives) {
    const parts = alt.split(/\s+/).filter(Boolean);
    let all = true;
    let altUnderstood = true;
    for (const part of parts) {
      const m = /^(>=|>|<=|<|\^|~|=)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(part);
      if (!m) {
        altUnderstood = false;
        break;
      }
      const target = `${m[2]}.${m[3] ?? '0'}.${m[4] ?? '0'}`;
      const cmp = compareVersions(v, target);
      const op = m[1] ?? '=';
      const ok =
        op === '>=' ? cmp >= 0
        : op === '>' ? cmp > 0
        : op === '<=' ? cmp <= 0
        : op === '<' ? cmp < 0
        : op === '^' ? cmp >= 0 && parseVersion(v)?.major === Number(m[2])
        : op === '~' ? cmp >= 0 && parseVersion(v)?.major === Number(m[2]) && parseVersion(v)?.minor === Number(m[3] ?? 0)
        : m[3] === undefined ? parseVersion(v)?.major === Number(m[2]) : cmp === 0;
      if (!ok) all = false;
    }
    if (!altUnderstood) continue;
    understood = true;
    if (all) return true;
  }
  return understood ? false : undefined;
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

export interface DshManagerOptions {
  /** npm executable (or `.js` entry); defaults to `$UNI_DSH_NPM_BIN` or `npm`. */
  npmBin?: string;
  /** Shared agent config root for skills; defaults to `$DSH_AGENTS_HOME` or `~/.agents`. */
  agentsHome?: string;
  pluginTimeoutMs?: number;
  installTimeoutMs?: number;
}

export class DshManager {
  constructor(
    private readonly slots: DshSlotManager,
    private readonly options: DshManagerOptions = {}
  ) {}

  // ---------- presets ----------

  private cloneBuiltinPreset(): DshPreset {
    return {
      ...BUILTIN_DEFAULT_PRESET,
      skills: [...(BUILTIN_DEFAULT_PRESET.skills ?? [])],
      plugins: [...(BUILTIN_DEFAULT_PRESET.plugins ?? [])],
      mcpServers: [...(BUILTIN_DEFAULT_PRESET.mcpServers ?? [])],
      tools: [...(BUILTIN_DEFAULT_PRESET.tools ?? [])],
      kernelPolicy: BUILTIN_DEFAULT_PRESET.kernelPolicy
        ? { ...BUILTIN_DEFAULT_PRESET.kernelPolicy }
        : { ...DEFAULT_KERNEL_POLICY },
    };
  }

  private readState(): PresetState {
    const patchPath = this.slots.getProfilePatchPath();
    let content = '';
    try {
      if (!fs.existsSync(patchPath)) {
        return { presets: [], recoveredFromFallback: false };
      }
      content = fs.readFileSync(patchPath, 'utf8');
    } catch {
      return { presets: [], recoveredFromFallback: true };
    }
    const { base, section } = splitPatchContent(content);
    if (section !== null) {
      try {
        return { ...parsePresetSection(section), recoveredFromFallback: false };
      } catch {
        return { presets: [], recoveredFromFallback: true };
      }
    }
    // Check if non-empty patch file without preset section looks like corrupted YAML
    const trimmed = base.trim();
    if (trimmed.length > 0) {
      const nonCommentLines = trimmed
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith('#'));
      const looksCorrupt =
        nonCommentLines.length > 0 &&
        nonCommentLines.some((l) => /^[:{}\[\]]{2,}/.test(l) || (!l.includes(':') && !l.startsWith('-')));
      if (looksCorrupt) {
        return { presets: [], recoveredFromFallback: true };
      }
    }
    return { presets: [], recoveredFromFallback: false };
  }

  private writeState(state: PresetState): void {
    const ok = this.slots.writePresetSection(renderPresetSection(state));
    if (!ok) {
      throw new DshManagementError('UNAVAILABLE', `无法写入 DSH profile patch: ${this.slots.getProfilePatchPath()}`);
    }
  }

  public listPresets(): DshPresetList {
    const state = this.readState();
    const presets = state.presets.map((p) =>
      p.id === BUILTIN_DEFAULT_PRESET_ID ? { ...p, builtin: true } : p
    );
    if (!presets.some((p) => p.id === BUILTIN_DEFAULT_PRESET_ID)) {
      presets.unshift(this.cloneBuiltinPreset());
    }
    const defaultId =
      state.defaultId && presets.some((p) => p.id === state.defaultId)
        ? state.defaultId
        : BUILTIN_DEFAULT_PRESET_ID;
    const out: DshPresetList = {
      presets,
      defaultId,
      patchPath: this.slots.getProfilePatchPath(),
      ...(state.recoveredFromFallback ? { recoveredFromFallback: true } : {}),
    };
    return out;
  }

  public upsertPreset(raw: unknown): DshPreset {
    const preset = normalizePreset(raw);
    const state = this.readState();
    const idx = state.presets.findIndex((p) => p.id === preset.id);
    if (idx >= 0) state.presets[idx] = preset;
    else state.presets.push(preset);
    this.writeState(state);
    return preset;
  }

  public deletePreset(id: string): { ok: boolean } {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) throw new DshManagementError('INVALID_PARAMS', '`id` 必填');
    if (cleanId === BUILTIN_DEFAULT_PRESET_ID) {
      throw new DshManagementError(
        'INVALID_PARAMS',
        `内置默认预设 ${BUILTIN_DEFAULT_PRESET_ID} 不可删除`
      );
    }
    const state = this.readState();
    const idx = state.presets.findIndex((p) => p.id === cleanId);
    if (idx < 0) throw new DshManagementError('NOT_FOUND', `预设不存在: ${cleanId}`);
    state.presets.splice(idx, 1);
    if (state.defaultId === cleanId) state.defaultId = undefined;
    this.writeState(state);
    return { ok: true };
  }

  public setDefaultPreset(id: string | null | undefined): { ok: boolean } {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    const state = this.readState();
    const exists =
      !cleanId ||
      cleanId === BUILTIN_DEFAULT_PRESET_ID ||
      state.presets.some((p) => p.id === cleanId);
    if (!exists) {
      throw new DshManagementError('NOT_FOUND', `预设不存在: ${cleanId}`);
    }
    state.defaultId = cleanId || undefined;
    this.writeState(state);
    return { ok: true };
  }

  /** Resolve an explicit preset, or the default (falling back to `default-union`) when `id` is omitted. */
  public resolvePreset(id?: string | null): DshPreset | undefined {
    const listed = this.listPresets();
    const target = typeof id === 'string' && id.trim() ? id.trim() : listed.defaultId;
    if (!target) return undefined;
    return listed.presets.find((p) => p.id === target);
  }

  // ---------- plugins ----------

  public getProfileDir(): string {
    return path.join(this.slots.resolveDshHome(), 'profiles', UNION_DSH_PROFILE);
  }

  private readInstalledPackage(name: string): {
    version?: string;
    description?: string;
    children?: string[];
    tools?: string[];
  } | undefined {
    const candidates = [
      path.join(this.getProfileDir(), 'node_modules', name, 'package.json'),
    ];
    const status = this.slots.getStatus();
    const slotDir = path.join(status.dshHome, 'slots', status.activeSlot, 'node_modules');
    candidates.push(path.join(slotDir, name, 'package.json'));
    for (const file of candidates) {
      const pkg = readJsonFile<{
        version?: unknown;
        description?: unknown;
        dependencies?: Record<string, unknown>;
        tools?: unknown;
        dsh?: { tools?: unknown };
        union?: { tools?: unknown };
        exports?: Record<string, unknown>;
      }>(file);
      if (pkg) {
        const children =
          pkg.dependencies && typeof pkg.dependencies === 'object' && !Array.isArray(pkg.dependencies)
            ? Object.keys(pkg.dependencies).filter((k) => k.trim().length > 0)
            : [];
        const rawTools = [
          ...(Array.isArray(pkg.tools) ? pkg.tools : []),
          ...(Array.isArray(pkg.dsh?.tools) ? pkg.dsh!.tools : []),
          ...(Array.isArray(pkg.union?.tools) ? pkg.union!.tools : []),
        ].filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
        if (pkg.exports && typeof pkg.exports === 'object' && !Array.isArray(pkg.exports)) {
          for (const expKey of Object.keys(pkg.exports)) {
            const m = /^\.\/tools\/([a-zA-Z0-9._-]+)$/.exec(expKey);
            if (m && m[1]) rawTools.push(m[1]);
          }
        }
        const tools = Array.from(new Set(rawTools));
        return {
          version: typeof pkg.version === 'string' ? pkg.version : undefined,
          description: typeof pkg.description === 'string' ? pkg.description : undefined,
          ...(children.length > 0 ? { children } : {}),
          ...(tools.length > 0 ? { tools } : {}),
        };
      }
    }
    return undefined;
  }

  private readDisabledPatchIds(): Set<string> {
    const disabled = new Set<string>();
    const patchPath = this.slots.getProfilePatchPath();
    let content = '';
    try {
      if (!fs.existsSync(patchPath)) return disabled;
      content = fs.readFileSync(patchPath, 'utf8');
    } catch {
      return disabled;
    }
    const { base } = splitPatchContent(content);
    let currentId: string | undefined;
    for (const rawLine of base.split(/\r?\n/)) {
      const idMatch = /^\s*-\s+id:\s*([^\s#]+)/.exec(rawLine);
      if (idMatch) {
        currentId = idMatch[1].replace(/^['"]|['"]$/g, '');
        continue;
      }
      if (currentId && /^\s+disabled:\s*true\b/.test(rawLine)) {
        disabled.add(currentId);
      }
    }
    return disabled;
  }

  private isOfficialLlmAdapterPackage(name: string): boolean {
    return /^@deepseek-ai\/dsh-llm(?:-[a-z0-9-]+)?$/.test(name) && !/(?:mock|testkit)/i.test(name);
  }

  private isOfficialLlmAdapterDisabled(pkgName: string, disabledIds: Set<string>): boolean {
    const shortName = pkgName.replace(/^@deepseek-ai\//, '');
    const withoutDsh = shortName.replace(/^dsh-/, '');
    const withoutLlm = withoutDsh.replace(/^llm-/, '');
    if (disabledIds.has(shortName) || disabledIds.has(withoutDsh)) return true;
    // e.g. dsh-llm-deepseek-account depends on disabled `deepseek-account`
    if (withoutLlm === 'deepseek-account' && disabledIds.has('deepseek-account')) return true;
    return false;
  }

  private discoverOfficialLlmAdapters(
    disabledIds: Set<string>,
    baseEnabled: boolean
  ): DshPluginEntry[] {
    const status = this.slots.getStatus();
    const scopeDir = path.join(status.dshHome, 'slots', status.activeSlot, 'node_modules', '@deepseek-ai');
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(scopeDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const adapters: DshPluginEntry[] = [];
    for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const pkgName = `@deepseek-ai/${ent.name}`;
      if (!this.isOfficialLlmAdapterPackage(pkgName)) continue;
      const installed = this.readInstalledPackage(pkgName);
      if (!installed) continue;
      const enabled = baseEnabled && !this.isOfficialLlmAdapterDisabled(pkgName, disabledIds);
      const entry: DshPluginEntry = {
        name: pkgName,
        enabled,
        source: 'bundle',
        category: 'llm-adapter',
        official: true,
      };
      if (installed.version) entry.version = installed.version;
      if (installed.description) entry.description = installed.description;
      if (installed.children) entry.children = installed.children;
      if (installed.tools) entry.tools = installed.tools;
      adapters.push(entry);
    }
    return adapters;
  }

  public listPlugins(): DshPluginList {
    const profileDir = this.getProfileDir();
    const pkg = readJsonFile<{
      dependencies?: Record<string, string>;
      dsh?: { profile?: { bundles?: unknown } };
    }>(path.join(profileDir, 'package.json'));
    const plugins: DshPluginEntry[] = [];
    const seen = new Set<string>();
    let baseEnabled = true;
    if (pkg) {
      const deps = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {};
      const bundles = Array.isArray(pkg.dsh?.profile?.bundles)
        ? (pkg.dsh!.profile!.bundles as unknown[]).filter((b): b is string => typeof b === 'string')
        : [];
      baseEnabled = bundles.length === 0 || bundles.includes('@deepseek-ai/dsh-base') || bundles.includes('@deepseek-ai/dsh-headless');
      const push = (name: string, enabled: boolean): void => {
        if (seen.has(name)) return;
        seen.add(name);
        const installed = this.readInstalledPackage(name);
        const isOfficial = name.startsWith('@deepseek-ai/');
        const category: DshPluginEntry['category'] = PROTECTED_BUNDLES.has(name)
          ? 'core'
          : this.isOfficialLlmAdapterPackage(name)
            ? 'llm-adapter'
            : 'plugin';
        const entry: DshPluginEntry = {
          name,
          enabled,
          source: Object.prototype.hasOwnProperty.call(deps, name) ? 'package' : 'bundle',
          category,
          ...(isOfficial ? { official: true } : {}),
        };
        const version = installed?.version ?? (typeof deps[name] === 'string' ? deps[name] : undefined);
        if (version) entry.version = version;
        if (installed?.description) entry.description = installed.description;
        if (installed?.children) entry.children = installed.children;
        if (installed?.tools) entry.tools = installed.tools;
        plugins.push(entry);
      };
      for (const b of bundles) push(b, true);
      for (const d of Object.keys(deps)) push(d, false);
    }

    const disabledIds = this.readDisabledPatchIds();
    const llmAdapters = this.discoverOfficialLlmAdapters(disabledIds, baseEnabled);
    if (llmAdapters.length > 0) {
      const baseEntry = plugins.find((p) => p.name === '@deepseek-ai/dsh-base');
      if (baseEntry) {
        const mergedChildren = new Set<string>(baseEntry.children ?? []);
        for (const adapter of llmAdapters) {
          mergedChildren.add(adapter.name);
        }
        baseEntry.children = Array.from(mergedChildren);
      }
      for (const adapter of llmAdapters) {
        if (!seen.has(adapter.name)) {
          seen.add(adapter.name);
          plugins.push(adapter);
        }
      }
    }

    return { profile: UNION_DSH_PROFILE, profileDir, plugins };
  }

  private async runDsh(args: string[], timeoutMs: number): Promise<DshCommandResult> {
    const status = this.slots.getStatus();
    if (!status.binaryPath || !status.healthy) {
      return {
        ok: false,
        code: null,
        stdout: '',
        stderr: '',
        error: `DSH binary unavailable for ${status.activeSlot}: ${status.slots[status.activeSlot]?.error ?? 'unhealthy'}`,
      };
    }
    return runCommand(status.binaryPath, args, {
      env: { ...process.env, DSH_HOME: status.dshHome },
      timeoutMs,
      cwd: status.dshHome,
    });
  }

  private validatePackageArg(raw: unknown, label: string): string {
    const v = typeof raw === 'string' ? raw.trim() : '';
    if (!v) throw new DshManagementError('INVALID_PARAMS', `\`${label}\` 必填`);
    if (v.startsWith('-') || /\s/.test(v)) {
      throw new DshManagementError('INVALID_PARAMS', `无效 ${label}: ${JSON.stringify(v)}`);
    }
    return v;
  }

  public async installPlugin(spec: unknown): Promise<DshOpResult> {
    const clean = this.validatePackageArg(spec, 'spec');
    const res = await this.runDsh(
      ['plugin', '--profile', UNION_DSH_PROFILE, 'add', clean],
      this.options.pluginTimeoutMs ?? 300_000
    );
    return { ok: res.ok, log: combineLog(res), ...(res.ok ? {} : { error: res.error ?? `exit ${res.code}` }) };
  }

  public async removePlugin(name: unknown): Promise<DshOpResult> {
    const clean = this.validatePackageArg(name, 'name');
    if (PROTECTED_BUNDLES.has(clean)) {
      throw new DshManagementError('INVALID_PARAMS', `核心 bundle 不可移除: ${clean}`);
    }
    const res = await this.runDsh(
      ['plugin', '--profile', UNION_DSH_PROFILE, 'remove', clean],
      this.options.pluginTimeoutMs ?? 300_000
    );
    return { ok: res.ok, log: combineLog(res), ...(res.ok ? {} : { error: res.error ?? `exit ${res.code}` }) };
  }

  public setPluginEnabled(name: unknown, enabled: unknown): DshOpResult {
    const clean = this.validatePackageArg(name, 'name');
    if (typeof enabled !== 'boolean') {
      throw new DshManagementError('INVALID_PARAMS', '`enabled` 必须为布尔值');
    }
    if (!enabled && PROTECTED_BUNDLES.has(clean)) {
      throw new DshManagementError('INVALID_PARAMS', `核心 bundle 不可停用: ${clean}`);
    }
    const file = path.join(this.getProfileDir(), 'package.json');
    const pkg = readJsonFile<Record<string, unknown>>(file);
    if (!pkg) throw new DshManagementError('NOT_FOUND', `DSH profile 未初始化: ${file}`);
    const deps = (pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}) as Record<string, unknown>;
    const dsh = (pkg.dsh && typeof pkg.dsh === 'object' ? pkg.dsh : {}) as Record<string, unknown>;
    const profile = (dsh.profile && typeof dsh.profile === 'object' ? dsh.profile : {}) as Record<string, unknown>;
    const bundles = Array.isArray(profile.bundles)
      ? (profile.bundles as unknown[]).filter((b): b is string => typeof b === 'string')
      : [];
    const has = bundles.includes(clean);
    if (enabled && !has && !Object.prototype.hasOwnProperty.call(deps, clean)) {
      throw new DshManagementError('NOT_FOUND', `插件未安装: ${clean}`);
    }
    if (!enabled && !has && !Object.prototype.hasOwnProperty.call(deps, clean)) {
      throw new DshManagementError('NOT_FOUND', `插件不存在: ${clean}`);
    }
    if (enabled === has) return { ok: true, log: `${clean} already ${enabled ? 'enabled' : 'disabled'}` };
    const next = enabled ? [...bundles, clean] : bundles.filter((b) => b !== clean);
    profile.bundles = next;
    dsh.profile = profile;
    pkg.dsh = dsh;
    writeJsonAtomic(file, pkg);
    return { ok: true, log: `${clean} ${enabled ? 'enabled (appended to dsh.profile.bundles)' : 'disabled (dependency retained)'}` };
  }

  // ---------- skills ----------

  public listSkills(workspaceRoot?: string): { skills: DshSkillEntry[] } {
    const roots: Array<{ dir: string; source: string }> = [];
    if (workspaceRoot && workspaceRoot.trim()) {
      roots.push({ dir: path.join(workspaceRoot, '.dsh', 'skills'), source: 'project' });
      roots.push({ dir: path.join(workspaceRoot, '.agents', 'skills'), source: 'project' });
    }
    roots.push({ dir: path.join(this.slots.resolveDshHome(), 'skills'), source: 'dsh' });
    const agentsHome =
      this.options.agentsHome ?? (process.env.DSH_AGENTS_HOME?.trim() || path.join(os.homedir(), '.agents'));
    roots.push({ dir: path.join(agentsHome, 'skills'), source: 'agents' });

    const skills: DshSkillEntry[] = [];
    const seen = new Set<string>();
    for (const root of roots) {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(root.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (ent.name.startsWith('.')) continue;
        const skillDir = path.join(root.dir, ent.name);
        const skillFile = path.join(skillDir, 'SKILL.md');
        let text: string;
        try {
          text = fs.readFileSync(skillFile, 'utf8');
        } catch {
          continue;
        }
        const fm = parseSkillFrontmatter(text);
        const name = fm.name || ent.name;
        if (seen.has(name)) continue;
        seen.add(name);
        skills.push({
          name,
          ...(fm.description ? { description: fm.description } : {}),
          source: root.source,
          path: skillFile,
        });
      }
    }
    return { skills };
  }

  // ---------- kernel: patch / doctor / install / update ----------

  public getPatch(): { path: string; content: string; hasPresets: boolean } {
    const p = this.slots.ensureUnionProfilePatch();
    let content = '';
    try {
      content = fs.readFileSync(p, 'utf8');
    } catch {
      content = '';
    }
    return { path: p, content, hasPresets: splitPatchContent(content).section !== null };
  }

  public resetPatch(all = false): { path: string; content: string; presetsKept: boolean } {
    const keep = !all;
    const ok = keep ? this.slots.resetUnionProfilePatch(true) : this.slots.resetUnionProfilePatch(false);
    if (!ok) throw new DshManagementError('UNAVAILABLE', `无法写入 ${this.slots.getProfilePatchPath()}`);
    const got = this.getPatch();
    return { path: got.path, content: got.content, presetsKept: keep && got.hasPresets };
  }

  private slotBinary(slot: DshSlotId): string | undefined {
    const slotDir = path.join(this.slots.resolveDshHome(), 'slots', slot, 'node_modules');
    const binJs = path.join(slotDir, '@deepseek-ai', 'dsh', 'lib', 'bin.js');
    if (fs.existsSync(binJs)) return binJs;
    const dotBin = path.join(slotDir, '.bin', 'dsh');
    if (fs.existsSync(dotBin)) return dotBin;
    return undefined;
  }

  public async doctor(slotArg?: DshSlotId): Promise<DshDoctorReport> {
    const slot = slotArg ?? this.slots.readActiveSlotId();
    const checks: DshDoctorCheck[] = [];
    const bin = this.slotBinary(slot);
    checks.push({ name: 'slot-binary', ok: !!bin, detail: bin ?? `dsh binary not found for ${slot}` });

    const probe = this.slots.probeSlot(slot, { force: true });
    checks.push({
      name: 'slot-executes',
      ok: probe.healthy,
      detail: probe.healthy ? `dsh ${probe.version}` : probe.error,
    });

    const pkgJson = path.join(this.slots.resolveDshHome(), 'slots', slot, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
    const pkg = readJsonFile<{ engines?: { node?: unknown } }>(pkgJson);
    const range = typeof pkg?.engines?.node === 'string' ? pkg.engines.node : undefined;
    if (range) {
      const sat = satisfiesNodeRange(process.version, range);
      checks.push({
        name: 'node-engine',
        ok: sat !== false,
        detail: `node ${process.version} vs engines.node ${range}${sat === undefined ? ' (range not evaluated)' : ''}`,
      });
    } else {
      checks.push({ name: 'node-engine', ok: true, detail: `node ${process.version} (no engines.node declared)` });
    }

    const patchPath = this.slots.ensureUnionProfilePatch();
    try {
      const content = fs.readFileSync(patchPath, 'utf8');
      const { base, section } = splitPatchContent(content);
      parsePresetSection(section);
      const baseOk = /^-\s+id:/m.test(base);
      checks.push({ name: 'profile-patch', ok: baseOk, detail: patchPath });
    } catch (err) {
      checks.push({
        name: 'profile-patch',
        ok: false,
        detail: `${patchPath}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    if (bin && probe.healthy) {
      const res = await runCommand(
        bin,
        ['--profile', UNION_DSH_PROFILE, '--patch', patchPath, '--dump-config'],
        {
          env: { ...process.env, DSH_HOME: this.slots.resolveDshHome() },
          timeoutMs: 60_000,
          cwd: this.slots.resolveDshHome(),
        }
      );
      checks.push({
        name: 'dump-config',
        ok: res.ok,
        detail: res.ok ? 'dsh --dump-config succeeded' : (combineLog(res) ?? 'failed').slice(0, 2000),
      });
    } else {
      checks.push({ name: 'dump-config', ok: false, detail: 'skipped: slot binary unavailable' });
    }

    try {
      const presets = this.listPresets();
      checks.push({ name: 'presets', ok: true, detail: `${presets.presets.length} preset(s)` });
    } catch (err) {
      checks.push({ name: 'presets', ok: false, detail: err instanceof Error ? err.message : String(err) });
    }
    try {
      const plugins = this.listPlugins();
      checks.push({ name: 'plugins', ok: true, detail: `${plugins.plugins.length} plugin(s) in profile ${plugins.profile}` });
    } catch (err) {
      checks.push({ name: 'plugins', ok: false, detail: err instanceof Error ? err.message : String(err) });
    }

    return { ok: checks.every((c) => c.ok), slot, checks };
  }

  private npmBin(): string {
    return this.options.npmBin ?? (process.env.UNI_DSH_NPM_BIN?.trim() || 'npm');
  }

  private otherSlot(slot: DshSlotId): DshSlotId {
    return slot === 'slot-a' ? 'slot-b' : 'slot-a';
  }

  public rollback(): DshSwitchSlotResult {
    const active = this.slots.readActiveSlotId();
    return this.slots.switchSlot(this.otherSlot(active));
  }

  public async install(input: { version: unknown; slot?: unknown; activate?: unknown }): Promise<DshInstallResult> {
    const version = typeof input.version === 'string' ? input.version.trim() : '';
    if (!version || !/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/.test(version)) {
      throw new DshManagementError('INVALID_PARAMS', `无效版本或 dist-tag: ${JSON.stringify(input.version ?? '')}`);
    }
    const active = this.slots.readActiveSlotId();
    let slot: DshSlotId;
    if (input.slot === undefined || input.slot === null || input.slot === '') {
      slot = this.otherSlot(active);
    } else if (input.slot === 'slot-a' || input.slot === 'slot-b') {
      slot = input.slot;
    } else {
      throw new DshManagementError('INVALID_PARAMS', `无效槽位: ${String(input.slot)}`);
    }
    if (slot === active) {
      throw new DshManagementError('INVALID_PARAMS', `拒绝安装到当前活跃槽位 ${slot}；Blue/Green 升级只写入非活跃槽位`);
    }
    const slotDir = path.join(this.slots.resolveDshHome(), 'slots', slot);
    fs.mkdirSync(slotDir, { recursive: true });
    const slotPkg = path.join(slotDir, 'package.json');
    if (!fs.existsSync(slotPkg)) {
      writeJsonAtomic(slotPkg, { name: `union-dsh-${slot}`, private: true });
    }
    const res = await runCommand(
      this.npmBin(),
      ['install', `${DSH_PACKAGE_NAME}@${version}`, '--prefix', slotDir, '--no-audit', '--no-fund', '--save-exact'],
      { cwd: slotDir, timeoutMs: this.options.installTimeoutMs ?? 600_000 }
    );
    const log = combineLog(res);
    if (!res.ok) {
      return { ok: false, slot, version, activated: false, log, error: res.error ?? `npm exit ${res.code}` };
    }
    const probe = this.slots.probeSlot(slot, { force: true });
    const result: DshInstallResult = {
      ok: probe.healthy,
      slot,
      version,
      installedVersion: probe.version,
      probe,
      activated: false,
      log,
      ...(probe.healthy ? {} : { error: probe.error ?? 'probe failed' }),
    };
    if (probe.healthy && input.activate === true) {
      const sw = this.slots.switchSlot(slot);
      result.switch = sw;
      result.activated = sw.ok;
      if (!sw.ok) {
        result.ok = false;
        result.error = sw.error;
      }
    }
    return result;
  }

  public async update(input: {
    tag?: unknown;
    version?: unknown;
    checkOnly?: unknown;
    activate?: unknown;
  }): Promise<DshUpdateResult> {
    const rollbackHint = 'ue dsh rollback';
    const status = this.slots.getStatus({ force: true });
    const currentVersion = status.slots[status.activeSlot]?.version;
    const explicitVersion = typeof input.version === 'string' && input.version.trim() ? input.version.trim() : undefined;
    const explicitTag = typeof input.tag === 'string' && input.tag.trim() ? input.tag.trim() : undefined;
    const checkOnly = input.checkOnly === true;
    const base = {
      currentVersion,
      checkOnly,
      installed: false,
      activated: false,
      rollbackHint,
    };

    let targetVersion: string | undefined;
    let channel = 'latest';
    if (explicitVersion) {
      targetVersion = explicitVersion;
      channel = 'explicit';
    } else {
      const res = await runCommand(this.npmBin(), ['view', DSH_PACKAGE_NAME, 'dist-tags', 'versions', '--json'], {
        timeoutMs: 60_000,
      });
      if (!res.ok) {
        return {
          ...base,
          ok: false,
          channel: explicitTag ?? 'latest',
          upToDate: false,
          updateAvailable: false,
          failedStep: 'resolve',
          log: combineLog(res),
          error: `无法查询 npm registry（离线或不可达）: ${res.error ?? `exit ${res.code}`}`,
        };
      }
      let distTags: Record<string, string> = {};
      let versions: string[] = [];
      try {
        const parsed = JSON.parse(res.stdout) as { 'dist-tags'?: Record<string, string>; versions?: string[] | string };
        distTags = parsed['dist-tags'] ?? {};
        versions = Array.isArray(parsed.versions) ? parsed.versions : typeof parsed.versions === 'string' ? [parsed.versions] : [];
      } catch (err) {
        return {
          ...base,
          ok: false,
          channel: explicitTag ?? 'latest',
          upToDate: false,
          updateAvailable: false,
          failedStep: 'resolve',
          error: `npm view 输出无法解析: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      if (explicitTag) {
        channel = explicitTag;
        targetVersion = distTags[explicitTag];
        if (!targetVersion) {
          return {
            ...base,
            ok: false,
            channel,
            upToDate: false,
            updateAvailable: false,
            failedStep: 'resolve',
            error: `dist-tag 不存在: ${explicitTag}（可用: ${Object.keys(distTags).join(', ') || '无'}）`,
          };
        }
      } else {
        const preId = currentVersion ? prereleaseId(currentVersion) : undefined;
        if (preId) {
          channel = 'next';
          const next = distTags.next;
          const sameLine = versions
            .filter((v) => prereleaseId(v) === preId)
            .sort(compareVersions);
          const newestSameLine = sameLine[sameLine.length - 1];
          const candidates = [next, newestSameLine].filter(
            (v): v is string => typeof v === 'string' && (prereleaseId(v) === preId || prereleaseId(v) === undefined)
          );
          candidates.sort(compareVersions);
          targetVersion = candidates[candidates.length - 1] ?? distTags.latest;
        } else {
          channel = 'latest';
          targetVersion = distTags.latest;
        }
        if (!targetVersion) {
          return {
            ...base,
            ok: false,
            channel,
            upToDate: false,
            updateAvailable: false,
            failedStep: 'resolve',
            error: '无法解析目标版本（registry 未返回 dist-tags）',
          };
        }
      }
    }

    const upToDate = !!currentVersion && compareVersions(targetVersion, currentVersion) === 0;
    const updateAvailable = !upToDate && (!currentVersion || compareVersions(targetVersion, currentVersion) !== 0);
    if (upToDate || checkOnly) {
      return { ...base, ok: true, targetVersion, channel, upToDate, updateAvailable };
    }

    const slot = this.otherSlot(status.activeSlot);
    const inst = await this.install({ version: targetVersion, slot, activate: false });
    const out: DshUpdateResult = {
      ...base,
      ok: false,
      targetVersion,
      channel,
      upToDate: false,
      updateAvailable: true,
      slot,
      installed: !!inst.probe || inst.ok,
      probe: inst.probe,
      log: inst.log,
    };
    if (!inst.probe) {
      out.installed = false;
      out.failedStep = 'install';
      out.error = inst.error;
      return out;
    }
    if (!inst.probe.healthy) {
      out.failedStep = 'probe';
      out.error = inst.error ?? inst.probe.error;
      return out;
    }
    const doctor = await this.doctor(slot);
    out.doctor = doctor;
    if (!doctor.ok) {
      out.failedStep = 'doctor';
      out.error = `doctor 失败: ${doctor.checks.filter((c) => !c.ok).map((c) => c.name).join(', ')}`;
      return out;
    }
    if (input.activate !== true) {
      out.ok = true;
      return out;
    }
    const sw = this.slots.switchSlot(slot);
    out.switch = sw;
    out.activated = sw.ok;
    out.ok = sw.ok;
    if (!sw.ok) {
      out.failedStep = 'activate';
      out.error = sw.error;
    }
    return out;
  }

  // ---------- provider catalog ----------

  public async getProviderCatalog(options?: {
    provider?: string;
    forceReload?: boolean;
  }): Promise<DshCatalogResult> {
    return loadDshProviderCatalog({
      slotManager: this.slots,
      provider: options?.provider,
      forceReload: options?.forceReload,
    });
  }
}

/**
 * Parse `name` / `description` from a SKILL.md YAML frontmatter block.
 * Handles plain, single/double-quoted (incl. multi-line) and block scalars
 * (`>`, `>-`, `>+`, `|`, `|-`, `|+`, with optional indentation indicator).
 * Values are collapsed to a single display line.
 */
export function parseSkillFrontmatter(text: string): { name?: string; description?: string } {
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return {};
  const lines = m[1].split(/\r?\n/);
  const out: { name?: string; description?: string } = {};
  const collapse = (v: string): string => v.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < lines.length; i++) {
    const kv = /^(name|description)[ \t]*:(?:[ \t]+(.*))?$/.exec(lines[i]);
    if (!kv) continue;
    const key = kv[1] as 'name' | 'description';
    let raw = (kv[2] ?? '').trim();
    // Continuation lines: indented (or blank) lines following the key.
    const cont: string[] = [];
    let j = i + 1;
    while (j < lines.length && (/^[ \t]+\S/.test(lines[j]) || lines[j].trim() === '')) {
      cont.push(lines[j]);
      j++;
    }
    while (cont.length && cont[cont.length - 1].trim() === '') cont.pop();
    let value: string;
    const block = /^([|>])([+-]?)(\d?)([+-]?)[ \t]*(?:#.*)?$/.exec(raw);
    if (block) {
      const indents = cont.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length);
      const ind = block[3] ? Number(block[3]) : indents.length ? Math.min(...indents) : 0;
      const body = cont.map((l) => (l.trim() ? l.slice(ind) : ''));
      if (block[1] === '|') {
        value = body.join('\n');
      } else {
        // Folded: single newlines become spaces, blank lines become newlines.
        value = body.reduce((acc, l, k) => (k === 0 ? l : l === '' ? acc + '\n' : acc.endsWith('\n') ? acc + l : acc + ' ' + l), '');
      }
      i = j - 1;
    } else if (raw.startsWith('"') || raw.startsWith("'")) {
      const q = raw[0];
      let joined = raw;
      let k = i;
      // Index of the closing quote in s (s[0] is the opening quote), or -1.
      const closeAt = (s: string): number => {
        for (let c = 1; c < s.length; c++) {
          if (q === '"' && s[c] === '\\') c++;
          else if (s[c] === q) {
            if (q === "'" && s[c + 1] === "'") c++;
            else return c;
          }
        }
        return -1;
      };
      const closed = (s: string): boolean => closeAt(s) > 0;
      while (!closed(joined) && k + 1 < lines.length) {
        k++;
        joined += ' ' + lines[k].trim();
      }
      i = k;
      const endIdx = closeAt(joined);
      let inner = endIdx > 0 ? joined.slice(1, endIdx) : joined.slice(1);
      if (q === "'") inner = inner.replace(/''/g, "'");
      else {
        inner = inner.replace(/\\(["\\/nt])/g, (_s, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
      }
      value = inner;
    } else {
      // Plain scalar, possibly continued on indented lines.
      raw = raw.replace(/\s+#.*$/, '');
      value = [raw, ...cont.map((l) => l.trim())].join(' ');
      i = j - 1;
    }
    const v = collapse(value);
    if (v) out[key] = v;
  }
  return out;
}
