/**
 * Persistent IPython Worker Bridge & Session Pool for PTC
 *
 * Manages keyed persistent Python/IPython InteractiveShell worker processes
 * over stdio NDJSON JSON-RPC (`ipythonWorker.py`).
 */
import * as child_process from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface LabRichOutput {
  mimeType: string;
  data: string;
}

export interface PtcVariableInfo {
  name: string;
  type: string;
  preview: string;
}

export interface IpythonPingResult {
  ok: boolean;
  pythonVersion: string;
  ipythonVersion: string;
  nbformatVersion?: string | null;
}

export interface IpythonExecuteResult {
  ok: boolean;
  executionCount: number;
  stdout: string;
  stderr: string;
  resultText: string | null;
  richOutputs: LabRichOutput[];
  errorName?: string;
  errorValue?: string;
  traceback?: string[];
  variablesCount: number;
}

export interface PtcSessionSummary {
  sessionId: string;
  kernelKind: 'ipython-persistent' | 'memory';
  alive: boolean;
  executionCount: number;
  variablesCount: number;
  createdAt: number;
  lastActiveAt: number;
}

export interface PtcIpythonPoolHealth {
  available: boolean;
  pythonPath: string | null;
  pythonVersion?: string;
  ipythonVersion?: string;
  nbformatVersion?: string | null;
  activeSessionIds: string[];
  sessions: PtcSessionSummary[];
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let cachedPythonKey: string | null = null;
let cachedPythonPath: string | null = null;

/**
 * Locate a Python interpreter capable of `import IPython`.
 * Order: `process.env.UNI_PTC_PYTHON`, `~/.union/venv/bin/python`, then `python3`.
 */
export function resolvePtcPythonPath(): string | null {
  const envPy = process.env.UNI_PTC_PYTHON?.trim() ?? '';
  const cacheKey = `${envPy}|${os.homedir()}`;
  if (cachedPythonKey === cacheKey) {
    return cachedPythonPath;
  }

  const candidates: string[] = [];
  if (envPy) candidates.push(envPy);
  candidates.push(path.join(os.homedir(), '.union', 'venv', 'bin', 'python'));
  candidates.push('python3');

  let resolved: string | null = null;
  for (const candidate of candidates) {
    try {
      child_process.execFileSync(candidate, ['-c', 'import IPython'], {
        timeout: 5000,
        stdio: 'ignore',
      });
      resolved = candidate;
      break;
    } catch {
      // try next candidate
    }
  }

  cachedPythonKey = cacheKey;
  cachedPythonPath = resolved;
  return resolved;
}

/** Reset cached IPython discovery (for tests). */
export function resetPtcPythonCache(): void {
  cachedPythonKey = null;
  cachedPythonPath = null;
}

function defaultWorkerScriptPath(): string {
  return fileURLToPath(new URL('./ipythonWorker.py', import.meta.url));
}

export class IpythonWorkerClient {
  private proc: child_process.ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly pythonPath: string,
    private readonly workerScriptPath: string = defaultWorkerScriptPath(),
    private readonly defaultTimeoutMs: number = 15_000
  ) {}

  public isAlive(): boolean {
    return Boolean(this.proc && this.proc.exitCode === null && !this.proc.killed && !this.closed);
  }

  private ensureStarted(): child_process.ChildProcessWithoutNullStreams {
    if (this.closed) {
      throw new Error('IpythonWorkerClient is closed');
    }
    if (this.proc && this.proc.exitCode === null && !this.proc.killed) {
      return this.proc;
    }

    const proc = child_process.spawn(this.pythonPath, [this.workerScriptPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;
    this.buffer = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let nl = this.buffer.indexOf('\n');
      while (nl >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line) this.handleLine(line);
        nl = this.buffer.indexOf('\n');
      }
    });

    const stderrChunks: string[] = [];
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk: string) => {
      if (stderrChunks.length < 20) stderrChunks.push(chunk);
    });

    proc.on('exit', (code, signal) => {
      if (this.proc === proc) {
        this.proc = null;
      }
      const reason = stderrChunks.join('').trim();
      const errMsg = `IPython worker exited (code=${code}, signal=${signal})${reason ? `: ${reason}` : ''}`;
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(errMsg));
        this.pending.delete(id);
      }
    });

    return proc;
  }

  private handleLine(line: string): void {
    let msg: { id?: number; ok?: boolean; result?: unknown; error?: { message?: string } };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return;
    }
    if (typeof msg.id !== 'number') return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) {
      entry.resolve(msg.result);
    } else {
      entry.reject(new Error(msg.error?.message || 'IPython worker error'));
    }
  }

  public call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs?: number
  ): Promise<T> {
    const run = (): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        let proc: child_process.ChildProcessWithoutNullStreams;
        try {
          proc = this.ensureStarted();
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        const id = this.nextId++;
        const effectiveTimeout = timeoutMs ?? this.defaultTimeoutMs;
        const timer = setTimeout(() => {
          this.pending.delete(id);
          // Kill runaway worker process cleanly on timeout so the next call gets a clean state.
          this.killProc();
          reject(new Error(`IPython worker timeout (${method}, ${effectiveTimeout}ms)`));
        }, effectiveTimeout);

        this.pending.set(id, {
          resolve: (v) => resolve(v as T),
          reject,
          timer,
        });

        const payload = JSON.stringify({ id, method, params }) + '\n';
        proc.stdin.write(payload, 'utf8', (err) => {
          if (err) {
            const p = this.pending.get(id);
            if (p) {
              this.pending.delete(id);
              clearTimeout(p.timer);
              p.reject(new Error(`Failed writing to IPython worker: ${err.message}`));
            }
          }
        });
      });

    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private killProc(): void {
    const proc = this.proc;
    this.proc = null;
    if (!proc) return;
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }

  public async dispose(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const proc = this.proc;
    if (!proc) return;
    try {
      const id = this.nextId++;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.killProc();
          resolve();
        }, 1200);
        this.pending.set(id, {
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
          reject: () => {
            clearTimeout(timer);
            resolve();
          },
          timer,
        });
        proc.stdin.write(JSON.stringify({ id, method: 'shutdown', params: {} }) + '\n', 'utf8', () => {
          // wait for response or timeout
        });
      });
    } catch {
      this.killProc();
    }
    this.killProc();
  }
}

interface PoolEntry {
  sessionId: string;
  client: IpythonWorkerClient;
  createdAt: number;
  lastActiveAt: number;
  executionCount: number;
  variablesCount: number;
}

export interface PersistentIpythonPoolOptions {
  pythonPath?: string;
  workerScriptPath?: string;
  defaultTimeoutMs?: number;
}

export class PersistentIpythonPool {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly customPythonPath?: string;
  private readonly workerScriptPath: string;
  private readonly defaultTimeoutMs: number;
  private cachedVersionInfo: IpythonPingResult | null = null;

  constructor(options: PersistentIpythonPoolOptions = {}) {
    this.customPythonPath = options.pythonPath;
    this.workerScriptPath = options.workerScriptPath ?? defaultWorkerScriptPath();
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 15_000;
  }

  public resolvePython(): string | null {
    return this.customPythonPath ?? resolvePtcPythonPath();
  }

  public getOrCreate(sessionId = 'default'): PoolEntry {
    const key = sessionId.trim() || 'default';
    let entry = this.entries.get(key);
    if (!entry) {
      const pyPath = this.resolvePython();
      if (!pyPath) {
        throw new Error('No Python interpreter with IPython installed found');
      }
      entry = {
        sessionId: key,
        client: new IpythonWorkerClient(pyPath, this.workerScriptPath, this.defaultTimeoutMs),
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
        executionCount: 0,
        variablesCount: 0,
      };
      this.entries.set(key, entry);
    }
    entry.lastActiveAt = Date.now();
    return entry;
  }

  public async ping(sessionId = 'default'): Promise<IpythonPingResult> {
    const entry = this.getOrCreate(sessionId);
    const res = await entry.client.call<IpythonPingResult>('ping', {}, 5000);
    entry.lastActiveAt = Date.now();
    this.cachedVersionInfo = res;
    return res;
  }

  public async execute(
    sessionId: string,
    code: string,
    timeoutMs?: number
  ): Promise<IpythonExecuteResult> {
    const key = sessionId.trim() || 'default';
    const entry = this.getOrCreate(key);
    try {
      const res = await entry.client.call<IpythonExecuteResult>(
        'execute',
        { code },
        timeoutMs ?? this.defaultTimeoutMs
      );
      entry.lastActiveAt = Date.now();
      entry.executionCount = res.executionCount ?? entry.executionCount + 1;
      entry.variablesCount = res.variablesCount ?? entry.variablesCount;
      return res;
    } catch (err) {
      // If a worker timed out or crashed, close/remove broken entry cleanly.
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('timeout') || msg.includes('exited')) {
        await this.closeSession(key);
      }
      throw err;
    }
  }

  public async listVars(sessionId = 'default'): Promise<PtcVariableInfo[]> {
    const key = sessionId.trim() || 'default';
    const entry = this.entries.get(key);
    if (!entry) return [];
    const vars = await entry.client.call<PtcVariableInfo[]>('listVars', {}, 5000);
    entry.lastActiveAt = Date.now();
    entry.variablesCount = vars.length;
    return vars;
  }

  public async resetSession(sessionId = 'default'): Promise<{ ok: boolean; sessionId: string }> {
    const key = sessionId.trim() || 'default';
    const entry = this.entries.get(key);
    if (!entry) {
      return { ok: true, sessionId: key };
    }
    await entry.client.call('reset', {}, 5000);
    entry.lastActiveAt = Date.now();
    entry.executionCount = 0;
    entry.variablesCount = 0;
    return { ok: true, sessionId: key };
  }

  public async closeSession(sessionId: string): Promise<boolean> {
    const key = sessionId.trim() || 'default';
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.entries.delete(key);
    await entry.client.dispose();
    return true;
  }

  public listSessions(): PtcSessionSummary[] {
    return Array.from(this.entries.values()).map((entry) => ({
      sessionId: entry.sessionId,
      kernelKind: 'ipython-persistent',
      alive: entry.client.isAlive(),
      executionCount: entry.executionCount,
      variablesCount: entry.variablesCount,
      createdAt: entry.createdAt,
      lastActiveAt: entry.lastActiveAt,
    }));
  }

  public async health(): Promise<PtcIpythonPoolHealth> {
    const pythonPath = this.resolvePython();
    const sessions = this.listSessions();
    if (!pythonPath) {
      return {
        available: false,
        pythonPath: null,
        activeSessionIds: sessions.map((s) => s.sessionId),
        sessions,
      };
    }

    if (!this.cachedVersionInfo) {
      const existing = this.entries.values().next().value as PoolEntry | undefined;
      if (existing) {
        try {
          this.cachedVersionInfo = await existing.client.call<IpythonPingResult>('ping', {}, 5000);
        } catch {
          // ignore
        }
      } else {
        const probeClient = new IpythonWorkerClient(pythonPath, this.workerScriptPath, 5000);
        try {
          this.cachedVersionInfo = await probeClient.call<IpythonPingResult>('ping', {}, 5000);
        } catch {
          // ignore
        } finally {
          await probeClient.dispose();
        }
      }
    }

    return {
      available: true,
      pythonPath,
      pythonVersion: this.cachedVersionInfo?.pythonVersion,
      ipythonVersion: this.cachedVersionInfo?.ipythonVersion,
      nbformatVersion: this.cachedVersionInfo?.nbformatVersion,
      activeSessionIds: sessions.map((s) => s.sessionId),
      sessions,
    };
  }

  public async disposeAll(): Promise<void> {
    const list = Array.from(this.entries.values());
    this.entries.clear();
    await Promise.all(list.map((entry) => entry.client.dispose().catch(() => undefined)));
  }
}
