import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  // Vault 管理核
  UniVault,
  VaultRegistry,
  // DB 管理核
  UniDatabase,
  makeTableItem,
  makeGraphItem,
  // Gateway
  UniGateway,
  UniGatewayClient,
  GatewayClientError,
  createIpcBridge,
  setSharedGateway,
  resetSharedGateway,
  // Map 工厂与指针构造器
  createMindMapDocument,
  createMindMapNode,
  fromMapNode,
  fromTableCell,
} from '../dist/index.js';
import type { CommunicationMemoryEntry } from '../dist/index.js';

async function countTmpFiles(root: string): Promise<number> {
  let count = 0;
  async function walk(dir: string): Promise<void> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.name.endsWith('.tmp')) count += 1;
    }
  }
  await walk(root);
  return count;
}

describe('UniEngine Gateway: Vault / DB / 统一访问网关', () => {
  let tmpRoot: string;
  let regDir: string;
  let registryPath: string;
  let gateway: UniGateway;
  let client: UniGatewayClient;
  let vault: UniVault;
  let db: UniDatabase;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unigw-vault-'));
    regDir = await fs.mkdtemp(path.join(os.tmpdir(), 'unigw-reg-'));
    registryPath = path.join(regDir, 'vaults.json');

    gateway = await UniGateway.createDefault({ vaultRoot: tmpRoot, registryPath });
    client = UniGatewayClient.direct(gateway, { client: 'gateway-test' });
    vault = gateway.services.vault!;
    db = gateway.services.db!;
  });

  after(async () => {
    resetSharedGateway();
    await gateway.dispose();
    await fs.rm(tmpRoot, { recursive: true, force: true });
    await fs.rm(regDir, { recursive: true, force: true });
  });

  describe('Vault 管理核', () => {
    it('仓库纳管：.unimap/vault.json 元数据与全局注册表登记', async () => {
      const meta = await vault.readMetadata();
      assert.ok(meta);
      assert.ok(meta!.id);
      assert.strictEqual(meta!.version, '1.0.0');

      const registry = new VaultRegistry({ registryPath });
      const known = await registry.list();
      const entry = known.find((v) => path.resolve(v.path) === path.resolve(tmpRoot));
      assert.ok(entry, '全局注册表应包含该 Vault');
      assert.strictEqual(entry!.id, meta!.id);

      const updated = await vault.updateMetadata({ description: '被测试更新过的描述' });
      assert.strictEqual(updated.description, '被测试更新过的描述');
      assert.ok(updated.updatedAt >= meta!.updatedAt);
    });

    it('导图原子读写：写入/读取/列表，且无 .tmp 残留', async () => {
      const doc = createMindMapDocument({
        name: '架构图',
        root: createMindMapNode({
          text: '架构图',
          children: [
            createMindMapNode({ text: '网关层' }),
            createMindMapNode({ text: '存储层' }),
          ],
        }),
      });

      const written = await client.vault.write({ file: '架构图.um', document: doc });
      assert.strictEqual(written.file, '架构图.um');
      assert.ok(written.hash.length === 8);

      const wrapper = await client.vault.read({ file: '架构图.um' });
      assert.strictEqual(wrapper.document.name, '架构图');
      assert.strictEqual(wrapper.document.root.children.length, 2);

      // 深层子目录写入（自动 mkdirp）
      const deep = await vault.writeMap('docs/notes/深笔记.um', doc);
      assert.strictEqual(deep.file, 'docs/notes/深笔记.um');

      const maps = await client.vault.list({});
      assert.ok(maps.includes('架构图.um'));
      assert.ok(maps.includes('docs/notes/深笔记.um'));
      assert.ok(!maps.some((m) => m.startsWith('.unimap/')));

      assert.strictEqual(await countTmpFiles(tmpRoot), 0, '原子写入不应残留临时文件');
    });

    it('重命名自愈：文件名与 document.name / root.text 同步修复', async () => {
      const renamed = await client.vault.rename({ file: '架构图.um', newName: '新架构' });
      assert.strictEqual(renamed.from, '架构图.um');
      assert.strictEqual(renamed.to, '新架构.um');

      const wrapper = await vault.readMap('新架构.um');
      assert.strictEqual(wrapper.document.name, '新架构');
      assert.strictEqual(wrapper.document.root.text, '新架构');

      const maps = await vault.listMaps();
      assert.ok(maps.includes('新架构.um'));
      assert.ok(!maps.includes('架构图.um'));
    });

    it('重命名冲突拒绝：目标已存在时抛错且双方文件原样保留', async () => {
      const make = (name: string) =>
        createMindMapDocument({ name, root: createMindMapNode({ text: name }) });
      await vault.writeMap('冲突甲.um', make('冲突甲'));
      await vault.writeMap('冲突乙.um', make('冲突乙'));

      await assert.rejects(
        vault.renameMap('冲突乙.um', '冲突甲'),
        (e: unknown) => e instanceof Error && /目标文件已存在: 冲突甲\.um/.test(e.message)
      );
      // 网关通路：CONFLICT 结构化错误码
      await assert.rejects(
        client.vault.rename({ file: '冲突乙.um', newName: '冲突甲' }),
        (e: unknown) => e instanceof GatewayClientError && e.code === 'CONFLICT'
      );

      // 双方文件均完好、内容身份未被改写、不派生 名称(1) 副本
      const keptA = await vault.readMap('冲突甲.um');
      assert.strictEqual(keptA.document.name, '冲突甲');
      const keptB = await vault.readMap('冲突乙.um');
      assert.strictEqual(keptB.document.name, '冲突乙');
      const maps = await vault.listMaps();
      assert.ok(!maps.some((m) => /^冲突甲\(\d+\)\.um$/.test(m)), '重命名不应派生 (N) 副本');

      // 大小写不敏感 FS（macOS APFS / Windows NTFS）：改名到仅大小写不同的他人文件名同样拒绝
      const probeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'case-probe-'));
      await fs.writeFile(path.join(probeDir, 'probe.tmp'), '');
      const caseInsensitive = fsSync.existsSync(path.join(probeDir, 'PROBE.tmp'));
      await fs.rm(probeDir, { recursive: true, force: true });
      if (caseInsensitive) {
        await vault.writeMap('a.um', make('a'));
        await vault.writeMap('b.um', make('b'));
        await assert.rejects(
          vault.renameMap('a.um', 'B'),
          (e: unknown) => e instanceof Error && /目标文件已存在: B\.um/.test(e.message)
        );
        const stillA = await vault.readMap('a.um');
        assert.strictEqual(stillA.document.name, 'a');
        const stillB = await vault.readMap('b.um');
        assert.strictEqual(stillB.document.name, 'b');
      }

      // 重命名为自身当前名：幂等成功
      const idem = await vault.renameMap('冲突乙.um', '冲突乙');
      assert.strictEqual(idem.to, '冲突乙.um');
    });

    it('纯大小写重命名：english.um → English.um 放行且目录项大小写更新', async () => {
      const make = (name: string) =>
        createMindMapDocument({ name, root: createMindMapNode({ text: name }) });
      await vault.writeMap('english.um', make('english'));

      const renamed = await vault.renameMap('english.um', 'English');
      assert.strictEqual(renamed.from, 'english.um');
      assert.strictEqual(renamed.to, 'English.um');

      const entries = await fs.readdir(tmpRoot);
      assert.ok(entries.includes('English.um'), '目录项应为 English.um');
      assert.ok(!entries.includes('english.um'), '旧大小写目录项应被更新');
      assert.ok(!entries.includes('English(1).um'), '纯大小写重命名不应派生 (1)');

      const wrapper = await vault.readMap('English.um');
      assert.strictEqual(wrapper.document.name, 'English');
      assert.strictEqual(wrapper.document.root.text, 'English');

      const maps = await vault.listMaps();
      assert.ok(maps.includes('English.um'));
      assert.ok(!maps.includes('english.um'));
    });

    it('冲突副本生成：conflict 时间戳命名且内容可读', async () => {
      const { file } = await vault.writeConflictCopy('新架构.um');
      assert.match(file, /^新架构\.conflict-\d{8}-\d{6}\.um$/);
      const wrapper = await vault.readMap(file);
      assert.strictEqual(wrapper.document.name, '新架构');
    });

    it('In-Flight 自写抑制：写入登记后同内容回声被消费一次', async () => {
      const doc = createMindMapDocument({ name: '抑制验证' });
      const { hash } = await vault.writeMap('抑制验证.um', doc);
      assert.strictEqual(vault.isSuppressed('抑制验证.um', hash), true);
      assert.strictEqual(vault.isSuppressed('抑制验证.um', hash), false, '回声记录应被一次性消费');
    });

    it('拆分节点为文件夹（splitToFolder）与目录聚合为导图（folderToMap）', async () => {
      const childA = createMindMapNode({ text: '子图A' });
      const childB = createMindMapNode({ text: '子图B' });
      const root = createMindMapNode({ text: '项目', children: [childA, childB] });
      const doc = createMindMapDocument({ name: '项目', root });
      await vault.writeMap('项目.um', doc);

      const split = await client.vault.splitToFolder({ file: '项目.um', nodeId: root.id });
      assert.strictEqual(split.folderName, '项目');
      assert.strictEqual(split.createdFiles.length, 2);
      assert.ok(split.createdFiles.every((f) => f.startsWith('项目/') && f.endsWith('.um')));

      const childWrapper = await vault.readMap('项目/子图A.um');
      assert.strictEqual(childWrapper.document.root.text, '子图A');

      const aggregated = await client.vault.folderToMap({ dir: '项目' });
      assert.strictEqual(aggregated.file, '项目-目录结构.um');
      assert.strictEqual(aggregated.document.layout, 'tree');
      assert.ok(aggregated.document.root.children.length >= 2);

      await vault.deleteMap('项目.um');
      const maps = await vault.listMaps();
      assert.ok(!maps.includes('项目.um'));
    });

    it('splitToFolder / folderToMap 冲突自动去重：文件夹与导图派生 (1)、(2)', async () => {
      const root = createMindMapNode({
        text: '重复拆分',
        children: [createMindMapNode({ text: '子图C' })],
      });
      const doc = createMindMapDocument({ name: '重复拆分', root });
      await vault.writeMap('重复拆分.um', doc);

      const split1 = await client.vault.splitToFolder({ file: '重复拆分.um', nodeId: root.id });
      assert.strictEqual(split1.folderName, '重复拆分');
      const split2 = await client.vault.splitToFolder({ file: '重复拆分.um', nodeId: root.id });
      assert.strictEqual(split2.folderName, '重复拆分(1)');

      const agg1 = await client.vault.folderToMap({ dir: '重复拆分' });
      assert.strictEqual(agg1.file, '重复拆分-目录结构.um');
      const agg2 = await client.vault.folderToMap({ dir: '重复拆分' });
      assert.strictEqual(agg2.file, '重复拆分-目录结构(1).um');
    });
  });

  describe('DB 管理核', () => {
    it('强模式 Table-DB：保存前强校验，非法载荷被拒绝', async () => {
      const item = makeTableItem({
        id: 'tasks',
        title: '任务表',
        columns: [
          { key: 'name', label: '名称' },
          { key: 'status', label: '状态' },
          { key: 'prio', label: '优先级', type: 'number' },
        ],
        rows: [
          { id: 'r1', cells: { name: '网关', status: 'todo', prio: 2 } },
          { id: 'r2', cells: { name: '遥测', status: 'todo', prio: 10 } },
          { id: 'r3', cells: { name: '文档', status: 'done', prio: 1 } },
        ],
      });

      const saved = await client.db.saveTable({ item });
      assert.strictEqual(saved.id, 'tasks');
      assert.strictEqual(saved.version, 1);

      const stored = gateway.services.datasetStore!.read('tables', 'tasks') as { meta: { id: string } } | null;
      assert.ok(stored, '应持久化至 DB Kernel datasets 表');
      assert.strictEqual(stored!.meta.id, 'tasks');
      const ptrNode = gateway.services.kernels!.pointer.resolve('unidataset://tables/tasks');
      assert.ok(ptrNode && ptrNode.kind === 'dataset.tables', '应同步对齐 Pointer Kernel');
      await assert.rejects(
        fs.access(path.join(tmpRoot, '.unidataset', 'datasets', 'tables', 'tasks.json')),
        /ENOENT/,
        '不应再写入旧 .unidataset/datasets JSON 裂脑文件'
      );

      await assert.rejects(
        client.db.saveTable({ item: { meta: {}, payload: { rows: 'oops' } } }),
        (e: unknown) => e instanceof GatewayClientError && e.code === 'INVALID_PARAMS'
      );
    });

    it('queryTable：行过滤 / 数值排序 / 列投影 / 截断', async () => {
      const result = await client.db.queryTable({
        id: 'tasks',
        rowFilter: { status: 'todo' },
        sort: { columnKey: 'prio', direction: 'desc' },
        columns: ['name', 'prio'],
      });
      assert.strictEqual(result.total, 3);
      assert.strictEqual(result.rows.length, 2);
      assert.deepStrictEqual(result.rows.map((r) => r.id), ['r2', 'r1']);
      assert.deepStrictEqual(Object.keys(result.rows[0]!.cells).sort(), ['name', 'prio']);
      assert.ok(result.columns.every((c) => c.key === 'name' || c.key === 'prio'));

      const limited = await client.db.queryTable({ id: 'tasks', limit: 1 });
      assert.strictEqual(limited.rows.length, 1);

      await assert.rejects(
        client.db.queryTable({ id: '不存在的表' }),
        (e: unknown) => e instanceof GatewayClientError && e.code === 'NOT_FOUND'
      );
    });

    it('Graph-DB：邻域检索与最短路径', async () => {
      const graph = makeGraphItem({
        id: 'dep-graph',
        title: '依赖图',
        nodes: [
          { id: 'gw', label: 'UniGateway' },
          { id: 'vault', label: 'VaultCore' },
          { id: 'db', label: 'DbCore' },
          { id: 'map', label: 'MapEngine' },
        ],
        edges: [
          { id: 'e1', source: 'gw', target: 'vault', directed: true },
          { id: 'e2', source: 'gw', target: 'db', directed: true },
          { id: 'e3', source: 'db', target: 'map', directed: true },
        ],
      });
      const saved = await db.saveGraph(graph);
      assert.strictEqual(saved.id, 'dep-graph');

      const hood = await db.graphNeighborhood('dep-graph', 'gw', { depth: 2 });
      assert.strictEqual(hood!.root, 'gw');
      assert.strictEqual(hood!.nodes.length, 4);
      assert.strictEqual(hood!.edges.length, 3);

      const outOnly = await db.graphNeighborhood('dep-graph', 'map', { depth: 1, direction: 'out' });
      assert.strictEqual(outOnly!.nodes.length, 1, '出边方向下 map 无邻居');

      const path = await db.graphShortestPath('dep-graph', 'vault', 'map');
      assert.strictEqual(path.found, true);
      assert.deepStrictEqual(path.path, ['vault', 'gw', 'db', 'map']);
      assert.strictEqual(path.distance, 3);

      const noPath = await db.graphShortestPath('dep-graph', 'vault', 'vault');
      assert.strictEqual(noPath.found, true);
      assert.strictEqual(noPath.distance, 0);
    });

    it('通信信件与记忆库：可见性退化与目标待办转化', async () => {
      const degraded = await client.db.writeMemory({
        senderId: 'orchestrator',
        topic: '自检备忘',
        content: 'UniGateway 记忆退化验证',
      }) as CommunicationMemoryEntry;
      assert.strictEqual(degraded.visibility, 'private');
      assert.strictEqual(degraded.isDegradedToMemory, true);
      assert.strictEqual(degraded.isGoalOrTodo, false);

      const todo = await client.db.writeMemory({
        senderId: 'orchestrator',
        topic: '自检备忘',
        content: '需要回复的目标记忆',
        expectation: { required: true, expectedKind: 'answer' },
      }) as CommunicationMemoryEntry;
      assert.strictEqual(todo.isGoalOrTodo, true);
      assert.strictEqual(todo.expectation.expectedKind, 'answer');

      const letter = await client.db.writeMemory({
        senderId: 'orchestrator',
        receiverId: 'agent_codingworker_abc',
        topic: '跨体通信',
        content: 'peer 信件不退化',
        visibility: 'peer',
      }) as CommunicationMemoryEntry;
      assert.strictEqual(letter.isDegradedToMemory, false);
      assert.strictEqual(letter.visibility, 'peer');
    });

    it('记忆 5 类检索：ID 直读 / 模糊 / 正则 / 向量 / SQL', async () => {
      const byId = await client.db.writeMemory({
        senderId: 'probe',
        topic: 'ID检索',
        content: '按 ID 直读目标',
      }) as CommunicationMemoryEntry;

      const direct = (await client.db.queryMemory({ id: byId.id })) as CommunicationMemoryEntry[];
      assert.strictEqual(direct.length, 1);
      assert.strictEqual(direct[0]!.id, byId.id);

      const fuzzy = (await client.db.queryMemory({ textSearch: '按 ID 直读' })) as CommunicationMemoryEntry[];
      assert.ok(fuzzy.length >= 1);

      const regex = (await client.db.queryMemory({ regexPattern: '^按 ID 直读' })) as CommunicationMemoryEntry[];
      assert.ok(regex.length >= 1);

      const vecA = await db.writeMemory({
        senderId: 'probe',
        topic: '向量A',
        content: 'vector alpha',
        embedding: [1, 0],
      });
      await db.writeMemory({
        senderId: 'probe',
        topic: '向量B',
        content: 'vector beta',
        embedding: [0, 1],
      });
      const vec = db.queryMemory({ vectorQuery: { vector: [1, 0], topK: 1 } });
      assert.strictEqual(vec.length, 1);
      assert.strictEqual(vec[0]!.id, vecA.id);

      const sql = db.queryMemory({ sqlQuery: "visibility = 'private' AND topic = '向量A'" });
      assert.ok(sql.every((m) => m.visibility === 'private' && m.topic === '向量A'));
    });

    it('丢失缓冲区：归档、默认检索不可见、恢复', async () => {
      const entry = await db.writeMemory({
        senderId: 'probe',
        topic: '归档验证',
        content: '即将进入丢失缓冲区',
      });

      const archived = await client.db.archiveMemory({ id: entry.id });
      assert.strictEqual(archived.ok, true);
      assert.strictEqual(entry.status, 'LOST_BUFFER');
      assert.strictEqual(db.queryMemory({ textSearch: '丢失缓冲区' }).length, 0);
      assert.strictEqual(db.listLostBuffer().length, 1);

      const restored = await db.restoreMemory(entry.id);
      assert.strictEqual(restored.ok, true);
      assert.strictEqual(db.queryMemory({ textSearch: '丢失缓冲区' }).length, 1);
    });

    it('DB In-Flight 自写抑制网关', async () => {
      const vaultRel = '.unidataset/datasets/tables/__probe_echo.json';
      const payload = JSON.stringify({ probe: Date.now(), salt: 'in-flight-echo' });
      const hash = db.recordInFlightWrite(vaultRel, payload);
      assert.strictEqual(hash.length, 8);
      assert.strictEqual(db.isSelfWriteEcho(vaultRel, payload), true);
      assert.strictEqual(db.isSelfWriteEcho(vaultRel, payload), false, '回声一次性消费');
      assert.strictEqual(db.isSelfWriteEcho(vaultRel, payload + '#modified'), false);
    });
  });

  describe('gateway.agents.*', () => {
    it('dispatch → getStatus → getTelemetry → terminate 全生命周期', async () => {
      const dispatched = await client.agents.dispatch({
        typeName: 'UnionAgent',
        objective: '重构 UniGateway 中间件链',
      });
      assert.ok(dispatched.agentId.startsWith('agent_unionagent_'));
      assert.ok(dispatched.taskId.startsWith('task_agent_'));
      assert.strictEqual(dispatched.status, 'BUSY');

      const status = await client.agents.getStatus({ agentId: dispatched.agentId });
      assert.strictEqual(status.exists, true);
      assert.strictEqual(status.status, 'BUSY');
      assert.strictEqual(status.currentObjective, '重构 UniGateway 中间件链');

      const telemetry = await client.agents.getTelemetry({ agentId: dispatched.agentId });
      assert.strictEqual(telemetry.sessions!.length, 1);
      const session = telemetry.sessions![0]!;
      assert.strictEqual(session.agentId, dispatched.agentId);
      assert.strictEqual(session.agentTypeName, 'UnionAgent');
      assert.ok(session.totalTokens.total > 0);
      assert.ok(Array.isArray(session.fileChanges));

      const globalView = await client.agents.getTelemetry({});
      assert.ok(globalView.global!.totalSessionCount >= 1);
      assert.ok(globalView.sessions!.length >= 1);

      const terminated = await client.agents.terminate({ agentId: dispatched.agentId });
      assert.strictEqual(terminated.ok, true);
      const after = await client.agents.getStatus({ agentId: dispatched.agentId });
      assert.strictEqual(after.status, 'TERMINATED');

      assert.strictEqual((await client.agents.terminate({ agentId: 'agent_不存在' })).ok, false);
    });

    it('dispatch 未声明类型 → INVALID_PARAMS', async () => {
      await assert.rejects(
        client.agents.dispatch({ typeName: 'GhostWorker' }),
        (e: unknown) => e instanceof GatewayClientError && e.code === 'INVALID_PARAMS'
      );
    });
  });

  describe('gateway.pointer.*', () => {
    it('注册 → 离线快照解析 → 自愈定位 → 重命名后再次自愈', async () => {
      const target = createMindMapNode({ id: 'node_target', text: '目标节点' });
      const doc = createMindMapDocument({
        name: '指针验证',
        root: createMindMapNode({ text: '指针验证', children: [target] }),
      });
      await vault.writeMap('指针验证.um', doc);

      const pointer = fromMapNode(doc.id, 'node_target', doc.name, '目标节点');
      const registered = await client.pointer.register({ pointer });
      assert.strictEqual(registered.uri, pointer.uri);
      assert.strictEqual(registered.registered, true);

      const offline = await client.pointer.resolve({ uri: pointer.uri });
      assert.strictEqual(offline.status, 'offline');
      assert.strictEqual(offline.source, 'snapshot');

      const healedOnce = await client.pointer.selfHeal({ uri: pointer.uri });
      assert.strictEqual(healedOnce.healed, true);
      assert.strictEqual(healedOnce.strategy, 'map-node-rediscovery');
      assert.strictEqual(healedOnce.target!.status, 'resolved');
      assert.strictEqual(
        (healedOnce.target!.data as { file: string }).file,
        '指针验证.um'
      );

      // 物理重命名后锚点失效 → 再次自愈定位到新文件
      await vault.renameMap('指针验证.um', '指针验证改名');
      const stale = await client.pointer.resolve({ uri: pointer.uri });
      assert.notStrictEqual(stale.status, 'resolved');

      const healedTwice = await client.pointer.selfHeal({ uri: pointer.uri });
      assert.strictEqual(healedTwice.healed, true);
      assert.strictEqual(healedTwice.target!.status, 'resolved');
      assert.strictEqual(
        (healedTwice.target!.data as { file: string }).file,
        '指针验证改名.um'
      );
    });

    it('数据表指针：实时解析命中 + 标题重定位自愈', async () => {
      const item = makeTableItem({
        id: 'metrics_v1',
        title: '指标表',
        columns: [{ key: 'status', label: '状态' }],
        rows: [{ id: 'r1', cells: { status: 'todo' } }],
      });
      await db.saveTable(item);

      const live = fromTableCell('metrics_v1', '指标表', 'r1:status', 'todo');
      const resolved = await client.pointer.resolve({ uri: live.uri });
      assert.strictEqual(resolved.status, 'resolved');
      assert.strictEqual(resolved.source, 'vault');
      assert.strictEqual(resolved.data, 'todo');

      const stale = fromTableCell('metrics_过期', '指标表', 'r1:status', 'todo');
      await client.pointer.register({ pointer: stale });
      const healed = await client.pointer.selfHeal({ uri: stale.uri });
      assert.strictEqual(healed.healed, true);
      assert.strictEqual(healed.strategy, 'table-dataset-relocated');
      assert.strictEqual(healed.pointer!.uri, live.uri);
      assert.strictEqual(healed.target!.status, 'resolved');
    });

    it('非法 URI → INVALID_PARAMS', async () => {
      await assert.rejects(
        client.pointer.resolve({ uri: 'ftp://不是指针' }),
        (e: unknown) => e instanceof GatewayClientError && e.code === 'INVALID_PARAMS'
      );
    });
  });

  describe('gateway.cache.*', () => {
    it('set/get/过期/getStats/invalidate', async () => {
      await client.cache.set({ key: 'gw:konfig', value: { mode: 'direct' }, ttlMs: 80 });
      const hit = await client.cache.get({ key: 'gw:konfig' });
      assert.strictEqual(hit.found, true);
      assert.deepStrictEqual(hit.value, { mode: 'direct' });

      await client.cache.set({ key: 'gw:stab', value: 42 });
      const stable = await client.cache.get({ key: 'gw:stab' });
      assert.strictEqual(stable.found, true);

      const stats = await client.cache.getStats();
      assert.strictEqual(stats.size, 2);
      assert.strictEqual(stats.hits, 2);
      assert.ok(stats.hitRate > 0 && stats.hitRate <= 1);

      await new Promise((r) => setTimeout(r, 120));
      const expired = await client.cache.get({ key: 'gw:konfig' });
      assert.strictEqual(expired.found, false, 'TTL 过期后应未命中');

      const removed = await client.cache.invalidate({ prefix: 'gw:' });
      assert.strictEqual(removed.removed, 1);
      const afterInvalidate = await client.cache.getStats();
      assert.strictEqual(afterInvalidate.size, 0);
    });
  });

  describe('统一错误处理 / 鉴权 / 审计', () => {
    it('未注册方法与缺失文件 → 结构化错误码', async () => {
      await assert.rejects(
        client.call('vault', 'nope', {}),
        (e: unknown) => e instanceof GatewayClientError && e.code === 'METHOD_NOT_FOUND'
      );
      await assert.rejects(
        client.vault.read({ file: '不存在的导图.um' }),
        (e: unknown) => e instanceof GatewayClientError && e.code === 'NOT_FOUND'
      );

      const malformed = await gateway.handle({ ns: '', method: '' });
      assert.strictEqual(malformed.ok, false);
      assert.strictEqual(malformed.error!.code, 'INVALID_PARAMS');
      assert.ok(malformed.durationMs >= 0);
    });

    it('鉴权中间件：无令牌拒绝、正确令牌放行、审计留痕', async () => {
      const authGateway = await UniGateway.createDefault({
        vaultRoot: tmpRoot,
        auth: { tokens: ['secret-token'], required: true },
      });
      try {
        const bare = UniGatewayClient.direct(authGateway);
        await assert.rejects(
          bare.cache.getStats(),
          (e: unknown) => e instanceof GatewayClientError && e.code === 'UNAUTHORIZED'
        );

        const authed = new UniGatewayClient(
          (req) => authGateway.handle(req),
          { token: 'secret-token', client: 'auth-test' }
        );
        const stats = await authed.cache.getStats();
        assert.ok(typeof stats.size === 'number');

        const audit = authGateway.getAuditLog();
        assert.ok(audit.length >= 2);
        const denied = audit.find((a) => a.errorCode === 'UNAUTHORIZED');
        assert.ok(denied, '审计应记录被拒请求');
        assert.strictEqual(denied!.client, undefined);
        const allowed = audit.find((a) => a.ok && a.client === 'auth-test');
        assert.ok(allowed, '审计应记录成功请求');
      } finally {
        await authGateway.dispose();
      }
    });

    it('自定义中间件洋葱链与 ctx.result 透传', async () => {
      const probe = new UniGateway({ services: {} });
      const order: string[] = [];
      probe
        .use(async (_ctx, next) => {
          order.push('mw-a:before');
          await next();
          order.push('mw-a:after');
        })
        .registerMethod('probe', 'echo', (params) => ({ echo: params.v ?? null }));
      probe.use(async (_ctx, next) => {
        order.push('mw-b:before');
        await next();
        order.push('mw-b:after');
      });

      const res = await probe.handle({ ns: 'probe', method: 'echo', params: { v: 7 } });
      assert.strictEqual(res.ok, true);
      assert.deepStrictEqual(res.result, { echo: 7 });
      assert.deepStrictEqual(order, [
        'mw-a:before',
        'mw-b:before',
        'mw-b:after',
        'mw-a:after',
      ]);
    });
  });

  describe('跨进程 IPC 模式与进程级单例', () => {
    it('JSON 线格式 IPC 桥：请求响应无损透传', async () => {
      const bridge = createIpcBridge(gateway);
      const ipcClient = new UniGatewayClient(bridge.clientTransport, { client: 'ipc-test' });

      const viaIpc = await ipcClient.vault.list({});
      const viaDirect = await client.vault.list({});
      assert.deepStrictEqual(viaIpc, viaDirect);

      const wrapper = await ipcClient.vault.read({ file: '新架构.um' });
      assert.strictEqual(wrapper.document.name, '新架构');

      await assert.rejects(
        ipcClient.call('db', 'unknown', {}),
        (e: unknown) => e instanceof GatewayClientError && e.code === 'METHOD_NOT_FOUND'
      );

      const archived = await ipcClient.db.archiveMemory({ id: 'mem_不存在' });
      assert.strictEqual(archived.ok, false);
      bridge.dispose();
    });

    it('进程级共享单例：UniGatewayClient.shared() Direct 直连', async () => {
      setSharedGateway(gateway);
      const sharedClient = UniGatewayClient.shared({ client: 'shared-test' });
      const maps = await sharedClient.vault.list({});
      assert.ok(Array.isArray(maps) && maps.length >= 1);

      const audit = gateway.getAuditLog();
      assert.ok(audit.some((a) => a.client === 'shared-test'));
      resetSharedGateway();
    });
  });
});
