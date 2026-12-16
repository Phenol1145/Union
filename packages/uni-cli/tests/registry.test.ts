/**
 * Registry Core 单元测试
 *
 * 覆盖（Spec §3 + Plan Task 1）：
 * - 注册/注销/列出/活跃指针读写与原子性
 * - 首个实例自动设为活跃；注销活跃实例后指针自动转移/清理
 * - PID 存活性检查（kill 0）与 HTTP /health 探针自愈清理
 * - 损坏文件 / PID 与文件名不符 / 未知文件的自愈
 * - isPidAlive / probeHttpHealth 纯函数行为
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DEFAULT_HEALTH_PROBE_TIMEOUT_MS,
  createServerRegistry,
  defaultStateDir,
  isPidAlive,
  probeHttpHealth,
} from '../dist/registry.js';
import type { ServerInstanceMeta } from '../dist/types.js';

// ---------- 辅助 ----------

function makeMeta(overrides: Partial<ServerInstanceMeta> = {}): ServerInstanceMeta {
  const pid = overrides.pid ?? 4194300;
  const port = overrides.port ?? 40000;
  return {
    id: `inst_${port}_${pid}`,
    pid,
    port,
    host: '127.0.0.1',
    serverUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    vaultRoot: '/tmp/unimap',
    startedAt: new Date().toISOString(),
    version: '0.1.0',
    ...overrides,
  };
}

/** 派生一个即刻退出的子进程，返回一个“确定已死亡”的 PID */
function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', ''], { timeout: 10_000 });
  assert.ok(r.pid && r.pid > 0, 'spawnSync 应返回有效 pid');
  return r.pid;
}

/** 派生一个存活的心跳子进程（测试后统一清理） */
const liveChildren: ReturnType<typeof spawn>[] = [];
function livePid(): number {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], {
    stdio: 'ignore',
  });
  liveChildren.push(child);
  assert.ok(child.pid && child.pid > 0, 'spawn 应返回有效 pid');
  return child.pid;
}

async function startHealthServer(status = 200): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: status < 400 }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

// ---------- 测试 ----------

describe('uni-cli registry: 纯函数', () => {
  it('isPidAlive 对自身返回 true，对已退出进程返回 false', () => {
    assert.equal(isPidAlive(process.pid), true);
    assert.equal(isPidAlive(deadPid()), false);
    assert.equal(isPidAlive(0), false);
    assert.equal(isPidAlive(-1), false);
    assert.equal(isPidAlive(1.5), false);
  });

  it('defaultStateDir 支持 UNI_STATE_DIR 覆盖，默认 ~/.union', async () => {
    const prev = process.env.UNI_STATE_DIR;
    try {
      delete process.env.UNI_STATE_DIR;
      assert.equal(defaultStateDir(), path.join(os.homedir(), '.union'));
      process.env.UNI_STATE_DIR = '/tmp/uni-custom-state';
      assert.equal(defaultStateDir(), '/tmp/uni-custom-state');
    } finally {
      if (prev === undefined) delete process.env.UNI_STATE_DIR;
      else process.env.UNI_STATE_DIR = prev;
    }
  });

  it('probeHttpHealth 命中真实 /health（2xx）返回 true', async () => {
    const { port, close } = await startHealthServer(200);
    try {
      assert.equal(await probeHttpHealth(`http://127.0.0.1:${port}`), true);
    } finally {
      await close();
    }
  });

  it('probeHttpHealth 对非 2xx/3xx 与不可达端口返回 false', async () => {
    const { port, close } = await startHealthServer(500);
    try {
      assert.equal(await probeHttpHealth(`http://127.0.0.1:${port}`), false);
    } finally {
      await close();
    }
    // 已关闭的端口：连接拒绝 → false
    assert.equal(await probeHttpHealth(`http://127.0.0.1:${port}`), false);
    assert.equal(await probeHttpHealth('not-a-url'), false);
  });

  it('probeHttpHealth 将 0.0.0.0 归一化为 127.0.0.1 再探测', async () => {
    const { port, close } = await startHealthServer(200);
    try {
      assert.equal(await probeHttpHealth(`http://0.0.0.0:${port}`), true);
    } finally {
      await close();
    }
  });

  it('默认探针超时常量为 500ms', () => {
    assert.equal(DEFAULT_HEALTH_PROBE_TIMEOUT_MS, 500);
  });
});

describe('uni-cli registry: 注册表核心', () => {
  let stateDir: string;
  let probeResult: boolean;
  let registry: ReturnType<typeof createServerRegistry>;

  const reg = (): ReturnType<typeof createServerRegistry> => registry;

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-registry-test-'));
    probeResult = true;
    registry = createServerRegistry({
      stateDir,
      probe: () => Promise.resolve(probeResult),
    });
  });

  after(async () => {
    for (const c of liveChildren) c.kill('SIGKILL');
    await fs.rm(stateDir, { recursive: true, force: true });
  });

  it('registerInstance 拒绝非法元数据', async () => {
    await assert.rejects(() => reg().registerInstance({ ...makeMeta(), id: '' }));
    await assert.rejects(() => reg().registerInstance({ ...makeMeta(), pid: 0 }));
    await assert.rejects(() => reg().registerInstance({ ...makeMeta(), port: 'x' as unknown as number }));
  });

  it('首个注册实例自动成为活跃实例并落盘 <pid>.json', async () => {
    const pid = livePid();
    const meta = makeMeta({ pid, port: 41001, id: `inst_41001_${pid}` });
    await reg().registerInstance(meta);

    const raw = JSON.parse(await fs.readFile(path.join(stateDir, 'instances', `${pid}.json`), 'utf8'));
    assert.equal(raw.id, meta.id);
    const active = await reg().getActiveInstance();
    assert.ok(active);
    assert.equal(active!.pid, pid);
    assert.equal(active!.id, meta.id);
  });

  it('第二个实例注册不改变活跃指针', async () => {
    const pid = livePid();
    const meta = makeMeta({ pid, port: 41002, id: `inst_41002_${pid}`, startedAt: new Date(Date.now() + 1000).toISOString() });
    await reg().registerInstance(meta);

    const active = await reg().getActiveInstance();
    assert.ok(active);
    assert.equal(active!.port, 41001);
    const list = await reg().listInstances();
    assert.equal(list.length, 2);
  });

  it('setActiveInstance 支持 id / port / pid 三种定位，未知目标抛错', async () => {
    const byPort = await reg().setActiveInstance(41002);
    assert.equal(byPort.port, 41002);
    const byId = await reg().setActiveInstance(byPort.id);
    assert.equal(byId.pid, byPort.pid);
    const byPid = await reg().setActiveInstance(String(byPort.pid));
    assert.equal(byPid.pid, byPort.pid);
    await assert.rejects(() => reg().setActiveInstance(49999), /未找到实例/);
  });

  it('unregisterInstance 注销活跃实例时指针自动转移至剩余健康实例', async () => {
    const active = await reg().getActiveInstance();
    assert.ok(active);
    await reg().unregisterInstance(active!.pid);

    const next = await reg().getActiveInstance();
    assert.ok(next, '剩余实例应接管活跃指针');
    assert.notEqual(next!.pid, active!.pid);
  });

  it('unregisterInstance 清空最后一个实例时移除 active-server.json', async () => {
    const list = await reg().listInstances();
    assert.equal(list.length, 1);
    await reg().unregisterInstance(list[0]!.pid);
    assert.equal(await reg().getActiveInstance(), null);
    await assert.rejects(() => fs.access(path.join(stateDir, 'active-server.json')));
  });

  it('pruneStaleInstances 清理死进程实例文件并修复活跃指针', async () => {
    const stale = deadPid();
    const alive = livePid();
    const staleMeta = makeMeta({ pid: stale, port: 41003, id: `inst_41003_${stale}` });
    await reg().registerInstance(staleMeta);
    await reg().registerInstance(makeMeta({ pid: alive, port: 41004, id: `inst_41004_${alive}` }));
    // 直接把活跃指针写到即将失效的实例上（register/setActive 路径会先自愈，无法构造此状态）
    await fs.writeFile(path.join(stateDir, 'active-server.json'), JSON.stringify(staleMeta));

    const pruned = await reg().pruneStaleInstances();
    assert.equal(pruned, 1);
    await assert.rejects(() => fs.access(path.join(stateDir, 'instances', `${stale}.json`)));

    const active = await reg().getActiveInstance();
    assert.ok(active, '活跃指针应自愈转移');
    assert.equal(active!.pid, alive);
  });

  it('pruneStaleInstances 清理 PID 存活但探针失败的实例', async () => {
    const pid = livePid();
    await reg().registerInstance(makeMeta({ pid, port: 41005, id: `inst_41005_${pid}` }));
    probeResult = false;
    try {
      const pruned = await reg().pruneStaleInstances();
      assert.ok(pruned >= 1);
      await assert.rejects(() => fs.access(path.join(stateDir, 'instances', `${pid}.json`)));
    } finally {
      probeResult = true;
    }
  });

  it('pruneStaleInstances 清理损坏 JSON 与 PID 不匹配的文件', async () => {
    const alive = livePid();
    await fs.mkdir(path.join(stateDir, 'instances'), { recursive: true });
    await fs.writeFile(path.join(stateDir, 'instances', '999999.json'), '{broken json');
    // 文件名 888888.json 但内容 pid=777777：不匹配即陈旧
    const mismatch = makeMeta({ pid: 777777, port: 41006, id: 'inst_41006_777777' });
    await fs.writeFile(path.join(stateDir, 'instances', '888888.json'), JSON.stringify(mismatch));
    await fs.writeFile(path.join(stateDir, 'instances', 'not-a-meta.txt'), 'ignore me');

    const pruned = await reg().pruneStaleInstances();
    assert.ok(pruned >= 2, `应清理损坏与不匹配文件，实际清理 ${pruned}`);
    await assert.rejects(() => fs.access(path.join(stateDir, 'instances', '999999.json')));
    await assert.rejects(() => fs.access(path.join(stateDir, 'instances', '888888.json')));
    // 无关文件不动
    await fs.access(path.join(stateDir, 'instances', 'not-a-meta.txt'));
    await fs.rm(path.join(stateDir, 'instances', 'not-a-meta.txt'), { force: true });
    void alive;
  });

  it('listInstances 按启动时间升序返回并自动自愈', async () => {
    const p1 = livePid();
    const p2 = livePid();
    await reg().registerInstance(makeMeta({ pid: p1, port: 41007, id: `inst_41007_${p1}`, startedAt: '2026-01-02T00:00:00.000Z' }));
    await reg().registerInstance(makeMeta({ pid: p2, port: 41008, id: `inst_41008_${p2}`, startedAt: '2026-01-01T00:00:00.000Z' }));
    const list = await reg().listInstances();
    const started = list.map((m) => m.startedAt);
    assert.deepEqual(started, [...started].sort(), '应按启动时间升序');
    assert.ok(list.length >= 2);
    // 早启动者在前
    assert.equal(list[0]!.port, 41008);
  });

  it('probe=null 注册中心仅做 PID 检查（跳过 HTTP 探针）', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-registry-noprobe-'));
    try {
      const pid = livePid();
      // 端口无任何 HTTP 服务：纯 PID 模式下仍应保留
      const noprobe = createServerRegistry({ stateDir: dir, probe: null });
      await noprobe.registerInstance(makeMeta({ pid, port: 41009, id: `inst_41009_${pid}` }));
      const list = await noprobe.listInstances();
      assert.equal(list.length, 1);
      assert.equal(list[0]!.pid, pid);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('真实 HTTP 探针注册中心的完整自愈链路', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-registry-http-'));
    const { port, close } = await startHealthServer(200);
    try {
      const pid = livePid();
      const httpRegistry = createServerRegistry({ stateDir: dir });
      await httpRegistry.registerInstance(
        makeMeta({ pid, port, id: `inst_${port}_${pid}`, serverUrl: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}/ws` })
      );
      assert.equal((await httpRegistry.listInstances()).length, 1);

      // 服务下线 → 探针失败 → 条目自愈清理
      await close();
      const pruned = await httpRegistry.pruneStaleInstances();
      assert.equal(pruned, 1);
      assert.equal((await httpRegistry.listInstances()).length, 0);
      assert.equal(await httpRegistry.getActiveInstance(), null);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
