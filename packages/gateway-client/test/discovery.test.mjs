import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ACTIVE_SERVER_FILE,
  DEFAULT_UNIGATEWAY_SERVER_URL,
  DEFAULT_UNIENGINE_SERVER_URL,
  createGatewayRemoteClient,
  envServerUrl,
  loadActiveServerMeta,
  probeServerHealth,
  resolveActiveServer,
  resolveActiveServerUrl,
} from '../dist/index.js';

// ---------- 测试挂具 ----------

/** 获取一个当前空闲的 TCP 端口（绑定后立即释放） */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

/** 启动 stub 网关（/health + /rpc），记录命中数并携带 vaultRoot 标识 */
function startStubGateway(vaultRoot) {
  const hits = { health: 0, rpc: 0 };
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      hits.health += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'uniengine-gateway', version: '0.1.0', ts: Date.now() }));
      return;
    }
    if (req.method === 'POST' && req.url === '/rpc') {
      hits.rpc += 1;
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: parsed.id, ns: parsed.ns, method: parsed.method, ok: true,
          result: { vaultRoot, port: server.address().port }, durationMs: 1,
        }));
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    resolve({
      server, port, hits, vaultRoot,
      url: `http://127.0.0.1:${port}`,
      close: () => new Promise(r => server.close(r)),
    });
  }));
}

async function makeStateDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'uni-discovery-test-'));
}

function instanceMeta({ pid, port, serverUrl, vaultRoot, startedAt }) {
  return {
    id: `inst_${port}_${pid}`,
    pid,
    host: '127.0.0.1',
    port,
    serverUrl,
    wsUrl: serverUrl.replace(/^http/, 'ws') + '/ws',
    vaultRoot,
    startedAt: startedAt ?? new Date().toISOString(),
    version: '0.1.0',
  };
}

async function writeActive(stateDir, meta) {
  await fs.writeFile(path.join(stateDir, ACTIVE_SERVER_FILE), JSON.stringify(meta, null, 2));
}

async function readActiveRaw(stateDir) {
  return JSON.parse(await fs.readFile(path.join(stateDir, ACTIVE_SERVER_FILE), 'utf8'));
}

async function listInstanceFiles(stateDir) {
  try {
    return (await fs.readdir(path.join(stateDir, 'instances'))).filter(f => f.endsWith('.json')).sort();
  } catch {
    return [];
  }
}

/** 环境变量隔离快照（测试内临时改写 process.env 后恢复） */
function withEnv(overrides, fn) {
  const saved = {};
  for (const key of Object.keys(overrides)) {
    saved[key] = process.env[key];
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  return fn().finally(() => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });
}

const tests = [];
const t = (name, fn) => tests.push({ name, fn });

// ---------- resolveActiveServerUrl 发现链 ----------

t('显式地址直接采用（协议补全 + 去尾斜杠），不触碰环境与文件', async () => {
  const stateDir = await makeStateDir();
  const a = await resolveActiveServerUrl('http://10.1.2.3:9000/', { stateDir });
  assert.equal(a, 'http://10.1.2.3:9000');
  const b = await resolveActiveServerUrl('engine.lan:47290', { stateDir });
  assert.equal(b, 'http://engine.lan:47290');
  const c = await resolveActiveServerUrl('AUTO', { stateDir });
  assert.equal(c, DEFAULT_UNIENGINE_SERVER_URL);
  assert.equal(c, DEFAULT_UNIGATEWAY_SERVER_URL);
  const r = await resolveActiveServer('http://10.1.2.3:9000', { stateDir });
  assert.equal(r.source, 'explicit');
  assert.equal(r.healed, false);
});

t('显式地址优先级高于环境变量与 active-server.json', async () => {
  const stub = await startStubGateway('/tmp/explicit-vault');
  const stateDir = await makeStateDir();
  await writeActive(stateDir, instanceMeta({ pid: 40001, port: stub.port, serverUrl: stub.url, vaultRoot: '/v' }));
  const url = await resolveActiveServerUrl(stub.url.replace('127.0.0.1', 'localhost'), {
    stateDir,
    env: { UNI_SERVER_URL: 'http://127.0.0.1:1' },
  });
  assert.equal(url, `http://localhost:${stub.port}`);
  await stub.close();
});

t('环境变量 UNI_SERVER_URL 次优先（options.env 注入与 process.env 均生效）', async () => {
  const stateDir = await makeStateDir();
  await writeActive(stateDir, instanceMeta({ pid: 1, port: 1, serverUrl: 'http://127.0.0.1:1', vaultRoot: '/v' }));
  const viaOptions = await resolveActiveServerUrl(undefined, {
    stateDir,
    env: { UNI_SERVER_URL: 'http://10.0.0.9:6000' },
  });
  assert.equal(viaOptions, 'http://10.0.0.9:6000');
  await withEnv({ UNI_SERVER_URL: 'http://10.0.0.8:6000', UNI_STATE_DIR: stateDir }, async () => {
    const viaProcessEnv = await resolveActiveServerUrl();
    assert.equal(viaProcessEnv, 'http://10.0.0.8:6000');
    assert.equal(envServerUrl(), 'http://10.0.0.8:6000');
    // options.env 缺省时回落 process.env
    const meta = await loadActiveServerMeta();
    assert.equal(meta.serverUrl, 'http://127.0.0.1:1');
  });
});

t('active-server.json 健康时直接采用（source=active-server）', async () => {
  const stub = await startStubGateway('/tmp/healthy-vault');
  const stateDir = await makeStateDir();
  const meta = instanceMeta({ pid: 41001, port: stub.port, serverUrl: stub.url, vaultRoot: '/tmp/healthy-vault' });
  await writeActive(stateDir, meta);
  const resolved = await resolveActiveServer(undefined, { stateDir });
  assert.equal(resolved.url, stub.url);
  assert.equal(resolved.source, 'active-server');
  assert.equal(resolved.healed, false);
  assert.equal(resolved.meta.pid, 41001);
  assert.equal(stub.hits.health, 1); // 恰好一次探活
  await stub.close();
});

t('指针失效自愈：active 死实例 → instances 健康者胜出并修复指针、清理陈旧条目', async () => {
  const alive = await startStubGateway('/tmp/alive-vault');
  const deadPort = await getFreePort();
  const stateDir = await makeStateDir();
  // 活跃指针指向死实例；instances 内：死实例（更早启动）+ 健康实例
  await writeActive(stateDir, instanceMeta({ pid: 42001, port: deadPort, serverUrl: `http://127.0.0.1:${deadPort}`, vaultRoot: '/dead', startedAt: '2026-01-01T00:00:00.000Z' }));
  await fs.mkdir(path.join(stateDir, 'instances'), { recursive: true });
  await fs.writeFile(
    path.join(stateDir, 'instances', '42001.json'),
    JSON.stringify(instanceMeta({ pid: 42001, port: deadPort, serverUrl: `http://127.0.0.1:${deadPort}`, vaultRoot: '/dead', startedAt: '2026-01-01T00:00:00.000Z' }))
  );
  await fs.writeFile(
    path.join(stateDir, 'instances', '42002.json'),
    JSON.stringify(instanceMeta({ pid: 42002, port: alive.port, serverUrl: alive.url, vaultRoot: '/tmp/alive-vault', startedAt: '2026-01-02T00:00:00.000Z' }))
  );

  const resolved = await resolveActiveServer(undefined, { stateDir });
  assert.equal(resolved.url, alive.url);
  assert.equal(resolved.source, 'active-server');
  assert.equal(resolved.healed, true);
  // 指针已修复为健康实例
  const activeNow = await readActiveRaw(stateDir);
  assert.equal(activeNow.pid, 42002);
  // 死实例文件已被清理
  assert.deepEqual(await listInstanceFiles(stateDir), ['42002.json']);
  await alive.close();
});

t('自愈选取最早启动的健康实例', async () => {
  const early = await startStubGateway('/tmp/early');
  const late = await startStubGateway('/tmp/late');
  const stateDir = await makeStateDir();
  await fs.mkdir(path.join(stateDir, 'instances'), { recursive: true });
  await fs.writeFile(path.join(stateDir, 'instances', '43002.json'),
    JSON.stringify(instanceMeta({ pid: 43002, port: late.port, serverUrl: late.url, vaultRoot: '/tmp/late', startedAt: '2026-02-01T00:00:00.000Z' })));
  await fs.writeFile(path.join(stateDir, 'instances', '43001.json'),
    JSON.stringify(instanceMeta({ pid: 43001, port: early.port, serverUrl: early.url, vaultRoot: '/tmp/early', startedAt: '2026-01-01T00:00:00.000Z' })));

  const resolved = await resolveActiveServer(undefined, { stateDir });
  assert.equal(resolved.url, early.url);
  assert.equal(resolved.meta.pid, 43001);
  await early.close();
  await late.close();
});

t('全部实例失效 → 回落默认地址并清理陈旧状态', async () => {
  const deadPortA = await getFreePort();
  const deadPortB = await getFreePort();
  const stateDir = await makeStateDir();
  await writeActive(stateDir, instanceMeta({ pid: 44001, port: deadPortA, serverUrl: `http://127.0.0.1:${deadPortA}`, vaultRoot: '/a' }));
  await fs.mkdir(path.join(stateDir, 'instances'), { recursive: true });
  await fs.writeFile(path.join(stateDir, 'instances', '44001.json'),
    JSON.stringify(instanceMeta({ pid: 44001, port: deadPortA, serverUrl: `http://127.0.0.1:${deadPortA}`, vaultRoot: '/a' })));
  await fs.writeFile(path.join(stateDir, 'instances', '44002.json'),
    JSON.stringify(instanceMeta({ pid: 44002, port: deadPortB, serverUrl: `http://127.0.0.1:${deadPortB}`, vaultRoot: '/b' })));

  const resolved = await resolveActiveServer(undefined, { stateDir });
  assert.equal(resolved.url, DEFAULT_UNIENGINE_SERVER_URL);
  assert.equal(resolved.source, 'default');
  await assert.rejects(() => fs.access(path.join(stateDir, ACTIVE_SERVER_FILE)));
  assert.deepEqual(await listInstanceFiles(stateDir), []);
});

t('selfHeal=false：仍解析健康实例但不写回不清理', async () => {
  const alive = await startStubGateway('/tmp/noheal');
  const deadPort = await getFreePort();
  const stateDir = await makeStateDir();
  const deadMeta = instanceMeta({ pid: 45001, port: deadPort, serverUrl: `http://127.0.0.1:${deadPort}`, vaultRoot: '/dead' });
  await writeActive(stateDir, deadMeta);
  await fs.mkdir(path.join(stateDir, 'instances'), { recursive: true });
  await fs.writeFile(path.join(stateDir, 'instances', '45001.json'), JSON.stringify(deadMeta));
  await fs.writeFile(path.join(stateDir, 'instances', '45002.json'),
    JSON.stringify(instanceMeta({ pid: 45002, port: alive.port, serverUrl: alive.url, vaultRoot: '/tmp/noheal' })));

  const resolved = await resolveActiveServer(undefined, { stateDir, selfHeal: false });
  assert.equal(resolved.url, alive.url);
  assert.equal(resolved.healed, true);
  // 状态目录未被改动
  assert.equal((await readActiveRaw(stateDir)).pid, 45001);
  assert.deepEqual(await listInstanceFiles(stateDir), ['45001.json', '45002.json']);
  await alive.close();
});

t('无状态目录 / 无指针 → 默认兜底', async () => {
  const empty = await makeStateDir();
  assert.equal(await resolveActiveServerUrl(undefined, { stateDir: empty }), DEFAULT_UNIENGINE_SERVER_URL);
  const resolved = await resolveActiveServer(undefined, { stateDir: empty });
  assert.equal(resolved.source, 'default');
  const nonexistent = path.join(os.tmpdir(), `uni-none-${Date.now()}`);
  assert.equal(await resolveActiveServerUrl(undefined, { stateDir: nonexistent }), DEFAULT_UNIENGINE_SERVER_URL);
});

t('UNI_STATE_DIR 隔离：process.env 路径生效', async () => {
  const stub = await startStubGateway('/tmp/state-env');
  const stateDir = await makeStateDir();
  await writeActive(stateDir, instanceMeta({ pid: 46001, port: stub.port, serverUrl: stub.url, vaultRoot: '/tmp/state-env' }));
  await withEnv({ UNI_STATE_DIR: stateDir, UNI_SERVER_URL: undefined }, async () => {
    assert.equal(await resolveActiveServerUrl(), stub.url);
  });
  await stub.close();
});

t('probeServerHealth：2xx 为健康，不可达为不健康', async () => {
  const stub = await startStubGateway('/tmp/probe');
  assert.equal(await probeServerHealth(stub.url), true);
  assert.equal(await probeServerHealth(stub.url, undefined, 300), true);
  const dead = await getFreePort();
  assert.equal(await probeServerHealth(`http://127.0.0.1:${dead}`), false);
  assert.equal(await probeServerHealth('not a url'), false);
  await stub.close();
});

// ---------- 客户端 auto 模式 ----------

t('createGatewayRemoteClient 免配置：serverUrl=auto 经 discovery 连通活跃实例', async () => {
  const stub = await startStubGateway('/tmp/client-auto');
  const stateDir = await makeStateDir();
  await writeActive(stateDir, instanceMeta({ pid: 47001, port: stub.port, serverUrl: stub.url, vaultRoot: '/tmp/client-auto' }));

  const client = createGatewayRemoteClient({ serverUrl: 'auto', discovery: { stateDir } });
  const health = await client.ping();
  assert.equal(health.ok, true);
  assert.equal(client.currentServerUrl, stub.url);
  const result = await client.vault.read({ file: 'docs/a.um' });
  assert.equal(result.vaultRoot, '/tmp/client-auto');
  assert.equal(stub.hits.rpc, 1);
  client.dispose();
  await stub.close();
});

t('serverUrl 省略同样进入自动发现；显式 URL 仍然静态绑定', async () => {
  const stub = await startStubGateway('/tmp/omit');
  const stateDir = await makeStateDir();
  await writeActive(stateDir, instanceMeta({ pid: 47101, port: stub.port, serverUrl: stub.url, vaultRoot: '/tmp/omit' }));
  const auto = createGatewayRemoteClient({ discovery: { stateDir } });
  await auto.ping();
  assert.equal(auto.currentServerUrl, stub.url);
  auto.dispose();

  const explicit = createGatewayRemoteClient({ serverUrl: 'http://127.0.0.1:1', timeoutMs: 800 });
  await assert.rejects(() => explicit.ping(500), err => err.code === 'NETWORK_ERROR');
  assert.equal(explicit.currentServerUrl, 'http://127.0.0.1:1'); // 显式绑定不漂移
  explicit.dispose();
  await stub.close();
});

t('无缝切换：uni server use 更新指针后同一客户端下一次请求迁移到新实例', async () => {
  const a = await startStubGateway('/tmp/switch-a');
  const b = await startStubGateway('/tmp/switch-b');
  const stateDir = await makeStateDir();
  await writeActive(stateDir, instanceMeta({ pid: 47201, port: a.port, serverUrl: a.url, vaultRoot: '/tmp/switch-a' }));

  const client = createGatewayRemoteClient({ discovery: { stateDir } });
  const h1 = await client.ping();
  assert.equal(h1.ok, true);
  assert.equal(client.currentServerUrl, a.url);

  // 模拟 `uni server use <b>`：原子写活跃指针
  await writeActive(stateDir, instanceMeta({ pid: 47202, port: b.port, serverUrl: b.url, vaultRoot: '/tmp/switch-b' }));
  const r2 = await client.vault.list({});
  assert.equal(client.currentServerUrl, b.url);
  assert.equal(r2.vaultRoot, '/tmp/switch-b');
  assert.equal(b.hits.rpc, 1);
  const h3 = await client.ping();
  assert.equal(h3.ok, true);
  assert.equal(client.currentServerUrl, b.url);
  client.dispose();
  await a.close();
  await b.close();
});

t('故障自愈：活跃实例宕机后客户端请求自动切换到 instances 中的健康实例', async () => {
  const survivor = await startStubGateway('/tmp/survivor');
  const deadPort = await getFreePort();
  const stateDir = await makeStateDir();
  await writeActive(stateDir, instanceMeta({ pid: 47301, port: deadPort, serverUrl: `http://127.0.0.1:${deadPort}`, vaultRoot: '/dead' }));
  await fs.mkdir(path.join(stateDir, 'instances'), { recursive: true });
  await fs.writeFile(path.join(stateDir, 'instances', '47302.json'),
    JSON.stringify(instanceMeta({ pid: 47302, port: survivor.port, serverUrl: survivor.url, vaultRoot: '/tmp/survivor' })));

  const client = createGatewayRemoteClient({ discovery: { stateDir } });
  const result = await client.vault.info({}); // 初始发现链即自愈到 survivor
  assert.equal(client.currentServerUrl, survivor.url);
  assert.equal(result.vaultRoot, '/tmp/survivor');
  client.dispose();
  await survivor.close();
});

t('WS 事件通道随活跃实例切换迁移', async () => {
  const a = await startStubGateway('/tmp/ws-a');
  const b = await startStubGateway('/tmp/ws-b');
  const stateDir = await makeStateDir();
  await writeActive(stateDir, instanceMeta({ pid: 47401, port: a.port, serverUrl: a.url, vaultRoot: '/tmp/ws-a' }));

  const connectedUrls = [];
  const fakeFactory = (url) => {
    connectedUrls.push(url);
    return {
      send() {},
      close() {},
    };
  };
  const client = createGatewayRemoteClient({ discovery: { stateDir }, wsFactory: fakeFactory });
  const unsub = client.onEvent(() => {});
  await new Promise(r => setTimeout(r, 120));
  assert.deepEqual(connectedUrls, [a.url.replace(/^http/, 'ws') + '/ws']);

  // 切换活跃实例 → 触发一次请求 rebind → 旧通道关闭，新通道以 B 的 ws 端点打开
  await writeActive(stateDir, instanceMeta({ pid: 47402, port: b.port, serverUrl: b.url, vaultRoot: '/tmp/ws-b' }));
  await client.ping();
  await new Promise(r => setTimeout(r, 120));
  assert.equal(client.currentServerUrl, b.url);
  assert.deepEqual(connectedUrls, [
    a.url.replace(/^http/, 'ws') + '/ws',
    b.url.replace(/^http/, 'ws') + '/ws',
  ]);
  unsub();
  client.dispose();
  await a.close();
  await b.close();
});

t('环境变量 UNI_SERVER_URL 在 auto 客户端中覆盖文件指针', async () => {
  const stub = await startStubGateway('/tmp/env-override');
  const stateDir = await makeStateDir();
  await writeActive(stateDir, instanceMeta({ pid: 47501, port: 1, serverUrl: 'http://127.0.0.1:1', vaultRoot: '/dead' }));
  const client = createGatewayRemoteClient({
    serverUrl: 'auto',
    discovery: { stateDir, env: { UNI_SERVER_URL: stub.url } },
  });
  await client.ping();
  assert.equal(client.currentServerUrl, stub.url);
  client.dispose();
  await stub.close();
});

// ---------- 执行 ----------

let failed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`✔ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`✖ ${name}\n  ${err && err.stack ? err.stack : err}`);
  }
}
if (failed > 0) process.exit(1);
