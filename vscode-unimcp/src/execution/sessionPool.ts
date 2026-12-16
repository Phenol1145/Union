import * as cp from 'child_process';
import { ExecutionLanguage, SessionState } from './types';

export class PersistentSessionPool {
  private sessions = new Map<string, {
    state: SessionState;
    process: cp.ChildProcessWithoutNullStreams;
    buffer: string;
    errBuffer: string;
    pendingResolve?: (out: { stdout: string; stderr: string; ok: boolean }) => void;
  }>();

  public getOrCreateSession(sessionId: string | undefined, language: ExecutionLanguage, workdir?: string): { id: string; pointer: string } {
    const id = sessionId || `sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const pointer = `unisess://repl/${id}`;

    if (this.sessions.has(id)) {
      const s = this.sessions.get(id)!;
      if (s.state.isAlive) {
        return { id, pointer };
      }
      this.closeSession(id);
    }

    const proc = this.spawnReplProcess(language, workdir);
    const state: SessionState = {
      id,
      language,
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
      pid: proc.pid,
      isAlive: true,
      history: []
    };

    const entry = {
      state,
      process: proc,
      buffer: '',
      errBuffer: ''
    };

    proc.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      entry.buffer += text;
      this.checkDelimiter(id);
    });

    proc.stderr.on('data', (chunk) => {
      entry.errBuffer += chunk.toString();
    });

    proc.on('close', () => {
      state.isAlive = false;
    });

    this.sessions.set(id, entry);
    return { id, pointer };
  }

  private spawnReplProcess(language: ExecutionLanguage, cwd?: string): cp.ChildProcessWithoutNullStreams {
    const options = { cwd: cwd || process.cwd(), env: { ...process.env, NODE_NO_WARNINGS: '1' } };
    if (language === 'python') {
      return cp.spawn('python3', ['-u', '-i'], options);
    } else if (language === 'typescript') {
      return cp.spawn('node', ['-i'], options);
    } else {
      return cp.spawn('/bin/bash', ['-i'], options);
    }
  }

  private checkDelimiter(id: string) {
    const s = this.sessions.get(id);
    if (!s || !s.pendingResolve) return;

    const delim = `__UNIMCP_DELIM_${id}__`;
    if (s.buffer.includes(delim)) {
      const parts = s.buffer.split(delim);
      const output = parts[0].trim();
      s.buffer = parts.slice(1).join(delim);
      const resolve = s.pendingResolve;
      s.pendingResolve = undefined;
      resolve({ stdout: output, stderr: s.errBuffer.trim(), ok: true });
      s.errBuffer = '';
    }
  }

  public async executeInSession(id: string, code: string, timeoutMs = 15000): Promise<{ stdout: string; stderr: string; ok: boolean }> {
    const s = this.sessions.get(id);
    if (!s || !s.state.isAlive) {
      return { stdout: '', stderr: `Session ${id} not found or dead`, ok: false };
    }

    s.state.lastActiveAt = Date.now();
    const delim = `__UNIMCP_DELIM_${id}__`;

    let payload = code.trim();
    if (s.state.language === 'python') {
      payload = `${payload}\nprint('${delim}')\n`;
    } else if (s.state.language === 'typescript') {
      payload = `${payload}\nconsole.log('${delim}');\n`;
    } else {
      payload = `${payload}\necho '${delim}'\n`;
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (s.pendingResolve) {
          s.pendingResolve = undefined;
          resolve({ stdout: s.buffer.trim(), stderr: `Execution timed out after ${timeoutMs}ms`, ok: false });
        }
      }, timeoutMs);

      s.pendingResolve = (res) => {
        clearTimeout(timer);
        s.state.history.push({
          code,
          stdout: res.stdout,
          stderr: res.stderr,
          timestamp: Date.now()
        });
        resolve(res);
      };

      s.process.stdin.write(payload);
    });
  }

  public getSessionState(id: string): SessionState | undefined {
    return this.sessions.get(id)?.state;
  }

  public listSessions(): SessionState[] {
    return Array.from(this.sessions.values()).map(s => s.state);
  }

  public closeSession(id: string): void {
    const s = this.sessions.get(id);
    if (s) {
      try {
        s.process.kill();
      } catch {}
      this.sessions.delete(id);
    }
  }

  public dispose(): void {
    for (const [id] of this.sessions) {
      this.closeSession(id);
    }
  }
}
