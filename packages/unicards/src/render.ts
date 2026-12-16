/**
 * @uni/unicards - 模板与 Cloze 渲染引擎
 *
 * - 内置 NoteType 预设：basic / basic-reversed / cloze
 * - expandCardOrds：Note → 期望 Card 序号集合（basic→[0]，reversed→[0,1]，cloze→去重排序的 cN）
 * - renderCardSide：Note + NoteType + ord → 正面/背面 HTML
 *   - Cloze 正面：目标 cN 变 [hint|…] 空位，其余 cM 揭示答案文本
 *   - Cloze 背面：目标 cN 高亮揭示答案，附加 Extra 字段
 * - mdLiteToHtml：轻量 Markdown（**粗体** / *斜体* / `行内码` / 围栏代码块 / 公式 / --- 分割线）
 *   - 公式经 KaTeX `output: 'mathml'` 渲染为原生 <math> MathML：
 *     行内 `$…$` / `\(…\)` → <span class="uc-math">；块级 `$$…$$`（可跨行）/ `\[…\]` → <div class="uc-math-block">
 *     （纯 MathML 无外部 CSS/字体依赖，可在 CSP `default-src 'none'` 的 webview 内原生渲染）
 *   - Cloze 挖空内亦可嵌公式（{{c1::$e^{i\pi}=-1$}}）：cloze 片段内部的行内公式同样渲染
 */
import katex from 'katex';
import type { Note, NoteType } from './types.js';

// ---------- 内置 NoteType 预设 ----------

export const BASIC_MODEL: NoteType = {
  id: 'basic',
  name: 'Basic',
  type: 'standard',
  fields: ['Front', 'Back'],
  templates: [{ front: '{{Front}}', back: '{{Front}}\n\n---\n\n{{Back}}' }],
};

export const BASIC_REVERSED_MODEL: NoteType = {
  id: 'basic-reversed',
  name: 'Basic (and reversed)',
  type: 'standard',
  fields: ['Front', 'Back'],
  templates: [
    { front: '{{Front}}', back: '{{Front}}\n\n---\n\n{{Back}}' },
    { front: '{{Back}}', back: '{{Back}}\n\n---\n\n{{Front}}' },
  ],
};

export const CLOZE_MODEL: NoteType = {
  id: 'cloze',
  name: 'Cloze',
  type: 'cloze',
  fields: ['Text', 'Extra'],
  templates: [{ front: '{{cloze:Text}}', back: '{{cloze:Text}}\n\n---\n\n{{Extra}}' }],
};

export const BUILTIN_MODELS: NoteType[] = [BASIC_MODEL, BASIC_REVERSED_MODEL, CLOZE_MODEL];

export function getBuiltinModel(id: string): NoteType | undefined {
  return BUILTIN_MODELS.find((m) => m.id === id);
}

// ---------- Cloze 解析 ----------

/** {{cN::answer}} 或 {{cN::answer::hint}} */
const CLOZE_RE = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;

/** 提取字段文本中全部 Cloze 序号（去重升序） */
export function clozeOrdinals(fields: Record<string, string>): number[] {
  const found = new Set<number>();
  for (const value of Object.values(fields)) {
    for (const m of value.matchAll(CLOZE_RE)) {
      found.add(Number(m[1]));
    }
  }
  return Array.from(found).sort((a, b) => a - b);
}

/** Note → 期望的 Card 序号集合 */
export function expandCardOrds(model: NoteType, fields: Record<string, string>): number[] {
  if (model.type === 'cloze') {
    return clozeOrdinals(fields);
  }
  const ords: number[] = [];
  model.templates.forEach((tpl, ord) => {
    // 模板正面渲染后为空则跳过（如 reversed 卡的 Back 字段为空）
    if (substituteFields(tpl.front, fields).trim() !== '') ords.push(ord);
  });
  return ords;
}

// ---------- 模板代入 ----------

function applyConditionals(template: string, fields: Record<string, string>): string {
  let out = template;
  let prev = '';
  while (out !== prev) {
    prev = out;
    out = out.replace(/\{\{#([^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_m, key: string, body: string) => {
      const val = fields[key.trim()];
      return val !== undefined && val.trim() !== '' ? body : '';
    });
    out = out.replace(/\{\{\^([^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_m, key: string, body: string) => {
      const val = fields[key.trim()];
      return val === undefined || val.trim() === '' ? body : '';
    });
  }
  return out;
}

function substituteFields(
  template: string,
  fields: Record<string, string>,
  frontRaw?: string
): string {
  const withConditionals = applyConditionals(template, fields);
  const withFront =
    frontRaw !== undefined
      ? withConditionals.replace(/\{\{\s*FrontSide\s*\}\}/g, frontRaw)
      : withConditionals;
  return withFront.replace(/\{\{([^:}]+)\}\}/g, (whole, key: string) => {
    const value = fields[key.trim()];
    return value === undefined ? whole : value;
  });
}

/** Cloze 变换：目标序号在正面变空位 / 背面变高亮揭示，其余序号平铺揭示 */
function clozeTransform(raw: string, ord: number, side: 'front' | 'back'): string {
  return raw.replace(CLOZE_RE, (_whole, n: string, answer: string, hint?: string) => {
    const k = Number(n);
    if (side === 'front') {
      if (k !== ord) return answer;
      const label = hint !== undefined && hint.trim() !== '' ? hint.trim() : '…';
      return `<span class="cloze-blank">[${label}]</span>`;
    }
    if (k !== ord) return answer;
    return `<span class="cloze-reveal">${answer}</span>`;
  });
}

// ---------- 轻量 Markdown → HTML ----------

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------- KaTeX MathML 公式渲染 ----------

/**
 * 单段 TeX → KaTeX MathML。
 * output:'mathml' 只产出原生 <math> 元素（零 CSS/字体依赖，CSP 友好）；
 * throwOnError:false 时非法 TeX 原样红字渲染而不抛错。
 */
function renderMathHtml(tex: string, displayMode: boolean): string {
  let rendered: string;
  try {
    rendered = katex.renderToString(tex, {
      output: 'mathml',
      displayMode,
      throwOnError: false,
      strict: 'ignore',
    });
  } catch {
    rendered = `<math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mrow><mtext>${escapeHtml(
      tex
    )}</mtext></mrow><annotation encoding="application/x-tex">${escapeHtml(tex)}</annotation></semantics></math>`;
  }
  return displayMode
    ? `<div class="uc-math-block">${rendered}</div>`
    : `<span class="uc-math">${rendered}</span>`;
}

/** 文本中的行内公式（$…$ 与 \(…\)）→ KaTeX MathML，其余文本原样保留 */
function renderInlineMathSegments(text: string): string {
  return text
    .replace(/\\\(([^\n]+?)\\\)/g, (_m, tex: string) => renderMathHtml(tex, false))
    .replace(/\$([^$\n]+)\$/g, (_m, tex: string) => renderMathHtml(tex, false));
}

/** 行内轻量标记（在原始文本上先保护代码/公式片段，再转义，最后按占位符还原） */
function inlineMarkup(rawLine: string): string {
  const protectedSpans: string[] = [];
  const protect = (html: string): string => {
    protectedSpans.push(html);
    return `\u0001${protectedSpans.length - 1}\u0001`;
  };
  let line = rawLine;
  // `行内代码`（内容转义后输出）
  line = line.replace(/`([^`\n]+)`/g, (_m, code: string) => protect(`<code class="uc-code-inline">${code}</code>`));
  // \(公式\) 与 $公式$ → KaTeX MathML（在转义前用原始 TeX 渲染）
  line = line.replace(/\\\(([^\n]+?)\\\)/g, (_m, tex: string) => protect(renderMathHtml(tex, false)));
  line = line.replace(/\$([^$\n]+)\$/g, (_m, tex: string) => protect(renderMathHtml(tex, false)));
  // 其余文本统一转义
  line = escapeHtml(line);
  // **粗体** / *斜体*
  line = line.replace(/\*\*([^*\n]+)\*\*/g, (_m, bold: string) => `<strong>${bold}</strong>`);
  line = line.replace(/\*([^*\n]+)\*/g, (_m, italic: string) => `<em>${italic}</em>`);
  // 还原保护片段
  line = line.replace(/\u0001(\d+)\u0001/g, (_m, i: string) => protectedSpans[Number(i)]);
  return line;
}

/**
 * 轻量 Markdown → HTML：
 * 围栏代码块 / 块级公式 / --- 分割线 / 段落换行 / 行内标记。
 * - Cloze 生成的 HTML 片段（<span class="cloze-*">）在代入前生成，此处按占位符保护；
 *   片段内部若嵌有 $…$ / \(…\) 行内公式，先渲染为 MathML 再保护。
 * - 块级公式 $$…$$（可跨行）与 \[…\] 整体抽出为占位符，不参与行拆分与转义。
 */
export function mdLiteToHtml(raw: string): string {
  // 抽出已生成的 cloze HTML 片段（来自 clozeTransform），防止被转义；内部嵌公式先渲染
  const fragments: string[] = [];
  let text = raw.replace(/<span class="cloze-(?:blank|reveal)">[\s\S]*?<\/span>/g, (m) => {
    fragments.push(renderInlineMathSegments(m));
    return `\u0002${fragments.length - 1}\u0002`;
  });

  // 抽出围栏代码块
  const codeBlocks: string[] = [];
  text = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_m, lang: string, code: string) => {
    codeBlocks.push(
      `<pre class="uc-code-block"${lang ? ` data-lang="${escapeHtml(lang)}"` : ''}><code>${escapeHtml(
        code.replace(/\n$/, '')
      )}</code></pre>`
    );
    return `\u0000${codeBlocks.length - 1}\u0000`;
  });

  // 抽出块级公式：$$…$$（含跨行）与 \[…\] → KaTeX MathML displayMode
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) => {
    fragments.push(renderMathHtml(tex.trim(), true));
    return `\u0002${fragments.length - 1}\u0002`;
  });
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_m, tex: string) => {
    fragments.push(renderMathHtml(tex.trim(), true));
    return `\u0002${fragments.length - 1}\u0002`;
  });

  const lines = text.split('\n');
  const out: string[] = [];
  let para: string[] = [];
  const flush = (): void => {
    if (para.length > 0) {
      out.push(`<p>${para.join('<br>')}</p>`);
      para = [];
    }
  };
  for (const line of lines) {
    const t = line.trim();
    if (t === '') {
      flush();
      continue;
    }
    if (t === '---') {
      flush();
      out.push('<hr class="uc-divider">');
      continue;
    }
    const codeMatch = /^\u0000(\d+)\u0000$/.exec(t);
    if (codeMatch) {
      flush();
      out.push(codeBlocks[Number(codeMatch[1])]);
      continue;
    }
    const fragmentMatch = /^\u0002(\d+)\u0002$/.exec(t);
    if (fragmentMatch) {
      flush();
      out.push(fragments[Number(fragmentMatch[1])]);
      continue;
    }
    // 行内可能夹带 cloze/块级公式占位符：先保护再转义再还原
    const lineFragments: string[] = [];
    const lineText = t.replace(/\u0002(\d+)\u0002/g, (_m, i: string) => {
      lineFragments.push(fragments[Number(i)]);
      return `\u0003${lineFragments.length - 1}\u0003`;
    });
    let rendered = inlineMarkup(lineText);
    rendered = rendered.replace(/\u0003(\d+)\u0003/g, (_m, i: string) => lineFragments[Number(i)]);
    para.push(rendered);
  }
  flush();
  return out.join('');
}

// ---------- 卡片渲染 ----------

/**
 * 渲染指定 ord 的正面/背面 HTML。
 * standard：模板 + 字段代入 + mdLite；cloze：{{cloze:Field}} 按 ord 变换。
 */
export function renderCardSide(
  note: Note,
  model: NoteType,
  ord: number,
  side: 'front' | 'back'
): string {
  if (model.type === 'cloze') {
    const tpl = model.templates[0];
    let raw = side === 'front' ? tpl.front : tpl.back;
    // {{cloze:Field}} → Cloze 变换；{{Field}} → 原文代入
    raw = raw.replace(/\{\{cloze:([^}]+)\}\}/g, (_whole, key: string) => {
      const value = note.fields[key.trim()] ?? '';
      return clozeTransform(value, ord, side);
    });
    raw = substituteFields(raw, note.fields);
    return mdLiteToHtml(raw);
  }
  const tpl = model.templates[ord];
  if (!tpl) return '';
  const frontRaw = substituteFields(tpl.front, note.fields);
  const raw =
    side === 'front'
      ? frontRaw
      : substituteFields(tpl.back, note.fields, frontRaw);
  return mdLiteToHtml(raw);
}

/** 同时渲染正反面 */
export function renderCard(
  note: Note,
  model: NoteType,
  ord: number
): { front: string; back: string } {
  return {
    front: renderCardSide(note, model, ord, 'front'),
    back: renderCardSide(note, model, ord, 'back'),
  };
}
