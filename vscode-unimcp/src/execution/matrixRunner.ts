import * as cp from 'child_process';
import { ExecutionArchetype, ExecutionOptions, ExecutionResult } from './types';
import { PersistentSessionPool } from './sessionPool';

export class MatrixRunner {
  private sessionPool: PersistentSessionPool;
  private backgroundJobs = new Map<string, {
    pointer: string;
    process: cp.ChildProcess;
    stdout: string;
    stderr: string;
    isAlive: boolean;
    exitCode?: number;
    startedAt: number;
    endedAt?: number;
  }>();

  constructor(sessionPool?: PersistentSessionPool) {
    this.sessionPool = sessionPool || new PersistentSessionPool();
  }

  public getSessionPool(): PersistentSessionPool {
    return this.sessionPool;
  }

  public classifyArchetype(stateful: boolean, batch: boolean, blocking: boolean): ExecutionArchetype {
    if (!stateful && !batch && blocking) return 1;
    if (!stateful && !batch && !blocking) return 2;
    if (!stateful && batch && blocking) return 3;
    if (!stateful && batch && !blocking) return 4;
    if (stateful && !batch && blocking) return 5;
    if (stateful && !batch && !blocking) return 6;
    if (stateful && batch && blocking) return 7;
    return 8;
  }

  public async execute(options: ExecutionOptions): Promise<ExecutionResult> {
    const startedAt = Date.now();
    const archetype = this.classifyArchetype(options.stateful, options.batch, options.blocking);

    // 1. 常驻有状态执行 (Archetypes 5, 6, 7, 8)
    if (options.stateful) {
      const { id, pointer } = this.sessionPool.getOrCreateSession(options.sessionId, options.language, options.workdir);

      if (options.blocking) {
        // Type 5 (单命令) 或 Type 7 (标准 PTC 代码块)
        const res = await this.sessionPool.executeInSession(id, options.code, options.timeoutMs);
        return {
          ok: res.ok,
          stdout: res.stdout,
          stderr: res.stderr,
          sessionPointer: pointer,
          durationMs: Date.now() - startedAt,
          archetype
        };
      } else {
        // Type 6 (单信号) 或 Type 8 (长驻后台任务) - 异步发射
        void this.sessionPool.executeInSession(id, options.code, options.timeoutMs);
        return {
          ok: true,
          stdout: `Dispatched asynchronously to stateful session ${id}`,
          stderr: '',
          sessionPointer: pointer,
          durationMs: Date.now() - startedAt,
          isAsyncRunning: true,
          archetype
        };
      }
    }

    // 2. 无状态单次执行 (Archetypes 1, 2, 3, 4)
    if (!options.blocking) {
      // Type 2 或 Type 4 - 异步批处理作业
      const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const pointer = `unisess://job/${jobId}`;

      const proc = this.spawnStatelessProcess(options);
      const jobRecord: {
        pointer: string;
        process: cp.ChildProcess;
        stdout: string;
        stderr: string;
        isAlive: boolean;
        exitCode?: number;
        startedAt: number;
        endedAt?: number;
      } = {
        pointer,
        process: proc,
        stdout: '',
        stderr: '',
        isAlive: true,
        startedAt: Date.now()
      };

      proc.stdout.on('data', (d) => { jobRecord.stdout += d.toString(); });
      proc.stderr.on('data', (d) => { jobRecord.stderr += d.toString(); });
      proc.on('close', (code) => {
        jobRecord.isAlive = false;
        jobRecord.exitCode = code ?? 0;
        jobRecord.endedAt = Date.now();
      });

      this.backgroundJobs.set(jobId, jobRecord);

      return {
        ok: true,
        stdout: `Background job started with ID: ${jobId}`,
        stderr: '',
        sessionPointer: pointer,
        durationMs: Date.now() - startedAt,
        isAsyncRunning: true,
        archetype
      };
    }

    // Type 1 或 Type 3 - 同步阻塞等待单次执行结束
    return new Promise((resolve) => {
      const proc = this.spawnStatelessProcess(options);
      let stdout = '';
      let stderr = '';

      const timer = setTimeout(() => {
        proc.kill();
        resolve({
          ok: false,
          stdout: stdout.trim(),
          stderr: `Execution timed out after ${options.timeoutMs || 30000}ms`,
          durationMs: Date.now() - startedAt,
          archetype
        });
      }, options.timeoutMs || 30000);

      proc.stdout.on('data', (d) => { stdout += d.toString(); });
      proc.stderr.on('data', (d) => { stderr += d.toString(); });

      proc.on('close', (code) => {
        clearTimeout(timer);
        resolve({
          ok: code === 0,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          exitCode: code ?? 0,
          durationMs: Date.now() - startedAt,
          archetype
        });
      });
    });
  }

  private spawnStatelessProcess(options: ExecutionOptions): cp.ChildProcessWithoutNullStreams {
    const opts = { cwd: options.workdir || process.cwd(), env: { ...process.env, ...options.env } };
    if (options.language === 'python') {
      return cp.spawn('python3', ['-c', options.code], opts);
    } else if (options.language === 'typescript') {
      return cp.spawn('node', ['-e', options.code], opts);
    } else {
      return cp.spawn('/bin/bash', ['-c', options.code], opts);
    }
  }

  public getJob(jobId: string) {
    return this.backgroundJobs.get(jobId);
  }

  public listJobs() {
    return Array.from(this.backgroundJobs.entries()).map(([id, j]) => ({
      id,
      pointer: j.pointer,
      isAlive: j.isAlive,
      exitCode: j.exitCode,
      startedAt: j.startedAt,
      endedAt: j.endedAt
    }));
  }

  public dispose(): void {
    this.sessionPool.dispose();
    for (const [, j] of this.backgroundJobs) {
      if (j.isAlive) {
        try { j.process.kill(); } catch {}
      }
    }
    this.backgroundJobs.clear();
  }
}
