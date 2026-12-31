import * as child_process from 'node:child_process';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioFrameDecoder, type JsonRpcResponse } from '../dist/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'uni-mcp.mjs');

/** 与真实 uni-mcp 子进程通过 stdio 管道交互的轻量测试客户端 */
export class StdioMcpTestClient {
  public readonly proc: child_process.ChildProcessWithoutNullStreams;
  public readonly stderrChunks: string[] = [];
  private readonly pending = new Map<
    string | number,
    { resolve: (resp: JsonRpcResponse) => void; reject: (err: Error) => void }
  >();
  private readonly decoder = new StdioFrameDecoder();
  private nextId = 1;

  constructor(args: string[], env: Record<string, string | undefined> = {}, entry = BIN_PATH) {
    this.proc = child_process.spawn(process.execPath, [entry, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH, ...env,
      },
    });

    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk: string) => {
      this.stderrChunks.push(chunk);
    });

    this.proc.stdout.on('data', (chunk: Buffer) => {
      const frames = this.decoder.push(chunk);
      for (const frame of frames) {
        const msg = JSON.parse(frame) as JsonRpcResponse;
        if (msg.id !== null && msg.id !== undefined) {
          const waiter = this.pending.get(msg.id);
          if (waiter) {
            this.pending.delete(msg.id);
            waiter.resolve(msg);
          }
        }
      }
    });

    this.proc.on('exit', (code) => {
      for (const [, waiter] of this.pending) {
        waiter.reject(
          new Error(
            `uni-mcp 子进程提前退出 (code=${code}), stderr:\n${this.stderrChunks.join('')}`
          )
        );
      }
      this.pending.clear();
    });
  }

  public request(
    method: string,
    params?: Record<string, unknown>,
    opts: { framing?: 'ndjson' | 'content-length'; timeoutMs?: number } = {}
  ): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    });
    const timeoutMs = opts.timeoutMs ?? 15_000;

    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `MCP 请求超时 (${method}, id=${id}), stderr:\n${this.stderrChunks.join('')}`
          )
        );
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (resp) => {
          clearTimeout(timer);
          resolve(resp);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      if (opts.framing === 'content-length') {
        const bytes = Buffer.byteLength(payload, 'utf8');
        this.proc.stdin.write(`Content-Length: ${bytes}\r\n\r\n${payload}`);
      } else {
        this.proc.stdin.write(`${payload}\n`);
      }
    });
  }

  public notify(method: string, params?: Record<string, unknown>): void {
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    });
    this.proc.stdin.write(`${payload}\n`);
  }

  public async close(): Promise<number | null> {
    if (this.proc.exitCode !== null) return this.proc.exitCode;
    return await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        try {
          this.proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 3000);
      this.proc.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      this.proc.stdin.end();
    });
  }
}
