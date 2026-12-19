import type { DocNode } from '../contracts.js';

const css = `
* { box-sizing: border-box; print-color-adjust: exact }
body { margin: 0; color: #18334b; font: 11pt/1.55 "PingFang SC","Noto Sans CJK SC",sans-serif;
       overflow-wrap: anywhere; font-variant-ligatures: none }
h1 { border-top: 3pt solid #0e776c; margin: 0 0 5pt; padding-top: 10pt; font-size: 21pt }
h1, h2, .caption { break-after: avoid }
h2, .caption { margin: 0 0 3pt; font-size: 9pt; color: #126c67; font-weight: 600 }
section { border-left: 2.5pt solid #168378; padding: 8pt 12pt; margin: 13pt 0;
          background: #eef7f6; break-inside: avoid }
.answer { margin-top: 8pt }
.angle { color: #0e7169; font-size: 16pt; font-weight: 600 }
.text, .caption, th, td, pre { white-space: pre-wrap; tab-size: 4 }
figure { margin: 12pt 0; break-inside: avoid }
figcaption { margin: 5pt 0; font-size: 9pt; color: #526a7e }
img { display: block; max-width: 100%; max-height: 72mm; object-fit: contain }
table { border-collapse: collapse; table-layout: fixed; width: 100%; margin: 12pt 0;
        font-size: 9pt; font-variant-numeric: tabular-nums }
thead { display: table-header-group }
th, td { text-align: left; padding: 4pt 3pt; border-bottom: .5pt solid #d5e0e5 }
tr { break-inside: avoid }
th { color: white; background: #1b4258; font-weight: 600 }
tbody tr:nth-child(even) { background: #f0f6f8 }
pre { font: 9pt/1.5 Menlo,Consolas,monospace; margin: 0; padding: 8pt;
      background: #eff4f6; white-space: pre-wrap; word-break: break-all }
`;

function text(s: string) {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/** Print layout only. The host supplies preflighted nodes and re-encoded, local PNGs. */
export function pdfLayout(doc: DocNode, images: ReadonlyMap<string, string>, paper: 'a4' | 'a5' = 'a4') {
  function render(n: DocNode): string {
    const children = () => n.children.map(render).join('');
    switch (n.kind) {
      case 'report': case 'body': case 'fallback': return children();
      case 'title': return '<h1>' + children() + '</h1>';
      case 'text': return '<span class="text">' + text(n.attrs.text) + '</span>';
      case 'angle': return '<span class="angle">' + text(n.alt!) + '</span>';
      case 'quiz': return '<section>' + children() + '</section>';
      case 'question': return '<h2>问题</h2>' + children();
      case 'answer': return '<h2 class="answer">答案</h2>' + children();
      case 'figure': {
        const image = images.get(n.resourceKey!)!;
        if (!image?.startsWith('data:image/png;base64,')) throw new Error('INVALID_RESOURCE');
        return '<figure><img src="' + text(image) + '" alt="' + text(n.alt!) +
          '"><figcaption>' + children() + '</figcaption></figure>';
      }
      case 'code': {
        const { source, language, firstLine } = n.attrs;
        const label = language + (firstLine === undefined ? '' : ' · ' + firstLine);
        return '<div class="caption">' + text(label) + '</div><pre><code>' + text(source) + '</code></pre>';
      }
      case 'table':
        return '<table><thead><tr>' + n.attrs.columns.map(c => '<th>' + text(c.label) + '</th>').join('') +
          '</tr></thead><tbody>' + n.attrs.rows.map(row => '<tr>' +
            row.cells.map(c => '<td>' + text(String(c.value)) + '</td>').join('') + '</tr>').join('') +
          '</tbody></table>';
    }
  }
  const page = paper === 'a5' ? 'A5; margin: 13mm 11mm' : 'A4; margin: 17mm 18mm';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">` +
    '<style>@page { size: ' + page + ' }' + css + '</style></head><body>' + render(doc) + '</body></html>';
}
