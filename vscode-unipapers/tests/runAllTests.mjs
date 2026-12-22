import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { spawnSync } from 'child_process';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const projectRoot = resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const vitest = resolve(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');

console.log('=== Running All UniPapers Tests ===\n');

let totalPassed = 0;
let totalFailed = 0;
let allPassed = true;

function runTest(name, testFile) {
  console.log(`\n--- ${name} ---`);
  const result = spawnSync(process.execPath, [vitest, 'run', testFile], {
    cwd: projectRoot,
    stdio: 'inherit',
  });

  const passed = result.status === 0;
  if (passed) {
    totalPassed++;
    console.log(`[PASS] ${name}`);
  } else {
    totalFailed++;
    allPassed = false;
    console.log(`[FAIL] ${name}`);
  }
  return passed;
}

runTest('datasetSync (Quote Subengine bridging) tests', 'tests/datasetSync.test.ts');
runTest('annotationsSync (Materials annotation & Product export) tests', 'tests/annotationsSync.test.ts');
runTest('purifiedExtension (Manifest, TreeView, Bundle & Emoji check) tests', 'tests/purifiedExtension.test.ts');

console.log('\n=== Test Summary ===');
console.log(`Passed: ${totalPassed}`);
console.log(`Failed: ${totalFailed}`);

if (allPassed) {
  console.log('\n[PASS] All test suites passed!');
  process.exit(0);
} else {
  console.log('\n[FAIL] Some tests failed!');
  process.exit(1);
}
