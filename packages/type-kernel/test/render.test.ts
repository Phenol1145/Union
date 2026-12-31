import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// Run with node --test test/render.test.ts. Do not replace the pinned measurement worker.
test('Lean checks the render universe, registered choices and rejected payloads', t => {
  const cwd = new URL('../', import.meta.url);
  const toolchain = readFileSync(new URL('lean-toolchain', cwd), 'utf8').trim();
  const output = mkdtempSync(join(tmpdir(), 'union-render-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  mkdirSync(join(output, 'Union'));
  const lean = (...args: string[]) => {
    const result = spawnSync('lean', ['-j1', '-DwarningAsError=true', ...args], {
      cwd, env: { ...process.env, ELAN_TOOLCHAIN: toolchain, ELAN_NO_NET: '1', LEAN_PATH: output },
      encoding: 'utf8', timeout: 30000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  };
  lean('-o', join(output, 'Union', 'Render.olean'), 'Union/Render.lean');
  lean('test/Render.lean');
});
