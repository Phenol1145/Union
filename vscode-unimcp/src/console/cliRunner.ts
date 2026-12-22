import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

export type CliCategory = '实例生命周期' | '内核与查询' | '子系统工具';

export interface CliFieldDef {
  name: string;
  label: string;
  placeholder?: string;
  defaultValue?: string;
  required?: boolean;
  kind?: 'text' | 'number' | 'json' | 'textarea';
  /** Optional CLI flag inserted immediately before the field value (e.g. '-n'). */
  argPrefix?: string;
}

export interface CliCommandPreset {
  id: string;
  category: CliCategory;
  label: string;
  description: string;
  subcommandArgs: string[];
  fields?: CliFieldDef[];
}

export interface CliOutputChunk {
  runId: string;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
  ts: number;
}

export interface CliRunRecord {
  id: string;
  commandDisplay: string;
  argv: string[];
  presetId?: string;
  fieldValues?: Record<string, string>;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  exitCode?: number | null;
  ok?: boolean;
  cancelled?: boolean;
  stdout: string;
  stderr: string;
}

export interface CliExecutable {
  command: string;
  prefixArgs: string[];
  source: 'path' | 'local-bin' | 'workspace-fallback';
}

export const UE_CLI_PRESETS: readonly CliCommandPreset[] = [
  // 实例生命周期
  {
    id: 'lifecycle.status',
    category: '实例生命周期',
    label: 'status',
    description: '查看当前活跃 UniGateway 实例状态与端点信息',
    subcommandArgs: ['status'],
  },
  {
    id: 'lifecycle.ls',
    category: '实例生命周期',
    label: 'ls',
    description: '列出本机所有已注册的 UniGateway 实例',
    subcommandArgs: ['ls'],
  },
  {
    id: 'lifecycle.health',
    category: '实例生命周期',
    label: 'health',
    description: '检查活跃 UniGateway 实例健康状态与方法计数',
    subcommandArgs: ['health'],
  },
  {
    id: 'lifecycle.restart',
    category: '实例生命周期',
    label: 'restart',
    description: '重启当前活跃 UniGateway 后台实例',
    subcommandArgs: ['restart'],
  },
  {
    id: 'lifecycle.stop',
    category: '实例生命周期',
    label: 'stop',
    description: '停止当前活跃 UniGateway 实例',
    subcommandArgs: ['stop'],
  },
  {
    id: 'lifecycle.start-daemon',
    category: '实例生命周期',
    label: 'start --daemon',
    description: '以守护进程模式后台启动 UniGateway 实例',
    subcommandArgs: ['start', '--daemon'],
  },
  {
    id: 'lifecycle.logs',
    category: '实例生命周期',
    label: 'logs -n 80',
    description: '查看活跃实例尾部运行日志',
    subcommandArgs: ['logs'],
    fields: [
      {
        name: 'lines',
        label: '行数 (-n)',
        placeholder: '80',
        defaultValue: '80',
        required: false,
        kind: 'number',
        argPrefix: '-n',
      },
    ],
  },

  // 内核与查询
  {
    id: 'kernel.sync',
    category: '内核与查询',
    label: 'sync',
    description: '触发 Vault 文件与索引增量同步',
    subcommandArgs: ['sync'],
  },
  {
    id: 'kernel.rpc',
    category: '内核与查询',
    label: 'rpc',
    description: '向活跃 Gateway 发送任意 ns.method RPC 请求',
    subcommandArgs: ['rpc'],
    fields: [
      {
        name: 'target',
        label: 'RPC 方法 (ns.method)',
        placeholder: 'server.info',
        defaultValue: 'server.info',
        required: true,
        kind: 'text',
      },
      {
        name: 'params',
        label: 'JSON 参数',
        placeholder: '{}',
        defaultValue: '{}',
        required: false,
        kind: 'json',
      },
    ],
  },
  {
    id: 'kernel.sql',
    category: '内核与查询',
    label: 'sql',
    description: '在 UniDataEngine SQLite 库执行只读 SQL 查询',
    subcommandArgs: ['sql'],
    fields: [
      {
        name: 'query',
        label: 'SQL 查询语句',
        placeholder: "SELECT name FROM sqlite_master WHERE type='table' LIMIT 20",
        defaultValue: "SELECT name FROM sqlite_master WHERE type='table' LIMIT 20",
        required: true,
        kind: 'textarea',
      },
    ],
  },
  {
    id: 'kernel.cypher',
    category: '内核与查询',
    label: 'cypher',
    description: '在知识图谱执行 Cypher 图查询',
    subcommandArgs: ['cypher'],
    fields: [
      {
        name: 'query',
        label: 'Cypher 查询语句',
        placeholder: 'MATCH (n) RETURN n LIMIT 10',
        defaultValue: 'MATCH (n) RETURN n LIMIT 10',
        required: true,
        kind: 'textarea',
      },
    ],
  },
  {
    id: 'kernel.products-list',
    category: '内核与查询',
    label: 'products list',
    description: '列出当前 Workspace 已注册的产物与项目',
    subcommandArgs: ['products', 'list'],
  },

  // 子系统工具
  {
    id: 'sub.storage-mounts',
    category: '子系统工具',
    label: 'storage mounts',
    description: '查看当前存储挂载点与卷状态',
    subcommandArgs: ['storage', 'mounts'],
  },
  {
    id: 'sub.lab-health',
    category: '子系统工具',
    label: 'lab health',
    description: '检查 UniLab 后端与内核运行环境健康状态',
    subcommandArgs: ['lab', 'health'],
  },
  {
    id: 'sub.lab-kernels',
    category: '子系统工具',
    label: 'lab kernels',
    description: '列出可用或活跃的 Jupyter / UniLab 计算内核',
    subcommandArgs: ['lab', 'kernels'],
  },
  {
    id: 'sub.design-health',
    category: '子系统工具',
    label: 'design health',
    description: '检查 UniDesign 子系统健康状态',
    subcommandArgs: ['design', 'health'],
  },
  {
    id: 'sub.anki-info',
    category: '子系统工具',
    label: 'anki info',
    description: '查看 Anki 连接与牌组统计信息',
    subcommandArgs: ['anki', 'info'],
  },
  {
    id: 'sub.dsh-status',
    category: '子系统工具',
    label: 'dsh status',
    description: '查看 DSH 远程/本地会话守护状态',
    subcommandArgs: ['dsh', 'status'],
  },
  {
    id: 'sub.search-health',
    category: '子系统工具',
    label: 'search health',
    description: '检查全文与向量检索索引健康状态',
    subcommandArgs: ['search', 'health'],
  },
];

export function findCliPreset(id: string): CliCommandPreset | undefined {
  return UE_CLI_PRESETS.find((p) => p.id === id);
}

/**
 * Quote-aware CLI argument tokenizer (no shell evaluation).
 * Supports single quotes, double quotes, and backslash escapes.
 */
export function tokenizeCliArgs(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      continue;
    }

    if (inDouble) {
      if (ch === '"') {
        inDouble = false;
      } else if (ch === '\\' && i + 1 < input.length) {
        const next = input[i + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      current += input[i + 1];
      hasToken = true;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (inSingle || inDouble) {
    throw new Error('Unclosed quote in command arguments');
  }
  if (hasToken) {
    args.push(current);
  }
  return args;
}

/**
 * Pure argv builder for `ue` CLI presets or custom command strings.
 * Always returns an argument vector safe for `spawn(..., { shell: false })`.
 */
export function buildUeArgv(
  presetOrCustom: CliCommandPreset | string,
  fieldValues: Record<string, string> = {}
): string[] {
  if (typeof presetOrCustom === 'string') {
    const tokens = tokenizeCliArgs(presetOrCustom.trim());
    if (tokens.length > 0 && /^(ue|uni|uniengine)$/i.test(tokens[0])) {
      tokens.shift();
    }
    if (tokens.length === 0) {
      throw new Error('Command cannot be empty');
    }
    return tokens;
  }

  const argv: string[] = [...presetOrCustom.subcommandArgs];
  for (const field of presetOrCustom.fields ?? []) {
    const rawVal = fieldValues[field.name] !== undefined ? fieldValues[field.name] : (field.defaultValue ?? '');
    const val = String(rawVal).trim();
    if (!val) {
      if (field.required) {
        throw new Error(`Missing required field: ${field.label}`);
      }
      continue;
    }
    if (field.argPrefix) {
      argv.push(field.argPrefix, val);
    } else {
      argv.push(val);
    }
  }
  return argv;
}

export function formatUeCommandPreview(argv: readonly string[]): string {
  const rendered = argv.map((arg) => {
    if (arg === '') return "''";
    if (/^[\w./:@=-]+$/.test(arg)) return arg;
    return `'${arg.replace(/'/g, "'\\''")}'`;
  });
  return `$ ue ${rendered.join(' ')}`.trim();
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveUeExecutable(workspaceRoot?: string, env: NodeJS.ProcessEnv = process.env): CliExecutable {
  const pathVar = env.PATH ?? '';
  const pathSep = process.platform === 'win32' ? ';' : ':';
  const candidates = process.platform === 'win32' ? ['ue.cmd', 'ue.exe', 'ue'] : ['ue'];

  for (const dir of pathVar.split(pathSep)) {
    if (!dir) continue;
    for (const bin of candidates) {
      const full = path.join(dir, bin);
      if (isExecutableFile(full)) {
        return { command: full, prefixArgs: [], source: 'path' };
      }
    }
  }

  const localBin = path.join(os.homedir(), '.local', 'bin', 'ue');
  if (isExecutableFile(localBin)) {
    return { command: localBin, prefixArgs: [], source: 'local-bin' };
  }

  if (workspaceRoot) {
    const fallbackScript = path.join(workspaceRoot, 'packages', 'uni-cli', 'bin', 'uni.mjs');
    if (fs.existsSync(fallbackScript)) {
      return {
        command: process.execPath,
        prefixArgs: [fallbackScript],
        source: 'workspace-fallback',
      };
    }
  }

  // Final fallback: attempt `ue` directly (spawn will surface ENOENT cleanly)
  return { command: 'ue', prefixArgs: [], source: 'path' };
}

const MAX_HISTORY_RUNS = 30;
const MAX_OUTPUT_CHARS = 128 * 1024;

export class CliRunner {
  private activeChild: ChildProcess | null = null;
  private activeRun: CliRunRecord | null = null;
  private killTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly history: CliRunRecord[] = [];
  private readonly chunkListeners = new Set<(chunk: CliOutputChunk) => void>();
  private readonly stateListeners = new Set<(state: { running: boolean; activeRun: CliRunRecord | null }) => void>();

  constructor(private readonly getWorkspaceRoot: () => string | undefined = () => undefined) {}

  public onChunk(listener: (chunk: CliOutputChunk) => void): () => void {
    this.chunkListeners.add(listener);
    return () => {
      this.chunkListeners.delete(listener);
    };
  }

  public onStateChange(
    listener: (state: { running: boolean; activeRun: CliRunRecord | null }) => void
  ): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  public isRunning(): boolean {
    return this.activeChild !== null;
  }

  public getHistory(): CliRunRecord[] {
    return this.history.map((h) => ({ ...h }));
  }

  public getPresets(): readonly CliCommandPreset[] {
    return UE_CLI_PRESETS;
  }

  public async runPreset(
    presetId: string,
    fieldValues: Record<string, string> = {}
  ): Promise<CliRunRecord> {
    const preset = findCliPreset(presetId);
    if (!preset) {
      throw new Error(`Unknown ue CLI preset: ${presetId}`);
    }
    const argv = buildUeArgv(preset, fieldValues);
    return this.runArgv(argv, { presetId, fieldValues });
  }

  public async runCustom(customCommand: string): Promise<CliRunRecord> {
    const argv = buildUeArgv(customCommand);
    return this.runArgv(argv);
  }

  public runArgv(
    argv: string[],
    meta?: { presetId?: string; fieldValues?: Record<string, string> }
  ): Promise<CliRunRecord> {
    if (this.activeChild) {
      return Promise.reject(new Error('Another ue CLI command is already running'));
    }

    const workspaceRoot = this.getWorkspaceRoot();
    const exe = resolveUeExecutable(workspaceRoot);
    const runId = `cli_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const record: CliRunRecord = {
      id: runId,
      commandDisplay: formatUeCommandPreview(argv),
      argv: [...argv],
      presetId: meta?.presetId,
      fieldValues: meta?.fieldValues ? { ...meta.fieldValues } : undefined,
      startedAt: Date.now(),
      stdout: '',
      stderr: '',
    };

    this.activeRun = record;
    this.emitState();
    this.emitChunk({
      runId,
      stream: 'system',
      text: `${record.commandDisplay}\n`,
      ts: record.startedAt,
    });

    return new Promise<CliRunRecord>((resolve) => {
      let settled = false;
      const finish = (exitCode: number | null, errText?: string) => {
        if (settled) return;
        settled = true;
        if (this.killTimer) {
          clearTimeout(this.killTimer);
          this.killTimer = null;
        }
        if (errText) {
          record.stderr = appendBounded(record.stderr, errText);
          this.emitChunk({ runId, stream: 'stderr', text: errText, ts: Date.now() });
        }
        record.endedAt = Date.now();
        record.durationMs = record.endedAt - record.startedAt;
        record.exitCode = exitCode;
        record.ok = !record.cancelled && exitCode === 0;

        this.activeChild = null;
        this.activeRun = null;
        this.pushHistory(record);
        this.emitState();
        resolve({ ...record });
      };

      let child: ChildProcess;
      try {
        child = spawn(exe.command, [...exe.prefixArgs, ...argv], {
          cwd: workspaceRoot || process.cwd(),
          shell: false,
          env: {
            ...process.env,
            FORCE_COLOR: '0',
            NO_COLOR: '1',
          },
        });
      } catch (err) {
        finish(1, `Failed to spawn ${exe.command}: ${err instanceof Error ? err.message : String(err)}\n`);
        return;
      }

      this.activeChild = child;

      child.stdout?.on('data', (chunk: Buffer | string) => {
        const text = chunk.toString();
        record.stdout = appendBounded(record.stdout, text);
        this.emitChunk({ runId, stream: 'stdout', text, ts: Date.now() });
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        const text = chunk.toString();
        record.stderr = appendBounded(record.stderr, text);
        this.emitChunk({ runId, stream: 'stderr', text, ts: Date.now() });
      });

      child.on('error', (err) => {
        finish(1, `Process error: ${err.message}\n`);
      });

      child.on('close', (code) => {
        finish(code);
      });
    });
  }

  public cancel(): boolean {
    if (!this.activeChild || !this.activeRun) return false;
    this.activeRun.cancelled = true;
    const child = this.activeChild;
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    this.emitChunk({
      runId: this.activeRun.id,
      stream: 'system',
      text: '\n[Cancelled by user]\n',
      ts: Date.now(),
    });
    this.killTimer = setTimeout(() => {
      try {
        if (!child.killed) child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 2000);
    return true;
  }

  public dispose(): void {
    this.cancel();
    this.chunkListeners.clear();
    this.stateListeners.clear();
  }

  private pushHistory(record: CliRunRecord): void {
    this.history.unshift({ ...record });
    if (this.history.length > MAX_HISTORY_RUNS) {
      this.history.length = MAX_HISTORY_RUNS;
    }
  }

  private emitChunk(chunk: CliOutputChunk): void {
    for (const listener of this.chunkListeners) {
      try {
        listener(chunk);
      } catch {
        // isolate listener errors
      }
    }
  }

  private emitState(): void {
    const payload = {
      running: this.activeChild !== null,
      activeRun: this.activeRun ? { ...this.activeRun } : null,
    };
    for (const listener of this.stateListeners) {
      try {
        listener(payload);
      } catch {
        // isolate listener errors
      }
    }
  }
}

function appendBounded(existing: string, addition: string): string {
  const next = existing + addition;
  if (next.length <= MAX_OUTPUT_CHARS) return next;
  return next.slice(next.length - MAX_OUTPUT_CHARS);
}
