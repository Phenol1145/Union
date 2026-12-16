import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ALL_POLYMORPHIC_PROJECTIONS,
  ProductExportService,
  UniGateway,
  UniGatewayClient,
  createEngineKernels,
  listAvailableProjections,
  projectPointer,
  resolveDefaultMaterialsRoot,
  resolveDefaultProductRoot,
  resolveInstanceDirectories,
  sha256Hex,
} from '../dist/index.js';
import { startUniEngineServer } from '../dist/gateway/server.js';
import { GatewayRemoteClient } from '../../gateway-client/dist/index.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Track 1A — Workspace / Product 目录分离、多态投影与静态固化导出', () => {
  describe('1. resolveInstanceDirectories & resolveDefaultMaterialsRoot / resolveDefaultProductRoot', () => {
    it('默认派生 <workspace>-materials / <workspace>-product 且兼容 vaultRoot 别名与根目录兜底', () => {
      const ws = path.join(os.tmpdir(), 'ws-alpha');
      assert.equal(resolveDefaultMaterialsRoot(ws), path.join(os.tmpdir(), 'ws-alpha-materials'));
      assert.equal(resolveDefaultMaterialsRoot('/'), '/unimap-materials');
      assert.equal(resolveDefaultProductRoot(ws), path.join(os.tmpdir(), 'ws-alpha-product'));
      assert.equal(resolveDefaultProductRoot('/'), '/unimap-product');

      const d1 = resolveInstanceDirectories({ workspaceRoot: ws });
      assert.equal(d1.workspaceRoot, path.resolve(ws));
      assert.equal(d1.vaultRoot, path.resolve(ws));
      assert.equal(d1.materialsRoot, path.resolve(`${ws}-materials`));
      assert.equal(d1.productRoot, path.resolve(`${ws}-product`));
      assert.equal(d1.materialsIgnoreRelPath, null);
      assert.equal(d1.productIgnoreRelPath, null);

      const d2 = resolveInstanceDirectories({ vaultRoot: ws });
      assert.deepEqual(d2, d1);

      const d3 = resolveInstanceDirectories({ workspaceRoot: ws, vaultRoot: ws });
      assert.deepEqual(d3, d1);
    });

    it('互斥守卫：拒绝冲突别名、两两重合与任意非法嵌套关系', () => {
      const ws = path.join(os.tmpdir(), 'ws-one');
      const other = path.join(os.tmpdir(), 'ws-two');

      assert.throws(() => {
        resolveInstanceDirectories({ workspaceRoot: ws, vaultRoot: other });
      }, /冲突/);

      assert.throws(() => {
        resolveInstanceDirectories({ workspaceRoot: ws, materialsRoot: ws });
      }, /不能为同一目录/);

      assert.throws(() => {
        resolveInstanceDirectories({ workspaceRoot: ws, productRoot: ws });
      }, /不能为同一目录/);

      assert.throws(() => {
        resolveInstanceDirectories({ workspaceRoot: ws, materialsRoot: other, productRoot: other });
      }, /不能为同一目录/);

      assert.throws(() => {
        resolveInstanceDirectories({
          workspaceRoot: path.join(ws, 'sub', 'workspace'),
          materialsRoot: ws,
        });
      }, /不能位于 materialsRoot/);

      assert.throws(() => {
        resolveInstanceDirectories({
          workspaceRoot: path.join(ws, 'sub', 'workspace'),
          productRoot: ws,
        });
      }, /不能位于 productRoot/);

      assert.throws(() => {
        resolveInstanceDirectories({
          workspaceRoot: ws,
          materialsRoot: other,
          productRoot: path.join(other, 'nested-prod'),
        });
      }, /不能互相嵌套/);

      assert.throws(() => {
        resolveInstanceDirectories({
          workspaceRoot: ws,
          materialsRoot: path.join(other, 'nested-mat'),
          productRoot: other,
        });
      }, /不能互相嵌套/);
    });

    it('materialsRoot / productRoot 位于 workspaceRoot 内部时分别计算 POSIX IgnoreRelPath', () => {
      const ws = path.join(os.tmpdir(), 'ws-nested');
      const mat = path.join(ws, 'raw', 'materials');
      const prod = path.join(ws, 'dist', 'products');
      const dirs = resolveInstanceDirectories({
        workspaceRoot: ws,
        materialsRoot: mat,
        productRoot: prod,
      });
      assert.equal(dirs.materialsIgnoreRelPath, 'raw/materials');
      assert.equal(dirs.productIgnoreRelPath, 'dist/products');
    });
  });

  describe('2. VaultKernel 硬忽略 productRoot（永不进入 Pointer Kernel 索引）', () => {
    it('syncVaultToPointers 即使 replaceDefaultIgnore=true 也强制忽略 extraIgnore', () => {
      const ws = makeTmpDir('uni-hard-ignore-ws-');
      try {
        const prod = path.join(ws, 'exports', 'products');
        const dirs = resolveInstanceDirectories({ workspaceRoot: ws, productRoot: prod });
        fs.mkdirSync(path.join(ws, 'notes'), { recursive: true });
        fs.writeFileSync(path.join(ws, 'notes', 'truth.md'), '# Truth\n', 'utf8');
        fs.mkdirSync(prod, { recursive: true });
        fs.writeFileSync(path.join(prod, 'baked-artifact.md'), '# Baked\n', 'utf8');
        fs.mkdirSync(path.join(prod, 'nested'), { recursive: true });
        fs.writeFileSync(path.join(prod, 'nested', 'deep.html'), '<h1>Hi</h1>', 'utf8');

        const kernels = createEngineKernels({
          dbPath: ':memory:',
          workspaceRoot: dirs.workspaceRoot,
          vaultExtraIgnore: dirs.productIgnoreRelPath ? [dirs.productIgnoreRelPath] : [],
        });

        try {
          const sync1 = kernels.vault.syncVaultToPointers();
          assert.equal(sync1.filesSynced, 1);
          assert.ok(kernels.pointer.resolve('vault://notes/truth.md'));
          assert.equal(kernels.pointer.resolve('vault://exports/products/baked-artifact.md'), null);
          assert.equal(kernels.pointer.resolve('vault://exports/products/nested/deep.html'), null);

          // 即使调用方传 replaceDefaultIgnore: true，硬忽略依然生效
          const sync2 = kernels.vault.syncVaultToPointers({
            replaceDefaultIgnore: true,
            ignore: [],
          });
          assert.equal(sync2.filesSynced, 1);
          assert.equal(kernels.pointer.resolve('vault://exports/products/baked-artifact.md'), null);
        } finally {
          kernels.dispose();
        }
      } finally {
        fs.rmSync(ws, { recursive: true, force: true });
      }
    });
  });

  describe('3. 多态投影引擎（projection.ts，零裸 node:fs 且纯只读不写库）', () => {
    it('projection.ts 源码严禁导入 node:fs', () => {
      const srcPath = path.resolve(
        path.dirname(new URL(import.meta.url).pathname),
        '../src/kernels/pointer/projection.ts'
      );
      const src = fs.readFileSync(srcPath, 'utf8');
      assert.equal(/from\s+['"](?:node:)?fs(?:\/promises)?['"]/.test(src), false);
    });

    it('支持多种 Pointer 类型多态投影，且投影期间底层节点/边与时间字段零变更', () => {
      const ws = makeTmpDir('uni-proj-ws-');
      try {
        fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
        fs.writeFileSync(
          path.join(ws, 'src', 'hello.ts'),
          'export function greet(name: string): string {\n  return `hi ${name}`;\n}\n',
          'utf8'
        );
        const kernels = createEngineKernels({ dbPath: ':memory:', vaultRoot: ws });
        try {
          const syncRes = kernels.vault.syncVaultToPointers();
          const codeNode = kernels.pointer.resolve('vault://src/hello.ts')!;
          assert.ok(codeNode);

          const paper = kernels.pointer.createAtom({
            kind: 'quote.paper',
            label: 'Attention Is All You Need',
            props: {
              title: 'Attention Is All You Need',
              authors: ['Ashish Vaswani', 'Noam Shazeer'],
              year: 2017,
              venue: 'NeurIPS',
              doi: '10.5555/3295222.3295349',
              citeKey: 'vaswani2017attention',
            },
          });
          const excerpt = kernels.pointer.createAtom({
            kind: 'quote.excerpt',
            label: 'Self-attention quote',
            props: {
              quoteText: 'Attention is all you need.',
              page: '2',
              note: 'Core claim',
            },
          });
          kernels.pointer.compose({
            existingId: paper.id,
            kind: 'quote.paper',
            label: paper.label,
            members: [excerpt.id],
          });

          const cardNode = kernels.pointer.createAtom({
            kind: 'card.note',
            label: 'FSRS Card',
            props: {
              front: 'What is a Pointer ID?',
              back: 'Immutable ptr:<ULID> identifier.',
              tags: ['union', 'kernel'],
            },
          });

          const tableNode = kernels.pointer.createAtom({
            kind: 'dataset.table',
            label: 'Metrics',
            props: {
              header: ['Metric', 'Value'],
              rows: [
                ['Latency', '2ms'],
                ['Throughput', '500/s'],
              ],
            },
          });

          const nodeCountBefore = Number(
            kernels.db.sqlQuery<{ cnt: number }>('SELECT COUNT(1) AS cnt FROM nodes')[0].cnt
          );
          const edgeCountBefore = Number(
            kernels.db.sqlQuery<{ cnt: number }>('SELECT COUNT(1) AS cnt FROM edges')[0].cnt
          );

          // 1) 代码文件 vault.file -> available 含 code
          const codeAvail = listAvailableProjections(kernels.pointer, codeNode.id);
          assert.ok(codeAvail.available.includes('code'));
          const codeProj = projectPointer(kernels.pointer, codeNode.id, 'code', {}, { vault: kernels.vault });
          assert.equal(codeProj.projection, 'code');
          assert.match(codeProj.markdown, /```ts/);
          assert.match(codeProj.markdown, /export function greet/);

          // 2) 目录 vault.dir -> 默认 tree，支持 graph 与 table
          const dirAvail = listAvailableProjections(kernels.pointer, syncRes.rootPointerId);
          assert.equal(dirAvail.defaultProjection, 'tree');
          assert.ok(dirAvail.available.includes('graph'));
          const graphProj = projectPointer(kernels.pointer, syncRes.rootPointerId, 'graph');
          assert.match(graphProj.markdown, /flowchart TD/);

          // 3) 摘录/论文 quote.* -> 默认 citation
          const excAvail = listAvailableProjections(kernels.pointer, excerpt.id);
          assert.equal(excAvail.defaultProjection, 'citation');
          const citProj = projectPointer(kernels.pointer, excerpt.id);
          assert.match(citProj.markdown, /Attention is all you need\./);
          assert.match(citProj.markdown, /Vaswani/);

          // 4) 卡片 card.* -> 默认 cards
          const cardAvail = listAvailableProjections(kernels.pointer, cardNode.id);
          assert.equal(cardAvail.defaultProjection, 'cards');
          const cardProj = projectPointer(kernels.pointer, cardNode.id, 'cards');
          assert.match(cardProj.markdown, /What is a Pointer ID\?/);

          // 5) 表格 dataset.table -> 默认 table
          const tblAvail = listAvailableProjections(kernels.pointer, tableNode.id);
          assert.equal(tblAvail.defaultProjection, 'table');
          const tblProj = projectPointer(kernels.pointer, tableNode.id, 'table');
          assert.match(tblProj.markdown, /\| Metric \| Value \|/);

          // 6) 遍历全部 9 种投影模态并断言无彩色 Emoji
          for (const mode of ALL_POLYMORPHIC_PROJECTIONS) {
            const res = projectPointer(kernels.pointer, syncRes.rootPointerId, mode, {}, { vault: kernels.vault });
            assert.equal(res.projection, mode);
            assert.equal(EMOJI_RE.test(res.markdown), false);
            assert.equal(EMOJI_RE.test(res.summaryText), false);
          }

          // 验证底层真相源零变更
          const nodeCountAfter = Number(
            kernels.db.sqlQuery<{ cnt: number }>('SELECT COUNT(1) AS cnt FROM nodes')[0].cnt
          );
          const edgeCountAfter = Number(
            kernels.db.sqlQuery<{ cnt: number }>('SELECT COUNT(1) AS cnt FROM edges')[0].cnt
          );
          assert.equal(nodeCountAfter, nodeCountBefore);
          assert.equal(edgeCountAfter, edgeCountBefore);
        } finally {
          kernels.dispose();
        }
      } finally {
        fs.rmSync(ws, { recursive: true, force: true });
      }
    });
  });

  describe('4. ProductExportService & product.bake 固化边界', () => {
    it('bake 不增加 kernel 节点数，且产物在 nested productRoot 场景下也不被 syncVaultToPointers 索引', async () => {
      const ws = makeTmpDir('uni-bake-ws-');
      const prod = path.join(ws, 'out-products');
      try {
        const dirs = resolveInstanceDirectories({ workspaceRoot: ws, productRoot: prod });
        const kernels = createEngineKernels({
          dbPath: ':memory:',
          workspaceRoot: dirs.workspaceRoot,
          vaultExtraIgnore: dirs.productIgnoreRelPath ? [dirs.productIgnoreRelPath] : [],
        });
        const product = new ProductExportService({
          workspaceRoot: dirs.workspaceRoot,
          productRoot: dirs.productRoot,
        });

        try {
          const atom = kernels.pointer.createAtom({
            kind: 'quote.excerpt',
            label: 'Key Finding',
            alias: 'quote://key-1',
            props: { quoteText: 'Polymorphism preserves source invariants.', page: '4' },
          });

          const countBefore = Number(
            kernels.db.sqlQuery<{ cnt: number }>('SELECT COUNT(1) AS cnt FROM nodes')[0].cnt
          );

          // 1) pointer bake + manifest
          const bakedPtr = await product.bake(
            {
              targetType: 'pointer',
              idOrAlias: 'quote://key-1',
              projection: 'citation',
              format: 'markdown',
              outRelPath: 'reports/key-finding.md',
              writeManifest: true,
            },
            { kernels }
          );
          assert.equal(bakedPtr.outRelPath, 'reports/key-finding.md');
          assert.equal(bakedPtr.manifest.contentHash, sha256Hex(bakedPtr.content));
          assert.equal(bakedPtr.manifest.resolvedRefsCount, 1);
          assert.match(bakedPtr.content, /Polymorphism preserves source invariants\./);
          assert.ok(fs.existsSync(path.join(prod, 'reports', 'key-finding.md.manifest.json')));

          // 2) unimap_doc bake（含已解析与未解析 pointerRef）
          const doc = {
            id: 'map-bake-1',
            name: 'Baked Briefing',
            layout: 'mind' as const,
            theme: 'fresh' as const,
            createdAt: Date.now(),
            updatedAt: Date.now(),
            version: '1.0.0',
            root: {
              id: 'r',
              text: 'Briefing',
              isExpanded: true,
              children: [
                {
                  id: 'c1',
                  text: 'Evidence',
                  isExpanded: true,
                  data: { pointerRef: { idOrAlias: atom.id, projection: 'citation' } },
                  children: [],
                },
                {
                  id: 'c2',
                  text: 'Missing Ref',
                  isExpanded: true,
                  data: { pointerRef: 'ptr:DOES_NOT_EXIST' },
                  children: [],
                },
              ],
            },
          };

          const bakedMap = await product.bake(
            {
              targetType: 'unimap_doc',
              document: doc,
              format: 'html',
              outRelPath: 'briefing.html',
            },
            { kernels }
          );
          assert.equal(bakedMap.manifest.resolvedRefsCount, 1);
          assert.match(bakedMap.content, /<!DOCTYPE html>/);
          assert.match(bakedMap.content, /\[unresolved: ptr:DOES_NOT_EXIST\]/);

          // strict: true 时未解析指针应报错
          await assert.rejects(
            () =>
              product.bake(
                { targetType: 'unimap_doc', document: doc, strict: true },
                { kernels }
              ),
            /Pointer 不存在/
          );

          // 3) info / list / readText 与路径穿越拦截
          const info = product.info();
          assert.equal(info.exists, true);
          assert.equal(info.artifactCount, 3); // key-finding.md + manifest + briefing.html
          const rootEntries = product.list('');
          assert.deepEqual(
            rootEntries.map((e) => e.relPath),
            ['briefing.html', 'reports']
          );
          const readBack = product.readText('reports/key-finding.md');
          assert.equal(readBack.content, bakedPtr.content);
          assert.throws(() => product.readText('../escape.txt'), /安全错误/);

          // 4) Kernel 节点数未因 bake 改变，且 syncVaultToPointers 忽略 nested productRoot
          const countAfter = Number(
            kernels.db.sqlQuery<{ cnt: number }>('SELECT COUNT(1) AS cnt FROM nodes')[0].cnt
          );
          assert.equal(countAfter, countBefore);
          const syncRes = kernels.vault.syncVaultToPointers();
          assert.equal(syncRes.filesSynced, 0);
        } finally {
          kernels.dispose();
        }
      } finally {
        fs.rmSync(ws, { recursive: true, force: true });
      }
    });
  });

  describe('5. Gateway + HTTP /health + vault.switchVault 联动', () => {
    it('暴露 pointer.project / product.* RPC，/health 携带目录元信息，且 switchVault 联动更新 productRoot', async () => {
      const ws1 = makeTmpDir('uni-gw-ws1-');
      const ws2 = makeTmpDir('uni-gw-ws2-');
      const registryPath = path.join(ws1, '.test-registry.json');
      const running = await startUniEngineServer({
        host: '127.0.0.1',
        port: 0,
        workspaceRoot: ws1,
        kernelsDbPath: ':memory:',
        registryPath,
        isolated: true,
      });
      const remote = new GatewayRemoteClient({
        serverUrl: `http://127.0.0.1:${running.port}`,
        client: 'track1a-test',
      });
      const direct = UniGatewayClient.direct(running.gateway);

      try {
        const expectedMat1 = resolveDefaultMaterialsRoot(ws1);
        const expectedProd1 = resolveDefaultProductRoot(ws1);
        const health1 = await remote.ping();
        assert.equal(health1.vaultRoot, path.resolve(ws1));
        assert.equal(health1.workspaceRoot, path.resolve(ws1));
        assert.equal(health1.materialsRoot, expectedMat1);
        assert.equal(health1.productRoot, expectedProd1);

        const sInfo1 = await remote.server.info();
        assert.equal(sInfo1.materialsRoot, expectedMat1);
        assert.equal(sInfo1.workspaceRoot, path.resolve(ws1));
        assert.equal(sInfo1.productRoot, expectedProd1);

        const vInfo1 = await remote.vault.info();
        assert.equal(vInfo1.materialsRoot, expectedMat1);
        assert.equal(vInfo1.productRoot, expectedProd1);

        const atom = await direct.pointer.createAtom!({
          kind: 'note.idea',
          label: 'Gateway Atom',
          props: { text: 'Served over RPC' },
        });
        const avail = await remote.pointer.listProjections({ idOrAlias: atom.id });
        assert.ok(avail.available.includes('card'));

        const proj = await remote.pointer.project({ idOrAlias: atom.id, projection: 'markdown' });
        assert.match(proj.markdown, /Served over RPC/);

        const baked = await remote.product.bake({
          targetType: 'pointer',
          idOrAlias: atom.id,
          format: 'json',
          outRelPath: 'atom.json',
        });
        assert.equal(baked.manifest.productRoot, expectedProd1);
        const pInfo = await remote.product.info();
        assert.equal(pInfo.artifactCount, 1);
        const pRead = await remote.product.read({ relPath: 'atom.json' });
        assert.equal(pRead.content, baked.content);

        // 切换 Vault -> materialsRoot 与 productRoot 自动跟随切换到 <ws2>-materials / <ws2>-product
        const switched = await remote.vault.switchVault({ path: ws2 });
        const expectedMat2 = resolveDefaultMaterialsRoot(ws2);
        const expectedProd2 = resolveDefaultProductRoot(ws2);
        assert.equal(switched.workspaceRoot, path.resolve(ws2));
        assert.equal(switched.materialsRoot, expectedMat2);
        assert.equal(switched.productRoot, expectedProd2);

        const health2 = await remote.ping();
        assert.equal(health2.workspaceRoot, path.resolve(ws2));
        assert.equal(health2.materialsRoot, expectedMat2);
        assert.equal(health2.productRoot, expectedProd2);

        const pInfo2 = await remote.product.info();
        assert.equal(pInfo2.productRoot, expectedProd2);
      } finally {
        remote.dispose();
        await running.dispose();
        await running.gateway.dispose();
        fs.rmSync(ws1, { recursive: true, force: true });
        fs.rmSync(resolveDefaultMaterialsRoot(ws1), { recursive: true, force: true });
        fs.rmSync(resolveDefaultProductRoot(ws1), { recursive: true, force: true });
        fs.rmSync(ws2, { recursive: true, force: true });
        fs.rmSync(resolveDefaultMaterialsRoot(ws2), { recursive: true, force: true });
        fs.rmSync(resolveDefaultProductRoot(ws2), { recursive: true, force: true });
      }
    });
  });
});
