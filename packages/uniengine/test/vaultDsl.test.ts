import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  UniVault,
  UniGateway,
  UniGatewayClient,
  GatewayClientError,
  createMindMapDocument,
  createMindMapNode,
  serializeUmFile,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

/**
 * 统一 DSL 持久化链路自证：
 * - writeMap / splitToFolder / writeConflictCopy / renameMap 全部落盘 DSL 纯文本
 * - vault.readText / vault.writeText 网关方法：FSProvider 直读直写 + 校验 + 自写抑制
 */

function makeDoc(name: string): ReturnType<typeof createMindMapDocument> {
  return createMindMapDocument({
    name,
    root: createMindMapNode({
      text: name,
      children: [
        createMindMapNode({ text: '分支A', data: { progress: 0 } }),
        createMindMapNode({
          text: '分支B',
          children: [createMindMapNode({ text: '孙C' })],
        }),
      ],
    }),
  });
}

describe('UniVault DSL 持久化 + vault.readText / writeText', () => {
  let tmpRoot: string;
  let vault: UniVault;
  let gateway: UniGateway;
  let client: UniGatewayClient;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'univault-dsl-'));
    gateway = await UniGateway.createDefault({ vaultRoot: tmpRoot });
    mountThinClientNamespaces(gateway);
    client = UniGatewayClient.direct(gateway, { client: 'dsl-test' });
    vault = gateway.services.vault!;
  });

  after(async () => {
    await gateway.dispose();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('writeMap 落盘 DSL（--- frontmatter + mindmap），readMap 读回等价', async () => {
    const doc = makeDoc('架构图');
    const { file, hash } = await vault.writeMap('架构图.um', doc);
    assert.strictEqual(file, '架构图.um');

    const raw = await fs.readFile(path.join(tmpRoot, '架构图.um'), 'utf-8');
    assert.ok(raw.startsWith('---'), '落盘内容应为 DSL frontmatter 开头');
    assert.ok(raw.includes('\nmindmap\n'));
    assert.ok(raw.includes('::id('));
    assert.ok(!raw.startsWith('{'));

    assert.strictEqual(vault.isSuppressed('架构图.um', hash), true);

    const readBack = await vault.readMap('架构图.um');
    assert.strictEqual(readBack.document.name, '架构图');
    assert.strictEqual(readBack.document.root.children.length, 2);
    assert.strictEqual(readBack.document.root.children[1].children[0].text, '孙C');
    assert.strictEqual(readBack.document.root.children[0].data?.progress, 0);
  });

  it('旧版 JSON 文件仍可被 readMap / readText 读取（向下兼容）', async () => {
    const doc = makeDoc('旧版');
    const legacyJson = JSON.stringify({
      version: '1.0.0',
      app: 'OneLook',
      created: doc.createdAt,
      modified: doc.updatedAt,
      document: JSON.parse(JSON.stringify(doc)),
    }, null, 2);
    await fs.writeFile(path.join(tmpRoot, '旧版.olook'), legacyJson, 'utf-8');

    const w = await vault.readMap('旧版.olook');
    assert.strictEqual(w.app, 'OneLook');
    assert.strictEqual(w.document.name, '旧版');
  });

  it('renameMap 自愈为 DSL 并同步 name/root.text', async () => {
    const doc = makeDoc('改名前');
    await vault.writeMap('改名前.um', doc);
    const { to } = await vault.renameMap('改名前.um', '改名后');
    assert.strictEqual(to, '改名后.um');

    const raw = await fs.readFile(path.join(tmpRoot, '改名后.um'), 'utf-8');
    assert.ok(raw.startsWith('---'), '重命名自愈后应回写 DSL');
    assert.ok(raw.includes('name: 改名后'));
    const healed = await vault.readMap('改名后.um');
    assert.strictEqual(healed.document.name, '改名后');
    assert.strictEqual(healed.document.root.text, '改名后');
  });

  it('writeConflictCopy 对结构化内容写 DSL 副本', async () => {
    const doc = makeDoc('冲突源');
    await vault.writeMap('冲突源.um', doc);
    const { file } = await vault.writeConflictCopy('冲突源.um', doc);
    assert.ok(file.includes('conflict-'));
    const raw = await fs.readFile(path.join(tmpRoot, file), 'utf-8');
    assert.ok(raw.startsWith('---'));
    const parsed = await vault.readMap(file);
    assert.strictEqual(parsed.document.name, '冲突源');
  });

  it('splitToFolder 生成的子导图为 DSL 格式', async () => {
    const doc = makeDoc('拆分项目');
    const rootId = doc.root.id;
    await vault.writeMap('拆分项目.um', doc);
    const split = await vault.splitToFolder('拆分项目.um', rootId);
    assert.ok(split.createdFiles.length >= 2);
    for (const rel of split.createdFiles) {
      const raw = await fs.readFile(path.join(tmpRoot, rel), 'utf-8');
      assert.ok(raw.startsWith('---'), `${rel} 应为 DSL`);
      assert.ok(raw.includes('mindmap'));
    }
  });

  it('vault.readText：读回 writeMap 落盘的原始 DSL 文本', async () => {
    const doc = makeDoc('文本读');
    await vault.writeMap('文本读.um', doc);
    const { file, text } = await client.vault.readText!({ file: '文本读.um' }) as { file: string; text: string };
    assert.strictEqual(file, '文本读.um');
    assert.ok(text.startsWith('---'));
    assert.ok(text.includes('mindmap'));
  });

  it('vault.writeText：校验通过后落盘 + 自写抑制；非法文本被拒', async () => {
    const doc = makeDoc('文本写');
    const dsl = serializeUmFile(doc, { modified: Date.now() });

    const written = await client.vault.writeText!({ file: '文本写.um', text: dsl }) as { file: string; hash: string };
    assert.strictEqual(written.file, '文本写.um');
    assert.ok(written.hash);

    // 自写抑制登记（一次性消费）
    assert.strictEqual(vault.isSuppressed('文本写.um', written.hash), true);

    // 旧版 JSON 文本同样允许直写
    const legacy = JSON.stringify({
      version: '1.0.0', app: 'Unimap', created: 1, modified: 2,
      document: JSON.parse(JSON.stringify(makeDoc('JSON直写'))),
    });
    await client.vault.writeText!({ file: 'JSON直写.um', text: legacy });

    // 非法文本被拒绝且不落盘
    await assert.rejects(
      client.vault.writeText({ file: 'bad.um', text: '这是乱码 not a map' }) as never,
      (e: unknown) => e instanceof GatewayClientError && e.code === 'INVALID_PARAMS',
    );
    await assert.rejects(
      fs.access(path.join(tmpRoot, 'bad.um')),
      /ENOENT/,
    );
    // 非导图扩展名被拒
    await assert.rejects(
      client.vault.writeText({ file: 'note.txt', text: dsl }) as never,
      (e: unknown) => e instanceof GatewayClientError && e.code === 'INVALID_PARAMS',
    );
  });
});
