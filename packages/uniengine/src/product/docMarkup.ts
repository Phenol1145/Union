import type { DocNode } from '@uni/presentation';
import { escapeXml, renderAngleSvg } from '../design/svgEngine.js';

type Images = ReadonlyMap<string, string>;

// Numeric references survive HTML's tokenizer, which otherwise normalizes CRLF and lone CR to LF.
function escape(value: string): string {
  return escapeXml(value).replace(/\r/g, '&#13;');
}

function codeCaption(attrs: Extract<DocNode, { kind: 'code' }>['attrs']) {
  return attrs.language + (attrs.firstLine === undefined ? '' : ' · ' + attrs.firstLine);
}

const css = `
body{margin:0;background:#f5f7f8;color:#173144;font:17px/1.65 system-ui,sans-serif}
main{max-width:48rem;margin:auto;padding:clamp(1rem,4vw,3rem)}
h1{line-height:1.25;font-size:1.8rem}
details,figure,.table{background:white;border:1px solid #d1dce3;border-radius:.65rem;padding:1rem;margin:1rem 0}
summary{cursor:pointer;font-weight:600}
summary:focus-visible{outline:3px solid #0f766e;outline-offset:4px}
.answer{padding-top:.75rem}
.angle{display:inline-flex;gap:.6rem;align-items:center;vertical-align:middle;color:#0f766e;font-size:1.3em}
.text,th,td{white-space:pre-wrap;overflow-wrap:anywhere}
.table,pre{overflow:auto}
table{width:100%;border-collapse:collapse}
th,td{border-bottom:1px solid #d1dce3;padding:.45rem .8rem;text-align:start}
th{background:#e8f2f2}
pre{tab-size:4;background:#142c3b;color:#f7fcff;padding:1rem}
img{max-width:100%;height:auto}
figcaption{font-size:.88rem;color:#41586a}`;

export function renderHtml(root: DocNode, images: Images): string {
  function render(n: DocNode): string {
    const children = () => n.children.map(render).join('');
    switch (n.kind) {
      case 'report': case 'body': case 'question': case 'fallback': return children();
      case 'title': return '<h1>' + children() + '</h1>';
      case 'answer': return '<div class="answer">' + children() + '</div>';
      case 'quiz': {
        const [question, answer] = n.children;
        const prompt = render(question);
        // summary accepts phrasing content. Keep block-level questions visible above the toggle.
        const inline = question.children.every(c => c.kind === 'text' || c.kind === 'angle');
        return (inline ? '' : prompt) + '<details><summary>' + (inline ? prompt : '查看答案') +
          '</summary>' + render(answer) + '</details>';
      }
      case 'text': return '<span class="text">' + escape(n.attrs.text) + '</span>';
      case 'angle': return '<strong class="angle">' + renderAngleSvg(n.attrs.hundredths) + escape(n.alt!) + '</strong>';
      case 'figure': return `<figure><img alt="${escape(n.alt!)}" src="${images.get(n.resourceKey!)}"/>` +
        '<figcaption>' + children() + '</figcaption></figure>';
      case 'code': return '<figure><figcaption>' + escape(codeCaption(n.attrs)) + '</figcaption><pre><code>' +
        escape(n.attrs.source) + '</code></pre></figure>';
      case 'table': return '<div class="table"><table><thead><tr>' +
        n.attrs.columns.map(c => '<th scope="col">' + escape(c.label) + '</th>').join('') +
        '</tr></thead><tbody>' + n.attrs.rows.map(row => '<tr>' +
          row.cells.map(cell => '<td>' + escape(String(cell.value)) + '</td>').join('') + '</tr>').join('') +
        '</tbody></table></div>';
    }
  }
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">` +
    '<title>文档</title><style>' + css + '</style></head><body><main>' + render(root) + '</main></body></html>';
}

interface Box { width: number; height: number; svg: string }

function place(box: Box, x: number, y: number) {
  return `<g transform="translate(${x} ${y})">${box.svg}</g>`;
}

function stack(items: Box[], horizontal = false, gap = 12): Box {
  let cursor = 0;
  let cross = 0;
  const svg = items.map(box => {
    const item = horizontal ? place(box, cursor, 0) : place(box, 0, cursor);
    cursor += (horizontal ? box.width : box.height) + gap;
    cross = Math.max(cross, horizontal ? box.height : box.width);
    return item;
  }).join('');
  const extent = Math.max(0, cursor - gap);
  return horizontal ? { width: extent, height: cross, svg } : { width: cross, height: extent, svg };
}

function panel(box: Box, fill: string, minWidth = 0, minHeight = 0): Box {
  const width = Math.max(minWidth, box.width + 32);
  const height = Math.max(minHeight, box.height + 24);
  const rect = `<rect width="${width}" height="${height}" rx="5" fill="${fill}"/>`;
  return { width, height, svg: rect + place(box, 16, (height - box.height) / 2) };
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function label(text: string, kind: string, size = 17): Box {
  const lines = text.split(/\r\n|\r|\n/);
  const leading = size + 10;
  let width = 0;
  let row = 0;
  const svg = lines.map(line => {
    // Keep one text node per logical line. Position wrapped runs without inserting new characters.
    const runs: string[] = [];
    let current = '';
    let columns = 0;
    function push() {
      width = Math.max(width, columns * (size + 2));
      runs.push(`<tspan x="0" y="${size + row++ * leading}">${escape(current)}</tspan>`);
      current = '';
      columns = 0;
    }
    for (const { segment } of graphemes.segment(line)) {
      const length = segment === '\t' ? 4 : 1;
      if (columns + length > 56) push();
      columns += length;
      current += segment;
    }
    push();
    return '<text>' + runs.join('') + '</text>';
  }).join('');
  const font = kind === 'code' ? ' font-family="monospace"' : '';
  return {
    width, height: row * leading,
    svg: `<g class="${kind}" font-size="${size}"${font}>${svg}</g>`,
  };
}

function grid(attrs: Extract<DocNode, { kind: 'table' }>['attrs'], minWidth: number): Box {
  const rows = [
    attrs.columns.map(c => label(c.label, 'header')),
    ...attrs.rows.map(row => row.cells.map(cell => label(String(cell.value), 'cell'))),
  ];
  const widths = rows[0].map(cell => cell.width + 32);
  for (const row of rows) row.forEach((cell, i) => { widths[i] = Math.max(widths[i], cell.width + 32); });
  const gap = 3;
  const natural = widths.reduce((sum, w) => sum + w, gap * (widths.length - 1));
  const extra = Math.max(0, minWidth - natural) / widths.length;
  return stack(rows.map((row, r) => {
    const height = row.reduce((h, cell) => Math.max(h, cell.height + 24), 0);
    return stack(row.map((cell, c) =>
      panel(cell, r === 0 ? '#d6ecea' : '#f1f5f8', widths[c] + extra, height)), true, gap);
  }), false, gap);
}

export function renderSvg(root: DocNode, images: Images): string {
  function render(n: DocNode, minWidth = 0): Box {
    const children = () => n.children.map(child => render(child));
    switch (n.kind) {
      case 'report': {
        // Measure first so the widest block sets a single column for the title and body.
        const width = children().reduce((w, box) => Math.max(w, box.width), 0);
        return stack(n.children.map(child => render(child, width)));
      }
      case 'body': return stack(n.children.map(child => render(child, minWidth)));
      case 'fallback': case 'question': case 'answer': return stack(children());
      case 'title': return panel(stack(children(), true), '#d6ecea', minWidth);
      case 'quiz': {
        const sides = children();
        const extra = Math.max(0, minWidth - sides[0].width - sides[1].width - 64 - 12) / 2;
        const height = Math.max(sides[0].height, sides[1].height) + 24;
        return stack(sides.map((content, i) => {
          const box = panel(content, i ? '#e3f5f2' : '#f1f5f8', content.width + 32 + extra, height);
          return { ...box, svg: `<g class="${n.children[i].kind}">${box.svg}</g>` };
        }), true);
      }
      case 'text': return label(n.attrs.text, 'text');
      case 'angle': {
        const caption = label(n.alt!, 'angle', 21);
        return { width: 116 + caption.width, height: 104,
          svg: renderAngleSvg(n.attrs.hundredths) + place(caption, 116, (104 - caption.height) / 2) };
      }
      case 'figure': {
        const svg = `<image width="280" height="180" href="${images.get(n.resourceKey!)}"><title>${escape(n.alt!)}</title></image>`;
        return stack([{ width: 280, height: 180, svg }, ...children()]);
      }
      case 'table': return grid(n.attrs, minWidth);
      case 'code': return panel(stack([label(codeCaption(n.attrs), 'language', 14),
        label(n.attrs.source, 'code')]), '#f1f5f8', minWidth);
    }
  }
  const box = panel(render(root), '#ffffff');
  const { width, height } = box;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"` +
    ' font-family="system-ui,sans-serif" fill="#173144" xml:space="preserve" style="white-space:pre;tab-size:4">' +
    box.svg + '</svg>';
}
