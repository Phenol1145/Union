import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Pin } from '@uni/unidataset/medium';

const root = new URL('../', import.meta.url);
const moduleName = 'Union/Check.lean';
export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
export const kernel = Object.freeze({
  toolchain: 'leanprover/lean4:v4.36.0',
  commit: '611c117bfaf7b7ae1cfcf246ce6fba31e8f509e9',
  imports: Object.freeze(['Lean.Data.Json', 'Lean.Elab.Deriving.FromToJson', 'Lean.Elab.Deriving.DecEq',
    'Lean.Elab.BuiltinCommand', 'Lean.Util.CollectAxioms']),
  axioms: Object.freeze([] as string[]),
  moduleDigest: '70f9e383da2666661cfad60991200221342167993ca907dfb70705162e4ae076',
});
const flags = ['-j1', '-M2048', '-T500000', '-DwarningAsError=true'];
export const policyDigest = sha256(JSON.stringify({
  protocol: 1, kernel, flags, schema: 'Torsion@1', atomCount: 4, unit: '0.01 degree',
  graph: 'one same-workspace crystal', identifiers: 'lossless UTF-8 without NUL',
}));
export type CheckOptions = { signal?: AbortSignal; timeoutMs?: number };
export type ServiceError = 'KERNEL_UNAVAILABLE' | 'TIMEOUT' | 'CANCELLED' | 'BUSY';
type Answer = 'VALID' | 'TYPE_MISMATCH' | 'OUT_OF_RANGE' | ServiceError;
type Input = { digest: string; expected: Pin; actual: Pin; hundredths: number };

function approvedModule() {
  const read = (path: string) => readFileSync(new URL(path, root), 'utf8').replaceAll('\r\n', '\n');
  const source = read(moduleName);
  return read('lean-toolchain').trim() === kernel.toolchain && sha256(source) === kernel.moduleDigest;
}

function reply(data: string, digest: string): Answer {
  try {
    const value = JSON.parse(data);
    if (Object.keys(value).length === 4 && value.digest === digest && value.commit === kernel.commit &&
        'leanprover/lean4:v' + value.version === kernel.toolchain &&
        ['VALID', 'TYPE_MISMATCH', 'OUT_OF_RANGE'].includes(value.code)) return value.code;
  } catch { /* Compiler messages and partial lines are never protocol messages. */ }
  return 'KERNEL_UNAVAILABLE';
}

let active = 0;

/** One trusted module per process. Send only the two pins, signed integer and digest. */
export async function run(input: Input, { signal, timeoutMs = 15000 }: CheckOptions): Promise<Answer> {
  if (signal?.aborted) return 'CANCELLED';
  if (active >= 2) return 'BUSY';
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) return 'TIMEOUT';
  const line = JSON.stringify(input) + '\n';
  if (Buffer.byteLength(line) > 8192) return 'KERNEL_UNAVAILABLE';
  active++;
  try {
    if (!approvedModule()) return 'KERNEL_UNAVAILABLE';
    return await new Promise<Answer>(resolve => {
      const { PATH, HOME, ELAN_HOME, SystemRoot } = process.env;
      const worker = spawn('lean', [...flags, '--run', moduleName], {
        cwd: root, env: { PATH, HOME, ELAN_HOME, SystemRoot, ELAN_TOOLCHAIN: kernel.toolchain },
        windowsHide: true,
      });
      let output = '';
      let failure: ServiceError | undefined;
      function stop(code: ServiceError) {
        failure ??= code;
        worker.kill('SIGKILL');
      }
      const abort = () => stop('CANCELLED');
      const fail = () => stop('KERNEL_UNAVAILABLE');
      const timer = setTimeout(() => stop('TIMEOUT'), Math.min(timeoutMs, 15000));
      signal?.addEventListener('abort', abort, { once: true });
      worker.on('error', fail);
      worker.stdin.on('error', fail);
      worker.stdout.on('error', fail);
      worker.stderr.on('error', fail);
      worker.stderr.on('data', fail);
      worker.stdout.setEncoding('utf8').on('data', chunk => {
        if (output.length + chunk.length > 1024) fail();
        else output += chunk;
      });
      worker.on('close', code => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        resolve(failure ?? (code === 0 ? reply(output, input.digest) : 'KERNEL_UNAVAILABLE'));
      });
      worker.stdin.end(line);
    });
  } catch {
    return 'KERNEL_UNAVAILABLE';
  } finally {
    active--;
  }
}
