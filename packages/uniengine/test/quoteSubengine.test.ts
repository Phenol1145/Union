/**
 * Quote Subengine（For Human: quote subengine）单元测试与 Gateway RPC 集成自证
 *
 * 覆盖：
 * 1. 副作用边界检查：src/quote/ 零裸 fetch、零 node:fs；
 * 2. Mock WebKernel transport 验证 Crossref DOI 解析与 arXiv Atom XML 解析；
 * 3. 六种学术引用格式（bibtex / apa / ieee / mla / chicago / gbt7714）；
 * 4. upsertPaper 幂等更新与多别名绑定（unipapers:// / doi: / arxiv:），不裂变；
 * 5. createExcerpt 经 PointerKernel.compose 增量归属、getPaper 经 decompose 展开、
 *    listExcerpts 双范式检索、以及跨 map / card / office 结构的 whereUsed 反向溯源；
 * 6. exportBibtex 经 VaultKernel.writeTextAtomic 原子落盘与路径越界防护；
 * 7. Gateway `quote.*` 全部 9 个 RPC 方法与 `vault.switchVault` 联动重建验证。
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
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
import {
  QuoteSubengine,
  QUOTE_CITATION_STYLES,
  type QuotePaperInput,
} from '../dist/quote/index.js';
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const QUOTE_SRC_DIR = path.resolve(__dirname, '..', 'src', 'quote');

const SAMPLE_CROSSREF_JSON = {
  status: 'ok',
  message: {
    DOI: '10.1145/3292500.3330701',
    URL: 'https://doi.org/10.1145/3292500.3330701',
    type: 'proceedings-article',
    title: ['Optuna: A Next-generation Hyperparameter Optimization Framework'],
    'container-title': ['Proceedings of the 25th ACM SIGKDD International Conference on Knowledge Discovery & Data Mining'],
    author: [
      { given: 'Takuya', family: 'Akiba' },
      { given: 'Shotaro', family: 'Sano' },
      { given: 'Toshihiko', family: 'Yanase' },
      { given: 'Takeru', family: 'Ohta' },
    ],
    published: { 'date-parts': [[2019, 7, 25]] },
    page: '2623-2631',
    publisher: 'ACM',
    abstract: '<jats:p>We present &amp; evaluate Optuna, a define-by-run framework.</jats:p>',
    link: [
      { URL: 'https://example.org/optuna.pdf', 'content-type': 'application/pdf' },
    ],
    subject: ['Machine Learning', 'Optimization'],
  },
};

const SAMPLE_ARXIV_XML = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <id>http://arxiv.org/abs/1706.03762v7</id>
    <published>2017-06-12T17:57:34Z</published>
    <title>Attention Is All You
      Need</title>
    <summary>The dominant sequence transduction models are based on complex recurrent or
      convolutional neural networks &amp; attention mechanisms.</summary>
    <author><name>Ashish Vaswani</name></author>
    <author><name>Noam Shazeer</name></author>
    <author><name>Niki Parmar</name></author>
    <arxiv:doi>10.48550/arXiv.1706.03762</arxiv:doi>
    <arxiv:journal_ref>NeurIPS 2017</arxiv:journal_ref>
    <category term="cs.CL" scheme="http://arxiv.org/schemas/atom"/>
    <category term="cs.LG" scheme="http://arxiv.org/schemas/atom"/>
  </entry>
</feed>`;

function createMockWebTransport(): {
  transport: WebTransport;
  requestedUrls: string[];
} {
  const requestedUrls: string[] = [];
  const transport: WebTransport = async (url) => {
    requestedUrls.push(url);
    if (url.startsWith('https://api.crossref.org/works/10.1145%2F3292500.3330701')) {
      return new Response(JSON.stringify(SAMPLE_CROSSREF_JSON), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.startsWith('https://api.crossref.org/works/10.9999%2Fmissing')) {
      return new Response('Resource not found.', { status: 404 });
    }
    if (url.startsWith('https://export.arxiv.org/api/query?id_list=1706.03762')) {
      return new Response(SAMPLE_ARXIV_XML, {
        status: 200,
        headers: { 'content-type': 'application/atom+xml' },
      });
    }
    if (url.startsWith('https://export.arxiv.org/api/query?id_list=9999.99999')) {
      return new Response('<feed><entry><title>Error</title></entry></feed>', {
        status: 200,
        headers: { 'content-type': 'application/atom+xml' },
      });
    }
    return new Response('Not Found', { status: 404 });
  };
  return { transport, requestedUrls };
}

describe('QuoteSubengine — 副作用边界、解析、引用格式化、Pointer 组合与 Gateway RPC', () => {
  let tmpRoot = '';
  let kernels: EngineKernels;
  let quote: QuoteSubengine;
  let requestedUrls: string[] = [];

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-quote-subengine-'));
    const mock = createMockWebTransport();
    requestedUrls = mock.requestedUrls;
    kernels = createEngineKernels({
      dbPath: ':memory:',
      vaultRoot: tmpRoot,
      webPolicy: { transport: mock.transport },
    });
    quote = new QuoteSubengine(kernels);
  });

  afterEach(async () => {
    kernels.dispose();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('0. 副作用边界检查：src/quote/ 严禁直接导入 node:fs 或调用裸 fetch', async () => {
    const files = (await fs.readdir(QUOTE_SRC_DIR)).filter((f) => f.endsWith('.ts'));
    assert.ok(files.length >= 2);
    for (const file of files) {
      const content = await fs.readFile(path.join(QUOTE_SRC_DIR, file), 'utf8');
      assert.ok(!/from\s+['"](?:node:)?fs(?:\/promises)?['"]/.test(content), `${file} 不得直接导入 fs`);
      assert.ok(!/\bfetch\s*\(/.test(content), `${file} 不得直接调用裸 fetch`);
    }
  });

  it('1. 经 Web Kernel 解析 Crossref DOI 与 arXiv Atom XML 元数据', async () => {
    const doiPaper = await quote.resolveDoi('https://doi.org/10.1145/3292500.3330701');
    assert.equal(doiPaper.title, 'Optuna: A Next-generation Hyperparameter Optimization Framework');
    assert.deepEqual(doiPaper.authors, [
      'Takuya Akiba',
      'Shotaro Sano',
      'Toshihiko Yanase',
      'Takeru Ohta',
    ]);
    assert.equal(doiPaper.year, 2019);
    assert.equal(doiPaper.itemType, 'conferencePaper');
    assert.equal(doiPaper.doi, '10.1145/3292500.3330701');
    assert.equal(doiPaper.pages, '2623-2631');
    assert.equal(doiPaper.pdfUrl, 'https://example.org/optuna.pdf');
    assert.equal(doiPaper.abstract, 'We present & evaluate Optuna, a define-by-run framework.');
    assert.equal(doiPaper.citeKey, 'akiba2019optuna');

    const arxivPaper = await quote.resolveArxiv('https://arxiv.org/abs/1706.03762v7');
    assert.equal(arxivPaper.title, 'Attention Is All You Need');
    assert.deepEqual(arxivPaper.authors, ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar']);
    assert.equal(arxivPaper.year, 2017);
    assert.equal(arxivPaper.venue, 'NeurIPS 2017');
    assert.equal(arxivPaper.arxivId, '1706.03762');
    assert.equal(arxivPaper.doi, '10.48550/arXiv.1706.03762');
    assert.equal(arxivPaper.url, 'https://arxiv.org/abs/1706.03762');
    assert.ok(arxivPaper.abstract?.includes('& attention mechanisms.'));
    assert.deepEqual(arxivPaper.tags, ['cs.CL', 'cs.LG']);
    assert.equal(arxivPaper.citeKey, 'vaswani2017attention');

    assert.equal(requestedUrls.length, 2);
    assert.ok(requestedUrls[0].startsWith('https://api.crossref.org/works/'));
    assert.ok(requestedUrls[1].startsWith('https://export.arxiv.org/api/query?id_list='));

    await assert.rejects(() => quote.resolveDoi('10.9999/missing'), /HTTP 404/);
    await assert.rejects(() => quote.resolveArxiv('9999.99999'), /无效的 arXiv ID/);
  });

  it('2. 支持全部 6 种引用格式（bibtex / apa / ieee / mla / chicago / gbt7714）', () => {
    const paper: QuotePaperInput = {
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar', 'Jakob Uszkoreit'],
      year: 2017,
      venue: 'Advances in Neural Information Processing Systems',
      itemType: 'conferencePaper',
      doi: '10.5555/3295222.3295349',
      arxivId: '1706.03762',
      pages: '6000-6010',
      citeKey: 'vaswani2017attention',
    };

    const results = Object.fromEntries(
      QUOTE_CITATION_STYLES.map((style) => [style, quote.formatCitation(paper, style)])
    );

    assert.ok(results.bibtex.text.startsWith('@inproceedings{vaswani2017attention,'));
    assert.ok(results.bibtex.text.includes('author = {Vaswani, Ashish and Shazeer, Noam'));
    assert.ok(results.bibtex.text.includes('eprint = {1706.03762}'));

    assert.ok(results.apa.text.includes('Vaswani, A., Shazeer, N., Parmar, N., & Uszkoreit, J. (2017).'));
    assert.ok(results.apa.text.includes('https://doi.org/10.5555/3295222.3295349'));

    assert.ok(results.ieee.text.includes('A. Vaswani, N. Shazeer, N. Parmar, and J. Uszkoreit'));
    assert.ok(results.ieee.text.includes('"Attention Is All You Need,"'));
    assert.ok(results.ieee.text.includes('doi: 10.5555/3295222.3295349'));

    assert.ok(results.mla.text.startsWith('Vaswani, Ashish, et al. "Attention Is All You Need."'));
    assert.ok(results.mla.text.includes('pp. 6000-6010'));

    assert.ok(results.chicago.text.startsWith('Vaswani, Ashish, Noam Shazeer, Niki Parmar, and Jakob Uszkoreit. 2017.'));
    assert.ok(results.chicago.text.includes('"Attention Is All You Need."'));

    assert.ok(results.gbt7714.text.startsWith('VASWANI A, SHAZEER N, PARMAR N, et al. Attention Is All You Need[C].'));
    assert.ok(results.gbt7714.text.includes('DOI:10.5555/3295222.3295349.'));

    // 也支持传入已注册论文的 Pointer ID / 别名直接格式化
    const saved = quote.upsertPaper(paper);
    const byAlias = quote.formatCitation('doi:10.5555/3295222.3295349', 'apa');
    assert.equal(byAlias.text, results.apa.text);
    assert.equal(byAlias.citeKey, saved.paper.citeKey);
  });

  it('3. upsertPaper 幂等更新与多别名绑定（unipapers:// / doi: / arxiv:）绝不裂变', () => {
    const first = quote.upsertPaper({
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani'],
      year: 2017,
      arxivId: '1706.03762',
    });
    assert.equal(first.created, true);
    assert.ok(first.id.startsWith('ptr:'));
    assert.ok(first.aliases.includes('arxiv:1706.03762'));

    // 用同一 arXiv ID 补齐 DOI、Zotero sourceKey 与更多作者
    const second = quote.upsertPaper({
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer'],
      year: 2017,
      arxivId: '1706.03762v7',
      doi: '10.5555/3295222.3295349',
      sourceKey: 'ITEM_KEY_1',
      venue: 'NeurIPS',
    });
    assert.equal(second.created, false);
    assert.equal(second.id, first.id, '同一论文重复注册必须保持相同 Pointer ID');
    assert.ok(second.aliases.includes('arxiv:1706.03762'));
    assert.ok(second.aliases.includes('doi:10.5555/3295222.3295349'));
    assert.ok(second.aliases.includes('unipapers://ITEM_KEY_1'));
    assert.equal(second.paper.venue, 'NeurIPS');
    assert.equal(second.paper.authors.length, 2);

    // 用 unipapers:// 别名再更新摘要，依然复用同一节点
    const third = quote.upsertPaper({
      title: 'Attention Is All You Need',
      sourceKey: 'ITEM_KEY_1',
      abstract: 'Self-attention sequence transduction.',
    });
    assert.equal(third.id, first.id);
    assert.equal(third.paper.abstract, 'Self-attention sequence transduction.');
    assert.equal(third.paper.doi, '10.5555/3295222.3295349', '局部更新不应抹除已有字段');

    assert.equal(quote.health().paperCount, 1);
  });

  it('4. createExcerpt / compose / decompose / listExcerpts 与跨 map·card·office 的 whereUsed 溯源', () => {
    const res1 = quote.createExcerpt({
      paper: {
        title: 'Attention Is All You Need',
        authors: ['Ashish Vaswani', 'Noam Shazeer'],
        year: 2017,
        doi: '10.5555/3295222.3295349',
        arxivId: '1706.03762',
        sourceKey: 'Z1',
      },
      quoteText: 'The Transformer relies entirely on self-attention to compute representations.',
      note: '核心创新点',
      page: 2,
      color: '#ffd400',
      tags: ['transformer', 'core'],
    });

    const res2 = quote.createExcerpt({
      paperIdOrAlias: 'doi:10.5555/3295222.3295349',
      quoteText: 'Scaled Dot-Product Attention divides by square root of d_k.',
      note: '梯度稳定性缩放因子',
      page: '4',
      tags: ['math', 'attention'],
    });

    assert.equal(res1.paper.id, res2.paper.id);
    assert.notEqual(res1.excerpt.id, res2.excerpt.id);

    // getPaper 经 PointerKernel.decompose(id, { depth: 1 }) 展开全部摘录
    const detail = quote.getPaper('unipapers://Z1');
    assert.ok(detail);
    assert.equal(detail.id, res1.paper.id);
    assert.equal(detail.excerptCount, 2);
    assert.deepEqual(
      detail.excerpts.map((e) => e.id),
      [res1.excerpt.id, res2.excerpt.id]
    );
    assert.equal(detail.decomposed.members.length, 2);

    // listExcerpts：按论文（Cypher）与全局（SQL）+ 关键词过滤
    const byPaper = quote.listExcerpts({ paperIdOrAlias: 'arxiv:1706.03762' });
    assert.equal(byPaper.length, 2);
    const byQuery = quote.listExcerpts({ query: 'Scaled Dot-Product', limit: 5 });
    assert.equal(byQuery.length, 1);
    assert.equal(byQuery[0].id, res2.excerpt.id);
    assert.equal(byQuery[0].page, '4');

    // 跨 Subengine 复用同一摘录原子节点（map / card / office）→ whereUsed 与 ancestors 双向溯源
    const mapConcept = kernels.pointer.compose({
      kind: 'map.node',
      label: 'Self-Attention Branch',
      members: [res1.excerpt.id],
    });
    const cardDeck = kernels.pointer.compose({
      kind: 'card.note',
      label: 'Flashcard: Transformer Architecture',
      members: [res1.excerpt.id],
    });
    const officeSection = kernels.pointer.compose({
      kind: 'office.section',
      label: 'Related Work Section 2.1',
      members: [res1.excerpt.id, res2.excerpt.id],
    });
    const officeDoc = kernels.pointer.compose({
      kind: 'office.document',
      label: 'Survey Paper Draft',
      members: [officeSection.id],
    });

    const usedParents = kernels.pointer.whereUsed(res1.excerpt.id);
    const parentIds = new Set(usedParents.map((n) => n.id));
    assert.equal(usedParents.length, 4);
    assert.ok(parentIds.has(res1.paper.id));
    assert.ok(parentIds.has(mapConcept.id));
    assert.ok(parentIds.has(cardDeck.id));
    assert.ok(parentIds.has(officeSection.id));

    const allAncestors = kernels.pointer.ancestors(res1.excerpt.id);
    assert.ok(allAncestors.some((n) => n.id === officeDoc.id), 'ancestors 应向上追溯至 office.document');

    const health = quote.health();
    assert.equal(health.ok, true);
    assert.equal(health.paperCount, 1);
    assert.equal(health.excerptCount, 2);
  });

  it('5. exportBibtex 通过 Vault Kernel 原子落盘且执行目录穿越安全校验', async () => {
    const p1 = quote.upsertPaper({
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani'],
      year: 2017,
      arxivId: '1706.03762',
    });
    const p2 = quote.upsertPaper({
      title: 'Deep Residual Learning for Image Recognition',
      authors: ['Kaiming He', 'Xiangyu Zhang'],
      year: 2016,
      venue: 'CVPR',
      itemType: 'conferencePaper',
      doi: '10.1109/CVPR.2016.90',
    });

    const exported = quote.exportBibtex({ targetVaultPath: 'refs/library.bib' });
    assert.equal(exported.count, 2);
    assert.deepEqual(exported.paperIds, [p1.id, p2.id]);
    assert.equal(exported.writtenPath, 'refs/library.bib');
    assert.ok(exported.contentHash && exported.contentHash.length === 64);
    assert.ok(exported.bibtex.includes('vaswani2017attention'));
    assert.ok(exported.bibtex.includes('he2016deep'));

    // 验证物理落盘与 VaultKernel.readText 一致
    const diskText = await fs.readFile(path.join(tmpRoot, 'refs', 'library.bib'), 'utf8');
    assert.equal(diskText, exported.bibtex);
    assert.equal(kernels.vault.readText('refs/library.bib'), exported.bibtex);

    // 仅导出单篇（按别名）
    const single = quote.exportBibtex({ paperIds: ['doi:10.1109/cvpr.2016.90'] });
    assert.equal(single.count, 1);
    assert.ok(single.bibtex.includes('he2016deep'));
    assert.ok(!single.bibtex.includes('vaswani2017attention'));

    // 目录穿越拦截
    assert.throws(
      () => quote.exportBibtex({ targetVaultPath: '../escape.bib' }),
      /安全错误/
    );
  });

  it('6. Gateway `quote.*` 全部 9 个 RPC 方法与 `vault.switchVault` 联动重建', async () => {
    const vaultA = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-quote-gw-a-'));
    const vaultB = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-quote-gw-b-'));
    const registryPath = path.join(vaultA, '.registry.json');
    const mock = createMockWebTransport();

    const gw = await UniGateway.createDefault({
      vaultRoot: vaultA,
      registryPath,
      kernelsDbPath: ':memory:',
      webPolicy: { transport: mock.transport },
    });
    mountThinClientNamespaces(gw);
    const client = UniGatewayClient.direct(gw, { client: 'quote-rpc-test' });

    try {
      // 1. resolveDoi + resolveArxiv
      const doiMeta = await client.quote.resolveDoi({ doi: '10.1145/3292500.3330701' });
      assert.equal(doiMeta.citeKey, 'akiba2019optuna');

      const arxivMeta = await client.quote.resolveArxiv({ arxivId: '1706.03762' });
      assert.equal(arxivMeta.citeKey, 'vaswani2017attention');

      // 2. upsertPaper + formatCitation
      const upserted = await client.quote.upsertPaper({ paper: doiMeta });
      assert.equal(upserted.created, true);
      const formatted = await client.quote.formatCitation({
        paperIdOrAlias: 'doi:10.1145/3292500.3330701',
        style: 'ieee',
      });
      assert.equal(formatted.style, 'ieee');
      assert.ok(formatted.text.includes('Optuna'));

      // 3. createExcerpt + getPaper + listExcerpts
      const excerptRes = await client.quote.createExcerpt({
        paperIdOrAlias: upserted.id,
        quoteText: 'Optuna adopts a define-by-run API.',
        page: '2624',
      });
      assert.equal(excerptRes.paper.id, upserted.id);

      const paperDetail = await client.quote.getPaper({ idOrAlias: upserted.id });
      assert.ok(paperDetail);
      assert.equal(paperDetail.excerptCount, 1);

      const excerpts = await client.quote.listExcerpts({ query: 'define-by-run' });
      assert.equal(excerpts.length, 1);

      // 4. exportBibtex 落盘到 Vault A + health
      const exportedA = await client.quote.exportBibtex({ targetVaultPath: 'vault-a.bib' });
      assert.equal(exportedA.count, 1);
      assert.equal(exportedA.writtenPath, 'vault-a.bib');
      const onDiskA = await fs.readFile(path.join(vaultA, 'vault-a.bib'), 'utf8');
      assert.ok(onDiskA.includes('akiba2019optuna'));

      const healthA = await client.quote.health();
      assert.equal(healthA.paperCount, 1);
      assert.equal(healthA.excerptCount, 1);

      // 5. vault.switchVault 切换到 Vault B → quote 随 kernels 同步重建
      await client.call('vault', 'switchVault', { path: vaultB, name: 'Vault B' });
      const healthB = await client.quote.health();
      assert.equal(healthB.paperCount, 0, '切换 Vault 后 quote 应重建至新 kernels');
      assert.equal(healthB.excerptCount, 0);

      await client.quote.upsertPaper({ paper: arxivMeta });
      const exportedB = await client.quote.exportBibtex({ targetVaultPath: 'vault-b.bib' });
      assert.equal(exportedB.count, 1);
      const onDiskB = await fs.readFile(path.join(vaultB, 'vault-b.bib'), 'utf8');
      assert.ok(onDiskB.includes('vaswani2017attention'));
      assert.ok(!onDiskB.includes('akiba2019optuna'));
    } finally {
      await gw.dispose();
      await fs.rm(vaultA, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => undefined);
      await fs.rm(vaultB, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => undefined);
    }
  });
});
