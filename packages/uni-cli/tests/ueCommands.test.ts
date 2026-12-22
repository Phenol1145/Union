/**
 * unidataengine / ue / uniengine / uni 全局控制面 CLI 全面端到端测试
 *
 * 覆盖：
 * 1. 顶层短命令路由（start -d / ls / status / use / restart / logs -n / logs -f / stop）与 server 前缀等价性、默认 Vault 发现
 * 2. 符号链接调用 bin/uni.mjs（临时目录 ue -> bin/uni.mjs 真实进程校验 --version / --help）
 * 3. 对接真实临时 startUniEngineServer（端口 0 + 临时 Vault + kernelsDbPath: ':memory:' + token 鉴权）
 *    端到端校验 health / sync / cypher / sql / rpc / meta (status/slots/spawn/stop/repair)
 * 4. install-global.mjs --bin-dir <tmpDir> 正确创建新旧命令的可执行软链
 * 5. 零彩色 Unicode Emoji 校验（源码与运行时输出）
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startUniEngineServer } from '@uni/uniengine/gateway/server';
import { UNI_CLI_VERSION, buildUsage, parseArgs, runCli } from '../dist/cli.js';
import { createServerRegistry, isPidAlive, probeHttpHealth } from '../dist/registry.js';
import { resolveDefaultVaultRoot } from '../dist/serverManager.js';
import type { ServerInstanceMeta } from '../dist/types.js';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN_PATH = path.join(PKG_ROOT, 'bin', 'uni.mjs');
const INSTALL_SCRIPT_PATH = path.join(PKG_ROOT, 'scripts', 'install-global.mjs');

/** 匹配彩色 Unicode Emoji（Extended_Pictographic，排除 ASCII 字符） */
const EMOJI_RE = /\p{Extended_Pictographic}/u;

interface Captured {
  code: number;
  out: string;
  err: string;
}

async function cap(
  argv: string[],
  opts: { progName?: string; signal?: AbortSignal } = {}
): Promise<Captured> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, {
    stdout: (l) => out.push(l),
    stderr: (l) => err.push(l),
    progName: opts.progName,
    signal: opts.signal,
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(patch)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function waitFor(label: string, check: () => Promise<boolean> | boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`等待超时: ${label}`);
}

async function findFreePort(): Promise<number> {
  const net = await import('node:net');
  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

// ---------- 1. parseArgs 新增短选项与默认 Vault 发现 ----------

describe('ue CLI 参数解析与默认 Vault 发现', () => {
  it('parseArgs 支持 -d / -f / -n 50 / -n=20 / -h', () => {
    const a = parseArgs(['start', '-d', '--port', '47290']);
    assert.equal(a.flags.d, true);
    assert.equal(a.flags.port, '47290');
    assert.deepEqual(a.positionals, ['start']);

    const b = parseArgs(['logs', '47290', '-n', '25', '-f']);
    assert.equal(b.flags.n, '25');
    assert.equal(b.flags.f, true);
    assert.deepEqual(b.positionals, ['logs', '47290']);

    const c = parseArgs(['logs', '-n=10']);
    assert.equal(c.flags.n, '10');
    assert.deepEqual(c.positionals, ['logs']);
  });

  it('resolveDefaultVaultRoot 优先返回 vaults.json 中最近打开的合法存在目录', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-vaults-json-'));
    try {
      const olderDir = path.join(tmpRoot, 'vault-older');
      const newerDir = path.join(tmpRoot, 'vault-newer');
      const missingDir = path.join(tmpRoot, 'vault-deleted');
      await fs.mkdir(olderDir, { recursive: true });
      await fs.mkdir(newerDir, { recursive: true });

      const registryFile = path.join(tmpRoot, 'vaults.json');
      await fs.writeFile(
        registryFile,
        JSON.stringify({
          vaults: [
            { id: 'v1', name: 'older', path: olderDir, lastOpened: 1000 },
            { id: 'v2', name: 'missing', path: missingDir, lastOpened: 9999 },
            { id: 'v3', name: 'newer', path: newerDir, lastOpened: 5000 },
          ],
        }),
        'utf8'
      );

      assert.equal(resolveDefaultVaultRoot(registryFile), newerDir);
      assert.equal(resolveDefaultVaultRoot(path.join(tmpRoot, 'non-existent.json')), undefined);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});

// ---------- 2. 符号链接调用 bin/uni.mjs 与 install-global.mjs ----------

describe('ue 符号链接入口与 install-global.mjs', () => {
  it('临时目录符号链接 ue -> bin/uni.mjs 真实进程执行 --version 与 --help', async () => {
    const tmpBin = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-symlink-test-'));
    try {
      await fs.chmod(BIN_PATH, 0o755);
      const ueLink = path.join(tmpBin, 'ue');
      await fs.symlink(BIN_PATH, ueLink);

      const verOut = execFileSync(ueLink, ['--version'], { encoding: 'utf8' });
      assert.match(verOut, new RegExp(`ue v${UNI_CLI_VERSION.replace(/\./g, '\\.')}`));
      assert.equal(EMOJI_RE.test(verOut), false, 'version 输出不得含彩色 Emoji');

      const helpOut = execFileSync(ueLink, ['--help'], { encoding: 'utf8' });
      assert.match(helpOut, /ue - UniDataEngine/);
      assert.match(helpOut, /UniGateway/);
      assert.match(helpOut, /ue start/);
      assert.match(helpOut, /ue restart/);
      assert.match(helpOut, /ue logs/);
      assert.match(helpOut, /ue cypher/);
      assert.match(helpOut, /ue meta/);
      assert.equal(EMOJI_RE.test(helpOut), false, 'help 输出不得含彩色 Emoji');
    } finally {
      await fs.rm(tmpBin, { recursive: true, force: true });
    }
  });

  it('install-global.mjs --bin-dir <tmpDir> 创建新旧命令的可执行软链', async () => {
    const tmpBin = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-install-global-'));
    try {
      const out = execFileSync(process.execPath, [INSTALL_SCRIPT_PATH, '--bin-dir', tmpBin], {
        encoding: 'utf8',
        env: { ...process.env, PATH: '/usr/bin:/bin' },
      });
      assert.match(out, /PATH/);
      assert.equal(EMOJI_RE.test(out), false, '安装脚本输出不得含彩色 Emoji');

      const realBinPath = await fs.realpath(BIN_PATH);
      const binStat = await fs.stat(realBinPath);
      assert.ok((binStat.mode & 0o111) !== 0, 'bin/uni.mjs 必须具备可执行权限');

      for (const name of ['unidataengine', 'ue', 'uniengine', 'uni']) {
        const linkPath = path.join(tmpBin, name);
        const lstat = await fs.lstat(linkPath);
        assert.ok(lstat.isSymbolicLink(), `${name} 应为符号链接`);
        assert.equal(await fs.realpath(linkPath), realBinPath);

        const ver = execFileSync(linkPath, ['--version'], { encoding: 'utf8' });
        assert.match(ver, new RegExp(`^${name} v${UNI_CLI_VERSION.replace(/\./g, '\\.')}`));
        assert.match(ver, /UniDataEngine/);
      }
    } finally {
      await fs.rm(tmpBin, { recursive: true, force: true });
    }
  });
});

// ---------- 3. 顶层短命令生命周期端到端（start -d / ls / status / use / restart / logs / stop） ----------

describe('ue 顶层短命令生命周期端到端', () => {
  it('start -d -> ls / server list -> status --json -> use -> logs -n / -f -> restart -> stop', async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-lifecycle-state-'));
    const vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-lifecycle-vault-'));
    const trackedPids = new Set<number>();

    try {
      const port = await findFreePort();

      // 1) ue start -d
      const started = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['start', '-d', '--port', String(port), '--vault', vaultRoot], { progName: 'ue' })
      );
      assert.equal(started.code, 0, `start -d 失败: ${started.err}\n${started.out}`);

      const registry = createServerRegistry({ stateDir });
      const list1 = await registry.listInstances();
      assert.equal(list1.length, 1);
      const inst1 = list1[0]!;
      trackedPids.add(inst1.pid);
      assert.match(started.out, /UniDataEngine 已启动/);
      assert.equal(inst1.vaultRoot, vaultRoot);
      assert.equal(await probeHttpHealth(inst1.serverUrl), true);

      // 通过真实命令别名访问同一进程，服务列表不重复注册实例。
      const binDir = path.join(stateDir, 'bin');
      execFileSync(process.execPath, [INSTALL_SCRIPT_PATH, '--bin-dir', binDir]);
      const expectedServices = [
        { id: 'unigateway', displayName: 'UniGateway' },
        { id: 'unidataengine', displayName: 'UniDataEngine' },
      ];
      for (const name of ['unidataengine', 'ue', 'uniengine', 'uni']) {
        const command = (...args: string[]) => execFileSync(path.join(binDir, name), args, {
          encoding: 'utf8',
          env: { ...process.env, UNI_STATE_DIR: stateDir },
        });
        const rows = JSON.parse(command('server', 'list', '--json'));
        assert.deepEqual(rows.map(row => row.pid), [inst1.pid]);
        assert.deepEqual(rows[0].services, expectedServices);
        const health = JSON.parse(command('health', '--json'));
        assert.equal(health.serverUrl, inst1.serverUrl);
        assert.equal(health.service, 'uniengine-gateway');
        assert.equal(health.serviceId, 'unigateway');
        assert.deepEqual(health.services, expectedServices);
      }
      assert.deepEqual(await fs.readdir(registry.instancesDir), [`${inst1.pid}.json`]);
      const listText = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['list']));
      assert.match(listText.out, /UniGateway/);
      assert.match(listText.out, /UniDataEngine/);

      // 2) ue ls --json 与 ue server list --json 等价
      const lsJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['ls', '--json'], { progName: 'ue' })
      );
      const serverListJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['server', 'list', '--json'], { progName: 'ue' })
      );
      assert.equal(lsJson.code, 0);
      assert.equal(serverListJson.code, 0);
      assert.deepEqual(JSON.parse(lsJson.out), JSON.parse(serverListJson.out));

      // 3) ue status 与 ue status --json
      const statusText = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['status'], { progName: 'ue' })
      );
      assert.equal(statusText.code, 0);
      assert.match(statusText.out, /\[UP\]/);
      assert.match(statusText.out, /UniDataEngine/);
      assert.match(statusText.out, /UniGateway/);

      const statusJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['status', '--json'], { progName: 'ue' })
      );
      assert.equal(statusJson.code, 0);
      const parsedStatus = JSON.parse(statusJson.out) as ServerInstanceMeta & { health: string };
      assert.equal(parsedStatus.pid, inst1.pid);
      assert.equal(parsedStatus.health, 'UP');

      // 4) ue use <port>
      const useRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['use', String(inst1.port)], { progName: 'ue' })
      );
      assert.equal(useRes.code, 0);
      assert.match(useRes.out, /活跃实例已切换/);

      // 5) ue logs -n 2 与 ue logs -f（通过 AbortSignal 模拟 SIGINT 优雅退出）
      const logFile = path.join(stateDir, 'logs', `server-port-${inst1.port}.log`);
      await fs.appendFile(logFile, 'line-alpha\nline-beta\nline-gamma\n', 'utf8');

      const logsTail = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['logs', '-n', '2'], { progName: 'ue' })
      );
      assert.equal(logsTail.code, 0, logsTail.err);
      assert.deepEqual(logsTail.out.split('\n'), ['line-beta', 'line-gamma']);

      const controller = new AbortController();
      const followLines: string[] = [];
      const followPromise = withEnv({ UNI_STATE_DIR: stateDir }, () =>
        runCli(['logs', '-n', '1', '-f'], {
          progName: 'ue',
          signal: controller.signal,
          stdout: (l) => followLines.push(l),
          stderr: () => {},
        })
      );
      await waitFor('初始日志行输出', () => followLines.includes('line-gamma'), 3_000);
      await fs.appendFile(logFile, 'streamed-delta\nstreamed-epsilon\n', 'utf8');
      await waitFor('增量流式日志到达', () => followLines.includes('streamed-epsilon'), 5_000);
      controller.abort();
      const followCode = await followPromise;
      assert.equal(followCode, 0);
      assert.ok(followLines.includes('streamed-delta'));
      assert.ok(followLines.includes('streamed-epsilon'));

      // 6) ue restart：安全停机原实例并自动以 daemon 拉起新实例
      const restarted = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['restart'], { progName: 'ue' })
      );
      assert.equal(restarted.code, 0, `restart 失败: ${restarted.err}\n${restarted.out}`);
      assert.match(restarted.out, /Health\s*:\s*UP/);

      const list2 = await registry.listInstances();
      assert.equal(list2.length, 1);
      const inst2 = list2[0]!;
      trackedPids.add(inst2.pid);
      assert.match(restarted.out, /UniDataEngine 已重启/);
      assert.notEqual(inst2.pid, inst1.pid, '重启后应产生新 PID');
      assert.equal(isPidAlive(inst1.pid), false, '原进程应已安全退出');
      assert.equal(inst2.vaultRoot, vaultRoot, '重启应沿用原 Vault');
      assert.equal(inst2.port, inst1.port, '重启应沿用原端口');

      // 7) ue stop
      const stopped = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['stop'], { progName: 'ue' })
      );
      assert.equal(stopped.code, 0, stopped.err);
      assert.match(stopped.out, /已停止实例/);
      await waitFor('重启后的实例退出', () => !isPidAlive(inst2.pid));
      assert.equal((await registry.listInstances()).length, 0);
    } finally {
      for (const pid of trackedPids) {
        if (isPidAlive(pid)) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // ignore
          }
        }
      }
      await fs.rm(stateDir, { recursive: true, force: true });
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });
});

// ---------- 4. 运行态内核探查端到端（真实 startUniEngineServer + token 鉴权） ----------

describe('ue 运行态内核探查与调试（真实 startUniEngineServer + token）', () => {
  const TOKEN = 'ue-test-bearer-token-2026';
  let stateDir: string;
  let vaultRoot: string;
  let registryPath: string;
  let serverUrl: string;
  let running: Awaited<ReturnType<typeof startUniEngineServer>>;
  let keeperChild: ReturnType<typeof spawn>;

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-runtime-state-'));
    vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-runtime-vault-'));
    registryPath = path.join(stateDir, 'vaults.json');

    // 在临时 Vault 中预置文档，便于验证 vault.syncPointers / cypher / sql / categorize / canonical
    await fs.mkdir(path.join(vaultRoot, 'notes'), { recursive: true });
    await fs.writeFile(path.join(vaultRoot, 'notes', 'alpha.md'), '# Alpha Note\nHello UniEngine\n', 'utf8');
    await fs.writeFile(path.join(vaultRoot, 'notes', 'beta.md'), '# Beta Note\nGraph pointer\n', 'utf8');
    await fs.mkdir(path.join(vaultRoot, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(vaultRoot, 'src', 'sample.ts'),
      'export function addOne(n: number): number { const tmp = n + 1; return tmp; }\n',
      'utf8'
    );

    running = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      vaultRoot,
      token: TOKEN,
      kernelsDbPath: ':memory:',
      registryPath,
      isolated: true,
    });
    serverUrl = `http://127.0.0.1:${running.port}`;

    // 注册活跃实例到临时 stateDir（带 token）
    keeperChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
    const reg = createServerRegistry({ stateDir });
    await reg.registerInstance({
      id: `inst_${running.port}_${keeperChild.pid}`,
      pid: keeperChild.pid!,
      host: '127.0.0.1',
      port: running.port,
      serverUrl,
      wsUrl: `ws://127.0.0.1:${running.port}/ws`,
      vaultRoot,
      startedAt: new Date().toISOString(),
      token: TOKEN,
      version: '0.1.0',
    });
  });

  after(async () => {
    keeperChild?.kill('SIGKILL');
    if (running) {
      await running.dispose();
      await running.gateway.dispose();
    }
    await fs.rm(stateDir, { recursive: true, force: true });
    await fs.rm(vaultRoot, { recursive: true, force: true });
  });

  it('ue health / ue health --json 与 --url/--token 覆盖', async () => {
    const r = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['health'], { progName: 'ue' }));
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Status\s*:\s*OK/);
    assert.match(r.out, /Methods\s*:\s*\d+/);
    assert.match(r.out, /Latency\s*:\s*\d+\s*ms/);
    assert.equal(EMOJI_RE.test(r.out), false);

    const rJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['health', '--json', '--url', serverUrl, '--token', TOKEN], { progName: 'ue' })
    );
    assert.equal(rJson.code, 0, rJson.err);
    const data = JSON.parse(rJson.out) as { ok: boolean; methods: number; latencyMs: number };
    assert.equal(data.ok, true);
    assert.ok(data.methods > 0);
    assert.equal(typeof data.latencyMs, 'number');
  });

  it('ue sync / ue sync --json 调用 vault.syncPointers 并校验 token 鉴权', async () => {
    // 错误 token 应被服务端 401 拒绝
    const badAuth = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['sync', '--url', serverUrl, '--token', 'wrong-token'], { progName: 'ue' })
    );
    assert.equal(badAuth.code, 1);
    assert.match(badAuth.err, /UNAUTHORIZED|401/);

    // 自动读取 active-server.json 的 serverUrl 与 token
    const r = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['sync'], { progName: 'ue' }));
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Dirs Synced/);
    assert.match(r.out, /Files Synced\s*:\s*[2-9]/);
    assert.equal(EMOJI_RE.test(r.out), false);

    const rJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['sync', '--json'], { progName: 'ue' })
    );
    assert.equal(rJson.code, 0, rJson.err);
    const synced = JSON.parse(rJson.out) as { filesSynced: number; dirsSynced: number; healedRenames: unknown[] };
    assert.ok(synced.filesSynced >= 2);
    assert.ok(synced.dirsSynced >= 1);
    assert.ok(Array.isArray(synced.healedRenames));
  });

  it('ue cypher 与 ue sql 以纯文本表格及 --json 输出结果', async () => {
    const cypherTable = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['cypher', 'MATCH (n) RETURN n.id AS id, n.kind AS kind, n.label AS label LIMIT 5'], { progName: 'ue' })
    );
    assert.equal(cypherTable.code, 0, cypherTable.err);
    assert.match(cypherTable.out, /id\s+kind\s+label/);
    assert.match(cypherTable.out, /\(\d+ rows?\)/);
    assert.equal(EMOJI_RE.test(cypherTable.out), false);

    const cypherJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(
        ['cypher', 'MATCH (n) WHERE n.kind = $kind RETURN n.label AS label', '--params', '{"kind":"vault.file"}', '--json'],
        { progName: 'ue' }
      )
    );
    assert.equal(cypherJson.code, 0, cypherJson.err);
    const cypherRows = JSON.parse(cypherJson.out) as Array<{ label: string }>;
    assert.ok(cypherRows.some((row) => row.label === 'alpha.md'));

    const sqlTable = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['sql', 'SELECT id, kind, label FROM nodes LIMIT 5'], { progName: 'ue' })
    );
    assert.equal(sqlTable.code, 0, sqlTable.err);
    assert.match(sqlTable.out, /id\s+kind\s+label/);
    assert.match(sqlTable.out, /\(\d+ rows?\)/);
    assert.equal(EMOJI_RE.test(sqlTable.out), false);

    const sqlJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['sql', 'SELECT label FROM nodes WHERE kind = ? ORDER BY label', '--params', '["vault.file"]', '--json'], {
        progName: 'ue',
      })
    );
    assert.equal(sqlJson.code, 0, sqlJson.err);
    const sqlRows = JSON.parse(sqlJson.out) as Array<{ label: string }>;
    assert.ok(sqlRows.some((row) => row.label === 'alpha.md'));
    assert.ok(sqlRows.some((row) => row.label === 'beta.md'));
  });

  it('ue rpc 直调任意 Gateway RPC（cache.getStats / quote.health / dataset.list）', async () => {
    const cacheRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['rpc', 'cache.getStats'], { progName: 'ue' })
    );
    assert.equal(cacheRes.code, 0, cacheRes.err);
    const stats = JSON.parse(cacheRes.out) as { hits: number; misses: number };
    assert.equal(typeof stats.hits, 'number');

    const quoteRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['rpc', 'quote.health', '--json'], { progName: 'ue' })
    );
    assert.equal(quoteRes.code, 0, quoteRes.err);
    const q = JSON.parse(quoteRes.out) as Record<string, unknown>;
    assert.ok(q && typeof q === 'object');

    const datasetRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['rpc', 'dataset.list', '{"category":"tables"}'], { progName: 'ue' })
    );
    assert.equal(datasetRes.code, 0, datasetRes.err);
    assert.ok(JSON.parse(datasetRes.out) !== undefined);
  });

  it('ue meta 完整流程：status / spawn (父子) / slots (树形) / stop / simulateCrash + repair', async () => {
    // 1) 初始 PID 0 status（默认子命令）
    const initStatus = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['meta'], { progName: 'ue' })
    );
    assert.equal(initStatus.code, 0, initStatus.err);
    assert.match(initStatus.out, /PID 0 Status\s*:\s*HEALTHY/);
    assert.equal(EMOJI_RE.test(initStatus.out), false);

    // 2) spawn 根 Slot
    const spawnRoot = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['meta', 'spawn', 'coordinator', '--model', 'deepseek/deepseek-chat', '--json'], { progName: 'ue' })
    );
    assert.equal(spawnRoot.code, 0, spawnRoot.err);
    const rootData = JSON.parse(spawnRoot.out) as { slot: { slotId: string; name: string }; epoch: { epochNumber: number } };
    assert.equal(rootData.slot.name, 'coordinator');
    assert.equal(rootData.epoch.epochNumber, 1);

    // 3) spawn 子 Slot
    const spawnChild = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(
        ['meta', 'spawn', 'worker-1', '--parent', rootData.slot.slotId, '--model', 'openai/gpt-4o'],
        { progName: 'ue' }
      )
    );
    assert.equal(spawnChild.code, 0, spawnChild.err);
    assert.match(spawnChild.out, /Slot 已派生: worker-1/);
    assert.match(spawnChild.out, /openai\/gpt-4o/);

    // 4) ue meta slots 树形展示
    const slotsView = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['meta', 'slots'], { progName: 'ue' })
    );
    assert.equal(slotsView.code, 0, slotsView.err);
    assert.match(slotsView.out, /coordinator/);
    assert.match(slotsView.out, /`-- \[IDLE\] worker-1/);
    assert.match(slotsView.out, /Epoch #1/);
    assert.match(slotsView.out, /deepseek\/deepseek-chat/);
    assert.match(slotsView.out, /openai\/gpt-4o/);
    assert.equal(EMOJI_RE.test(slotsView.out), false);

    const slotsJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['meta', 'slots', '--json'], { progName: 'ue' })
    );
    assert.equal(slotsJson.code, 0, slotsJson.err);
    const parsedSlots = JSON.parse(slotsJson.out) as { slots: Array<{ slot: { slotId: string; name: string } }> };
    const childSlot = parsedSlots.slots.find((s) => s.slot.name === 'worker-1');
    assert.ok(childSlot, '应能列出子 Slot');

    // 5) ue meta stop <slotId> --urgency immediate
    const stopChild = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['meta', 'stop', childSlot!.slot.slotId, '--urgency', 'immediate'], { progName: 'ue' })
    );
    assert.equal(stopChild.code, 0, stopChild.err);
    assert.match(stopChild.out, /Slot 停止请求已执行/);
    assert.match(stopChild.out, /Urgency\s*:\s*immediate/);

    // 6) ue meta repair <slotId> --action recover
    const repairChild = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['meta', 'repair', childSlot!.slot.slotId, '--action', 'recover'], { progName: 'ue' })
    );
    assert.equal(repairChild.code, 0, repairChild.err);
    assert.match(repairChild.out, /PID 0 修复成功/);
    assert.match(repairChild.out, /Action\s*:\s*recover/);
    assert.equal(EMOJI_RE.test(repairChild.out), false);

    // 7) ue meta status --json 校验统计
    const finalStatus = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['meta', 'status', '--json'], { progName: 'ue' })
    );
    assert.equal(finalStatus.code, 0, finalStatus.err);
    const report = JSON.parse(finalStatus.out) as { healthy: boolean; totalSlots: number; totalEpochs: number };
    assert.equal(report.healthy, true);
    assert.equal(report.totalSlots, 2);
    assert.ok(report.totalEpochs >= 2);

    // 8) ue agent help / dsh-info / tree / tree --um
    const agentHelp = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['agent', 'help'], { progName: 'ue' })
    );
    assert.equal(agentHelp.code, 0, agentHelp.err);
    assert.match(agentHelp.out, /agent dsh-info/);
    assert.match(agentHelp.out, /agent tree \[--um\]/);
    assert.equal(EMOJI_RE.test(agentHelp.out), false);

    const dshInfoText = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['agent', 'dsh-info'], { progName: 'ue' })
    );
    assert.equal(dshInfoText.code, 0, dshInfoText.err);
    assert.match(dshInfoText.out, /Engine\s*:/);
    assert.match(dshInfoText.out, /Profile\s*:\s*union-micro-kernel/);
    assert.equal(EMOJI_RE.test(dshInfoText.out), false);

    const dshInfoJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['agent', 'dsh-info', '--json'], { progName: 'ue' })
    );
    assert.equal(dshInfoJson.code, 0, dshInfoJson.err);
    const dshSnap = JSON.parse(dshInfoJson.out) as { engine: string; profile: string; activeSlot: string };
    assert.equal(dshSnap.profile, 'union-micro-kernel');
    assert.ok(['dsh-micro-kernel', 'builtin-fallback'].includes(dshSnap.engine));

    const agentTreeText = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['agent', 'tree'], { progName: 'ue' })
    );
    assert.equal(agentTreeText.code, 0, agentTreeText.err);
    assert.match(agentTreeText.out, /coordinator/);
    assert.match(agentTreeText.out, /worker-1/);
    assert.equal(EMOJI_RE.test(agentTreeText.out), false);

    const agentTreeUm = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['agent', 'tree', '--um'], { progName: 'ue' })
    );
    assert.equal(agentTreeUm.code, 0, agentTreeUm.err);
    assert.match(agentTreeUm.out, /coordinator \[/);
    assert.match(agentTreeUm.out, /\n  worker-1 \[/);
    assert.match(agentTreeUm.out, /<!-- slot:/);
    assert.equal(EMOJI_RE.test(agentTreeUm.out), false);

    const agentTreeUmJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['agent', 'tree', '--um', '--json'], { progName: 'ue' })
    );
    assert.equal(agentTreeUmJson.code, 0, agentTreeUmJson.err);
    const umJson = JSON.parse(agentTreeUmJson.out) as { umText: string; slotCount: number };
    assert.equal(umJson.slotCount, 2);
    assert.ok(umJson.umText.includes('worker-1'));
  });

  it('ue canonical 与 ue categorize 真实服务端端到端校验（零彩色 Emoji）', async () => {
    const tmpFilesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-canonical-files-'));
    try {
      const fileA = path.join(tmpFilesDir, 'a.ts');
      const fileB = path.join(tmpFilesDir, 'b.ts');
      const fileC = path.join(tmpFilesDir, 'c.ts');
      await fs.writeFile(
        fileA,
        'export function addOne(val: number): number {\n  const res = val + 1;\n  return res;\n}\n',
        'utf8'
      );
      await fs.writeFile(
        fileB,
        'export function addOne(x: number): number {\n  const out = x + 1;\n  return out;\n}\n',
        'utf8'
      );
      await fs.writeFile(
        fileC,
        'export function addTwo(x: number): number {\n  const out = x + 2;\n  return out;\n}\n',
        'utf8'
      );

      // 1) 单文件 ue canonical
      const single = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['canonical', fileA, '--level', 'L2'], { progName: 'ue' })
      );
      assert.equal(single.code, 0, single.err);
      assert.match(single.out, /Kind\s*:\s*code/);
      assert.match(single.out, /Level\s*:\s*L2/);
      assert.match(single.out, /CanonicalHash\s*:\s*[0-9a-f]{64}/);
      assert.equal(EMOJI_RE.test(single.out), false);

      // 2) 双文件等价比对（L2 alpha-等价）
      const eqRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['canonical', fileA, fileB, '--level', 'L2'], { progName: 'ue' })
      );
      assert.equal(eqRes.code, 0, eqRes.err);
      assert.match(eqRes.out, /Result\s*:\s*EQUIVALENT/);
      assert.equal(EMOJI_RE.test(eqRes.out), false);

      // 3) 双文件不等比对（L1 下不同局部变量名不等；以及函数签名不同不等）
      const neqL1 = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['canonical', fileA, fileB, '--level', 'L1'], { progName: 'ue' })
      );
      assert.equal(neqL1.code, 0, neqL1.err);
      assert.match(neqL1.out, /Result\s*:\s*DIFFERENT/);

      const neqJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['canonical', fileA, fileC, '--json'], { progName: 'ue' })
      );
      assert.equal(neqJson.code, 0, neqJson.err);
      const cmpData = JSON.parse(neqJson.out) as { equivalent: boolean; hashA: string; hashB: string };
      assert.equal(cmpData.equivalent, false);
      assert.notEqual(cmpData.hashA, cmpData.hashB);

      // 4) ue categorize 对 Vault 内文件物化 canonical_hash 与子图
      const catMd = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['categorize', 'notes/alpha.md'], { progName: 'ue' })
      );
      assert.equal(catMd.code, 0, catMd.err);
      assert.match(catMd.out, /File\s*:\s*notes\/alpha\.md/);
      assert.match(catMd.out, /Kind \/ Level\s*:\s*markdown \/ L3/);
      assert.match(catMd.out, /CanonicalHash\s*:\s*[0-9a-f]{64}/);
      assert.equal(EMOJI_RE.test(catMd.out), false);

      const catTsJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['categorize', 'src/sample.ts', '--level', 'L3', '--json'], { progName: 'ue' })
      );
      assert.equal(catTsJson.code, 0, catTsJson.err);
      const catTs = JSON.parse(catTsJson.out) as {
        filePointerId: string;
        canonical: { canonicalHash: string };
        nodeCount: number;
      };
      assert.ok(catTs.filePointerId.startsWith('ptr:'));
      assert.ok(catTs.nodeCount >= 2);

      // Vault 相对路径传入 ue canonical 应与本地 fileA/fileB（同函数）一致
      const vaultVsLocal = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['canonical', 'src/sample.ts', fileB, '--level', 'L2', '--json'], { progName: 'ue' })
      );
      assert.equal(vaultVsLocal.code, 0, vaultVsLocal.err);
      const vCmp = JSON.parse(vaultVsLocal.out) as { equivalent: boolean };
      assert.equal(vCmp.equivalent, true);
    } finally {
      await fs.rm(tmpFilesDir, { recursive: true, force: true });
    }
  });
});

// ---------- 5. 零彩色 Unicode Emoji 静态自检 ----------

describe('ue CLI 零彩色 Unicode Emoji 校验', () => {
  it('src/ bin/ scripts/ 全部文件与帮助文案不含任何彩色 Unicode Emoji', async () => {
    const filesToCheck = [
      path.join(PKG_ROOT, 'bin', 'uni.mjs'),
      path.join(PKG_ROOT, 'scripts', 'install-global.mjs'),
      path.join(PKG_ROOT, 'src', 'cli.ts'),
      path.join(PKG_ROOT, 'src', 'rpcClient.ts'),
      path.join(PKG_ROOT, 'src', 'serverManager.ts'),
      path.join(PKG_ROOT, 'src', 'registry.ts'),
      path.join(PKG_ROOT, 'src', 'types.ts'),
      path.join(PKG_ROOT, 'src', 'index.ts'),
    ];
    for (const file of filesToCheck) {
      const content = await fs.readFile(file, 'utf8');
      assert.equal(
        EMOJI_RE.test(content),
        false,
        `文件 ${path.relative(PKG_ROOT, file)} 不得包含彩色 Unicode Emoji`
      );
    }
    const usage = buildUsage('ue');
    assert.equal(EMOJI_RE.test(usage), false, 'buildUsage 输出不得包含彩色 Unicode Emoji');
  });
});
