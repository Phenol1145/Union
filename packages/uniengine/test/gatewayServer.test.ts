import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { startGatewayServer } from '../dist/gateway/server.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';
import { CANONICAL_PLUGIN_ZONES } from '../dist/storage/index.js';
import { UniGateway } from '../dist/index.js';
import { GatewayRemoteClient } from '../../gateway-client/dist/index.js';

it('旧版启动函数与 UniDataEngine 启动函数指向同一实现', async () => {
  const api = await import('../dist/gateway/server.js');
  assert.equal(api.startUniDataEngineServer, api.startUniEngineServer);
});

it('独立 UniGateway 仅报告自身，不宣称挂载了数据或工作流引擎', async () => {
  const gateway = new UniGateway();
  const running = await startGatewayServer({ gateway, port: 0 });
  try {
    const health = await (await fetch(`http://127.0.0.1:${running.port}/health`)).json();
    assert.deepEqual(health.services, [{ id: 'unigateway', displayName: 'UniGateway' }]);
  } finally {
    await running.dispose();
    await gateway.dispose();
  }
});

describe('UniGateway 网络服务（HTTP RPC + WS 事件 + 薄客户端命名空间）', () => {
  let vaultRoot = '';
  let gateway: InstanceType<typeof UniGateway> | null = null;
  let running: Awaited<ReturnType<typeof startGatewayServer>> | null = null;
  let clientA: GatewayRemoteClient | null = null;
  let clientB: GatewayRemoteClient | null = null;
  let base = '';

  const wrapper = {
    version: '1.0.0',
    app: 'Unimap',
    document: {
      id: 'doc-1',
      name: '测试导图',
      root: { id: 'root-1', text: '测试导图', children: [{ id: 'child-1', text: '子节点', children: [] }] },
      layout: 'mind',
    },
  };

  before(async () => {
    vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-server-test-'));
    // 独立注册表文件：listVaults/switchVault 测试不污染真实全局注册表
    const registryPath = path.join(vaultRoot, '.unimap-test-registry.json');
    gateway = await UniGateway.createDefault({ vaultRoot, registryPath });
    mountThinClientNamespaces(gateway);
    running = await startGatewayServer({ gateway, port: 0 });
    base = `http://127.0.0.1:${running.port}`;
    clientA = new GatewayRemoteClient({ serverUrl: base, client: 'client-A' });
    clientB = new GatewayRemoteClient({ serverUrl: base, client: 'client-B' });
  });

  after(async () => {
    clientA?.dispose();
    clientB?.dispose();
    await running?.dispose();
    await gateway?.dispose();
    await fs.rm(vaultRoot, { recursive: true, force: true });
  });

  it('健康探测与 RPC 同时返回稳定服务身份和旧协议名', async () => {
    const health = await clientA!.ping();
    assert.equal(health.ok, true);
    assert.equal(health.vaultRoot, vaultRoot);
    for (const info of [health, await clientA!.server.info(), await clientA!.system.protocolInfo()]) {
      assert.equal(info.service, 'uniengine-gateway');
      assert.equal(info.serviceId, 'unigateway');
      assert.equal(info.displayName, 'UniGateway');
      assert.deepEqual(info.services, [
        { id: 'unigateway', displayName: 'UniGateway' },
        { id: 'unidataengine', displayName: 'UniDataEngine' },
      ]);
    }
  });

  it('server.info 获取当前库根目录不递归扫描，vault.info 仍提供导图计数', async t => {
    const listMaps = t.mock.method(gateway!.services.vault!, 'listMaps');
    const server = await clientA!.server.info();
    assert.equal(server.vaultRoot, vaultRoot);
    assert.equal(listMaps.mock.callCount(), 0);
    const info = await clientA!.vault.info();
    assert.equal(info.root, server.vaultRoot);
    assert.equal(info.mapCount, 0);
    assert.equal(listMaps.mock.callCount(), 1);
  });

  it('vault 写入与读取走 /rpc 线协议', async () => {
    await clientA!.vault.write({ file: '欢迎使用.um', document: wrapper });
    await clientA!.vault.write({ file: 'docs/笔记.um', document: { ...wrapper, document: { ...wrapper.document, name: '笔记' } } });
    const readBack = await clientA!.vault.read({ file: 'docs/笔记.um' });
    assert.equal(readBack.app, 'Unimap');
    assert.equal(readBack.document?.name, '笔记');
  });

  it('vault.list / listEntries 支撑树视图懒加载', async () => {
    const maps = await clientA!.vault.list({});
    assert.deepEqual(maps.sort(), ['docs/笔记.um', '欢迎使用.um']);
    const entries = await clientA!.vault.listEntries({});
    // UniTime 在初始化时写入内置时间表，目录独立于 UniStorage 的规范分区。
    const folders = [...CANONICAL_PLUGIN_ZONES.map(zone => zone.name), 'UniTime', 'docs']
      .sort((a, b) => a.localeCompare(b));
    assert.deepEqual(
      entries.map(({ kind, name, path }) => ({ kind, name, path })),
      [
        ...folders.map(name => ({ kind: 'folder', name, path: name })),
        { kind: 'map', name: '欢迎使用.um', path: '欢迎使用.um' },
      ]
    );
    const mapEntry = entries.find(e => e.kind === 'map');
    assert.ok((mapEntry?.mtimeMs ?? 0) > 0);
  });

  it('vault.move / rename 跨目录移动与自愈重命名', async () => {
    await clientA!.vault.move({ file: '欢迎使用.um', targetDir: 'docs' });
    await clientA!.vault.rename({ file: 'docs/欢迎使用.um', newName: '手册' });
    const renamed = await clientA!.vault.read({ file: 'docs/手册.um' });
    assert.equal(renamed.document?.name, '手册');
  });

  it('文件夹 ensure / renameEntry / delete 全生命周期', async () => {
    await clientA!.vault.ensureFolder({ dir: '归档' });
    await assert.rejects(() => clientA!.vault.ensureFolder({ dir: '归档' }));
    await clientA!.vault.renameEntry({ path: '归档', newName: 'archive' });
    await clientA!.vault.deleteFolder({ dir: 'archive' });
  });

  it('冲突副本命名符合 conflict-<时间戳> 约定', async () => {
    const renamed = await clientA!.vault.read({ file: 'docs/手册.um' });
    const copy = await clientA!.vault.writeConflictCopy({ file: 'docs/手册.um', document: renamed });
    assert.match(copy.file, /conflict-\d{8}-\d{6}/);
  });

  it('splitToFolder 按 nodeId 服务端重算 + folderToMap 聚合', async () => {
    const split = await clientA!.vault.splitToFolder({ file: 'docs/手册.um', nodeId: 'child-1' });
    assert.ok(split.createdFiles.length >= 1);
    const aggregated = await clientA!.vault.folderToMap({ dir: 'docs', mapName: 'docs 聚合' });
    assert.ok(aggregated.file.endsWith('.um'));
  });

  it('readSourceSlice 只读行切片', async () => {
    await clientA!.vault.ensureFolder({ dir: '__slice_tmp' });
    await fs.writeFile(path.join(vaultRoot, '__slice_tmp/a.txt'), 'l1\nl2\nl3\n', 'utf8');
    const slice = await clientA!.vault.readSourceSlice({ path: '__slice_tmp/a.txt', startLine: 2, endLine: 3 });
    assert.deepEqual(slice.lines, ['l2', 'l3']);
    assert.equal(slice.source, 'l2\nl3\n');
    await fs.writeFile(path.join(vaultRoot, '__slice_tmp/a.txt'), 'hidden\r\n  a\r\n\r\nb\rhidden', 'utf8');
    const mixed = await clientA!.vault.readSourceSlice({ path: '__slice_tmp/a.txt', startLine: 2, endLine: 4 });
    assert.deepEqual(mixed.lines, ['  a', '', 'b']);
    assert.equal(mixed.source, '  a\r\n\r\nb\r');
    await clientA!.vault.deleteFolder({ dir: '__slice_tmp' });
  });

  it('dataset list/save/delete 与 .unimap/datasets 布局一致', async () => {
    await clientA!.dataset.save({ category: 'tables', id: 'tbl_demo', data: { id: 'tbl_demo', name: '演示表' } });
    const items = await clientA!.dataset.list({ category: 'tables' });
    assert.equal(items.length, 1);
    assert.equal((items[0] as { name: string }).name, '演示表');
    const del = await clientA!.dataset.delete({ category: 'tables', id: 'tbl_demo' });
    assert.equal(del.deleted, true);
    const after = await clientA!.dataset.list({ category: 'tables' });
    assert.equal(after.length, 0);
  });

  it('agents 调度 / 遥测（含 ganttSpans 明细）/ 终止', async () => {
    const dispatched = await clientA!.agents.dispatch({ typeName: 'UnionAgent', objective: '重构薄客户端' });
    assert.equal(dispatched.status, 'BUSY');
    const telemetry = await clientA!.agents.getTelemetry({});
    assert.ok((telemetry.sessions?.length ?? 0) >= 1);
    const session = telemetry.sessions!.find(s => s.agentId === dispatched.agentId)!;
    assert.ok(session.ganttSpans !== undefined, 'ganttSpans 应随遥测视图下发');
    assert.ok(session.ganttSpans!.some(span => span.label === '重构薄客户端'));
    const status = await clientA!.agents.getStatus({ agentId: dispatched.agentId });
    assert.equal(status.exists, true);
    const terminated = await clientA!.agents.terminate({ agentId: dispatched.agentId });
    assert.equal(terminated.ok, true);
  });

  it('WS 事件广播携带来源 client 标识（自写识别）', async () => {
    const received: Array<{ type: string; ns?: string; method?: string; client?: string }> = [];
    await new Promise<void>(resolve => {
      clientB!.onEvent(ev => {
        received.push(ev as never);
        if (received.length >= 2) resolve();
      });
      void clientA!.vault.write({ file: 'ws-probe.um', document: wrapper });
    });
    const rpcEvent = received.find(ev => ev.type === 'rpc' && ev.method === 'write');
    assert.ok(rpcEvent, '应收到 vault.write 的 rpc 广播');
    assert.equal(rpcEvent.client, 'client-A');
    assert.equal(rpcEvent.ns, 'vault');
  });

  it('vault.listVaults / switchVault 多知识库切换与 WS vault-switched 广播', async () => {
    const otherRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-vault-switch-'));
    try {
      // 初始列表：当前挂载 Vault 标记 current
      const before = await clientA!.vault.listVaults();
      assert.ok(before.length >= 1);
      assert.ok(
        before.some(v => v.current && path.resolve(v.path) === path.resolve(vaultRoot)),
        '当前 vault 应标记 current',
      );

      // 订阅 WS：验证 vault-switched 广播
      const events: Array<{ type: string; payload?: { root?: string | null } }> = [];
      const seen = new Promise<void>(resolve => {
        clientB!.onEvent(ev => {
          if (ev.type === 'vault-switched') {
            events.push(ev as never);
            resolve();
          }
        });
      });

      // 切换到新 Vault（自动初始化并登记注册表）
      const switched = await clientA!.vault.switchVault({ path: otherRoot });
      assert.equal(path.resolve(switched.root), path.resolve(otherRoot));
      assert.equal(switched.mapCount, 0);
      assert.equal(switched.name, path.basename(otherRoot));

      await Promise.race([seen, new Promise<void>(r => setTimeout(r, 3000))]);
      assert.ok(
        events.some(e => e.payload?.root && path.resolve(e.payload.root) === path.resolve(otherRoot)),
        'WS 应广播 vault-switched 事件',
      );

      // 默认命名空间跟随新 Vault：列表为空，写入进入新库
      assert.equal((await clientA!.vault.list({})).length, 0);
      await clientA!.vault.write({ file: 'B库导图.um', document: wrapper });
      assert.equal((await clientA!.vault.list({})).length, 1);

      // 旧窗口的延迟保存不能覆盖切库后同名的导图。
      const file = 'B库导图.um';
      const original = await clientA!.vault.readText({ file });
      await assert.rejects(
        clientB!.vault.writeText({
          file, text: JSON.stringify(wrapper), expectedVaultRoot: vaultRoot, create: false, overwrite: true,
        }),
        { code: 'CONFLICT' },
      );
      assert.deepEqual(await clientA!.vault.readText({ file }), original);

      // health 与 info 均指向新库
      const info = await clientA!.vault.info();
      assert.equal(path.resolve(info.root), path.resolve(otherRoot));
      assert.equal((await clientB!.server.info()).vaultRoot, info.root);

      // listVaults：新库唯一 current，旧库不再 current
      const during = await clientA!.vault.listVaults();
      const currentDuring = during.filter(v => v.current);
      assert.equal(currentDuring.length, 1);
      assert.equal(path.resolve(currentDuring[0].path), path.resolve(otherRoot));

      // 切回原 Vault：看不到新库导图
      const back = await clientA!.vault.switchVault({ path: vaultRoot });
      assert.equal(path.resolve(back.root), path.resolve(vaultRoot));
      const mapsBack = await clientA!.vault.list({});
      assert.ok(!mapsBack.includes('B库导图.um'), '切回后不应看到新库导图');
    } finally {
      await clientA!.vault.switchVault({ path: vaultRoot }).catch(() => {});
      await fs.rm(otherRoot, { recursive: true, force: true });
    }
  });

  it('路径逃逸与未知分类被网关拒绝', async () => {
    await assert.rejects(() => clientA!.vault.read({ file: '../../etc/passwd' }));
    await assert.rejects(() => clientA!.dataset.save({ category: 'hack', id: 'x', data: {} }));
  });

  it('未知路由返回 404', async () => {
    const res = await fetch(`${base}/nope`);
    assert.equal(res.status, 404);
  });
});
