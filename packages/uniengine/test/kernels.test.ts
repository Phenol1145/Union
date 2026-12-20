import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DbKernel,
  PointerKernel,
  VaultKernel,
  WebKernel,
  WebKernelError,
  createEngineKernels,
  UniGateway,
  UniGatewayClient,
} from '../dist/index.js';
import type { CypherNodeValue, CypherEdgeValue } from '../dist/index.js';

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Union Engine Phase 1 — 四大 Kernel 单元测试', () => {
  describe('DB Kernel（SQL + openCypher 子集双范式引擎）', () => {
    it('持久化文件启用 WAL 与 foreign_keys，并支持事务回滚与嵌套保存点', () => {
      const dir = makeTmpDir('uni-db-kernel-');
      const dbFile = path.join(dir, 'test.db');
      const db = new DbKernel({ path: dbFile });
      try {
        const wal = db.sqlQuery<{ journal_mode: string }>('PRAGMA journal_mode;');
        assert.equal(wal[0].journal_mode.toLowerCase(), 'wal');
        const fk = db.sqlQuery<{ foreign_keys: number }>('PRAGMA foreign_keys;');
        assert.equal(Number(fk[0].foreign_keys), 1);

        const now = Date.now();
        // 外层事务回滚验证
        assert.throws(() => {
          db.transaction(() => {
            db.sqlExec(
              `INSERT INTO nodes (id, kind, label, props_json, content_hash, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
              ['ptr:rollback', 'atom', 'will-rollback', '{}', null, now, now]
            );
            throw new Error('force rollback');
          });
        }, /force rollback/);

        const afterRollback = db.sqlQuery('SELECT id FROM nodes WHERE id = ?', ['ptr:rollback']);
        assert.equal(afterRollback.length, 0);

        // 嵌套事务：内层回滚不影响外层提交
        db.transaction(() => {
          db.sqlExec(
            `INSERT INTO nodes (id, kind, label, props_json, content_hash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            ['ptr:outer', 'atom', 'outer', '{}', null, now, now]
          );
          try {
            db.transaction(() => {
              db.sqlExec(
                `INSERT INTO nodes (id, kind, label, props_json, content_hash, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                ['ptr:inner', 'atom', 'inner', '{}', null, now, now]
              );
              throw new Error('inner fail');
            });
          } catch {
            // swallow inner rollback
          }
        });

        assert.equal(db.sqlQuery('SELECT id FROM nodes WHERE id = ?', ['ptr:outer']).length, 1);
        assert.equal(db.sqlQuery('SELECT id FROM nodes WHERE id = ?', ['ptr:inner']).length, 0);

        // kv_meta 读写
        db.setMeta('schema_version', { v: 1 });
        assert.deepEqual(db.getMeta('schema_version'), { v: 1 });
      } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('openCypher：支持节点模式、单跳正反无向边、变长路径环路保护、WHERE/ORDER BY/LIMIT', () => {
      const db = new DbKernel({ path: ':memory:' });
      try {
        const now = Date.now();
        const insertNode = (id: string, kind: string, label: string, props: Record<string, unknown> = {}) => {
          db.sqlExec(
            `INSERT INTO nodes (id, kind, label, props_json, content_hash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [id, kind, label, JSON.stringify(props), null, now, now]
          );
        };
        const insertEdge = (id: string, src: string, dst: string, rel: string, orderIndex = 0) => {
          db.sqlExec(
            `INSERT INTO edges (id, src_id, dst_id, rel_type, order_index, props_json, scope_pointer_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, src, dst, rel, orderIndex, '{}', null, now]
          );
        };

        insertNode('n1', 'folder', 'Root Folder', { priority: 1 });
        insertNode('n2', 'folder', 'Sub Folder', { priority: 2 });
        insertNode('n3', 'note', 'Alpha Note', { tag: 'research' });
        insertNode('n4', 'note', 'Beta Note', { tag: 'draft' });

        insertEdge('e1', 'n1', 'n2', 'CONTAINS', 0);
        insertEdge('e2', 'n2', 'n3', 'CONTAINS', 0);
        insertEdge('e3', 'n2', 'n4', 'CONTAINS', 1);
        // 普通语义环边：n3 <-> n4
        insertEdge('e4', 'n3', 'n4', 'CITES', 0);
        insertEdge('e5', 'n4', 'n3', 'CITES', 0);

        // 1. 节点模式 + 标签 + 内联属性 + WHERE + ORDER BY + LIMIT
        const notes = db.cypher<{ id: string; label: string; props: Record<string, unknown> }>(
          `MATCH (n:note) WHERE n.label CONTAINS $kw AND n.id <> $excl RETURN n.id AS id, n.label AS label, n.props AS props ORDER BY n.label ASC LIMIT 5`,
          { kw: 'Note', excl: 'none' }
        );
        assert.equal(notes.length, 2);
        assert.equal(notes[0].id, 'n3');
        assert.equal(notes[0].props.tag, 'research');
        assert.equal(notes[1].id, 'n4');

        // 2. 单跳正向边 + 返回完整节点和边对象
        const outRows = db.cypher<{ a: CypherNodeValue; r: CypherEdgeValue; bLabel: string }>(
          `MATCH (a {id: $rootId})-[r:CONTAINS]->(b) RETURN a, r, b.label AS bLabel`,
          { rootId: 'n1' }
        );
        assert.equal(outRows.length, 1);
        assert.equal(outRows[0].a.id, 'n1');
        assert.equal(outRows[0].r.relType, 'CONTAINS');
        assert.equal(outRows[0].bLabel, 'Sub Folder');

        // 3. 单跳反向边
        const inRows = db.cypher<{ parentId: string }>(
          `MATCH (child {id: $cid})<-[:CONTAINS]-(parent) RETURN parent.id AS parentId`,
          { cid: 'n3' }
        );
        assert.deepEqual(inRows.map((x) => x.parentId), ['n2']);

        // 4. 无向边
        const bothRows = db.cypher<{ peerId: string }>(
          `MATCH (x {id: $id})-[:CONTAINS]-(peer) RETURN peer.id AS peerId ORDER BY peer.id ASC`,
          { id: 'n2' }
        );
        assert.deepEqual(bothRows.map((x) => x.peerId), ['n1', 'n3', 'n4']);

        // 5. 变长路径 *1..5
        const descendants = db.cypher<{ dstId: string }>(
          `MATCH (a {id: 'n1'})-[:CONTAINS*1..5]->(b) RETURN DISTINCT b.id AS dstId ORDER BY b.id ASC`
        );
        assert.deepEqual(descendants.map((x) => x.dstId), ['n2', 'n3', 'n4']);

        // 6. 有环图上的变长路径 * 必须因环路保护正常终止
        const cyclic = db.cypher<{ dstId: string }>(
          `MATCH (a {id: 'n3'})-[:CITES*]->(b) RETURN DISTINCT b.id AS dstId ORDER BY b.id ASC`
        );
        assert.deepEqual(cyclic.map((x) => x.dstId), ['n4']);
      } finally {
        db.close();
      }
    });
  });

  describe('Pointer Kernel（全局寻址、compose/decompose、复用溯源与 DAG 环检测）', () => {
    it('支持 compose/decompose 单层与递归、跨结构复用 whereUsed/ancestors 及 DAG 环路拦截', () => {
      const db = new DbKernel({ path: ':memory:' });
      const pointer = new PointerKernel(db);
      try {
        const quoteAtom = pointer.createAtom({
          kind: 'quote.excerpt',
          label: 'Attention Is All You Need §3.2',
          alias: 'quote://vaswani2017#s3.2',
          props: { page: 4 },
        });
        assert.ok(quoteAtom.id.startsWith('ptr:'));
        assert.equal(pointer.resolve('quote://vaswani2017#s3.2')?.id, quoteAtom.id);

        const conceptAtom = pointer.createAtom({
          kind: 'map.node',
          label: 'Scaled Dot-Product Attention',
        });

        // 同一底层 quoteAtom 同时被 map 和 card 两个上层结构复用
        const mapDoc = pointer.compose({
          kind: 'map.document',
          label: 'Transformer Architecture Map',
          alias: 'map://transformer',
          members: [
            { id: conceptAtom.id, orderIndex: 0 },
            { id: 'quote://vaswani2017#s3.2', orderIndex: 1 },
          ],
          internalEdges: [
            { src: conceptAtom.id, dst: quoteAtom.id, relType: 'SUPPORTED_BY', props: { weight: 1 } },
          ],
        });

        const flashCard = pointer.compose({
          kind: 'card.note',
          label: 'What is Scaled Dot-Product Attention?',
          members: [quoteAtom.id],
        });

        // 更高层级：学习专题同时组合了 mapDoc 与 flashCard
        const studyPack = pointer.compose({
          kind: 'study.pack',
          label: 'Deep Learning Reading Pack',
          members: [mapDoc.id, flashCard.id],
        });

        // 单层 decompose
        const shallow = pointer.decompose(studyPack.id, { depth: 1 });
        assert.equal(shallow.members.length, 2);
        assert.equal(shallow.children, undefined);

        // 全递归 decompose
        const full = pointer.decompose(studyPack.id, { depth: 'full' });
        assert.equal(full.members.length, 2);
        assert.ok(full.children?.[mapDoc.id]);
        assert.equal(full.children![mapDoc.id].members.length, 2);
        assert.equal(full.children![mapDoc.id].members[0].node.id, conceptAtom.id);
        assert.equal(full.children![mapDoc.id].members[1].node.id, quoteAtom.id);
        assert.equal(full.children![mapDoc.id].internalEdges.length, 1);
        assert.equal(full.children![mapDoc.id].internalEdges[0].scopePointerId, mapDoc.id);

        // whereUsed（直接复用）与 ancestors（递归祖先）均通过 Cypher 命中
        const usedBy = pointer.whereUsed(quoteAtom.id);
        assert.deepEqual(
          usedBy.map((n) => n.id).sort(),
          [mapDoc.id, flashCard.id].sort()
        );

        const ancs = pointer.ancestors(quoteAtom.id);
        assert.deepEqual(
          ancs.map((n) => n.id).sort(),
          [mapDoc.id, flashCard.id, studyPack.id].sort()
        );

        // DAG 环检测：试图让底层 quoteAtom CONTAINS 顶层 studyPack 必须抛出环路冲突
        assert.throws(() => {
          pointer.compose({
            existingId: quoteAtom.id,
            kind: quoteAtom.kind,
            label: quoteAtom.label,
            members: [studyPack.id],
          });
        }, /DAG 环路冲突/);

        // 自包含也必须拒绝
        assert.throws(() => {
          pointer.compose({
            existingId: mapDoc.id,
            kind: mapDoc.kind,
            label: mapDoc.label,
            members: [mapDoc.id],
          });
        }, /DAG 环路冲突/);

        // 但普通语义边 link 允许成环
        const e1 = pointer.link(mapDoc.id, flashCard.id, 'RELATES_TO');
        const e2 = pointer.link(flashCard.id, mapDoc.id, 'RELATES_TO');
        assert.equal(e1.relType, 'RELATES_TO');
        assert.equal(e2.relType, 'RELATES_TO');

        // 透传 SQL 与 Cypher
        const sqlCnt = pointer.querySql<{ cnt: number }>('SELECT COUNT(1) AS cnt FROM nodes');
        assert.equal(Number(sqlCnt[0].cnt), 5);
        const cypherRes = pointer.queryCypher<{ label: string }>(
          `MATCH (m {id: $id})-[:SUPPORTED_BY]->(q) RETURN q.label AS label`,
          { id: conceptAtom.id }
        );
        assert.equal(cypherRes[0].label, 'Attention Is All You Need §3.2');
      } finally {
        db.close();
      }
    });
  });

  describe('Vault Kernel（目录树同步、重命名自愈与文件内懒展开）', () => {
    it('目录树同步对齐、重命名后保持原 Pointer ID 与上层 compose 不断裂、文件内子图注册', () => {
      const vaultDir = makeTmpDir('uni-vault-kernel-');
      const kernels = createEngineKernels({ dbPath: ':memory:', vaultRoot: vaultDir });
      try {
        // 原子写入文件并构造目录树
        kernels.vault.writeTextAtomic('notes/intro.md', '# Introduction\nHello Union Kernel!');
        kernels.vault.writeTextAtomic('notes/sub/deep.md', '# Deep Note\nDetails here.');
        kernels.vault.writeTextAtomic('README.md', '# Vault Root');

        // 路径穿越防护
        assert.throws(() => kernels.vault.readText('../outside.txt'), /安全错误/);

        // 首次同步
        const sync1 = kernels.vault.syncVaultToPointers();
        assert.equal(sync1.filesSynced, 3);
        assert.equal(sync1.dirsSynced, 3); // root, notes, notes/sub
        assert.equal(sync1.healedRenames.length, 0);

        const introNode = kernels.pointer.resolve('vault://notes/intro.md');
        assert.ok(introNode);
        assert.equal(introNode.kind, 'vault.file');
        const originalIntroId = introNode.id;

        // 目录 decompose 校验
        const rootDecomp = kernels.pointer.decompose('vault://', { depth: 'full' });
        assert.equal(rootDecomp.root.kind, 'vault.dir');
        const notesDirNode = kernels.pointer.resolve('vault://notes');
        assert.ok(notesDirNode);
        assert.ok(rootDecomp.children?.[notesDirNode.id]);

        // 上层 compose 结构引用该文件 Pointer（模拟卡片/专题引用）
        const readingList = kernels.pointer.compose({
          kind: 'collection.reading',
          label: 'Core Reading List',
          members: [originalIntroId],
        });

        // 在磁盘上将 notes/intro.md 移动并重命名为 archive/intro-renamed.md（内容相同）
        fs.mkdirSync(path.join(vaultDir, 'archive'), { recursive: true });
        fs.renameSync(
          path.join(vaultDir, 'notes', 'intro.md'),
          path.join(vaultDir, 'archive', 'intro-renamed.md')
        );

        // 二次同步触发重命名自愈
        const sync2 = kernels.vault.syncVaultToPointers();
        assert.equal(sync2.healedRenames.length, 1);
        assert.equal(sync2.healedRenames[0].pointerId, originalIntroId);
        assert.equal(sync2.healedRenames[0].from, 'notes/intro.md');
        assert.equal(sync2.healedRenames[0].to, 'archive/intro-renamed.md');

        // 旧别名失效，新别名指向完全相同的原 Pointer ID
        assert.equal(kernels.pointer.resolve('vault://notes/intro.md'), null);
        const healedNode = kernels.pointer.resolve('vault://archive/intro-renamed.md');
        assert.ok(healedNode);
        assert.equal(healedNode.id, originalIntroId);
        assert.equal(healedNode.label, 'intro-renamed.md');

        // 上层 readingList 的 compose 引用完好无损
        const listDecomp = kernels.pointer.decompose(readingList.id);
        assert.equal(listDecomp.members.length, 1);
        assert.equal(listDecomp.members[0].node.id, originalIntroId);
        assert.ok(
          kernels.pointer.whereUsed(originalIntroId).some((p) => p.id === readingList.id)
        );

        // 文件内懒展开：注册章节子图
        const subDecomp = kernels.vault.registerFileSubgraph(
          'vault://archive/intro-renamed.md',
          [
            { key: 'h1', kind: 'md.heading', label: 'Introduction', props: { level: 1 } },
            { key: 'p1', kind: 'md.paragraph', label: 'Hello Union Kernel!' },
          ],
          [{ src: 'h1', dst: 'p1', relType: 'FOLLOWED_BY' }]
        );
        assert.equal(subDecomp.root.id, originalIntroId);
        assert.equal(subDecomp.members.length, 2);
        assert.equal(subDecomp.internalEdges.length, 1);
        assert.equal(subDecomp.internalEdges[0].relType, 'FOLLOWED_BY');
      } finally {
        kernels.dispose();
        fs.rmSync(vaultDir, { recursive: true, force: true });
      }
    });
  });

  describe('Web Kernel（可注入 transport、超时、重试、策略拦截与 TTL 缓存）', () => {
    it('支持 getJson/postJson、TTL 缓存命中与 5xx 重试恢复', async () => {
      let callCount = 0;
      const web = new WebKernel({
        defaultRetries: 2,
        retryDelayMs: 5,
        cache: { enabled: true, defaultTtlMs: 5_000 },
        transport: async (url, init) => {
          callCount += 1;
          if (url.includes('/flaky') && callCount === 1) {
            return new Response('server busy', { status: 503 });
          }
          if (init?.method === 'POST') {
            return new Response(JSON.stringify({ echo: JSON.parse(String(init.body)) }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ ok: true, count: callCount }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      });

      // 首次请求 /flaky 503 后重试成功
      const r1 = await web.getJson<{ ok: boolean; count: number }>('https://api.example.com/flaky');
      assert.equal(r1.ok, true);
      assert.equal(r1.count, 2);

      // 再次 GET 命中缓存，transport 不被重复调用
      const r2 = await web.fetchRaw('https://api.example.com/flaky');
      assert.equal(r2.fromCache, true);
      assert.equal(callCount, 2);

      // POST 不走缓存
      const p1 = await web.postJson<{ echo: { x: number } }>('https://api.example.com/items', {
        x: 42,
      });
      assert.equal(p1.echo.x, 42);
      assert.equal(callCount, 3);
    });

    it('支持 AbortController 超时取消与域名白名单/策略钩子拦截', async () => {
      let transportHits = 0;
      const web = new WebKernel({
        allowedDomains: ['allowed.example.com'],
        policyHook: ({ parsedUrl }) => {
          if (parsedUrl.pathname.startsWith('/secret')) return false;
          return true;
        },
        transport: async (_url, init) => {
          transportHits += 1;
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          });
        },
      });

      // 白名单外域名直接拦截
      await assert.rejects(
        () => web.fetchRaw('https://evil.example.org/data'),
        (err: unknown) => err instanceof WebKernelError && err.code === 'POLICY_BLOCKED'
      );

      // 自定义 policyHook 拦截
      await assert.rejects(
        () => web.fetchRaw('https://allowed.example.com/secret/key'),
        (err: unknown) => err instanceof WebKernelError && err.code === 'POLICY_BLOCKED'
      );
      assert.equal(transportHits, 0);

      // 超时取消
      await assert.rejects(
        () => web.fetchRaw('https://allowed.example.com/slow', { timeoutMs: 25 }),
        (err: unknown) => err instanceof WebKernelError && err.code === 'TIMEOUT'
      );
      assert.equal(transportHits, 1);
    });
  });

  describe('Gateway 集成冒烟（pointer.* 与 vault.syncPointers）', () => {
    it('通过 UniGatewayClient 端到端调用 pointer.compose / decompose / whereUsed / cypher 与 vault.syncPointers', async () => {
      const vaultDir = makeTmpDir('uni-gw-kernels-');
      const gateway = await UniGateway.createDefault({
        vaultRoot: vaultDir,
        kernelsDbPath: ':memory:',
      });
      const client = UniGatewayClient.direct(gateway);
      try {
        // 网关初始化会生成 UniTime 样例。以初始化后的文件数为基线，验证只增加 hello.md。
        const baseline = await client.vault.syncPointers!();
        fs.writeFileSync(path.join(vaultDir, 'hello.md'), '# Hello Gateway Kernels\n', 'utf8');
        const syncRes = await client.vault.syncPointers!();
        assert.equal(syncRes.filesSynced, baseline.filesSynced + 1);

        const fileNode = await client.pointer.resolvePointer!({ idOrAlias: 'vault://hello.md' });
        assert.ok(fileNode);
        assert.equal(fileNode.kind, 'vault.file');

        // 创建原子并组合
        const atom = await client.pointer.createAtom!({
          kind: 'note.idea',
          label: 'Phase 1 Complete',
        });
        const bundle = await client.pointer.compose!({
          kind: 'workspace.bundle',
          label: 'Demo Bundle',
          members: [fileNode.id, atom.id],
          internalEdges: [{ src: atom.id, dst: fileNode.id, relType: 'DESCRIBES' }],
        });

        const decomp = await client.pointer.decompose!({ idOrAlias: bundle.id });
        assert.equal(decomp.members.length, 2);
        assert.equal(decomp.internalEdges.length, 1);

        const used = await client.pointer.whereUsed!({ idOrAlias: atom.id });
        assert.equal(used.length, 1);
        assert.equal(used[0].id, bundle.id);

        const cypherRows = await client.pointer.cypher!<{ label: string }>({
          query: `MATCH (a {id: $id})-[:DESCRIBES]->(f) RETURN f.label AS label`,
          params: { id: atom.id },
        });
        assert.equal(cypherRows[0].label, 'hello.md');

        // DAG 环检测经 Gateway 返回 CONFLICT 错误码
        const cycleResp = await client.request('pointer', 'compose', {
          existingId: atom.id,
          kind: atom.kind,
          label: atom.label,
          members: [bundle.id],
        });
        assert.equal(cycleResp.ok, false);
        assert.equal(cycleResp.error?.code, 'CONFLICT');
      } finally {
        await gateway.dispose();
        fs.rmSync(vaultDir, { recursive: true, force: true });
      }
    });
  });
});
