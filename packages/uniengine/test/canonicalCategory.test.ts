import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createMindMapDocument, createMindMapNode } from '@uni/unimap-engine';
import {
  DbKernel,
  PointerKernel,
  UniGateway,
  UniGatewayClient,
  canonicalizeCode,
  canonicalizeMarkdown,
  canonicalizeQuiver,
  canonicalizeUnicards,
  canonicalizeUnimap,
  compareCanonical,
  createEngineKernels,
  foldUnicardsToUnimap,
  materializeCategorizedFile,
  normalizeAtomText,
  projectUnimapToUnicards,
  sha256Hex,
  stableCanonicalJson,
} from '../dist/index.js';
import type { CanonicalCardNoteInput } from '../dist/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EMOJI_RE = /\p{Extended_Pictographic}/u;

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Union 统一范畴模型、唯一标准型与语法文本范畴化（Stage 2）', () => {
  it('1. 静态零 node:fs 边界与零彩色 Unicode Emoji 校验', () => {
    const canonicalSrcPath = path.resolve(__dirname, '..', 'src', 'kernels', 'pointer', 'canonical.ts');
    const src = fs.readFileSync(canonicalSrcPath, 'utf8');
    assert.equal(/\bnode:fs\b/.test(src), false, 'canonical.ts 不得导入 node:fs');
    assert.equal(/\bfrom\s+['"]fs['"]/.test(src), false, 'canonical.ts 不得导入 fs');
    assert.equal(/\brequire\s*\(\s*['"](?:node:)?fs['"]\s*\)/.test(src), false, 'canonical.ts 不得 require fs');
    assert.equal(EMOJI_RE.test(src), false, 'canonical.ts 不得包含彩色 Unicode Emoji');

    // 验证导出的公共原语基本属性
    assert.equal(normalizeAtomText('  hello \r\n world  \t\n'), 'hello\n world');
    assert.equal(
      normalizeAtomText('\n  const a = 1;  \r\n    const b = 2;\n\n', { preserveIndent: true }),
      '  const a = 1;\n    const b = 2;'
    );
    assert.equal(stableCanonicalJson({ b: 1, a: { d: 4, c: 3 } }), '{"a":{"c":3,"d":4},"b":1}');
    assert.equal(sha256Hex('abc').length, 64);
  });

  it('2. Unimap Merkle-AHU 标准型：.um vs .mmd / 随机 UUID / 坐标 / 无序重排一致；有序重排或改文字不等；幂等', () => {
    const mmdText = [
      'mindmap',
      '  root((Knowledge Architecture))',
      '    Category Theory',
      '      Objects',
      '      Morphisms',
      '    Canonical Form',
    ].join('\n');

    const umDsl = [
      '---',
      'app: Unimap',
      'version: 1.0.0',
      'layout: fishbone',
      'theme: dark',
      '---',
      'mindmap',
      '  root((Knowledge Architecture))::id(uuid-root-999)::pos(420,180)',
      '    Canonical Form::id(uuid-b-222)::pos(10,20)',
      '    Category Theory::id(uuid-a-111)::pos(300,400)',
      '      Morphisms::id(uuid-a2)',
      '      Objects::id(uuid-a1)',
    ].join('\n');

    const rMmd = canonicalizeUnimap(mmdText);
    const rUm = canonicalizeUnimap(umDsl);
    assert.equal(rMmd.kind, 'unimap');
    assert.equal(rMmd.level, 'L3');
    assert.equal(rMmd.stats.objectCount, 5);
    assert.equal(rMmd.stats.morphismCount, 4);
    assert.equal(compareCanonical(rMmd, rUm).equivalent, true, '.mmd 与无序重排/带坐标 UUID 的 .um 应等价');

    // 构造对象等价与幂等性校验
    const docObj = createMindMapDocument({
      id: 'doc_random_1',
      name: 'Arbitrary Display Name',
      layout: 'org',
      theme: 'fresh',
      createdAt: 100,
      updatedAt: 999999,
      root: createMindMapNode({
        id: 'n_root',
        text: 'Knowledge Architecture',
        isExpanded: false,
        position: { x: 123, y: 456 },
        children: [
          createMindMapNode({ id: 'n2', text: 'Canonical Form' }),
          createMindMapNode({
            id: 'n1',
            text: 'Category Theory',
            children: [
              createMindMapNode({ id: 'n1b', text: 'Morphisms' }),
              createMindMapNode({ id: 'n1a', text: 'Objects' }),
            ],
          }),
        ],
      }),
    });
    const rObj = canonicalizeUnimap(docObj);
    assert.equal(rObj.canonicalHash, rMmd.canonicalHash);
    assert.equal(rObj.canonicalJson, canonicalizeUnimap(docObj).canonicalJson);

    // 显式有序分支：顺序变化必须不等
    const ordered1 = createMindMapDocument({
      root: createMindMapNode({
        text: 'Pipeline',
        children: [
          createMindMapNode({ text: 'Step 1' }),
          createMindMapNode({ text: 'Step 2' }),
        ],
      }),
    });
    (ordered1.root as { ordered?: boolean }).ordered = true;

    const ordered2 = createMindMapDocument({
      root: createMindMapNode({
        text: 'Pipeline',
        children: [
          createMindMapNode({ text: 'Step 2' }),
          createMindMapNode({ text: 'Step 1' }),
        ],
      }),
    });
    (ordered2.root as { ordered?: boolean }).ordered = true;

    assert.equal(
      compareCanonical(canonicalizeUnimap(ordered1), canonicalizeUnimap(ordered2)).equivalent,
      false,
      '有序分支重排后标准型必须不等'
    );
    assert.equal(
      compareCanonical(
        canonicalizeUnimap(docObj, { defaultOrdering: 'ordered' }),
        canonicalizeUnimap(mmdText, { defaultOrdering: 'ordered' })
      ).equivalent,
      false,
      'defaultOrdering=ordered 下顺序不同应不等'
    );

    // 修改节点文字必须不等
    const editedDoc = createMindMapDocument({
      root: createMindMapNode({
        text: 'Knowledge Architecture',
        children: [createMindMapNode({ text: 'Canonical Forms Modified' })],
      }),
    });
    assert.equal(compareCanonical(rMmd, canonicalizeUnimap(editedDoc)).equivalent, false);
  });

  it('3. Unicards 原子双部关系集标准型：1 张 basic-reversed vs 2 张互逆 basic、序无关、幂等合并、FSRS 去噪、Cloze 展开', () => {
    const oneReversed: CanonicalCardNoteInput[] = [
      {
        id: 'note-rev-1',
        modelId: 'basic-reversed',
        fields: { Front: 'Functor', Back: 'Structure-preserving map' },
        stability: 14.5,
        difficulty: 3.2,
        due: 1730000000000,
        lapses: 1,
      },
    ];

    const twoBasicReversedOrderAndDup: CanonicalCardNoteInput[] = [
      {
        id: 'note-b2',
        modelId: 'basic',
        fields: { Front: 'Structure-preserving map', Back: 'Functor' },
        stability: 1.0,
        lapses: 0,
      },
      {
        id: 'note-b1',
        modelId: 'basic',
        fields: { Front: 'Functor', Back: 'Structure-preserving map' },
        stability: 99.0,
        lapses: 4,
      },
      {
        id: 'note-b1-dup',
        modelId: 'basic',
        fields: { Front: 'Functor  ', Back: 'Structure-preserving map\r\n' },
      },
    ];

    const c1 = canonicalizeUnicards(oneReversed);
    const c2 = canonicalizeUnicards(twoBasicReversedOrderAndDup);
    assert.equal(c1.kind, 'unicards');
    assert.equal(c1.stats.objectCount, 4); // |K| + |W| = 2 + 2
    assert.equal(c1.stats.morphismCount, 2);
    assert.equal(compareCanonical(c1, c2).equivalent, true, '1 张双向卡应与 2 张互逆单向卡 + 重复合并等价');

    // Cloze 多空展开
    const clozeA: CanonicalCardNoteInput[] = [
      {
        id: 'cloze-1',
        modelId: 'cloze',
        fields: {
          Text: 'In category theory, {{c1::morphisms::arrows}} compose {{c2::associatively}}.',
        },
      },
    ];
    const clozeRes = canonicalizeUnicards(clozeA);
    assert.equal(clozeRes.stats.morphismCount, 2);
    assert.ok(clozeRes.canonicalJson.includes('"cloze"'));
    assert.ok(clozeRes.canonicalJson.includes('[arrows]'));
    assert.ok(clozeRes.canonicalJson.includes('[...]'));

    const clozeChanged = canonicalizeUnicards([
      {
        modelId: 'cloze',
        fields: {
          Text: 'In category theory, {{c1::functors::arrows}} compose {{c2::associatively}}.',
        },
      },
    ]);
    assert.equal(compareCanonical(clozeRes, clozeChanged).equivalent, false);
  });

  it('4. 含环一般箭图标准型：1-WL + 回溯规范标号在同构置换下一致，改边向或标签不等', () => {
    const q1 = canonicalizeQuiver({
      objects: [
        { id: 'v1', kind: 'concept', label: 'Node' },
        { id: 'v2', kind: 'concept', label: 'Node' },
        { id: 'v3', kind: 'concept', label: 'Node' },
        { id: 'v4', kind: 'anchor', label: 'Root' },
      ],
      morphisms: [
        { src: 'v4', dst: 'v1', label: 'INIT' },
        { src: 'v1', dst: 'v2', label: 'NEXT' },
        { src: 'v2', dst: 'v3', label: 'NEXT' },
        { src: 'v3', dst: 'v1', label: 'NEXT' }, // 3-cycle with identical labels
        { src: 'v2', dst: 'v2', label: 'SELF' }, // self-loop breaks symmetry via 1-WL
      ],
    });

    // 同构置换（节点 ID 重命名 + 顶点/边顺序全打乱）
    const q2 = canonicalizeQuiver({
      objects: [
        { id: 'x_c', kind: 'concept', label: 'Node' },
        { id: 'x_r', kind: 'anchor', label: 'Root' },
        { id: 'x_a', kind: 'concept', label: 'Node' },
        { id: 'x_b', kind: 'concept', label: 'Node' },
      ],
      morphisms: [
        { src: 'x_c', dst: 'x_a', label: 'NEXT' },
        { src: 'x_b', dst: 'x_b', label: 'SELF' },
        { src: 'x_a', dst: 'x_b', label: 'NEXT' },
        { src: 'x_r', dst: 'x_a', label: 'INIT' },
        { src: 'x_b', dst: 'x_c', label: 'NEXT' },
      ],
    });
    assert.equal(compareCanonical(q1, q2).equivalent, true, '同构置换的含环箭图必须等价');

    // 完全对称双环（测试 1-WL 无法单独破缺而需回溯对称破缺的场景）
    const symA = canonicalizeQuiver({
      objects: [
        { id: 'a1', kind: 's', label: 'S' },
        { id: 'a2', kind: 's', label: 'S' },
        { id: 'a3', kind: 's', label: 'S' },
      ],
      morphisms: [
        { src: 'a1', dst: 'a2', label: 'E' },
        { src: 'a2', dst: 'a3', label: 'E' },
        { src: 'a3', dst: 'a1', label: 'E' },
      ],
    });
    const symB = canonicalizeQuiver({
      objects: [
        { id: 'b2', kind: 's', label: 'S' },
        { id: 'b3', kind: 's', label: 'S' },
        { id: 'b1', kind: 's', label: 'S' },
      ],
      morphisms: [
        { src: 'b3', dst: 'b1', label: 'E' },
        { src: 'b1', dst: 'b2', label: 'E' },
        { src: 'b2', dst: 'b3', label: 'E' },
      ],
    });
    assert.equal(compareCanonical(symA, symB).equivalent, true, '完全对称 3-环经回溯规范标号必须等价');

    // 翻转方向 -> 不等
    const reversed = canonicalizeQuiver({
      objects: [
        { id: 'x_c', kind: 'concept', label: 'Node' },
        { id: 'x_r', kind: 'anchor', label: 'Root' },
        { id: 'x_a', kind: 'concept', label: 'Node' },
        { id: 'x_b', kind: 'concept', label: 'Node' },
      ],
      morphisms: [
        { src: 'x_a', dst: 'x_c', label: 'NEXT' }, // flipped!
        { src: 'x_b', dst: 'x_b', label: 'SELF' },
        { src: 'x_a', dst: 'x_b', label: 'NEXT' },
        { src: 'x_r', dst: 'x_a', label: 'INIT' },
        { src: 'x_b', dst: 'x_c', label: 'NEXT' },
      ],
    });
    assert.equal(compareCanonical(q1, reversed).equivalent, false);
  });

  it('5. Markdown L1/L3 范畴化：Setext vs ATX 标题、无序列表重排与符号忽略一致，LINKS_TO / CITES 提取正确', () => {
    const mdA = [
      '# Union Architecture',
      '',
      'See [[PointerKernel]] and [Spec](https://example.org/spec) for details [@vaswani2017].',
      '',
      '## Key Properties',
      '',
      '- Fidelity',
      '- Completeness',
      '- Idempotency',
      '',
      '```ts',
      'export function id(x: number) {',
      '  return x;',
      '}',
      '```',
    ].join('\n');

    const mdB = [
      'Union Architecture',
      '==================',
      '',
      'See [[PointerKernel]] and [Spec](https://example.org/spec)',
      'for details [@vaswani2017].',
      '',
      'Key Properties',
      '--------------',
      '',
      '* Idempotency',
      '+ Fidelity',
      '* Completeness',
      '',
      '```TS',
      'export function id(x: number) {',
      '  return x;',
      '}',
      '```',
    ].join('\r\n');

    const resA = canonicalizeMarkdown(mdA);
    const resB = canonicalizeMarkdown(mdB);

    assert.equal(resA.canonical.kind, 'markdown');
    assert.equal(
      compareCanonical(resA.canonical, resB.canonical).equivalent,
      true,
      'Setext vs ATX 与无序列表重排/符号差异必须等价'
    );

    const linkEdges = resA.graph.semEdges.filter((e) => e.relType === 'LINKS_TO');
    const citeEdges = resA.graph.semEdges.filter((e) => e.relType === 'CITES');
    assert.equal(linkEdges.length, 2);
    assert.ok(linkEdges.some((e) => e.dst === 'PointerKernel'));
    assert.ok(linkEdges.some((e) => e.dst === 'https://example.org/spec'));
    assert.equal(citeEdges.length, 1);
    assert.equal(citeEdges[0].dst, 'vaswani2017');

    // 有序列表重排必须不等
    const ol1 = canonicalizeMarkdown('1. First\n2. Second\n');
    const ol2 = canonicalizeMarkdown('1. Second\n2. First\n');
    assert.equal(compareCanonical(ol1.canonical, ol2.canonical).equivalent, false);
  });

  it('6. TypeScript L1-L3 范畴化：L1 排版一致、L2 De Bruijn alpha-等价一致而改导出名不等、L3 顶层 import 序一致', () => {
    const ts1 = `
      // Comment A
      import { beta, alpha } from './helper.js';
      import * as core from './core.js';

      export function computeTotal(items: number[], factor: number): number {
        let sum = 0;
        for (const item of items) {
          const scaled = item * factor;
          sum += scaled;
        }
        return core.finalize(sum, alpha(beta));
      }
    `;

    // L1: 仅改排版、注释、引号、分号、尾逗号
    const ts1Reformatted = `
      import { beta, alpha, } from "./helper.js"
      import * as core from "./core.js"
      /* block comment */
      export function computeTotal(
        items: number[],
        factor: number,
      ): number {
        let sum = 0
        for (const item of items) {
          const scaled = item * factor
          sum += scaled
        }
        return core.finalize(sum, alpha(beta))
      }
    `;

    assert.equal(
      compareCanonical(
        canonicalizeCode(ts1, { language: 'ts', level: 'L1' }).canonical,
        canonicalizeCode(ts1Reformatted, { language: 'ts', level: 'L1' }).canonical
      ).equivalent,
      true,
      'L1 排版与 Trivia 差异必须等价'
    );

    // L2: 局部变量与参数重命名，但保留导出名 computeTotal 与自由变量 core/alpha/beta
    const ts2AlphaRenamed = `
      import { beta, alpha } from './helper.js';
      import * as core from './core.js';

      export function computeTotal(xs: number[], k: number): number {
        let acc = 0;
        for (const elem of xs) {
          const v = elem * k;
          acc += v;
        }
        return core.finalize(acc, alpha(beta));
      }
    `;

    assert.equal(
      compareCanonical(
        canonicalizeCode(ts1, { language: 'ts', level: 'L2' }).canonical,
        canonicalizeCode(ts2AlphaRenamed, { language: 'ts', level: 'L2' }).canonical
      ).equivalent,
      true,
      'L2 局部变量 De Bruijn alpha-等价必须一致'
    );
    assert.equal(
      compareCanonical(
        canonicalizeCode(ts1, { language: 'ts', level: 'L1' }).canonical,
        canonicalizeCode(ts2AlphaRenamed, { language: 'ts', level: 'L1' }).canonical
      ).equivalent,
      false,
      'L1 下局部变量重命名必须不等'
    );

    // 修改导出函数名 -> L2/L3 必须不等
    const tsRenamedExport = ts2AlphaRenamed.replace('computeTotal', 'computeDifferentName');
    assert.equal(
      compareCanonical(
        canonicalizeCode(ts1, { language: 'ts', level: 'L2' }).canonical,
        canonicalizeCode(tsRenamedExport, { language: 'ts', level: 'L2' }).canonical
      ).equivalent,
      false,
      '修改导出符号名后 L2 必须不等'
    );

    // L3: 交换顶层独立 import 声明序与具名导入顺序
    const ts3ReorderedImports = `
      import * as core from './core.js';
      import { alpha, beta } from './helper.js';

      export function computeTotal(xs: number[], k: number): number {
        let acc = 0;
        for (const elem of xs) {
          const v = elem * k;
          acc += v;
        }
        return core.finalize(acc, alpha(beta));
      }
    `;
    assert.equal(
      compareCanonical(
        canonicalizeCode(ts1, { language: 'ts', level: 'L3' }).canonical,
        canonicalizeCode(ts3ReorderedImports, { language: 'ts', level: 'L3' }).canonical
      ).equivalent,
      true,
      'L3 顶层独立 import 序互换必须一致'
    );
    assert.equal(
      compareCanonical(
        canonicalizeCode(ts1, { language: 'ts', level: 'L2' }).canonical,
        canonicalizeCode(ts3ReorderedImports, { language: 'ts', level: 'L2' }).canonical
      ).equivalent,
      false,
      'L2 下未归一化顶层 import 序应保持不等'
    );
  });

  it('7. 跨模态自然函子 + PointerKernel 物化 + decompose & findEquivalent 精准命中', async () => {
    // 跨模态自然函子：无序等价的导图 -> 投影为卡片 -> 标准型仍等价
    const map1 = [
      'mindmap',
      '  Category Theory',
      '    Objects',
      '    Morphisms',
    ].join('\n');
    const map2 = [
      'mindmap',
      '  Category Theory',
      '    Morphisms',
      '    Objects',
    ].join('\n');

    const cards1 = projectUnimapToUnicards(map1, { deckName: 'Math::Category' });
    const cards2 = projectUnimapToUnicards(map2, { deckName: 'Math::Category' });
    assert.equal(
      compareCanonical(canonicalizeUnicards(cards1), canonicalizeUnicards(cards2)).equivalent,
      true,
      '跨模态投影自然性：等价导图投影出的卡片集合标准型必须一致'
    );

    const folded1 = foldUnicardsToUnimap(cards1, 'Category Theory');
    const folded2 = foldUnicardsToUnimap([...cards2].reverse(), 'Category Theory');
    assert.equal(
      compareCanonical(canonicalizeUnimap(folded1), canonicalizeUnimap(folded2)).equivalent,
      true,
      '逆向折叠自然性：重排卡片折叠回导图后标准型必须一致'
    );

    // Gateway + Kernel 端到端物化与 findEquivalent
    const vaultDir = makeTmpDir('uni-canonical-vault-');
    const gateway = await UniGateway.createDefault({
      vaultRoot: vaultDir,
      kernelsDbPath: ':memory:',
    });
    const client = UniGatewayClient.direct(gateway);

    try {
      const kernels = gateway.services.kernels!;
      kernels.vault.writeTextAtomic(
        'src/alpha.ts',
        [
          "import { b, a } from './util.js';",
          'export class Service extends BaseService {',
          '  run(inputVal: number): number {',
          '    const doubled = inputVal * 2;',
          '    return a(b(doubled));',
          '  }',
          '}',
        ].join('\n')
      );
      kernels.vault.writeTextAtomic(
        'src/beta.ts',
        [
          "import { a, b } from './util.js';",
          'export class Service extends BaseService {',
          '  run(x: number): number {',
          '    const tmp = x * 2;',
          '    return a(b(tmp));',
          '  }',
          '}',
        ].join('\n')
      );
      kernels.vault.writeTextAtomic(
        'notes/spec.md',
        '# Category Spec\nSee [[src/alpha.ts]] [@maclane1971].\n'
      );

      const matA = materializeCategorizedFile(kernels.vault, kernels.pointer, 'src/alpha.ts');
      const matB = await client.vault.categorizeFile!({ relPath: 'src/beta.ts', level: 'L3' });
      const matMd = await client.vault.categorizeFile!({ relPath: 'notes/spec.md' });

      assert.equal(matA.canonical.canonicalHash, matB.canonical.canonicalHash);
      assert.ok(matMd.nodeCount >= 2);
      assert.ok(matMd.edgeCount >= 2);

      // pointer.decompose 展开出带各自 canonicalHash 的 Symbol 子图与语义边
      const decompA = await client.pointer.decompose!({ idOrAlias: 'vault://src/alpha.ts', depth: 1 });
      assert.equal(decompA.root.canonicalHash, matA.canonical.canonicalHash);
      assert.ok(decompA.members.some((m) => m.node.kind === 'code.class' && Boolean(m.node.canonicalHash)));
      assert.ok(decompA.members.some((m) => m.node.kind === 'code.method' && Boolean(m.node.canonicalHash)));
      assert.ok(decompA.internalEdges.some((e) => e.relType === 'EXTENDS'));
      assert.ok(decompA.internalEdges.some((e) => e.relType === 'IMPORTS'));
      assert.ok(decompA.internalEdges.some((e) => e.relType === 'CALLS'));

      // pointer.findEquivalent 精准命中两个等价的 vault.file 节点
      const eqRes = await client.pointer.findEquivalent!({ idOrAlias: 'vault://src/alpha.ts' });
      const matchedLabels = eqRes.matches.map((n) => n.label).sort();
      assert.deepEqual(matchedLabels, ['alpha.ts', 'beta.ts']);

      // pointer.compareCanonical RPC 校验
      const cmpRpc = await client.pointer.compareCanonical!({
        a: 'src/alpha.ts',
        b: 'src/beta.ts',
        level: 'L3',
      });
      assert.equal(cmpRpc.equivalent, true);
    } finally {
      await gateway.dispose();
      fs.rmSync(vaultDir, { recursive: true, force: true });
    }
  });

  it('8. 不含 canonical_hash 列的存量旧 SQLite 数据库自动幂等迁移且不破坏原有数据', () => {
    const tmpDir = makeTmpDir('uni-legacy-db-');
    const dbPath = path.join(tmpDir, 'legacy-kernels.db');
    try {
      // 模拟旧版本表结构（无 canonical_hash 列，含已有节点、边与别名）
      const rawDb = new DatabaseSync(dbPath);
      rawDb.exec(`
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
          src_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
          dst_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
          rel_type TEXT NOT NULL,
          order_index INTEGER,
          props_json TEXT NOT NULL,
          scope_pointer_id TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE pointer_aliases (
          alias_uri TEXT PRIMARY KEY,
          pointer_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE kv_meta (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX idx_nodes_kind ON nodes(kind);
        CREATE INDEX idx_nodes_content_hash ON nodes(content_hash);
      `);
      rawDb
        .prepare(
          `INSERT INTO nodes (id, kind, label, props_json, content_hash, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run('ptr:legacy001', 'vault.file', 'legacy.md', '{"legacy":true}', 'hash_old_1', 1000, 1000);
      rawDb
        .prepare(`INSERT INTO pointer_aliases (alias_uri, pointer_id, updated_at) VALUES (?, ?, ?)`)
        .run('vault://legacy.md', 'ptr:legacy001', 1000);
      rawDb.close();

      // 用新版 DbKernel 打开旧库并多次重开校验幂等迁移
      const db1 = new DbKernel({ path: dbPath });
      const cols = db1.sqlQuery<{ name: string }>('PRAGMA table_info(nodes);');
      assert.ok(cols.some((c) => c.name === 'canonical_hash'), '迁移后必须存在 canonical_hash 列');

      const idxList = db1.sqlQuery<{ name: string }>('PRAGMA index_list(nodes);');
      assert.ok(
        idxList.some((idx) => idx.name === 'idx_nodes_canonical_hash'),
        '迁移后必须建立 idx_nodes_canonical_hash 索引'
      );

      const pointer = new PointerKernel(db1);
      const legacyNode = pointer.resolve('vault://legacy.md');
      assert.ok(legacyNode);
      assert.equal(legacyNode.id, 'ptr:legacy001');
      assert.equal(legacyNode.props.legacy, true);
      assert.equal(legacyNode.canonicalHash, null);

      const mdCanon = canonicalizeMarkdown('# Legacy Note\nMigrated cleanly.\n').canonical;
      const updated = pointer.setCanonicalHash(legacyNode.id, mdCanon.canonicalHash);
      assert.equal(updated.canonicalHash, mdCanon.canonicalHash);

      const hits = pointer.findByCanonicalHash(mdCanon.canonicalHash);
      assert.equal(hits.length, 1);
      assert.equal(hits[0].id, 'ptr:legacy001');
      db1.close();

      // 二次打开同一已迁移库验证幂等不报错
      const db2 = new DbKernel({ path: dbPath });
      const pointer2 = new PointerKernel(db2);
      assert.equal(pointer2.getNode('ptr:legacy001')?.canonicalHash, mdCanon.canonicalHash);
      db2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
