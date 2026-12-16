/**
 * UniMaterials（MaterialsSubengine）单元测试与 Gateway RPC / Query Console 集成自证
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createEngineKernels,
  type EngineKernels,
  type WebTransport,
} from '../dist/kernels/index.js';
import { KernelDatasetStore, type ZoteroPaperSource } from '../dist/dataset/index.js';
import { QuoteSubengine } from '../dist/quote/index.js';
import {
  MaterialsStorageService,
  ProductExportService,
  resolveDefaultMaterialsRoot,
} from '../dist/product/index.js';
import { MaterialsSubengine } from '../dist/materials/index.js';
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MATERIALS_SRC_DIR = path.resolve(__dirname, '..', 'src', 'materials');
const EXTEND_SRC_FILE = path.resolve(__dirname, '..', 'src', 'gateway', 'extend.ts');
const EMOJI_RE = /\p{Extended_Pictographic}/u;

const SAMPLE_CROSSREF = {
  status: 'ok',
  message: {
    DOI: '10.1000/test-doi-1',
    URL: 'https://doi.org/10.1000/test-doi-1',
    type: 'journal-article',
    title: ['Structured Material Knowledge Graphs'],
    'container-title': ['Journal of Union Systems'],
    author: [
      { given: 'Ada', family: 'Lovelace' },
      { given: 'Alan', family: 'Turing' },
    ],
    published: { 'date-parts': [[2024, 5, 1]] },
    abstract: 'We unify academic and media materials.',
    subject: ['Knowledge Graphs'],
  },
};

const SAMPLE_ARXIV_XML = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2401.12345v1</id>
    <published>2024-01-20T00:00:00Z</published>
    <title>Unified Pointer Categories</title>
    <summary>Abstract for unified pointer categories.</summary>
    <author><name>Grace Hopper</name></author>
    <category term="cs.SE"/>
  </entry>
</feed>`;

function createMockTransport(opts: { failNetwork?: boolean } = {}): WebTransport {
  return async (url) => {
    if (opts.failNetwork) {
      throw new Error('offline network error');
    }
    if (url.includes('api.crossref.org/works/10.1000%2Ftest-doi-1')) {
      return new Response(JSON.stringify(SAMPLE_CROSSREF), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('export.arxiv.org/api/query')) {
      return new Response(SAMPLE_ARXIV_XML, {
        status: 200,
        headers: { 'content-type': 'application/atom+xml' },
      });
    }
    if (url.startsWith('https://example.org/article')) {
      return new Response(
        '<html><head><title>Example Design Reference</title></head><body><p>Color palette notes.</p></body></html>',
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    return new Response('Not found', { status: 404 });
  };
}

describe('MaterialsSubengine — 复合原料库与 Unidata 查询控制台自证', () => {
  let wsRoot = '';
  let materialsDir = '';
  let productRoot = '';
  let kernels: EngineKernels;
  let quote: QuoteSubengine;
  let datasetStore: KernelDatasetStore;
  let product: ProductExportService;
  let materialStorage: MaterialsStorageService;
  let materials: MaterialsSubengine;

  beforeEach(async () => {
    wsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unimat-ws-'));
    materialsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'unimat-mat-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unimat-prod-'));
    kernels = createEngineKernels({
      dbPath: ':memory:',
      workspaceRoot: wsRoot,
      webPolicy: { transport: createMockTransport() },
    });
    quote = new QuoteSubengine(kernels);
    datasetStore = new KernelDatasetStore(kernels);
    product = new ProductExportService({ workspaceRoot: wsRoot, productRoot });
    materialStorage = new MaterialsStorageService({ materialsRoot: materialsDir });
    materials = new MaterialsSubengine({
      kernels,
      quote,
      datasetStore,
      writeProductFile: (relPath, content) => product.writeText(relPath, content),
      materialsRoot: materialsDir,
      workspaceRoot: wsRoot,
      productRoot,
      materialStorage,
    });
  });

  afterEach(async () => {
    kernels.dispose();
    await fs.rm(wsRoot, { recursive: true, force: true });
    await fs.rm(materialsDir, { recursive: true, force: true });
    await fs.rm(productRoot, { recursive: true, force: true });
  });

  it('0. 副作用边界与无彩色 Emoji 静态检查', async () => {
    const files = await fs.readdir(MATERIALS_SRC_DIR);
    assert.ok(files.length >= 5);
    for (const f of files) {
      if (!f.endsWith('.ts')) continue;
      const src = await fs.readFile(path.join(MATERIALS_SRC_DIR, f), 'utf8');
      assert.equal(
        /from\s+['"]node:fs(?:\/promises)?['"]|require\(['"]node:fs/.test(src),
        false,
        `${f} must not import node:fs`
      );
      assert.equal(/\bfetch\s*\(/.test(src), false, `${f} must not call bare fetch`);
      assert.equal(EMOJI_RE.test(src), false, `${f} must not contain colored Unicode emojis`);
    }
    const extendSrc = await fs.readFile(EXTEND_SRC_FILE, 'utf8');
    assert.equal(
      /from\s+['"]node:fs(?:\/promises)?['"]|require\(['"]node:fs/.test(extendSrc),
      false,
      'gateway/extend.ts must not import node:fs'
    );
    assert.equal(EMOJI_RE.test(extendSrc), false, 'gateway/extend.ts must not contain emojis');
  });

  it('1. 多模态摄取（BibTeX / RIS / Text / File / DOI / arXiv / URL）与去重聚类', async () => {
    const bib = `
@article{vaswani2017attention,
  author = {Vaswani, Ashish and Shazeer, Noam},
  title = {Attention Is All You Need},
  journal = {NeurIPS},
  year = {2017},
  doi = {10.48550/arXiv.1706.03762}
}

@inproceedings{devlin2019bert,
  author = {Devlin, Jacob and Chang, Ming-Wei},
  title = {BERT: Pre-training of Deep Bidirectional Transformers},
  booktitle = {NAACL},
  year = {2019}
}
`;
    const bibRes = await materials.ingest({
      sourceType: 'bibtex',
      payload: bib,
      tags: ['nlp'],
    });
    assert.equal(bibRes.items.length, 2);
    assert.equal(bibRes.created, true);
    assert.equal(bibRes.items[0]!.assetType, 'paper');
    assert.equal(bibRes.items[0]!.year, 2017);
    assert.equal(bibRes.items[0]!.tags.some((t) => t.slug === 'nlp'), true);

    // 幂等重摄取去重
    const bibDup = await materials.ingest({ sourceType: 'bibtex', payload: bib });
    assert.equal(bibDup.deduplicated, true);
    assert.equal(bibDup.items[0]!.id, bibRes.items[0]!.id);

    const ris = `TY  - JOUR
TI  - Deep Residual Learning for Image Recognition
AU  - He, Kaiming
AU  - Zhang, Xiangyu
PY  - 2016
JO  - CVPR
DO  - 10.1109/CVPR.2016.90
ER  - 
`;
    const risRes = await materials.ingest({ sourceType: 'ris', payload: ris });
    assert.equal(risRes.created, true);
    assert.equal(risRes.item.title, 'Deep Residual Learning for Image Recognition');
    assert.equal(risRes.item.doi, '10.1109/CVPR.2016.90');

    // Text ingest
    const textRes = await materials.ingest({
      sourceType: 'text',
      payload: '# Architecture Notes\n\nKernel-first materials pipeline.',
      assetType: 'document',
    });
    assert.equal(textRes.created, true);
    assert.equal(textRes.item.assetType, 'document');

    // File ingest via VaultKernel
    await fs.mkdir(path.join(wsRoot, 'assets'), { recursive: true });
    await fs.writeFile(path.join(wsRoot, 'assets', 'hero.png'), Buffer.from([137, 80, 78, 71]));
    await fs.writeFile(path.join(wsRoot, 'assets', 'helper.ts'), 'export const x = 1;\n');
    const imgRes = await materials.ingest({ sourceType: 'file', payload: 'assets/hero.png' });
    const codeRes = await materials.ingest({ sourceType: 'file', payload: 'assets/helper.ts' });
    assert.equal(imgRes.item.assetType, 'image');
    assert.equal(imgRes.item.mimeType, 'image/png');
    assert.equal(imgRes.item.attachments.length, 1);
    assert.equal(codeRes.item.assetType, 'code');

    // DOI & arXiv & URL (mocked WebKernel)
    const doiRes = await materials.ingest({ sourceType: 'doi', payload: '10.1000/test-doi-1' });
    assert.equal(doiRes.item.title, 'Structured Material Knowledge Graphs');
    assert.equal(doiRes.item.year, 2024);

    const arxivRes = await materials.ingest({ sourceType: 'arxiv', payload: '2401.12345' });
    assert.equal(arxivRes.item.title, 'Unified Pointer Categories');

    const urlRes = await materials.ingest({
      sourceType: 'url',
      payload: 'https://example.org/article',
    });
    assert.equal(urlRes.item.assetType, 'webpage');
    assert.equal(urlRes.item.title, 'Example Design Reference');

    // Offline fallback test for DOI
    const offlineKernels = createEngineKernels({
      dbPath: ':memory:',
      workspaceRoot: wsRoot,
      webPolicy: { transport: createMockTransport({ failNetwork: true }) },
    });
    try {
      const offlineMat = new MaterialsSubengine({
        kernels: offlineKernels,
        quote: new QuoteSubengine(offlineKernels),
      });
      const offlineDoi = await offlineMat.ingest({
        sourceType: 'doi',
        payload: '10.5555/offline-paper',
        title: 'Offline Fallback Paper',
        meta: { year: 2023, authors: ['Alice Smith'] },
      });
      assert.equal(offlineDoi.item.assetType, 'paper');
      assert.equal(offlineDoi.item.title, 'Offline Fallback Paper');
      assert.ok(offlineDoi.warning);
    } finally {
      offlineKernels.dispose();
    }
  });

  it('2. Tag DAG 创建、环路拒绝与 includeSubtags 传递闭包检索', async () => {
    const ml = materials.tagCreate({ name: 'Machine Learning', slug: 'ml', group: 'ai' });
    const dl = materials.tagCreate({
      name: 'Deep Learning',
      slug: 'dl',
      parentTagId: ml.id,
      group: 'ai',
    });
    const transformer = materials.tagCreate({
      name: 'Transformer',
      slug: 'transformer',
      parentTagId: dl.id,
      aliases: ['self-attention'],
    });

    // 环路拒绝：将祖先 ml 设为后代 transformer 的子标签 -> 抛出环路错误
    assert.throws(
      () => materials.tagUpdate({ idOrSlug: ml.id, parentTagId: transformer.id }),
      /环路/
    );
    assert.throws(
      () => materials.tagUpdate({ idOrSlug: ml.id, parentTagId: ml.id }),
      /环路/
    );

    const tree = materials.tagTree();
    assert.equal(tree.length, 1);
    assert.equal(tree[0]!.slug, 'ml');
    assert.equal(tree[0]!.children[0]!.slug, 'dl');
    assert.equal(tree[0]!.children[0]!.children[0]!.slug, 'transformer');

    const paper = await materials.ingest({
      sourceType: 'text',
      payload: 'Attention paper notes',
      title: 'Transformer Architecture Note',
      assetType: 'paper',
      tags: ['transformer'],
    });

    const directOnly = materials.search({ tagSlugs: ['ml'], includeSubtags: false });
    assert.equal(directOnly.length, 0);

    const withSubtags = materials.search({ tagSlugs: ['ml'], includeSubtags: true });
    assert.equal(withSubtags.length, 1);
    assert.equal(withSubtags[0]!.id, paper.item.id);
  });

  it('3. 静态合集与动态智能合集（AST + 只读 SQL）求值', async () => {
    const col = materials.collectionCreate({ name: 'Core Reading' });
    const p1 = await materials.ingest({
      sourceType: 'text',
      payload: 'High rated paper',
      title: 'Paper One',
      assetType: 'paper',
      triageStatus: 'curated',
    });
    const p2 = await materials.ingest({
      sourceType: 'text',
      payload: 'Draft note',
      title: 'Draft Two',
      assetType: 'document',
      triageStatus: 'inbox',
    });
    materials.updateMeta({ id: p1.item.id, rating: 5, year: 2024 });
    materials.collectionAddItems({ collectionId: col.id, itemIds: [p1.item.id, p2.item.id] });

    const colTree = materials.collectionTree();
    assert.equal(colTree[0]!.itemIds.length, 2);

    const smartAst = materials.smartCollectionCreate({
      name: 'Curated Top Papers',
      mode: 'ast',
      filterAst: {
        assetTypes: ['paper'],
        triageStatuses: ['curated'],
        minRating: 4,
      },
    });
    const evalAst = materials.smartCollectionEval(smartAst.id);
    assert.equal(evalAst.count, 1);
    assert.equal(evalAst.items[0]!.id, p1.item.id);

    const smartSql = materials.smartCollectionCreate({
      name: 'All Material Nodes SQL',
      mode: 'sql',
      compiledQuery: "SELECT id FROM nodes WHERE kind = 'material.item'",
    });
    const evalSql = materials.smartCollectionEval(smartSql.id);
    assert.equal(evalSql.count, 2);
  });

  it('4. 批注镜像 QuoteSubengine、批注产物导出、文献导出与路径穿越防护', async () => {
    await fs.mkdir(path.join(wsRoot, 'papers'), { recursive: true });
    await fs.writeFile(path.join(wsRoot, 'papers', 'study.pdf'), '%PDF-1.4 fake content');

    const ingested = await materials.ingest({
      sourceType: 'doi',
      payload: '10.1000/test-doi-1',
    });
    materials.attach({
      materialId: ingested.item.id,
      role: 'primary',
      vaultRelPath: 'papers/study.pdf',
      mimeType: 'application/pdf',
    });

    const ann = materials.annotate({
      materialId: ingested.item.id,
      quoteText: 'We unify academic and media materials.',
      note: 'Core thesis statement',
      locator: { page: 2, rect: [10, 20, 100, 40] },
      color: 'yellow',
      tags: ['thesis'],
    });
    assert.ok(ann.quoteExcerptId);
    assert.equal(materials.listAnnotations({ materialId: ingested.item.id }).length, 1);

    // 导出批注产物 (Markdown + JSON)
    const exportedAnn = materials.exportAnnotationsProduct({
      materialId: ingested.item.id,
      format: 'both',
      outRelPath: 'annotations/study-notes.md',
    });
    assert.equal(exportedAnn.count, 1);
    assert.match(exportedAnn.markdown, /Core thesis statement/);
    const mdDisk = await fs.readFile(exportedAnn.outPath, 'utf8');
    assert.match(mdDisk, /We unify academic and media materials/);
    assert.ok(exportedAnn.jsonPath);
    const jsonDisk = JSON.parse(await fs.readFile(exportedAnn.jsonPath!, 'utf8')) as {
      annotationCount: number;
    };
    assert.equal(jsonDisk.annotationCount, 1);

    // 路径穿越拒绝
    assert.throws(
      () =>
        materials.exportAnnotationsProduct({
          materialId: ingested.item.id,
          outRelPath: '../escape.md',
        }),
      /安全错误/
    );
    assert.throws(
      () =>
        materials.exportAnnotationsProduct({
          materialId: ingested.item.id,
          outRelPath: '/tmp/abs-escape.md',
        }),
      /安全错误/
    );

    // 导出参考文献 (bibtex / csl-json / ris / markdown)
    const bibOut = materials.exportBibliography({
      format: 'bibtex',
      outRelPath: 'bibs/refs.bib',
      writeToProduct: true,
    });
    assert.equal(bibOut.count, 1);
    assert.match(bibOut.content, /Structured Material Knowledge Graphs/);
    assert.ok(bibOut.outPath);
    assert.equal(await fs.readFile(bibOut.outPath!, 'utf8'), bibOut.content);

    const cslOut = materials.exportBibliography({ format: 'csl-json' });
    const cslArr = JSON.parse(cslOut.content) as Array<{ title: string; DOI: string }>;
    assert.equal(cslArr[0]!.DOI, '10.1000/test-doi-1');

    const risOut = materials.exportBibliography({ format: 'ris' });
    assert.match(risOut.content, /^TY\s+-\s+JOUR/m);
    assert.match(risOut.content, /DO\s+-\s+10\.1000\/test-doi-1/);

    const mdOut = materials.exportBibliography({ format: 'markdown' });
    assert.match(mdOut.content, /# Bibliography/);

    assert.throws(
      () =>
        materials.exportBibliography({
          format: 'bibtex',
          outRelPath: '../../bad.bib',
        }),
      /安全错误/
    );

    // 删除批注
    const delAnn = materials.deleteAnnotation(ann.id);
    assert.equal(delAnn.deleted, true);
    assert.equal(materials.listAnnotations({ materialId: ingested.item.id }).length, 0);
  });

  it('5. importFolder、syncZotero 与 migrateLegacyDatasets 幂等性验证', async () => {
    // vaultSubdir 非破坏性索引 + 外部文件夹导入
    await fs.mkdir(path.join(wsRoot, 'refs'), { recursive: true });
    await fs.writeFile(path.join(wsRoot, 'refs', 'diagram.svg'), '<svg></svg>');

    const extDir = await fs.mkdtemp(path.join(os.tmpdir(), 'unimat-ext-'));
    try {
      await fs.writeFile(path.join(extDir, 'font.woff2'), 'fake-font-bytes');
      const vaultImport = await materials.importFolder({
        vaultSubdir: 'refs',
        tags: ['ref-asset'],
      });
      assert.equal(vaultImport.importedCount, 1);
      assert.equal(vaultImport.items[0]!.vaultRelPath, 'refs/diagram.svg');

      const extImport = await materials.importFolder({
        dirPath: extDir,
        tags: ['font-pack'],
      });
      assert.equal(extImport.importedCount, 1);
      assert.equal(extImport.items[0]!.assetType, 'font');
    } finally {
      await fs.rm(extDir, { recursive: true, force: true });
    }

    // Zotero 同步幂等性
    const mockZotero: ZoteroPaperSource = {
      readPapers: async () => ({
        mode: 'api',
        papers: [
          {
            id: 'smith2022graphs',
            citekey: 'smith2022graphs',
            key: 'ZOTKEY01',
            itemType: 'journalArticle',
            title: 'Graph Indexes for Knowledge Management',
            creators: ['Jane Smith'],
            year: 2022,
            doi: '10.1234/zot.2022',
            publicationTitle: 'VLDB',
            tags: ['graphs', 'zotero-sync'],
            collections: ['Reading List'],
            attachments: [{ path: '/tmp/fake-paper.pdf', contentType: 'application/pdf' }],
          },
        ],
      }),
    };
    const matZot = new MaterialsSubengine({
      kernels,
      quote,
      datasetStore,
      zoteroAdapter: mockZotero,
    });
    const z1 = await matZot.syncZotero();
    assert.equal(z1.syncedCount, 1);
    assert.equal(z1.createdCount, 1);
    const z2 = await matZot.syncZotero();
    assert.equal(z2.createdCount, 0);
    assert.equal(z2.updatedCount, 1);

    // migrateLegacyDatasets 幂等迁移（含 literature/papers, web, materials）
    datasetStore.save('literature', 'papers', {
      meta: { id: 'papers', category: 'literature', title: 'Zotero Papers', version: 1 },
      payload: {
        citation: { title: 'Zotero Papers', authors: [] },
        clips: [],
        papers: [
          {
            id: 'lee2021legacy',
            citekey: 'lee2021legacy',
            zoteroKey: 'LEGZOT99',
            itemType: 'journalArticle',
            title: 'Legacy Zotero Paper',
            creators: ['Bob Lee'],
            year: 2021,
            tags: ['legacy-tag'],
            collections: [],
            attachments: [],
            clips: [{ id: 'c1', quote: 'Legacy abstract clip.' }],
          },
        ],
      },
    });
    datasetStore.save('web', 'clip-1', {
      title: 'Legacy Web Clip',
      url: 'https://legacy.example.com/post',
      content: 'Saved article body',
    });
    datasetStore.save('materials', 'mat-1', {
      title: 'Legacy Asset',
      vaultRelPath: 'refs/diagram.svg',
    });

    const m1 = materials.migrateLegacyDatasets();
    assert.equal(m1.migrated, 3);
    assert.equal(m1.skipped, 0);

    const m2 = materials.migrateLegacyDatasets();
    assert.equal(m2.migrated, 0);
    assert.equal(m2.skipped, 3);
  });

  it('6. Gateway materials.* RPC、dataset.queryConsole 只读安全边界与 switchVault 联动', async () => {
    const gateway = await UniGateway.createDefault({
      workspaceRoot: wsRoot,
      productRoot,
      kernelsDbPath: ':memory:',
      registryPath: path.join(wsRoot, '.reg.json'),
    });
    mountThinClientNamespaces(gateway);
    const client = UniGatewayClient.direct(gateway);

    try {
      const tag = (await client.call('materials', 'tagCreate', {
        name: 'AI Research',
        slug: 'ai-research',
      })) as { id: string; slug: string };
      assert.equal(tag.slug, 'ai-research');

      const ingested = (await client.call('materials', 'ingest', {
        sourceType: 'text',
        payload: 'Gateway materials payload',
        title: 'Gateway Material Item',
        tags: ['ai-research'],
      })) as { item: { id: string; title: string } };
      assert.equal(ingested.item.title, 'Gateway Material Item');

      // dataset.queryConsole SQL & Cypher
      const sqlOk = (await client.call('dataset', 'queryConsole', {
        mode: 'sql',
        query: "SELECT id, kind, label FROM nodes WHERE kind = 'material.item'",
      })) as { columns: string[]; rows: unknown[][]; rowCount: number; mode: string };
      assert.equal(sqlOk.mode, 'sql');
      assert.equal(sqlOk.rowCount, 1);
      assert.deepEqual(sqlOk.columns, ['id', 'kind', 'label']);

      const cypherOk = (await client.call('dataset', 'queryConsole', {
        mode: 'cypher',
        query: 'MATCH (n:material.item) RETURN n.id AS id, n.label AS label',
      })) as { columns: string[]; rows: unknown[][]; rowCount: number; mode: string };
      assert.equal(cypherOk.mode, 'cypher');
      assert.equal(cypherOk.rowCount, 1);

      // 只读拦截：DROP / DELETE / INSERT / 多语句均被拒绝
      for (const badSql of [
        'DROP TABLE nodes',
        'DELETE FROM nodes',
        "INSERT INTO kv_meta VALUES ('a', '1', 0)",
        'SELECT 1; DROP TABLE nodes',
        'PRAGMA journal_mode = WAL',
      ]) {
        const resp = await gateway.handle({
          id: 'qbad',
          ns: 'dataset',
          method: 'queryConsole',
          params: { mode: 'sql', query: badSql },
        });
        assert.equal(resp.ok, false, `SQL must be rejected: ${badSql}`);
        assert.equal(resp.error?.code, 'INVALID_PARAMS');
      }

      // switchVault 联动重置（含 materialsRoot 验证与显式三目录覆盖）
      const vault2 = await fs.mkdtemp(path.join(os.tmpdir(), 'unimat-ws2-'));
      const customMat2 = await fs.mkdtemp(path.join(os.tmpdir(), 'unimat-mat2-'));
      const customProd2 = await fs.mkdtemp(path.join(os.tmpdir(), 'unimat-prod2-'));
      try {
        const info1 = (await client.call('materials', 'info', {})) as {
          materialsRoot: string;
          workspaceRoot: string;
          productRoot: string;
          counts: { items: number };
        };
        assert.equal(info1.materialsRoot, resolveDefaultMaterialsRoot(wsRoot));
        assert.equal(info1.workspaceRoot, path.resolve(wsRoot));
        assert.equal(info1.productRoot, path.resolve(productRoot));
        assert.equal(info1.counts.items, 1);

        await client.call('vault', 'switchVault', {
          root: vault2,
          materialsRoot: customMat2,
          productRoot: customProd2,
        });
        const info2 = (await client.call('materials', 'info', {})) as {
          materialsRoot: string;
          workspaceRoot: string;
          productRoot: string;
          counts: { items: number };
        };
        assert.equal(info2.materialsRoot, path.resolve(customMat2));
        assert.equal(info2.workspaceRoot, path.resolve(vault2));
        assert.equal(info2.productRoot, path.resolve(customProd2));
        assert.equal(info2.counts.items, 0);

        const list2 = (await client.call('materials', 'list', {})) as unknown[];
        assert.equal(list2.length, 0);
      } finally {
        await fs.rm(vault2, { recursive: true, force: true });
        await fs.rm(customMat2, { recursive: true, force: true });
        await fs.rm(customProd2, { recursive: true, force: true });
        await fs.rm(resolveDefaultMaterialsRoot(wsRoot), { recursive: true, force: true });
      }
    } finally {
      await gateway.dispose();
    }
  });

  it('7. 三目录隔离：外部文件 ingest 落盘于 materialsRoot 而非 workspaceRoot，含防穿越守卫与别名解析', async () => {
    const extDir = await fs.mkdtemp(path.join(os.tmpdir(), 'unimat-ext-file-'));
    try {
      const extPdf = path.join(extDir, 'paper-source.pdf');
      const pdfBytes = Buffer.from('%PDF-1.7\n%TripleDirectoryTest\n', 'utf8');
      await fs.writeFile(extPdf, pdfBytes);

      // info() 校验三目录绑定与计数
      const infoBefore = materials.info();
      assert.equal(infoBefore.materialsRoot, path.resolve(materialsDir));
      assert.equal(infoBefore.workspaceRoot, path.resolve(wsRoot));
      assert.equal(infoBefore.productRoot, path.resolve(productRoot));
      assert.equal(infoBefore.counts.items, 0);

      // 摄取外部物理文件 -> 写入 materialsRoot，不得污染 workspaceRoot
      const ing = await materials.ingest({
        sourceType: 'file',
        payload: extPdf,
        tags: ['triple-dir'],
      });
      assert.equal(ing.created, true);
      assert.ok(ing.item.materialsRelPath);
      assert.equal(ing.item.vaultRelPath, undefined);
      assert.equal(ing.item.attachments[0]?.materialsRelPath, ing.item.materialsRelPath);

      const storedPath = path.join(materialsDir, ing.item.materialsRelPath!);
      assert.deepEqual(await fs.readFile(storedPath), pdfBytes);

      // 确认 workspaceRoot 未被写入 materials/ 或该文件
      const wsEntries = await fs.readdir(wsRoot);
      assert.equal(wsEntries.includes('materials'), false);
      assert.equal(wsEntries.includes('files'), false);

      // materials://file/<relPath> 别名可反解
      const resolvedByAlias = materials.get(`materials://file/${ing.item.materialsRelPath!}`);
      assert.ok(resolvedByAlias);
      assert.equal(resolvedByAlias!.id, ing.item.id);

      // contentHash 去重不产生重复文件
      const extDup = path.join(extDir, 'paper-copy.pdf');
      await fs.writeFile(extDup, pdfBytes);
      const dupRes = await materials.ingest({ sourceType: 'file', payload: extDup });
      assert.equal(dupRes.created, false);
      assert.equal(dupRes.deduplicated, true);
      assert.equal(dupRes.item.id, ing.item.id);

      // 路径穿越守卫（MaterialsStorageService）
      assert.throws(() => materialStorage.readMaterialFile('../escape.pdf'), /安全错误/);
      assert.throws(() => materialStorage.writeMaterialText('../escape.txt', 'bad'), /安全错误/);
      assert.throws(() => materialStorage.listMaterialsDir('../../etc'), /安全错误/);

      const infoAfter = materials.info();
      assert.equal(infoAfter.counts.items, 1);
      assert.equal(infoAfter.counts.attachments, 1);
      assert.equal(infoAfter.counts.tags, 1);
    } finally {
      await fs.rm(extDir, { recursive: true, force: true });
    }
  });
});
