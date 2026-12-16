import * as assert from 'node:assert';
import {
  UE_CLI_PRESETS,
  buildUeArgv,
  findCliPreset,
  formatUeCommandPreview,
  tokenizeCliArgs,
} from '../src/console/cliRunner';

export async function runCliRunnerTests(): Promise<void> {
  console.log('[Test] Running CliRunner Tests...');

  // 1. Quote-aware tokenizer
  assert.deepStrictEqual(tokenizeCliArgs('status --json'), ['status', '--json']);
  assert.deepStrictEqual(
    tokenizeCliArgs(`sql "SELECT * FROM notes WHERE title = 'hello world'" --limit 5`),
    ['sql', "SELECT * FROM notes WHERE title = 'hello world'", '--limit', '5']
  );
  assert.deepStrictEqual(
    tokenizeCliArgs(`rpc vault.read '{"path":"a b/c.md"}'`),
    ['rpc', 'vault.read', '{"path":"a b/c.md"}']
  );
  assert.deepStrictEqual(
    tokenizeCliArgs('echo hello\\ world "a\\"b"'),
    ['echo', 'hello world', 'a"b']
  );
  assert.throws(() => tokenizeCliArgs('sql "unterminated'), /Unclosed quote/);

  // 2. buildUeArgv for curated presets
  const statusPreset = findCliPreset('lifecycle.status');
  assert.ok(statusPreset, 'lifecycle.status preset must exist');
  assert.deepStrictEqual(buildUeArgv(statusPreset!), ['status']);

  const logsPreset = findCliPreset('lifecycle.logs');
  assert.ok(logsPreset, 'lifecycle.logs preset must exist');
  assert.deepStrictEqual(buildUeArgv(logsPreset!), ['logs', '-n', '80']);
  assert.deepStrictEqual(buildUeArgv(logsPreset!, { lines: '200' }), ['logs', '-n', '200']);

  const rpcPreset = findCliPreset('kernel.rpc');
  assert.ok(rpcPreset, 'kernel.rpc preset must exist');
  assert.deepStrictEqual(
    buildUeArgv(rpcPreset!, { target: 'vault.list', params: '{"dir":"."}' }),
    ['rpc', 'vault.list', '{"dir":"."}']
  );
  assert.throws(
    () => buildUeArgv(rpcPreset!, { target: '   ', params: '{}' }),
    /Missing required field/
  );

  const sqlPreset = findCliPreset('kernel.sql');
  assert.ok(sqlPreset, 'kernel.sql preset must exist');
  assert.deepStrictEqual(
    buildUeArgv(sqlPreset!, { query: 'SELECT 1; DROP TABLE x; $(whoami)' }),
    ['sql', 'SELECT 1; DROP TABLE x; $(whoami)']
  );

  // 3. buildUeArgv for custom command strings (strips optional leading ue/uni)
  assert.deepStrictEqual(buildUeArgv('ue health --json'), ['health', '--json']);
  assert.deepStrictEqual(buildUeArgv('uni products list'), ['products', 'list']);
  assert.deepStrictEqual(buildUeArgv('storage mounts'), ['storage', 'mounts']);
  assert.throws(() => buildUeArgv('   '), /Command cannot be empty/);
  assert.throws(() => buildUeArgv('ue   '), /Command cannot be empty/);

  // 4. Catalog completeness
  const categories = new Set(UE_CLI_PRESETS.map((p) => p.category));
  assert.ok(categories.has('实例生命周期'));
  assert.ok(categories.has('内核与查询'));
  assert.ok(categories.has('子系统工具'));
  assert.ok(UE_CLI_PRESETS.length >= 19, 'Catalog should contain all curated presets');

  // 5. Preview formatting
  assert.strictEqual(
    formatUeCommandPreview(['sql', 'SELECT 1']),
    "$ ue sql 'SELECT 1'"
  );

  console.log('[Test] CliRunner Tests Passed!');
}
