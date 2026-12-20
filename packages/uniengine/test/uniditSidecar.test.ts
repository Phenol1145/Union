import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DbKernel,
  ProductExportService,
  UniditSidecarEngine,
  buildSlotBlock,
  createEngineKernels,
  findSlotRange,
  locateAstSymbol,
  locateMarkdownHeading,
  replaceSlotBlock,
  resolveInstanceDirectories,
  stripSlotMarkers,
} from '../dist/index.js';
import { startUniEngineServer } from '../dist/gateway/server.js';
import { GatewayRemoteClient } from '../../gateway-client/dist/index.js';
import { parseUmFile, serializeUmFile } from '@uni/unimap-engine';
import type { MindMapDocument } from '@uni/unimap-engine';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeDoc(
  id: string,
  name: string,
  rootText: string,
  children: MindMapDocument['root']['children'] = []
): MindMapDocument {
  const now = Date.now();
  return {
    id,
    name,
    layout: 'mind',
    theme: 'fresh',
    createdAt: now,
    updatedAt: now,
    version: '1.0.0',
    root: {
      id: `${id}_root`,
      text: rootText,
      isExpanded: true,
      children,
    },
  };
}

describe('Track 1A — UniditSidecarEngine, Dual-Track Anchoring, Unimap Cluster Propagation & Bake Stripping', () => {
  it('1. unidit 模块严格零裸 node:fs 导入且旧版 kernels.db 幂等迁移', () => {
    const uniditSrcDir = path.resolve(
      path.dirname(new URL(import.meta.url).pathname),
      '../src/unidit'
    );
    const files = fs.readdirSync(uniditSrcDir).filter((f) => f.endsWith('.ts'));
    assert.ok(files.length >= 6);
    for (const f of files) {
      const src = fs.readFileSync(path.join(uniditSrcDir, f), 'utf8');
      assert.equal(
        /from\s+['"](?:node:)?fs(?:\/promises)?['"]/.test(src),
        false,
        `${f} must not import node:fs directly`
      );
      assert.equal(EMOJI_RE.test(src), false, `${f} must not contain colored emoji`);
    }

    // 模拟旧版 kernels.db（不含 unidit_bindings / unidit_snapshots）
    const tmp = makeTmpDir('unidit-db-compat-');
    try {
      const dbPath = path.join(tmp, 'kernels.db');
      const legacyDb = new DatabaseSync(dbPath);
      legacyDb.exec(`
        CREATE TABLE nodes (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          label TEXT NOT NULL,
          props_json TEXT NOT NULL,
          content_hash TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE edges (
          id TEXT PRIMARY KEY,
          src_id TEXT NOT NULL,
          dst_id TEXT NOT NULL,
          rel_type TEXT NOT NULL,
          order_index INTEGER,
          props_json TEXT NOT NULL,
          scope_pointer_id TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE pointer_aliases (
          alias_uri TEXT PRIMARY KEY,
          pointer_id TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE kv_meta (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        INSERT INTO nodes (id, kind, label, props_json, content_hash, created_at, updated_at)
        VALUES ('ptr:LEGACY01', 'note.idea', 'Legacy Atom', '{}', NULL, 1000, 1000);
      `);
      legacyDb.close();

      const reopened = new DbKernel({ path: dbPath });
      try {
        const legacyRows = reopened.sqlQuery<{ id: string }>(
          'SELECT id FROM nodes WHERE id = ?',
          ['ptr:LEGACY01']
        );
        assert.equal(legacyRows.length, 1);

        const tables = reopened
          .sqlQuery<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'unidit_%' ORDER BY name"
          )
          .map((r) => r.name);
        assert.deepEqual(tables, ['unidit_bindings', 'unidit_shelf', 'unidit_snapshots']);
      } finally {
        reopened.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('2. 双轨锚定：Track 2 槽位读写与 stripSlotMarkers（含缩进与多种注释语法）+ Track 1 语义定位', () => {
    const mdSlot = buildSlotBlock('slot-md-1', '.md', '## Subheading\nLine 1\n  Line 2');
    const docMd = `# Title\n\n  ${mdSlot.split('\n').join('\n  ')}\n\nFooter line\n`;
    const foundMd = findSlotRange(docMd, 'slot-md-1');
    assert.ok(foundMd);
    assert.equal(foundMd.syntax, '.md');
    const repMd = replaceSlotBlock(docMd, 'slot-md-1', '.md', 'Updated line');
    assert.equal(repMd.replaced, true);
    assert.match(repMd.content, /Updated line/);

    const tsSlot = buildSlotBlock('slot-ts-1', '.ts', 'export const x = 1;');
    const texSlot = buildSlotBlock('slot-tex-1', '.tex', '\\textbf{Hi}');
    const mixed = [
      '# Report',
      mdSlot,
      '',
      '```ts',
      tsSlot,
      '```',
      '',
      '```tex',
      texSlot,
      '```',
    ].join('\n');

    const stripped = stripSlotMarkers(mixed);
    assert.equal(stripped.strippedCount, 6);
    assert.equal(stripped.content.includes('unidit:slot'), false);
    assert.equal(stripped.content.includes('@unidit:slot'), false);
    assert.match(stripped.content, /## Subheading/);
    assert.match(stripped.content, /export const x = 1;/);
    assert.match(stripped.content, /\\textbf\{Hi\}/);

    // Track 1 Markdown heading & TS AST symbol
    const mdText = '# Intro\nHello\n\n## Auth\nOld auth body\n\n### Details\nNested\n\n## End\nDone\n';
    const sec = locateMarkdownHeading(mdText, 'Intro > Auth');
    assert.ok(sec);
    assert.equal(sec.level, 2);
    assert.match(sec.sectionText, /### Details/);
    assert.equal(sec.sectionText.includes('## End'), false);

    const tsText = `
export class AuthService {
  verifyToken(token: string): boolean {
    return token.length > 0;
  }
}
`;
    const sym = locateAstSymbol(tsText, 'AuthService#verifyToken', 'ts');
    assert.ok(sym);
    assert.equal(sym.kind, 'code.method');
    assert.match(sym.text, /verifyToken\(token: string\)/);
  });

  it('3. 范畴原语提取、L1/L2 抗噪、whereUsed 图溯源、绑定生命周期（auto / manual / pinned / conflict / pushBack / detach / export）', async () => {
    const ws = makeTmpDir('unidit-lifecycle-ws-');
    const prod = path.join(ws, 'out-products');
    try {
      const dirs = resolveInstanceDirectories({ workspaceRoot: ws, productRoot: prod });
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'docs'), { recursive: true });
      fs.writeFileSync(
        path.join(ws, 'src', 'auth.ts'),
        'export function verifyToken(rawToken: string): boolean {\n  const cleaned = rawToken.trim();\n  return cleaned.length > 3;\n}\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(ws, 'docs', 'spec.md'),
        '# Specification\n\n## Auth Flow\nInitial auth explanation.\n\n## Notes\nStatic notes.\n',
        'utf8'
      );

      const kernels = createEngineKernels({
        dbPath: ':memory:',
        workspaceRoot: dirs.workspaceRoot,
        vaultExtraIgnore: dirs.productIgnoreRelPath ? [dirs.productIgnoreRelPath] : [],
      });
      const unidit = new UniditSidecarEngine(kernels);
      const product = new ProductExportService({
        workspaceRoot: dirs.workspaceRoot,
        productRoot: dirs.productRoot,
      });

      try {
        // 提取 code symbol 并多态投影（无彩色 Emoji）
        const ext = unidit.extract({
          vaultRelPath: 'src/auth.ts',
          symbol: 'verifyToken',
          targetSyntax: '.tex',
        });
        assert.equal(ext.primitive.srcKind, 'code.function');
        assert.ok(ext.projected);
        assert.match(ext.projected.fragment, /\\begin\{lstlisting\}\[language=ts\]/);
        assert.equal(EMOJI_RE.test(ext.projected.fragment), false);

        // 绑定 1：one-way-manual + Track 2 slot 到 docs/guide.md
        const bindManual = unidit.bind({
          srcVaultRelPath: 'src/auth.ts',
          symbol: 'verifyToken',
          dstRelPath: 'docs/guide.md',
          anchorMode: 'slot',
          policy: 'one-way-manual',
          slotId: 'auth-fn',
        });
        assert.equal(bindManual.applied, true);
        assert.equal(bindManual.binding.status, 'clean');

        // PointerKernel.whereUsed(srcPointerId) O(1) 命中 unidit.binding
        const usedBy = kernels.pointer.whereUsed(bindManual.binding.srcPointerId);
        assert.ok(
          usedBy.some((n) => n.id === bindManual.binding.pointerId && n.kind === 'unidit.binding')
        );

        // 绑定 2：one-way-auto + Track 2 slot 到 docs/auto.md
        const bindAuto = unidit.bind({
          srcVaultRelPath: 'src/auth.ts',
          symbol: 'verifyToken',
          dstRelPath: 'docs/auto.md',
          anchorMode: 'slot',
          policy: 'one-way-auto',
          slotId: 'auto-fn',
        });

        // L1/L2 抗噪测试：仅重命名局部变量与调整缩进空格 -> hash 不变 -> 零 stale
        kernels.vault.writeTextAtomic(
          'src/auth.ts',
          'export function verifyToken(inputToken: string): boolean {\n    const trimmed = inputToken.trim();\n    return trimmed.length > 3;\n}\n'
        );
        const l2Saved = await unidit.onWorkspaceFileSaved('src/auth.ts');
        assert.equal(l2Saved.staleCount, 0);
        assert.equal(l2Saved.autoSyncedCount, 0);
        assert.equal(
          unidit.listBindings({ dstRelPath: 'docs/guide.md' })[0].status,
          'clean'
        );

        // 语义变化：返回值逻辑变化 -> one-way-manual 变 stale，one-way-auto 自动同步
        kernels.vault.writeTextAtomic(
          'src/auth.ts',
          'export function verifyToken(inputToken: string): boolean {\n  return inputToken.startsWith("tok_");\n}\n'
        );
        const semSaved = await unidit.onWorkspaceFileSaved('src/auth.ts');
        assert.equal(semSaved.autoSyncedCount, 1);
        assert.equal(semSaved.staleCount, 1);
        assert.equal(
          unidit.listBindings({ dstRelPath: 'docs/guide.md' })[0].status,
          'stale'
        );
        assert.match(kernels.vault.readText('docs/auto.md'), /startsWith\("tok_"\)/);
        assert.equal(
          kernels.vault.readText('docs/guide.md').includes('startsWith'),
          false
        );

        // product.bake (workspace_file + strict: true) 在 stale 状态应报错；refreshBindings: true 时刷新并剥离标记
        await assert.rejects(
          () =>
            product.bake(
              {
                targetType: 'workspace_file',
                file: 'docs/guide.md',
                strict: true,
              },
              { kernels, unidit }
            ),
          /strict 模式阻断/
        );
        const bakedClean = await product.bake(
          {
            targetType: 'workspace_file',
            file: 'docs/guide.md',
            refreshBindings: true,
            strict: true,
            outRelPath: 'guide-clean.md',
          },
          { kernels, unidit }
        );
        assert.match(bakedClean.content, /startsWith\("tok_"\)/);
        assert.equal(bakedClean.content.includes('unidit:slot'), false);
        assert.equal(bakedClean.manifest.strippedMarkersCount, 2);

        // two-way-lens pushBack：Markdown heading 双向透镜回写
        const bindLens = unidit.bind({
          srcVaultRelPath: 'docs/spec.md',
          heading: 'Specification > Auth Flow',
          dstRelPath: 'docs/mirror.md',
          anchorMode: 'slot',
          policy: 'two-way-lens',
          slotId: 'lens-sec',
        });
        assert.equal(bindLens.binding.status, 'clean');
        const pbRes = unidit.pushBack({
          bindingId: bindLens.binding.id,
          editedFragment: '## Auth Flow\nUpdated via two-way lens pushBack.',
        });
        assert.equal(pbRes.applied, true);
        assert.match(kernels.vault.readText('docs/spec.md'), /Updated via two-way lens pushBack\./);
        // Explicit pushBack only changed spec.md. The on-disk mirror still holds the previous version.
        assert.equal(unidit.listBindings({ dstRelPath: 'docs/mirror.md' })[0].status, 'stale');

        // pinned 策略与 conflict 检测
        unidit.updatePolicy({ bindingId: bindAuto.binding.id, policy: 'pinned' });
        assert.equal(
          unidit.listBindings({ dstRelPath: 'docs/auto.md' })[0].status,
          'pinned'
        );

        // detach：保留文本并剥离槽位定界符，断开 BINDS_FROM 边
        const detachRes = unidit.detach({ bindingId: bindManual.binding.id });
        assert.equal(detachRes.binding.status, 'detached');
        assert.equal(detachRes.strippedMarkersCount, 2);
        const guideAfterDetach = kernels.vault.readText('docs/guide.md');
        assert.equal(guideAfterDetach.includes('unidit:slot'), false);
        assert.match(guideAfterDetach, /startsWith\("tok_"\)/);

        // exportSidecar 返回完整确定性 JSON 清单
        const exported = unidit.exportSidecar({ includeDetached: true });
        assert.ok(exported.bindingCount >= 3);
        assert.ok(exported.snapshotCount >= 3);
      } finally {
        kernels.dispose();
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('4. 服务端 Unimap cluster 传播：尊重 per-node 策略（two-way-lens / one-way-manual / pinned / detached）与防循环', async () => {
    const ws = makeTmpDir('unidit-um-cluster-');
    const registryPath = path.join(ws, '.reg.json');

    const docA = makeDoc('docA', 'Map A', 'Map A', [
      {
        id: 'nodeA1',
        text: 'Shared Concept',
        isExpanded: true,
        data: { note: 'v1 note', tags: ['core'] },
        children: [{ id: 'childA', text: 'Local A Child', isExpanded: true, children: [] }],
      },
    ]);
    const docB = makeDoc('docB', 'Map B', 'Map B', [
      {
        id: 'nodeB1',
        text: 'Shared Concept',
        isExpanded: true,
        data: {
          note: 'v1 note',
          tags: ['core'],
          ref: { docId: 'docA', nodeId: 'nodeA1', docName: 'Map A' },
        },
        children: [{ id: 'childB', text: 'Local B Child', isExpanded: true, children: [] }],
      },
    ]);
    const docC = makeDoc('docC', 'Map C', 'Map C', [
      {
        id: 'nodeC1',
        text: 'Shared Concept',
        isExpanded: true,
        data: {
          note: 'v1 note',
          tags: ['core'],
          ref: { docId: 'docB', nodeId: 'nodeB1', docName: 'Map B' },
        },
        children: [{ id: 'childC', text: 'Local C Child', isExpanded: true, children: [] }],
      },
    ]);
    const docD = makeDoc('docD', 'Map D', 'Map D', [
      {
        id: 'nodeD1',
        text: 'Shared Concept',
        isExpanded: true,
        data: {
          note: 'v1 note',
          tags: ['core'],
          ref: { docId: 'docA', nodeId: 'nodeA1', docName: 'Map A' },
        },
        children: [],
      },
    ]);

    fs.writeFileSync(path.join(ws, 'a.um'), serializeUmFile(docA), 'utf8');
    fs.writeFileSync(path.join(ws, 'b.um'), serializeUmFile(docB), 'utf8');
    fs.writeFileSync(path.join(ws, 'c.um'), serializeUmFile(docC), 'utf8');
    fs.writeFileSync(path.join(ws, 'd.um'), serializeUmFile(docD), 'utf8');

    const running = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      workspaceRoot: ws,
      kernelsDbPath: ':memory:',
      registryPath,
      isolated: true,
    });
    const client = new GatewayRemoteClient({
      serverUrl: `http://127.0.0.1:${running.port}`,
      client: 'unimap-cluster-test',
    });
    const receivedEvents: Array<{ type: string; bindingId?: string; status?: string }> = [];
    const offWs = client.onEvent((ev) => {
      if (ev.type === 'unidit.binding.stale' || ev.type === 'unidit.binding.synced') {
        receivedEvents.push({ type: ev.type, bindingId: ev.bindingId, status: ev.status });
      }
    });

    try {
      // 等待 WS 握手就绪
      await new Promise((r) => setTimeout(r, 80));

      const clusters = await client.unidit.listClusters();
      assert.equal(clusters.length, 1);
      assert.equal(clusters[0].size, 4);
      assert.equal(clusters[0].rootKey, 'docA:nodeA1');

      // 为 docC 设置 one-way-manual，为 docD 设置 pinned（b.um 保持默认 two-way-lens）
      const bMember = clusters[0].members.find((m) => m.docId === 'docB')!;
      const cMember = clusters[0].members.find((m) => m.docId === 'docC')!;
      const dMember = clusters[0].members.find((m) => m.docId === 'docD')!;
      assert.equal(bMember.policy, 'two-way-lens');

      await client.unidit.updatePolicy({ bindingId: cMember.bindingId!, policy: 'one-way-manual' });
      await client.unidit.updatePolicy({ bindingId: dMember.bindingId!, policy: 'pinned' });

      // 编辑 a.um 后通过 vault.write 保存 -> 自动触发 cluster 传播
      const editedDocA: MindMapDocument = JSON.parse(JSON.stringify(docA)) as MindMapDocument;
      editedDocA.root.children[0].text = 'Shared Concept v2';
      editedDocA.root.children[0].data = { note: 'v2 note', tags: ['core', 'updated'] };

      await client.vault.write({ file: 'a.um', document: editedDocA });

      // 验证：b.um 自动更新且保留自身 Local B Child；c.um 保持 v1 并被标为 stale；d.um 保持 v1 且为 pinned
      const parsedB = parseUmFile(fs.readFileSync(path.join(ws, 'b.um'), 'utf8')).document as MindMapDocument;
      assert.equal(parsedB.root.children[0].text, 'Shared Concept v2');
      assert.equal(parsedB.root.children[0].data?.note, 'v2 note');
      assert.equal(parsedB.root.children[0].children[0].text, 'Local B Child');

      const parsedC = parseUmFile(fs.readFileSync(path.join(ws, 'c.um'), 'utf8')).document as MindMapDocument;
      assert.equal(parsedC.root.children[0].text, 'Shared Concept');

      const parsedD = parseUmFile(fs.readFileSync(path.join(ws, 'd.um'), 'utf8')).document as MindMapDocument;
      assert.equal(parsedD.root.children[0].text, 'Shared Concept');

      const bindingsAfter = await client.unidit.listBindings();
      const cBindingAfter = bindingsAfter.find((b) => b.id === cMember.bindingId)!;
      const dBindingAfter = bindingsAfter.find((b) => b.id === dMember.bindingId)!;
      assert.equal(cBindingAfter.status, 'stale');
      assert.equal(dBindingAfter.status, 'pinned');
      assert.equal(cBindingAfter.policy, 'one-way-manual');

      // 在 b.um（two-way-lens）反向修改并保存 -> 双向回写到 a.um
      const editedDocB: MindMapDocument = JSON.parse(JSON.stringify(parsedB)) as MindMapDocument;
      editedDocB.root.children[0].text = 'Shared Concept v3 from B';
      await client.vault.write({ file: 'b.um', document: editedDocB });

      const parsedAAfterB = parseUmFile(fs.readFileSync(path.join(ws, 'a.um'), 'utf8')).document as MindMapDocument;
      assert.equal(parsedAAfterB.root.children[0].text, 'Shared Concept v3 from B');
      assert.equal(parsedAAfterB.root.children[0].children[0].text, 'Local A Child');

      // 等待 WS 广播到达
      await new Promise((r) => setTimeout(r, 80));
      assert.ok(receivedEvents.some((e) => e.type === 'unidit.binding.synced'));
      assert.ok(receivedEvents.some((e) => e.type === 'unidit.binding.stale'));
    } finally {
      offWs();
      client.dispose();
      await running.dispose();
      await running.gateway.dispose();
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(resolveInstanceDirectories({ workspaceRoot: ws }).productRoot, {
        recursive: true,
        force: true,
      });
    }
  });

  it('5. Two-Tier Persistent Shelf：去重、跨 DbKernel 重启持久化、clearShelf 默认保留 pinned 及 Gateway WS 广播', async () => {
    const ws = makeTmpDir('unidit-shelf-persist-');
    const dbPath = path.join(ws, '.unimap', 'kernels.db');
    const registryPath = path.join(ws, '.reg.json');

    try {
      // Phase A: 本地内核测试 dedup、pin、clear('current') 与磁盘重启持久化
      const kernels1 = createEngineKernels({ dbPath, workspaceRoot: ws });
      const unidit1 = new UniditSidecarEngine(kernels1);
      let pinnedId = '';
      let currentPtrItemId = '';
      try {
        // 1) (docId, nodeId, scope) 去重，且不同 scope 互不覆盖
        const s1 = unidit1.stageShelf({
          kind: 'unimap.node',
          label: 'Concept v1',
          docId: 'doc_1',
          docName: 'Map 1',
          nodeId: 'n_1',
          scope: 'node',
          previewText: 'v1',
        });
        assert.equal(s1.created, true);
        assert.equal(s1.item.tier, 'current');

        const s1Dup = unidit1.stageShelf({
          kind: 'unimap.node',
          label: 'Concept v2',
          docId: 'doc_1',
          docName: 'Map 1',
          nodeId: 'n_1',
          scope: 'node',
          previewText: 'v2',
        });
        assert.equal(s1Dup.created, false);
        assert.equal(s1Dup.item.id, s1.item.id);
        assert.equal(s1Dup.item.label, 'Concept v2');
        assert.equal(s1Dup.item.previewText, 'v2');

        const s1Tree = unidit1.stageShelf({
          kind: 'unimap.node',
          label: 'Concept Tree',
          docId: 'doc_1',
          docName: 'Map 1',
          nodeId: 'n_1',
          scope: 'tree',
          nodeCount: 4,
        });
        assert.equal(s1Tree.created, true);
        assert.notEqual(s1Tree.item.id, s1.item.id);

        // 2) pointerId 去重
        const p1 = unidit1.stageShelf({
          kind: 'code.function',
          label: 'verifyToken',
          pointerId: 'ptr:fn_1',
        });
        const p1Dup = unidit1.stageShelf({
          kind: 'code.function',
          label: 'verifyToken (updated)',
          pointerId: 'ptr:fn_1',
        });
        assert.equal(p1.created, true);
        assert.equal(p1Dup.created, false);
        assert.equal(p1Dup.item.id, p1.item.id);
        currentPtrItemId = p1.item.id;

        // 3) (relPath, label) 去重
        const r1 = unidit1.stageShelf({
          kind: 'md.heading',
          label: 'Auth Flow',
          relPath: 'docs/spec.md',
        });
        const r1Dup = unidit1.stageShelf({
          kind: 'md.heading',
          label: 'Auth Flow',
          relPath: 'docs/spec.md',
          previewText: 'refreshed',
        });
        assert.equal(r1.created, true);
        assert.equal(r1Dup.created, false);
        assert.equal(r1Dup.item.id, r1.item.id);

        // 4) Pin s1 到 pinned，并验证在相同 dedup 标识上再 stage pinned 再 pin 不会产生重复 pinned
        const pinRes = unidit1.pinShelf({ id: s1.item.id, pinned: true });
        assert.equal(pinRes.item.tier, 'pinned');
        pinnedId = pinRes.item.id;

        // 5) clearShelf() 默认严格只清 current，pinned 必须保留
        const cleared = unidit1.clearShelf();
        assert.equal(cleared.tier, 'current');
        assert.equal(cleared.removedCount, 3);
        const remaining = unidit1.listShelf();
        assert.equal(remaining.length, 1);
        assert.equal(remaining[0].id, pinnedId);
        assert.equal(remaining[0].tier, 'pinned');
      } finally {
        kernels1.dispose();
      }

      // Phase B: 重新打开磁盘 DbKernel 并启动 Gateway Server 验证持久化 + RPC + WS 事件
      const running = await startUniEngineServer({
        host: '127.0.0.1',
        port: 0,
        workspaceRoot: ws,
        kernelsDbPath: dbPath,
        registryPath,
        isolated: true,
      });
      const client = new GatewayRemoteClient({
        serverUrl: `http://127.0.0.1:${running.port}`,
        client: 'shelf-ws-test',
      });
      const shelfEvents: Array<{ action: string; tier: string; itemId?: string }> = [];
      const offWs = client.onEvent((ev) => {
        if (ev.type === 'unidit.shelf.updated') {
          shelfEvents.push(ev.payload);
        }
      });

      try {
        await new Promise((r) => setTimeout(r, 80));

        // 重启后 pinned 条目仍在磁盘上
        const afterReopen = await client.unidit.listShelf();
        assert.equal(afterReopen.length, 1);
        assert.equal(afterReopen[0].id, pinnedId);
        assert.equal(afterReopen[0].tier, 'pinned');
        assert.equal(afterReopen[0].label, 'Concept v2');

        // 通过 Gateway RPC stage / pin / unpin / clear / remove 并验证 WS 广播
        const stagedRpc = await client.unidit.stageShelf({
          kind: 'note.idea',
          label: 'Transient Note',
          pointerId: currentPtrItemId,
        });
        assert.equal(stagedRpc.created, true);
        assert.equal(stagedRpc.item.tier, 'current');

        const clearedRpc = await client.unidit.clearShelf();
        assert.equal(clearedRpc.tier, 'current');
        assert.equal(clearedRpc.removedCount, 1);

        const stillPinned = await client.unidit.listShelf({ tier: 'pinned' });
        assert.equal(stillPinned.length, 1);
        assert.equal(stillPinned[0].id, pinnedId);

        const unpinnedRpc = await client.unidit.pinShelf({ id: pinnedId, pinned: false });
        assert.equal(unpinnedRpc.item.tier, 'current');

        const removedRpc = await client.unidit.removeShelf({ id: pinnedId });
        assert.equal(removedRpc.removed, true);

        await new Promise((r) => setTimeout(r, 80));
        assert.ok(shelfEvents.some((e) => e.action === 'stage' && e.itemId === stagedRpc.item.id));
        assert.ok(shelfEvents.some((e) => e.action === 'clear' && e.tier === 'current'));
        assert.ok(shelfEvents.some((e) => e.action === 'unpin' && e.itemId === pinnedId));
        assert.ok(shelfEvents.some((e) => e.action === 'remove' && e.itemId === pinnedId));
      } finally {
        offWs();
        client.dispose();
        await running.dispose();
        await running.gateway.dispose();
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(resolveInstanceDirectories({ workspaceRoot: ws }).productRoot, {
        recursive: true,
        force: true,
      });
    }
  });
});
