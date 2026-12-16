import * as child_process from 'child_process';
import {
  PersistentIpythonPool,
  resolvePtcPythonPath,
  resetPtcPythonCache,
  type LabRichOutput,
  type PtcIpythonPoolHealth,
  type PtcSessionSummary,
  type PtcVariableInfo,
} from './ipythonBridge.js';

export * from './ipythonBridge.js';

/**
 * 8类正交执行切片标记 [stateful, batch, blocking]
 */
export type PtcLanguage = 'python' | 'node' | 'bash';

export interface PtcSliceExecutionRequest {
  language: PtcLanguage;
  code: string;
  stateful: boolean;  // 是否常驻会话 (保留上下文/变量)
  batch: boolean;     // 是否多步切片批处理
  blocking: boolean;  // 是否同步阻塞返回结果
  sessionId?: string; // 显式指定的常驻会话 ID
  timeoutMs?: number;
}

export interface PtcSliceExecutionResult {
  ok: boolean;
  output: string;
  error?: string;
  sessionId?: string;
  durationMs: number;
  richOutputs?: LabRichOutput[];
  executionCount?: number;
  kernelKind?: 'ipython-persistent' | 'subprocess';
  stdout?: string;
  stderr?: string;
  variablesCount?: number;
}

export interface PtcRunnerHealthReport {
  ipython: PtcIpythonPoolHealth;
  backendMode: 'ipython-persistent' | 'subprocess';
  totalExecutions: number;
  successExecutions: number;
  errorExecutions: number;
  activeSessionIds: string[];
  sessions: PtcSessionSummary[];
}

/**
 * 常驻会话池（内存会话管理器）
 */
export class PersistentSessionPool {
  private sessions = new Map<string, {
    language: PtcLanguage;
    variables: Record<string, unknown>;
    createdAt: number;
    lastActiveAt: number;
  }>();

  public getOrCreate(id: string, language: PtcLanguage) {
    let s = this.sessions.get(id);
    if (!s) {
      s = {
        language,
        variables: {},
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
      };
      this.sessions.set(id, s);
    }
    s.lastActiveAt = Date.now();
    return s;
  }

  public getSession(id: string) {
    return this.sessions.get(id);
  }

  public removeSession(id: string) {
    return this.sessions.delete(id);
  }

  public listSessionIds() {
    return Array.from(this.sessions.keys());
  }

  public listSessions(): PtcSessionSummary[] {
    return Array.from(this.sessions.entries()).map(([sessionId, entry]) => ({
      sessionId,
      kernelKind: 'memory',
      alive: true,
      executionCount: 0,
      variablesCount: Object.keys(entry.variables).length,
      createdAt: entry.createdAt,
      lastActiveAt: entry.lastActiveAt,
    }));
  }
}

function formatIpythonError(res: {
  errorName?: string;
  errorValue?: string;
  stderr?: string;
  traceback?: string[];
}): string {
  if (res.errorName && res.errorValue !== undefined) {
    return `${res.errorName}: ${res.errorValue}`;
  }
  if (res.errorName) return res.errorName;
  if (res.stderr?.trim()) return res.stderr.trim();
  if (res.traceback?.length) return res.traceback[res.traceback.length - 1] ?? 'ExecutionError';
  return 'IPython execution error';
}

/**
 * PTC 执行器内核 (Matrix Runner Core)
 */
export class MatrixRunner {
  private sessionPool = new PersistentSessionPool();
  private ipythonPool = new PersistentIpythonPool();
  private totalExecutions = 0;
  private successExecutions = 0;
  private errorExecutions = 0;
  private recentHistory: Array<{
    language: PtcLanguage;
    sessionId?: string;
    ok: boolean;
    durationMs: number;
    kernelKind: 'ipython-persistent' | 'subprocess';
    timestamp: number;
  }> = [];

  public getSessionPool(): PersistentSessionPool {
    return this.sessionPool;
  }

  public getIpythonPool(): PersistentIpythonPool {
    return this.ipythonPool;
  }

  private recordStats(
    language: PtcLanguage,
    sessionId: string | undefined,
    ok: boolean,
    durationMs: number,
    kernelKind: 'ipython-persistent' | 'subprocess'
  ): void {
    this.totalExecutions += 1;
    if (ok) this.successExecutions += 1;
    else this.errorExecutions += 1;
    this.recentHistory.push({
      language,
      sessionId,
      ok,
      durationMs,
      kernelKind,
      timestamp: Date.now(),
    });
    if (this.recentHistory.length > 200) {
      this.recentHistory.splice(0, this.recentHistory.length - 200);
    }
  }

  public async runSlice(request: PtcSliceExecutionRequest): Promise<PtcSliceExecutionResult> {
    const start = Date.now();
    const timeout = request.timeoutMs ?? 10000;
    const useSubprocessOverride = process.env.UNI_PTC_BACKEND === 'subprocess';
    const ipythonPython = !useSubprocessOverride && request.language === 'python'
      ? this.ipythonPool.resolvePython()
      : null;

    if (request.language === 'python' && !useSubprocessOverride && ipythonPython) {
      const targetSessionId = request.sessionId?.trim() || 'default';
      if (request.stateful) {
        this.sessionPool.getOrCreate(targetSessionId, request.language);
      }
      try {
        const res = await this.ipythonPool.execute(targetSessionId, request.code, timeout);
        const stdoutTrimmed = res.stdout.trim();
        const resultTextTrimmed = res.resultText?.trim() ?? '';
        const combinedOutput = [stdoutTrimmed, resultTextTrimmed].filter(Boolean).join('\n');
        const durationMs = Date.now() - start;
        this.recordStats('python', targetSessionId, res.ok, durationMs, 'ipython-persistent');
        return {
          ok: res.ok,
          output: combinedOutput,
          error: res.ok ? undefined : formatIpythonError(res),
          sessionId: targetSessionId,
          durationMs,
          richOutputs: res.richOutputs,
          executionCount: res.executionCount,
          kernelKind: 'ipython-persistent',
          stdout: res.stdout,
          stderr: res.stderr,
          variablesCount: res.variablesCount,
        };
      } catch (err: any) {
        const durationMs = Date.now() - start;
        this.recordStats('python', targetSessionId, false, durationMs, 'ipython-persistent');
        return {
          ok: false,
          output: '',
          error: err?.message || String(err),
          sessionId: targetSessionId,
          durationMs,
          kernelKind: 'ipython-persistent',
          richOutputs: [],
        };
      }
    }

    const sessId = request.sessionId || (request.stateful ? `sess_${request.language}_${Date.now()}` : undefined);
    if (sessId && request.stateful) {
      this.sessionPool.getOrCreate(sessId, request.language);
    }

    try {
      let cmd = '';
      const args: string[] = [];

      if (request.language === 'node') {
        cmd = 'node';
        args.push('-e', request.code);
      } else if (request.language === 'python') {
        cmd = resolvePtcPythonPath() ?? 'python3';
        args.push('-c', request.code);
      } else {
        cmd = 'bash';
        args.push('-c', request.code);
      }

      const res = await this.spawnProcess(cmd, args, timeout);
      const ok = res.code === 0;
      const durationMs = Date.now() - start;
      this.recordStats(request.language, sessId, ok, durationMs, 'subprocess');
      return {
        ok,
        output: res.stdout,
        error: res.stderr || (!ok ? `Exit code ${res.code}` : undefined),
        sessionId: sessId,
        durationMs,
        kernelKind: 'subprocess',
        stdout: res.stdout,
        stderr: res.stderr,
      };
    } catch (err: any) {
      const durationMs = Date.now() - start;
      this.recordStats(request.language, sessId, false, durationMs, 'subprocess');
      return {
        ok: false,
        output: '',
        error: err?.message || String(err),
        sessionId: sessId,
        durationMs,
        kernelKind: 'subprocess',
      };
    }
  }

  public listSessions(): PtcSessionSummary[] {
    const byId = new Map<string, PtcSessionSummary>();
    for (const s of this.sessionPool.listSessions()) {
      byId.set(s.sessionId, s);
    }
    for (const s of this.ipythonPool.listSessions()) {
      byId.set(s.sessionId, s);
    }
    return Array.from(byId.values());
  }

  public async inspectVars(sessionId = 'default'): Promise<PtcVariableInfo[]> {
    if (process.env.UNI_PTC_BACKEND === 'subprocess') return [];
    if (!this.ipythonPool.resolvePython()) return [];
    return await this.ipythonPool.listVars(sessionId);
  }

  public async resetSession(sessionId = 'default'): Promise<{ ok: boolean; sessionId: string }> {
    const key = sessionId.trim() || 'default';
    this.sessionPool.removeSession(key);
    if (process.env.UNI_PTC_BACKEND !== 'subprocess' && this.ipythonPool.resolvePython()) {
      return await this.ipythonPool.resetSession(key);
    }
    return { ok: true, sessionId: key };
  }

  public async closeSession(sessionId = 'default'): Promise<{ ok: boolean; sessionId: string; closed: boolean }> {
    const key = sessionId.trim() || 'default';
    const removedMem = this.sessionPool.removeSession(key);
    const closedPy = await this.ipythonPool.closeSession(key);
    return { ok: true, sessionId: key, closed: removedMem || closedPy };
  }

  public async health(): Promise<PtcRunnerHealthReport> {
    const ipython = process.env.UNI_PTC_BACKEND === 'subprocess'
      ? {
          available: false,
          pythonPath: null,
          activeSessionIds: [],
          sessions: [],
        }
      : await this.ipythonPool.health();
    const sessions = this.listSessions();
    return {
      ipython,
      backendMode: ipython.available ? 'ipython-persistent' : 'subprocess',
      totalExecutions: this.totalExecutions,
      successExecutions: this.successExecutions,
      errorExecutions: this.errorExecutions,
      activeSessionIds: sessions.map((s) => s.sessionId),
      sessions,
    };
  }

  public getStats(): {
    totalExecutions: number;
    successExecutions: number;
    errorExecutions: number;
    recentHistory: Array<{
      language: PtcLanguage;
      sessionId?: string;
      ok: boolean;
      durationMs: number;
      kernelKind: 'ipython-persistent' | 'subprocess';
      timestamp: number;
    }>;
  } {
    return {
      totalExecutions: this.totalExecutions,
      successExecutions: this.successExecutions,
      errorExecutions: this.errorExecutions,
      recentHistory: this.recentHistory.slice(),
    };
  }

  public async dispose(): Promise<void> {
    await this.ipythonPool.disposeAll();
  }

  private spawnProcess(cmd: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string; code: number }> {
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      const proc = child_process.spawn(cmd, args);

      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {}
      }, timeoutMs);

      proc.stdout?.on('data', (d) => { stdout += d.toString(); });
      proc.stderr?.on('data', (d) => { stderr += d.toString(); });

      proc.on('close', (code) => {
        clearTimeout(timer);
        resolve({ stdout: stdout.trim(), stderr: stderr.trim(), code: code ?? 0 });
      });

      proc.on('error', (err) => {
        clearTimeout(timer);
        resolve({ stdout, stderr: err.message, code: -1 });
      });
    });
  }
}

export { resetPtcPythonCache };
