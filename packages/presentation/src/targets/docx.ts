import type { DocNode } from '../contracts.js';

const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006';
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const types = declaration + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="${mime}.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="${mime}.styles+xml"/>
</Types>`;

function relationship(id: string, type: string, target: string) {
  return `<Relationship Id="${id}" Type="${office}/${type}" Target="${target}"/>`;
}

function relationships(entries: string[]) {
  return declaration + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    entries.join('') + '</Relationships>';
}

const ink = '173144';
const teal = '0F766E';
const keep = '<w:keepNext/>';
const bold = '<w:b/>';
const label = keep + '<w:spacing w:before="140" w:after="60"/>';

function style(id: string, size: number, color: string, paragraph: string, run = '') {
  const base = id === 'Normal';
  const name = id === 'Heading1' ? 'heading 1' : id;
  return `<w:style w:type="paragraph" w:styleId="${id}"${base ? ' w:default="1"' : ''}>
    <w:name w:val="${name}"/>${base ? '' : '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>'}
    <w:qFormat/><w:pPr>${paragraph}</w:pPr>
    <w:rPr>${run}<w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr>
  </w:style>`;
}

// Font sizes are half-points. Headings, labels and figures stay with their next paragraph.
// Word can paginate long code and split rows without clipping tall lines or inserting text.
const styles = declaration + `<w:styles xmlns:w="${word}">
  <w:docDefaults><w:rPrDefault><w:rPr>
    <w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Microsoft YaHei"/>
    <w:lang w:val="en-US" w:eastAsia="zh-CN"/>
  </w:rPr></w:rPrDefault></w:docDefaults>` +
  style('Normal', 22, ink, '<w:wordWrap w:val="0"/><w:spacing w:after="140" w:line="320" w:lineRule="auto"/>') +
  style('Heading1', 40, ink, keep +
    `<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="6" w:color="${teal}"/></w:pBdr>` +
    '<w:spacing w:after="300"/><w:outlineLvl w:val="0"/>', bold) +
  style('Question', 19, teal, label, bold) +
  style('Answer', 19, teal, label, bold) +
  style('Angle', 28, teal, '<w:spacing w:after="180"/>', bold) +
  style('CodeLabel', 18, teal, label, bold) +
  style('Code', 18, ink, '<w:keepLines/><w:shd w:val="clear" w:fill="EDF4F5"/><w:spacing w:after="180" w:line="300" w:lineRule="auto"/>' +
    '<w:ind w:left="120" w:right="120"/>', '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="Microsoft YaHei"/>') +
  style('Figure', 20, ink, keep + '<w:spacing w:before="160" w:after="60"/><w:jc w:val="center"/>') +
  style('Caption', 18, '41586A', '<w:spacing w:after="180"/><w:jc w:val="center"/>') +
  style('TableHeader', 18, 'FFFFFF', '<w:spacing w:after="0"/>', bold) +
  style('TableCell', 18, ink, '<w:spacing w:after="0"/>') +
  '</w:styles>';

function escape(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function paragraph(style: string, value: string) {
  // Split literal Office escape sequences between text elements so the reader sees the original characters.
  const start = '<w:t xml:space="preserve">';
  const content = value.split(/(\r\n?|\n|\t)/).map(part => {
    if (part === '\t') return '<w:tab/>';
    if (part === '\n' || part.startsWith('\r')) return '<w:br/>';
    if (!part) return '';
    return start + escape(part).replace(/_(?=x[0-9a-f]{4}_)/gi, '_</w:t>' + start) + '</w:t>';
  }).join('');
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r>${content}</w:r></w:p>`;
}

function table({ columns, rows }: Extract<DocNode, { kind: 'table' }>['attrs'], width: number) {
  // Divide integer twips, assigning the remainder to the leftmost columns.
  const widths = columns.map((_, i) => Math.floor(width / columns.length) + (i < width % columns.length ? 1 : 0));
  const grid = widths.map(w => `<w:gridCol w:w="${w}"/>`).join('');
  const padding = ['top', 'left', 'bottom', 'right'].map(side => `<w:${side} w:w="60" w:type="dxa"/>`).join('');
  function row(values: string[], index: number) {
    const fill = index === 0 ? ink : index % 2 ? 'FFFFFF' : 'EFF5F5';
    const cells = values.map((value, i) =>
      `<w:tc><w:tcPr><w:tcW w:w="${widths[i]}" w:type="dxa"/><w:shd w:val="clear" w:fill="${fill}"/>` +
      '<w:vAlign w:val="center"/></w:tcPr>' + paragraph(index ? 'TableCell' : 'TableHeader', value) + '</w:tc>',
    ).join('');
    return '<w:tr>' + (index ? '' : '<w:trPr><w:tblHeader/></w:trPr>') + cells + '</w:tr>';
  }
  return `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:jc w:val="center"/>
    <w:tblBorders><w:bottom w:val="single" w:sz="6" w:color="${teal}"/>
    <w:insideH w:val="single" w:sz="4" w:color="D2E1E1"/></w:tblBorders>
    <w:tblLayout w:type="fixed"/><w:tblCellMar>${padding}</w:tblCellMar>
    </w:tblPr><w:tblGrid>${grid}</w:tblGrid>` + row(columns.map(c => c.label), 0) +
    rows.map((r, i) => row(r.cells.map(c => String(c.value)), i + 1)).join('') + '</w:tbl>';
}

// The host supplies sanitized RGBA8 PNGs. Decode only the 24-byte prefix for IHDR dimensions.
function pngSize(data: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const header = new Uint8Array(24);
  if (!data.startsWith('iVBORw0KGgoAAAANSUhEUg') || data.length < 32) throw new TypeError('INVALID_RESOURCE');
  for (let i = 0; i < 32; i += 4) {
    let value = 0;
    for (const digit of data.slice(i, i + 4)) {
      const index = alphabet.indexOf(digit);
      if (index < 0) throw new TypeError('INVALID_RESOURCE');
      value = value * 64 + index;
    }
    header.set([value >> 16, value >> 8, value], i / 4 * 3);
  }
  const view = new DataView(header.buffer);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (!width || !height) throw new TypeError('INVALID_RESOURCE');
  return { width, height };
}

interface Picture { id: string; width: number; height: number }

function picture({ id, width, height }: Picture, index: number, alt: string, textWidth: number) {
  // DrawingML uses 635 EMUs per twip. Start at 96 dpi, scaling small previews up to 18 mm.
  const preferred = Math.max(9525, 18 * 36000 / Math.max(width, height));
  const scale = Math.min(textWidth * 635 / width, 78 * 36000 / height, preferred);
  const size = `cx="${Math.max(1, Math.round(width * scale))}" cy="${Math.max(1, Math.round(height * scale))}"`;
  const name = `id="${index}" name="Figure ${index}"`;
  const description = escape(alt).replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');
  return `<w:p><w:pPr><w:pStyle w:val="Figure"/></w:pPr><w:r><w:drawing><wp:inline>
    <wp:extent ${size}/><wp:docPr ${name} descr="${description}"/>
    <wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
    <a:graphic><a:graphicData uri="${drawing}/picture"><pic:pic>
      <pic:nvPicPr><pic:cNvPr ${name}/><pic:cNvPicPr/></pic:nvPicPr>
      <pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
      <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
    </pic:pic></a:graphicData></a:graphic>
  </wp:inline></w:drawing></w:r></w:p>`;
}

/** Render the validated tree and approved images into XML parts and raw base64 PNG members. */
export function docxParts(doc: DocNode, images: ReadonlyMap<string, string>, paper: 'a4' | 'a5' = 'a4'): Record<string, string> {
  const [width, height, margin] = paper === 'a5' ? [8391, 11906, 850] : [11906, 16838, 1247];
  const textWidth = width - 2 * margin;
  const parts: Record<string, string> = {
    '[Content_Types].xml': types,
    '_rels/.rels': relationships([relationship('rId1', 'officeDocument', 'word/document.xml')]),
    'word/styles.xml': styles,
  };
  const rels = [relationship('rId1', 'styles', 'styles.xml')];
  const pictures = new Map<string, Picture>();
  let figures = 0;

  function resource(key: string) {
    const existing = pictures.get(key);
    if (existing) return existing;
    const url = images.get(key);
    const prefix = 'data:image/png;base64,';
    if (!url?.startsWith(prefix)) throw new TypeError('INVALID_RESOURCE');
    const data = url.slice(prefix.length);
    const image = { id: 'rId' + (rels.length + 1), ...pngSize(data) };
    const path = `media/image${pictures.size + 1}.png`;
    parts['word/' + path] = data;
    rels.push(relationship(image.id, 'image', path));
    pictures.set(key, image);
    return image;
  }

  function render(node: DocNode, style = 'Normal'): string {
    const children = (childStyle = style) => node.children.map(child => render(child, childStyle)).join('');
    switch (node.kind) {
      case 'report': case 'body': case 'quiz': return children();
      case 'title': return children('Heading1');
      case 'fallback': return children('Caption');
      case 'question': return paragraph('Question', '问题') + children();
      case 'answer': return paragraph('Answer', '答案') + children();
      case 'text': return paragraph(style, node.attrs.text);
      case 'angle': return paragraph(style === 'Normal' ? 'Angle' : style, node.alt!);
      case 'table': return table(node.attrs, textWidth);
      case 'code': {
        const { language, firstLine, source } = node.attrs;
        return paragraph('CodeLabel', language + (firstLine === undefined ? '' : ' · ' + firstLine)) +
          paragraph('Code', source);
      }
      case 'figure': return picture(resource(node.resourceKey!), ++figures, node.alt!, textWidth) + children();
    }
  }

  parts['word/document.xml'] = declaration + `<w:document xmlns:w="${word}" xmlns:r="${office}"
    xmlns:wp="${drawing}/wordprocessingDrawing" xmlns:a="${drawing}/main" xmlns:pic="${drawing}/picture">
    <w:body>${render(doc)}<w:sectPr>
      <w:pgSz w:w="${width}" w:h="${height}"/>
      <w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}"
        w:header="420" w:footer="420" w:gutter="0"/>
    </w:sectPr></w:body>
  </w:document>`;
  parts['word/_rels/document.xml.rels'] = relationships(rels);
  return parts;
}
