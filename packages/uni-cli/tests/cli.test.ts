/**
 * CLI 命令行与 serverManager 测试（Plan Task 2）
 *
 * 覆盖：
 * - parseArgs 解析（--key value / --key=value / 布尔 / 位置参数 / -- 分隔）
 * - runCli：help/version/未知命令/空列表
 * - server list --json 与表格输出、use 切换、status 健康输出
 * - server stop（目标解析、未知目标、all、活跃指针清理）
 * - 前台模式真实启动 UniEngine（端口冲突自动递增、注册、优雅停机注销）
 * - daemon 端到端：真实派生后台进程 → 注册 → 探活 → CLI 停止
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, runCli } from '../dist/cli.js';
import { createServerRegistry, isPidAlive, probeHttpHealth } from '../dist/registry.js';
import { startForegroundServer } from '../dist/serverManager.js';
import type { ServerInstanceMeta } from '../dist/types.js';

const BIN_PATH = fileURLToPath(new URL('../bin/uni.mjs', import.meta.url));

// ---------- 辅助 ----------

interface Captured {
  code: number;
  out: string;
  err: string;
}

async function cap(argv: string[]): Promise<Captured> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, {
    stdout: (l) => out.push(l),
    stderr: (l) => err.push(l),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

async function startHealthStub(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'uniengine-gateway' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** 找一个空闲端口（绑定后立即释放） */
async function findFreePort(): Promise<number> {
  const stub = await startHealthStub();
  const port = stub.port;
  await stub.close();
  return port;
}

const liveChildren: ReturnType<typeof spawn>[] = [];
function livePid(): number {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
  liveChildren.push(child);
  assert.ok(child.pid && child.pid > 0);
  return child.pid;
}

async function waitFor(what: string, check: () => Promise<boolean> | boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`等待超时: ${what}`);
}

async function readInstanceMetas(stateDir: string): Promise<ServerInstanceMeta[]> {
  const dir = path.join(stateDir, 'instances');
  let entries: string[] = [];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }
  const metas: ServerInstanceMeta[] = [];
  for (const entry of entries.filter((e) => /^\d+\.json$/.test(e))) {
    metas.push(JSON.parse(await fs.readFile(path.join(dir, entry), 'utf8')));
  }
  return metas;
}

async function withStateDir<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.UNI_STATE_DIR;
  process.env.UNI_STATE_DIR = dir;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.UNI_STATE_DIR;
    else process.env.UNI_STATE_DIR = prev;
  }
}

// ---------- parseArgs ----------

describe('uni-cli parseArgs', () => {
  it('支持 --key value / --key=value / 布尔开关 / 位置参数', () => {
    const { flags, positionals } = parseArgs(['--port', '47290', '--host=0.0.0.0', '--daemon', 'server', 'start']);
    assert.equal(flags.port, '47290');
    assert.equal(flags.host, '0.0.0.0');
    assert.equal(flags.daemon, true);
    assert.deepEqual(positionals, ['server', 'start']);
  });

  it('支持 -- 分隔与负数短开关', () => {
    const { flags, positionals } = parseArgs(['--', '--not-a-flag', '-x']);
    assert.deepEqual(positionals, ['--not-a-flag', '-x']);
    const short = parseArgs(['-v']);
    assert.equal(short.flags.v, true);
  });

  it('布尔开关后跟位置参数不会被误吞为值', () => {
    const { flags, positionals } = parseArgs(['--daemon', 'start']);
    assert.equal(flags.daemon, true);
    assert.deepEqual(positionals, ['start']);
  });
});

// ---------- runCli 基础 ----------

describe('uni-cli runCli 基础命令', () => {
  it('无参数/ help 输出用法并返回 0', async () => {
    const a = await cap([]);
    assert.equal(a.code, 0);
    assert.match(a.out, /uni server start/);
    const b = await cap(['help']);
    assert.equal(b.code, 0);
    assert.match(b.out, /uni server use/);
  });

  it('version 输出版本并返回 0', async () => {
    const r = await cap(['version']);
    assert.equal(r.code, 0);
    assert.match(r.out, /uni v/);
  });

  it('未知命令 / 未知子命令返回 1', async () => {
    assert.equal((await cap(['bogus'])).code, 1);
    assert.equal((await cap(['server', 'bogus'])).code, 1);
  });

  it('server list 空注册表返回提示 0', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-cli-empty-'));
    try {
      const r = await withStateDir(dir, () => cap(['server', 'list']));
      assert.equal(r.code, 0);
      assert.match(r.out, /没有正在运行/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('server status 无活跃实例返回 1', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-cli-nostatus-'));
    try {
      const r = await withStateDir(dir, () => cap(['server', 'status']));
      assert.equal(r.code, 1);
      assert.match(r.out, /没有活跃/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('server start 非法端口返回 1', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-cli-badport-'));
    try {
      const r = await withStateDir(dir, () => cap(['server', 'start', '--port', '999999']));
      assert.equal(r.code, 1);
      assert.match(r.err, /端口/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

// ---------- 实例列表 / 切换 / 状态 / 停止 ----------

describe('uni-cli server list/use/status/stop（真实探针）', () => {
  let stateDir: string;
  let stubs: { port: number; close: () => Promise<void> }[] = [];
  let pids: number[] = [];
  let setupRegistry: ReturnType<typeof createServerRegistry>;

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-cli-list-'));
    setupRegistry = createServerRegistry({ stateDir, probe: null });

    stubs = [await startHealthStub(), await startHealthStub()];
    pids = [livePid(), livePid()];
    for (let i = 0; i < 2; i++) {
      const port = stubs[i]!.port;
      const pid = pids[i]!;
      await setupRegistry.registerInstance({
        id: `inst_${port}_${pid}`,
        pid,
        port,
        host: '127.0.0.1',
        serverUrl: `http://127.0.0.1:${port}`,
        wsUrl: `ws://127.0.0.1:${port}/ws`,
        vaultRoot: `/tmp/vault-${i}`,
        startedAt: new Date(Date.now() - (2 - i) * 1000).toISOString(),
        version: '0.1.0',
      });
    }
  });

  after(async () => {
    for (const s of stubs) await s.close();
    for (const p of pids) {
      try {
        process.kill(p, 'SIGKILL');
      } catch {
        // 已退出
      }
    }
    await fs.rm(stateDir, { recursive: true, force: true });
  });

  it('list --json 输出含健康与活跃标记的行数组', async () => {
    const r = await withStateDir(stateDir, () => cap(['server', 'list', '--json']));
    assert.equal(r.code, 0);
    const rows = JSON.parse(r.out) as ServerInstanceMeta[];
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.health === 'UP'));
    const activeRows = rows.filter((row) => row.active);
    assert.equal(activeRows.length, 1, '应恰好有一个活跃实例（首个注册自动激活）');
    assert.equal(activeRows[0]!.port, stubs[0]!.port);
  });

  it('list 表格输出包含表头与实例行', async () => {
    const r = await withStateDir(stateDir, () => cap(['server', 'list']));
    assert.equal(r.code, 0);
    assert.match(r.out, /ID\s+PID\s+URL\s+VAULT\s+HEALTH\s+ACTIVE/);
    assert.match(r.out, new RegExp(stubs[1]!.port.toString()));
    assert.match(r.out, /\*/);
  });

  it('旧服务健康响应仍能显示 UniGateway 并保留原始 JSON 服务名', async () => {
    const text = await withStateDir(stateDir, () => cap(['health']));
    assert.equal(text.code, 0);
    assert.match(text.out, /UniGateway/);
    const json = await withStateDir(stateDir, () => cap(['health', '--json']));
    assert.equal(JSON.parse(json.out).service, 'uniengine-gateway');
  });

  it('use <port> 原子切换活跃实例，status 反映新实例', async () => {
    const use = await withStateDir(stateDir, () => cap(['server', 'use', String(stubs[1]!.port)]));
    assert.equal(use.code, 0);
    assert.match(use.out, /活跃实例已切换/);

    const active = await withStateDir(stateDir, () => setupRegistry.getActiveInstance());
    assert.ok(active);
    assert.equal(active!.port, stubs[1]!.port);

    const status = await withStateDir(stateDir, () => cap(['server', 'status']));
    assert.equal(status.code, 0);
    assert.match(status.out, /\[UP\]/);
    assert.match(status.out, new RegExp(`127\\.0\\.0\\.1:${stubs[1]!.port}`));
    assert.match(status.out, /运行 \d+s/);
  });

  it('stop 未知目标返回 1', async () => {
    const r = await withStateDir(stateDir, () => cap(['server', 'stop', 'no-such-id']));
    assert.equal(r.code, 1);
    assert.match(r.err, /未找到/);
  });

  it('stop all 停止全部实例并清理注册表与活跃指针', async () => {
    const r = await withStateDir(stateDir, () => cap(['server', 'stop', 'all']));
    assert.equal(r.code, 0);
    assert.match(r.out, /已停止实例/);

    for (const p of pids) {
      await waitFor(`pid ${p} 退出`, () => !isPidAlive(p));
    }
    assert.equal((await readInstanceMetas(stateDir)).length, 0);
    await assert.rejects(() => fs.access(path.join(stateDir, 'active-server.json')));
  });

  it('stop 无目标且无活跃实例时返回 0 并提示', async () => {
    const r = await withStateDir(stateDir, () => cap(['server', 'stop']));
    assert.equal(r.code, 0);
    assert.match(r.out, /没有正在运行/);
  });
});

// ---------- serverManager 前台模式（进程内真实引擎） ----------

describe('uni-cli serverManager 前台模式', () => {
  it('启动/注册/健康/优雅停机全链路', async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-cli-fg-'));
    const vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-cli-fg-vault-'));
    try {
      const handle = await withStateDir(stateDir, async () =>
        startForegroundServer({ port: 0, vaultRoot, installSignalHandlers: false })
      );
      assert.ok(handle.meta.port > 0);
      assert.equal(handle.meta.pid, process.pid);
      assert.match(handle.meta.serverUrl, /http:\/\/127\.0\.0\.1:\d+/);
      assert.equal(handle.meta.vaultRoot, vaultRoot);

      // 已注册且自动成为活跃实例
      const metas = await readInstanceMetas(stateDir);
      assert.equal(metas.length, 1);
      assert.equal(metas[0]!.id, handle.meta.id);

      // 真实引擎 /health 探针
      assert.equal(await probeHttpHealth(handle.meta.serverUrl), true);

      // RPC 入口可用（网关线协议）
      const rpc = await fetch(`${handle.meta.serverUrl}/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'cache.getStats', params: {} }),
      });
      assert.equal(rpc.status, 200);

      await handle.stop();
      await handle.stopped;
      assert.equal((await readInstanceMetas(stateDir)).length, 0);
      assert.equal(await probeHttpHealth(handle.meta.serverUrl), false);
    } finally {
      await fs.rm(stateDir, { recursive: true, force: true });
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('端口被占用时自动递增', async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-cli-inc-'));
    const vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-cli-inc-vault-'));
    const blocker1 = await startHealthStub();
    let blocker2: { port: number; close: () => Promise<void> } | null = null;
    try {
      // 需要连续两个空闲端口可预期：占用 p 与 p+1
      const p1 = blocker1.port;
      const p2 = p1 + 1;
      blocker2 = { port: p2, close: () => Promise.resolve() };
      const probe = http.createServer((_, res) => {
        res.writeHead(200);
        res.end();
      });
      let p2Bound = false;
      await new Promise<void>((resolve, reject) => {
        probe.once('error', (e) => (p2Bound ? resolve() : reject(e)));
        probe.listen(p2, '127.0.0.1', () => {
          p2Bound = true;
          resolve();
        });
      });
      blocker2 = { port: p2, close: () => new Promise<void>((r) => probe.close(() => r())) };

      const handle = await withStateDir(stateDir, async () =>
        startForegroundServer({ port: p1, vaultRoot, installSignalHandlers: false })
      );
      assert.ok(handle.meta.port >= p1 + 2 && handle.meta.port < p1 + 12, `应自动递增端口，实际 ${handle.meta.port}`);
      assert.equal(await probeHttpHealth(handle.meta.serverUrl), true);
      await handle.stop();
    } finally {
      await blocker1.close();
      if (blocker2) await blocker2.close();
      await fs.rm(stateDir, { recursive: true, force: true });
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });
});

// ---------- daemon 端到端 ----------

describe('uni-cli daemon 端到端（真实后台进程）', () => {
  it('后台启动 → 注册 → 探活 → status → stop 清理', async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-cli-daemon-'));
    const vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-cli-daemon-vault-'));
    const logDir = path.join(stateDir, 'logs');
    let meta: ServerInstanceMeta | undefined;
    try {
      const port = await findFreePort();
      const child = spawn(
        process.execPath,
        [BIN_PATH, 'server', 'start', '--port', String(port), '--vault', vaultRoot, '--daemon'],
        { env: { ...process.env, UNI_STATE_DIR: stateDir } }
      );
      let stdout = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (c: string) => (stdout += c));
      const exitCode = await new Promise<number | null>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('daemon 父进程超时未退出')), 30_000);
        child.once('exit', (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });
      assert.equal(exitCode, 0, `daemon 父进程应正常退出，stdout: ${stdout}`);
      assert.match(stdout, /日志/);

      // 注册表出现真实后台实例
      await waitFor('daemon 实例注册', async () => (await readInstanceMetas(stateDir)).length === 1);
      const metas = await readInstanceMetas(stateDir);
      meta = metas[0]!;
      assert.match(stdout, /UniDataEngine 已启动/);
      assert.ok(meta.pid !== process.pid, '应为分离的后台进程');
      assert.equal(meta.vaultRoot, vaultRoot);
      assert.equal(await probeHttpHealth(meta.serverUrl), true);

      // 日志文件已创建
      const logs = await fs.readdir(logDir);
      assert.ok(logs.length >= 1, '应产生日志文件');

      // CLI status / list 观察到该实例
      const status = await withStateDir(stateDir, () => cap(['server', 'status']));
      assert.equal(status.code, 0);
      assert.match(status.out, new RegExp(meta!.port.toString()));

      // CLI stop 按端口停止后台实例
      const stop = await withStateDir(stateDir, () => cap(['server', 'stop', String(meta!.port)]));
      assert.equal(stop.code, 0);
      await waitFor('daemon 进程退出', () => !isPidAlive(meta!.pid));
      await waitFor('实例文件清理', async () => (await readInstanceMetas(stateDir)).length === 0);
      assert.equal(await probeHttpHealth(meta.serverUrl), false);
    } finally {
      if (meta && isPidAlive(meta.pid)) {
        try {
          process.kill(meta.pid, 'SIGKILL');
        } catch {
          // 已退出
        }
      }
      await fs.rm(stateDir, { recursive: true, force: true });
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });
});

// ---------- 兜底清理 ----------

after(() => {
  for (const c of liveChildren) c.kill('SIGKILL');
});
