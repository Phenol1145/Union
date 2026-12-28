import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  UniGateway,
  UniGatewayClient,
  GatewayClientError,
  createMindMapDocument,
  createMindMapNode,
  matchMermaidDiagramHeader,
  isMindMapDocument,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';
import { scanVaultStructure } from '../dist/dataset/vaultIndex.js';

/**
 * .mmd（纯 Mermaid 图源）全链路自证：
 * - vault.listEntries 树视图可见 .mmd（kind: 'map'）
 * - vault.readText / vault.writeText 原样读写（不做 parseUmFile 结构校验）
 * - vault.rename 保留 .mmd 扩展名、vault.move 跨目录移动、vault.delete 删除
 * - scanVaultStructure收录 .mmd
 */

const FLOW_MMD = 'flowchart TD\n    A([开始]) --> B{条件?}\n    B -- 是 --> C[执行]\n';

describe('UniVault .mmd（Mermaid 图源）支持', () => {
  let tmpRoot: string;
  let gateway: UniGateway;
  let client: UniGatewayClient;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'univault-mmd-'));
    gateway = await UniGateway.createDefault({ vaultRoot: tmpRoot });
    mountThinClientNamespaces(gateway);
    client = UniGatewayClient.direct(gateway, { client: 'mmd-test' });
  });

  after(async () => {
    await gateway.dispose();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('vault.writeText：.mmd 纯 Mermaid 图原样落盘 + 自写抑制（不做 .um 校验）', async () => {
    const written = await client.vault.writeText!({ file: '流程.mmd', text: FLOW_MMD }) as {
      file: string;
      hash: string;
    };
    assert.strictEqual(written.file, '流程.mmd');
    assert.ok(written.hash);

    const raw = await fs.readFile(path.join(tmpRoot, '流程.mmd'), 'utf-8');
    assert.strictEqual(raw, FLOW_MMD);

    const vault = gateway.services.vault!;
    assert.strictEqual(vault.isSuppressed('流程.mmd', written.hash), true);
  });

  it('vault.writeText：禁止创建时不补建已删除的导图，禁止覆盖时保留原稿', async () => {
    const file = 'guarded/map.mmd';
    const request = { file, text: FLOW_MMD, expectedVaultRoot: tmpRoot };
    const target = path.join(tmpRoot, file);
    await assert.rejects(client.vault.writeText!({ ...request, create: false }), { code: 'NOT_FOUND' });
    await assert.rejects(fs.access(target), { code: 'ENOENT' });

    const saved = await client.vault.writeText!({ ...request, create: true, overwrite: false });
    assert.equal(gateway.services.vault!.isSuppressed(file, saved.hash), true);
    const update = { ...request, text: 'flowchart TD\n  A --> B\n' };
    await assert.rejects(client.vault.writeText!({ ...update, overwrite: false }), { code: 'CONFLICT' });
    assert.equal(await fs.readFile(target, 'utf8'), request.text);

    await client.vault.writeText!({ ...update, create: false, overwrite: true });
    assert.equal(await fs.readFile(target, 'utf8'), update.text);
    await client.vault.writeText!({ file, text: FLOW_MMD });
    assert.equal(await fs.readFile(target, 'utf8'), FLOW_MMD);
  });

  it('vault.writeText：同时新建同名导图只能成功一次', async () => {
    const file = 'guarded/race.mmd';
    const texts = [FLOW_MMD, 'flowchart LR\n  B --> A\n'];
    const results = await Promise.allSettled(texts.map(text =>
      client.vault.writeText!({ file, text, overwrite: false })));
    const winner = results.findIndex(result => result.status === 'fulfilled');
    assert.notEqual(winner, -1);
    const other = results[1 - winner];
    assert.ok(other.status === 'rejected' && other.reason.code === 'CONFLICT');
    assert.equal(await fs.readFile(path.join(tmpRoot, file), 'utf8'), texts[winner]);
  });

  it('vault.writeText：非法保护选项不能被静默当成允许写入', async () => {
    const file = 'invalid-options.mmd';
    for (const options of [{ expectedVaultRoot: '' }, { create: 'false' }, { overwrite: null }]) {
      await assert.rejects(
        client.vault.writeText!({ file, text: FLOW_MMD, ...options } as never),
        { code: 'INVALID_PARAMS' },
      );
    }
    await assert.rejects(fs.access(path.join(tmpRoot, file)), { code: 'ENOENT' });
  });

  it('vault.writeText：.mmd 空文本仍被拒绝', async () => {
    await assert.rejects(
      client.vault.writeText({ file: 'empty.mmd', text: '   ' }) as never,
      (e: unknown) => e instanceof GatewayClientError && e.code === 'INVALID_PARAMS',
    );
    await assert.rejects(fs.access(path.join(tmpRoot, 'empty.mmd')), /ENOENT/);
  });

  it('vault.readText：读回 .mmd 原始 Mermaid 文本', async () => {
    const { file, text } = await client.vault.readText!({ file: '流程.mmd' }) as {
      file: string;
      text: string;
    };
    assert.strictEqual(file, '流程.mmd');
    assert.strictEqual(text, FLOW_MMD);
  });

  it('vault.listEntries：.mmd 以 kind: map 出现在树视图', async () => {
    await client.vault.writeText!({ file: 'docs/架构.mmd', text: 'mindmap\n  root((主题))\n' });
    const rootEntries = await client.vault.listEntries!({}) as Array<{
      name: string;
      kind: string;
      path: string;
    }>;
    const mmd = rootEntries.find(e => e.path === '流程.mmd');
    assert.ok(mmd, '根目录应列出 流程.mmd');
    assert.strictEqual(mmd!.kind, 'map');

    const docsEntries = await client.vault.listEntries!({ dir: 'docs' }) as Array<{
      name: string;
      kind: string;
    }>;
    const nested = docsEntries.find(e => e.name === '架构.mmd');
    assert.ok(nested, 'docs 目录应列出 架构.mmd');
    assert.strictEqual(nested!.kind, 'map');
  });

  it('vault.rename：.mmd 重命名保留 .mmd 扩展名且内容原样', async () => {
    const renamed = await client.vault.rename!({ file: 'docs/架构.mmd', newName: '架构图' }) as {
      from: string;
      to: string;
    };
    assert.strictEqual(renamed.to, 'docs/架构图.mmd');

    const raw = await fs.readFile(path.join(tmpRoot, 'docs/架构图.mmd'), 'utf-8');
    assert.strictEqual(raw, 'mindmap\n  root((主题))\n');
    await assert.rejects(fs.access(path.join(tmpRoot, 'docs/架构.mmd')), /ENOENT/);
  });

  it('vault.move：.mmd 跨目录移动', async () => {
    const moved = await client.vault.move!({ file: '流程.mmd', targetDir: 'docs' }) as {
      from: string;
      to: string;
    };
    assert.strictEqual(moved.to, 'docs/流程.mmd');
    await assert.rejects(fs.access(path.join(tmpRoot, '流程.mmd')), /ENOENT/);
    const raw = await fs.readFile(path.join(tmpRoot, 'docs/流程.mmd'), 'utf-8');
    assert.strictEqual(raw, FLOW_MMD);
  });

  it('vault.delete：删除 .mmd', async () => {
    const res = await client.vault.delete!({ file: 'docs/流程.mmd' }) as { deleted: boolean };
    assert.strictEqual(res.deleted, true);
    await assert.rejects(fs.access(path.join(tmpRoot, 'docs/流程.mmd')), /ENOENT/);
  });

  it('vault.writeText：非导图扩展名（.txt）仍被拒绝', async () => {
    await assert.rejects(
      client.vault.writeText({ file: 'note.txt', text: FLOW_MMD }) as never,
      (e: unknown) => e instanceof GatewayClientError && e.code === 'INVALID_PARAMS',
    );
  });

  it('scanVaultStructure：收录 .mmd 为 map 条目', async () => {
    await client.vault.writeText!({ file: 'seq.mmd', text: 'sequenceDiagram\n    A->>B: hi\n' });
    const entries = await scanVaultStructure(tmpRoot, 'TestVault');
    const hit = entries.find(e => e.path === 'seq.mmd');
    assert.ok(hit, '结构扫描应包含 seq.mmd');
    assert.strictEqual(hit!.kind, 'map');
  });

  it('writeMap：.mmd / .mermaid 保存后保持纯净标准 Mermaid mindmap（无 frontmatter 与 ::id，再次识别为 mindmap）', async () => {
    const vault = gateway.services.vault!;
    const doc = createMindMapDocument({
      id: 'mmd-mind-1',
      name: '产品规划',
      root: createMindMapNode({
        id: 'root-plan',
        text: '产品规划',
        position: { x: 10, y: 20 },
        children: [
          createMindMapNode({
            id: 'branch-1',
            text: '需求分析',
            style: { background: '#2563eb' },
            data: { progress: 50, note: '已评审' },
            children: [createMindMapNode({ id: 'leaf-1', text: '用户调研' })],
          }),
          createMindMapNode({ id: 'branch-2', text: '发布上线', isExpanded: false }),
        ],
      }),
    });

    for (const filename of ['规划.mmd', '规划.mermaid']) {
      const res = await vault.writeMap(filename, doc);
      assert.strictEqual(res.file, filename);
      assert.strictEqual(vault.isSuppressed(filename, res.hash), true);

      const raw = await fs.readFile(path.join(tmpRoot, filename), 'utf-8');
      assert.ok(raw.startsWith('mindmap\n'), `${filename} 必须以纯净 mindmap 头开头`);
      assert.ok(!raw.includes('---'), `${filename} 绝不能被污染为带 YAML frontmatter 的 .um 格式`);
      assert.ok(!raw.includes('::id('), `${filename} 绝不能包含 ::id(...) 尾注`);
      assert.ok(!raw.includes('::pos('), `${filename} 绝不能包含 ::pos(...) 尾注`);
      assert.ok(!raw.includes('::style('), `${filename} 绝不能包含 ::style(...) 尾注`);

      // 首个非空行依然可被 Mermaid 图型识别器判定为 mindmap
      const firstLine = raw.split(/\r?\n/).find(l => l.trim() && !l.trim().startsWith('%%')) ?? '';
      assert.strictEqual(matchMermaidDiagramHeader(firstLine), 'mindmap');

      // 经 readMap 读回依然是完整导图树
      const reparsed = await vault.readMap(filename);
      assert.ok(isMindMapDocument(reparsed.document));
      assert.strictEqual(reparsed.document.root.text, '产品规划');
      assert.strictEqual(reparsed.document.root.children.length, 2);
      assert.strictEqual(reparsed.document.root.children[0]!.children[0]!.text, '用户调研');
      assert.strictEqual(reparsed.document.root.children[1]!.text, '发布上线');
    }

    // 冲突副本同样保持纯 Mermaid 格式
    const copy = await vault.writeConflictCopy('规划.mmd', doc);
    assert.ok(copy.file.endsWith('.mmd'));
    const copyRaw = await fs.readFile(path.join(tmpRoot, copy.file), 'utf-8');
    assert.ok(copyRaw.startsWith('mindmap\n'));
    assert.ok(!copyRaw.includes('---'));
    assert.ok(!copyRaw.includes('::id('));
  });
});
