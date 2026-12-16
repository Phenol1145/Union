import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import {
  UniGateway,
  UniGatewayClient,
  OFFICE_DOC_KIND,
  OFFICE_SECTION_KIND,
  OFFICE_SHEET_KIND,
  OFFICE_SLIDE_KIND,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

// ---------- 最小合法 ZIP 构造器（测试夹具，构建真实 OOXML DOCX/XLSX/PPTX 缓冲） ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildMinimalZip(entries: Array<{ name: string; content: string }>): Buffer {
  const parts: Buffer[] = [];
  const central: Array<{
    nameBuf: Buffer;
    crc: number;
    method: number;
    comp: Buffer;
    rawLen: number;
    localOffset: number;
  }> = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.from(entry.content, 'utf8');
    const crc = crc32(raw);
    const deflated = zlib.deflateRawSync(raw);
    const useDeflate = deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : raw;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    central.push({ nameBuf, crc, method, comp: payload, rawLen: raw.length, localOffset: offset });
    parts.push(local, nameBuf, payload);
    offset += local.length + nameBuf.length + payload.length;
  }

  const cdStart = offset;
  for (const item of central) {
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(0x0314, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(item.method, 10);
    ch.writeUInt32LE(item.crc, 16);
    ch.writeUInt32LE(item.comp.length, 20);
    ch.writeUInt32LE(item.rawLen, 24);
    ch.writeUInt16LE(item.nameBuf.length, 28);
    ch.writeUInt32LE(item.localOffset, 42);
    parts.push(ch, item.nameBuf);
    offset += ch.length + item.nameBuf.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(offset - cdStart, 12);
  eocd.writeUInt32LE(cdStart, 16);
  parts.push(eocd);

  return Buffer.concat(parts);
}

function makeMinimalDocxBuffer(): Buffer {
  return buildMinimalZip([
    {
      name: 'word/document.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Architecture Overview</w:t></w:r></w:p>
    <w:p><w:r><w:t>Union converges office parsers into UniEngine.</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Pointer Alignment</w:t></w:r></w:p>
    <w:p><w:r><w:t>Every section becomes a reusable Pointer node.</w:t></w:r></w:p>
  </w:body>
</w:document>`,
    },
  ]);
}

function makeMinimalXlsxBuffer(): Buffer {
  return buildMinimalZip([
    {
      name: 'xl/workbook.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheets>
    <sheet name="Summary" sheetId="1" r:id="rId1"/>
    <sheet name="Details" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`,
    },
    {
      name: 'xl/sharedStrings.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Metric</t></si>
  <si><t>Value</t></si>
  <si><t>LatencyMs</t></si>
  <si><t>Component</t></si>
  <si><t>OfficeSubengine</t></si>
</sst>`,
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
    <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>12</v></c></row>
  </sheetData>
</worksheet>`,
    },
    {
      name: 'xl/worksheets/sheet2.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>3</v></c><c r="B1" t="inlineStr"><is><t>Status</t></is></c></row>
    <row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="inlineStr"><is><t>Ready</t></is></c></row>
  </sheetData>
</worksheet>`,
    },
  ]);
}

function makeMinimalPptxBuffer(): Buffer {
  return buildMinimalZip([
    {
      name: 'ppt/slides/slide1.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:r><a:t>Union Phase 3C</a:t></a:r></a:p>
    <a:p><a:r><a:t>Office Subengine Convergence</a:t></a:r></a:p>
    <a:p><a:r><a:t>Persistent Agent Memory</a:t></a:r></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`,
    },
    {
      name: 'ppt/slides/slide2.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:r><a:t>Pointer Kernel Graph</a:t></a:r></a:p>
    <a:p><a:r><a:t>Zero-copy cross-subengine reuse</a:t></a:r></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`,
    },
    {
      name: 'ppt/notesSlides/notesSlide2.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
         xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:r><a:t>Highlight SQL and Cypher equivalence.</a:t></a:r></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`,
    },
  ]);
}

describe('Phase 3C — Office Subengine 结构化解析与 Pointer Kernel 索引对齐', () => {
  it('office.parseDocument 解析真实最小 ZIP DOCX / XLSX / PPTX 与 CSV（含路径穿越防护）', async () => {
    const vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-office-parse-'));
    const gateway = await UniGateway.createDefault({ vaultRoot, kernelsDbPath: ':memory:' });
    const client = UniGatewayClient.direct(gateway);

    try {
      await fs.mkdir(path.join(vaultRoot, 'office'), { recursive: true });
      await fs.writeFile(path.join(vaultRoot, 'office', 'arch.docx'), makeMinimalDocxBuffer());
      await fs.writeFile(path.join(vaultRoot, 'office', 'metrics.xlsx'), makeMinimalXlsxBuffer());
      await fs.writeFile(path.join(vaultRoot, 'office', 'deck.pptx'), makeMinimalPptxBuffer());
      await fs.writeFile(
        path.join(vaultRoot, 'office', 'kpi.csv'),
        'quarter,revenue,status\nQ1,100,"On Track"\nQ2,145,"Ahead, +45%"\n',
        'utf8'
      );

      // 1. DOCX
      const docx = await client.office.parseDocument({ filePath: 'office/arch.docx' });
      assert.equal(docx.ok, true);
      assert.equal(docx.kind, 'docx');
      assert.equal(docx.title, 'Architecture Overview');
      assert.equal(docx.headings.length, 2);
      assert.deepEqual(docx.headings, [
        { level: 1, text: 'Architecture Overview' },
        { level: 2, text: 'Pointer Alignment' },
      ]);
      assert.equal(docx.sections.length, 2);
      assert.equal(docx.sections[0].title, 'Architecture Overview');
      assert.deepEqual(docx.sections[0].paragraphs, ['Union converges office parsers into UniEngine.']);
      assert.equal(docx.sections[1].title, 'Pointer Alignment');
      assert.match(docx.summary, /Architecture Overview/);

      // 2. XLSX
      const xlsx = await client.office.parseDocument({ filePath: 'office/metrics.xlsx' });
      assert.equal(xlsx.ok, true);
      assert.equal(xlsx.kind, 'xlsx');
      assert.equal(xlsx.sheets.length, 2);
      assert.deepEqual(
        xlsx.sheets.map((s) => s.name),
        ['Summary', 'Details']
      );
      assert.deepEqual(xlsx.sheets[0].rows, [
        ['Metric', 'Value'],
        ['LatencyMs', '12'],
      ]);
      assert.deepEqual(xlsx.sheets[1].rows, [
        ['Component', 'Status'],
        ['OfficeSubengine', 'Ready'],
      ]);

      // 3. PPTX
      const pptx = await client.office.parseDocument({ filePath: 'office/deck.pptx' });
      assert.equal(pptx.ok, true);
      assert.equal(pptx.kind, 'pptx');
      assert.equal(pptx.title, 'Union Phase 3C');
      assert.equal(pptx.slides.length, 2);
      assert.deepEqual(pptx.slides[0].bullets, [
        'Office Subengine Convergence',
        'Persistent Agent Memory',
      ]);
      assert.equal(pptx.slides[1].title, 'Pointer Kernel Graph');
      assert.equal(pptx.slides[1].notes, 'Highlight SQL and Cypher equivalence.');

      // 4. CSV（同时验证 contentBase64 通道）
      const csv = await client.office.parseDocument({ filePath: 'office/kpi.csv' });
      assert.equal(csv.kind, 'csv');
      assert.equal(csv.sheets.length, 1);
      assert.equal(csv.sheets[0].rows[2][2], 'Ahead, +45%');

      const csvByB64 = await client.office.parseDocument({
        contentBase64: Buffer.from('a,b\n1,2\n', 'utf8').toString('base64'),
        fileName: 'inline.csv',
      });
      assert.equal(csvByB64.kind, 'csv');
      assert.deepEqual(csvByB64.sheets[0].rows, [
        ['a', 'b'],
        ['1', '2'],
      ]);

      // 5. 目录穿越防护
      const traversalResp = await client.request('office', 'parseDocument', {
        filePath: '../outside.docx',
      });
      assert.equal(traversalResp.ok, false);
      assert.equal(traversalResp.error?.code, 'INVALID_PARAMS');
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('office.indexToPointers → pointer.decompose 展开子节点（section/sheet/slide）+ Cypher 检索 + 幂等跨模态复用', async () => {
    const vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-office-index-'));
    const gateway = await UniGateway.createDefault({ vaultRoot, kernelsDbPath: ':memory:' });
    const client = UniGatewayClient.direct(gateway);

    try {
      await fs.mkdir(path.join(vaultRoot, 'docs'), { recursive: true });
      await fs.writeFile(path.join(vaultRoot, 'docs', 'spec.docx'), makeMinimalDocxBuffer());
      await fs.writeFile(path.join(vaultRoot, 'docs', 'book.xlsx'), makeMinimalXlsxBuffer());
      await fs.writeFile(path.join(vaultRoot, 'docs', 'slides.pptx'), makeMinimalPptxBuffer());
      await fs.writeFile(path.join(vaultRoot, 'docs', 'table.csv'), 'col1,col2\nx,y\n', 'utf8');

      // 1. DOCX：indexToPointers → office.doc + 2 个 office.section + FOLLOWED_BY 内部边
      const docIdx = await client.office.indexToPointers({ filePath: 'docs/spec.docx' });
      assert.equal(docIdx.ok, true);
      assert.equal(docIdx.docNode.kind, OFFICE_DOC_KIND);
      assert.ok(docIdx.aliases.includes('unidoc://docs/spec.docx'));
      assert.ok(docIdx.aliases.includes('vault://docs/spec.docx'));
      assert.equal(docIdx.childKind, OFFICE_SECTION_KIND);
      assert.equal(docIdx.childCount, 2);

      const docDecomp = await client.pointer.decompose!({
        idOrAlias: 'unidoc://docs/spec.docx',
        depth: 1,
      });
      assert.equal(docDecomp.root.id, docIdx.docPointerId);
      assert.equal(docDecomp.members.length, 2);
      assert.equal(docDecomp.members[0].node.kind, OFFICE_SECTION_KIND);
      assert.equal(docDecomp.members[0].node.label, 'Architecture Overview');
      assert.equal(docDecomp.members[1].node.label, 'Pointer Alignment');
      assert.equal(docDecomp.internalEdges.length, 1);
      assert.equal(docDecomp.internalEdges[0].relType, 'FOLLOWED_BY');

      // 跨模态复用：map.node 复用第二个章节指针，重跑 indexToPointers 必须保持原 Pointer ID 不断裂
      const section2Id = docDecomp.members[1].node.id;
      const mapConcept = await client.pointer.compose!({
        kind: 'map.concept',
        label: 'Reused Office Section Concept',
        members: [section2Id],
      });
      const reindexed = await client.office.indexToPointers({ filePath: 'docs/spec.docx' });
      assert.equal(reindexed.docPointerId, docIdx.docPointerId);
      assert.equal(reindexed.children[1].id, section2Id);

      const usedBy = await client.pointer.whereUsed!({ idOrAlias: section2Id });
      const parentIds = usedBy.map((n) => n.id);
      assert.ok(parentIds.includes(docIdx.docPointerId));
      assert.ok(parentIds.includes(mapConcept.id));

      // 2. XLSX：通过 parseDocument({ indexToPointers: true }) 同步索引 → 2 个 office.sheet
      const xlsxParsed = await client.office.parseDocument({
        filePath: 'docs/book.xlsx',
        indexToPointers: true,
      });
      assert.ok(xlsxParsed.indexed);
      assert.equal(xlsxParsed.indexed.childKind, OFFICE_SHEET_KIND);
      assert.equal(xlsxParsed.indexed.childCount, 2);

      const xlsxDecomp = await client.pointer.decompose!({
        idOrAlias: 'vault://docs/book.xlsx',
        depth: 1,
      });
      assert.deepEqual(
        xlsxDecomp.members.map((m) => [m.node.kind, m.node.label]),
        [
          [OFFICE_SHEET_KIND, 'Summary'],
          [OFFICE_SHEET_KIND, 'Details'],
        ]
      );

      // 3. PPTX：indexToPointers → 2 个 office.slide
      const pptxIdx = await client.office.indexToPointers({ filePath: 'docs/slides.pptx' });
      assert.equal(pptxIdx.childKind, OFFICE_SLIDE_KIND);
      assert.equal(pptxIdx.childCount, 2);
      const pptxDecomp = await client.pointer.decompose!({ idOrAlias: pptxIdx.docPointerId });
      assert.equal(pptxDecomp.members.length, 2);
      assert.equal(pptxDecomp.members[1].node.props.notes, 'Highlight SQL and Cypher equivalence.');

      // 4. CSV：indexToPointers → 1 个 office.sheet
      const csvIdx = await client.office.indexToPointers({ filePath: 'docs/table.csv' });
      assert.equal(csvIdx.childKind, OFFICE_SHEET_KIND);
      assert.equal(csvIdx.childCount, 1);

      // 5. Cypher 与 SQL 检索验证
      const cypherSlides = await client.pointer.cypher!<{ docLabel: string; slideLabel: string }>({
        query: `MATCH (d:office.doc)-[:CONTAINS]->(s:office.slide) RETURN d.label AS docLabel, s.label AS slideLabel ORDER BY s.label ASC`,
      });
      assert.equal(cypherSlides.length, 2);
      assert.deepEqual(
        cypherSlides.map((r) => r.slideLabel),
        ['Pointer Kernel Graph', 'Union Phase 3C']
      );

      const sqlDocs = await client.pointer.sql!<{ cnt: number }>({
        sql: `SELECT COUNT(1) AS cnt FROM nodes WHERE kind = ?`,
        params: [OFFICE_DOC_KIND],
      });
      assert.equal(Number(sqlDocs[0].cnt), 4);
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('vault.switchVault 切换 Vault 后 office.parseDocument / indexToPointers 自动切向新 Vault 与新 Pointer Kernel', async () => {
    const vaultA = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-office-va-'));
    const vaultB = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-office-vb-'));
    const registryPath = path.join(vaultA, '.registry.json');
    const gateway = await UniGateway.createDefault({
      vaultRoot: vaultA,
      registryPath,
      kernelsDbPath: ':memory:',
    });
    mountThinClientNamespaces(gateway);
    const client = UniGatewayClient.direct(gateway);

    try {
      await fs.writeFile(path.join(vaultA, 'a.csv'), 'k,v\nA,1\n', 'utf8');
      await fs.writeFile(path.join(vaultB, 'b.csv'), 'k,v\nB,2\n', 'utf8');

      const idxA = await client.office.indexToPointers({ filePath: 'a.csv' });
      assert.equal(idxA.fileName, 'a.csv');

      // 切换到 Vault B
      const switched = await client.call<{ root: string }>('vault', 'switchVault', { path: vaultB });
      assert.equal(path.resolve(switched.root), path.resolve(vaultB));

      // Vault B 内文件可正常解析与索引，且不会串入 Vault A 的 Pointer
      const idxB = await client.office.indexToPointers({ filePath: 'b.csv' });
      assert.equal(idxB.fileName, 'b.csv');
      const oldAliasInB = await client.pointer.resolvePointer!({ idOrAlias: 'unidoc://a.csv' });
      assert.equal(oldAliasInB, null);
      const newAliasInB = await client.pointer.resolvePointer!({ idOrAlias: 'unidoc://b.csv' });
      assert.equal(newAliasInB?.id, idxB.docPointerId);
    } finally {
      await gateway.dispose();
      await new Promise((r) => setTimeout(r, 30));
      await fs.rm(vaultA, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      await fs.rm(vaultB, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
