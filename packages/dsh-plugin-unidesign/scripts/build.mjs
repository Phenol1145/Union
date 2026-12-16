import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(rootDir, 'src');
const libDir = join(rootDir, 'lib');

rmSync(libDir, { recursive: true, force: true });
mkdirSync(libDir, { recursive: true });

for (const file of ['index.js', 'rpc.js', 'index.d.ts']) {
  const from = join(srcDir, file);
  const to = join(libDir, file);
  copyFileSync(from, to);
  if (file.endsWith('.js')) {
    execFileSync(process.execPath, ['--check', to], { stdio: 'inherit' });
  }
}
