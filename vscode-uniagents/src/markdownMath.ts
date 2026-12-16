/**
 * 离线零依赖 Markdown + LaTeX 数学公式 + <think> 思考块安全渲染器。
 *
 * - createMarkdownMath() 工厂零外部引用，chatSidebarHtml 通过 toString() 注入 nonce CSP Webview；
 *   node --test 单测直接导入命名导出。
 * - 所有原始文本在生成标签前均经过严格 HTML 转义，链接仅放行 https/http/mailto，杜绝 XSS。
 * - 零彩色 Unicode Emoji，零内联事件属性，零外部 CDN 依赖。
 */

export interface ExtractedThinking {
  thinking: string[];
  body: string;
}

export function createMarkdownMath() {
  function escapeHtml(s: unknown): string {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * 提取消息中内联的 <think>...</think> 思考块（支持多段与未闭合流式尾段），
   * 返回分离后的思考内容数组与正式回复正文。
   */
  function extractThinkingBlocks(raw: unknown): ExtractedThinking {
    const text = String(raw == null ? '' : raw);
    const thinking: string[] = [];
    let body = text.replace(/<think\b[^>]*>([\s\S]*?)<\/think>/gi, (_m, inner: string) => {
      const cleaned = String(inner || '').trim();
      if (cleaned) thinking.push(cleaned);
      return '\n';
    });
    const openMatch = body.match(/<think\b[^>]*>([\s\S]*)$/i);
    if (openMatch) {
      const cleaned = String(openMatch[1] || '').trim();
      if (cleaned) thinking.push(cleaned);
      body = body.slice(0, openMatch.index);
    }
    return {
      thinking,
      body: body.replace(/^\n+|\n+$/g, '').replace(/\n{3,}/g, '\n\n'),
    };
  }

  // ---------- 离线 LaTeX 数学符号表（纯数学 Unicode，零 Extended_Pictographic） ----------
  const LATEX_SYMBOLS: Record<string, string> = {
    // 希腊字母（小写）
    alpha: '\u03b1', beta: '\u03b2', gamma: '\u03b3', delta: '\u03b4',
    epsilon: '\u03f5', varepsilon: '\u03b5', zeta: '\u03b6', eta: '\u03b7',
    theta: '\u03b8', vartheta: '\u03d1', iota: '\u03b9', kappa: '\u03ba',
    lambda: '\u03bb', mu: '\u03bc', nu: '\u03bd', xi: '\u03be',
    pi: '\u03c0', varpi: '\u03d6', rho: '\u03c1', varrho: '\u03f1',
    sigma: '\u03c3', varsigma: '\u03c2', tau: '\u03c4', upsilon: '\u03c5',
    phi: '\u03d5', varphi: '\u03c6', chi: '\u03c7', psi: '\u03c8', omega: '\u03c9',
    // 希腊字母（大写）
    Gamma: '\u0393', Delta: '\u0394', Theta: '\u0398', Lambda: '\u039b',
    Xi: '\u039e', Pi: '\u03a0', Sigma: '\u03a3', Upsilon: '\u03a5',
    Phi: '\u03a6', Psi: '\u03a8', Omega: '\u03a9',
    // 运算符与关系符
    sum: '\u2211', prod: '\u220f', coprod: '\u2210',
    int: '\u222b', iint: '\u222c', iiint: '\u222d', oint: '\u222e',
    infty: '\u221e', pm: '\u00b1', mp: '\u2213', times: '\u00d7',
    cdot: '\u00b7', cdots: '\u22ef', ldots: '\u2026', dots: '\u2026', vdots: '\u22ee', ddots: '\u22f1',
    div: '\u00f7', ast: '\u2217', star: '\u22c6', circ: '\u2218', bullet: '\u2022',
    oplus: '\u2295', otimes: '\u2297', odot: '\u2299',
    leq: '\u2264', le: '\u2264', geq: '\u2265', ge: '\u2265',
    neq: '\u2260', ne: '\u2260', approx: '\u2248', equiv: '\u2261',
    sim: '\u223c', simeq: '\u2243', cong: '\u2245', propto: '\u221d',
    ll: '\u226a', gg: '\u226b',
    to: '\u2192', rightarrow: '\u2192', leftarrow: '\u2190', leftrightarrow: '\u2194',
    Rightarrow: '\u21d2', Leftarrow: '\u21d0', Leftrightarrow: '\u21d4', iff: '\u21d4',
    mapsto: '\u21a6', uparrow: '\u2191', downarrow: '\u2193',
    in: '\u2208', notin: '\u2209', ni: '\u220b',
    subset: '\u2282', subseteq: '\u2286', supset: '\u2283', supseteq: '\u2287',
    cup: '\u222a', cap: '\u2229', emptyset: '\u2205', varnothing: '\u2205',
    forall: '\u2200', exists: '\u2203', nexists: '\u2204',
    neg: '\u00ac', lnot: '\u00ac', land: '\u2227', wedge: '\u2227', lor: '\u2228', vee: '\u2228',
    partial: '\u2202', nabla: '\u2207',
    angle: '\u2220', perp: '\u22a5', parallel: '\u2225', degree: '\u00b0',
    hbar: '\u210f', ell: '\u2113', Re: '\u211c', Im: '\u2111', aleph: '\u2135',
    prime: '\u2032', dagger: '\u2020', ddagger: '\u2021',
    langle: '\u27e8', rangle: '\u27e9', lceil: '\u2308', rceil: '\u2309', lfloor: '\u230a', rfloor: '\u230b',
    quad: '\u2001', qquad: '\u2001\u2001',
    // 常见函数名（正体输出）
    lim: 'lim', sin: 'sin', cos: 'cos', tan: 'tan', cot: 'cot', sec: 'sec', csc: 'csc',
    arcsin: 'arcsin', arccos: 'arccos', arctan: 'arctan',
    sinh: 'sinh', cosh: 'cosh', tanh: 'tanh',
    log: 'log', ln: 'ln', exp: 'exp', max: 'max', min: 'min',
    sup: 'sup', inf: 'inf', arg: 'arg', det: 'det', dim: 'dim', ker: 'ker', gcd: 'gcd', mod: 'mod',
  };

  const BLACKBOARD_MAP: Record<string, string> = {
    R: '\u211d', N: '\u2115', Z: '\u2124', C: '\u2102',
    Q: '\u211a', E: '\ud835\udd3c', P: '\u2119', H: '\u210d', F: '\ud835\udd3d',
  };

  const FUNCTION_OPS: Record<string, boolean> = {
    lim: true, sin: true, cos: true, tan: true, cot: true, sec: true, csc: true,
    arcsin: true, arccos: true, arctan: true, sinh: true, cosh: true, tanh: true,
    log: true, ln: true, exp: true, max: true, min: true, sup: true, inf: true,
    arg: true, det: true, dim: true, ker: true, gcd: true, mod: true,
  };

  function renderLatexInner(tex: string): string {
    const src = String(tex || '');
    let pos = 0;

    function skipSpaces() {
      while (pos < src.length && (src[pos] === ' ' || src[pos] === '\t' || src[pos] === '\r' || src[pos] === '\n')) {
        pos += 1;
      }
    }

    function readBracedGroup(): string {
      skipSpaces();
      if (pos >= src.length) return '';
      if (src[pos] === '{') {
        pos += 1;
        let depth = 1;
        const start = pos;
        while (pos < src.length && depth > 0) {
          if (src[pos] === '\\' && pos + 1 < src.length) {
            pos += 2;
            continue;
          }
          if (src[pos] === '{') depth += 1;
          else if (src[pos] === '}') depth -= 1;
          if (depth > 0) pos += 1;
        }
        const inner = src.slice(start, pos);
        if (pos < src.length && src[pos] === '}') pos += 1;
        return inner;
      }
      if (src[pos] === '\\') {
        const start = pos;
        pos += 1;
        if (pos < src.length && /[A-Za-z]/.test(src[pos])) {
          while (pos < src.length && /[A-Za-z]/.test(src[pos])) pos += 1;
        } else if (pos < src.length) {
          pos += 1;
        }
        return src.slice(start, pos);
      }
      const ch = src[pos];
      pos += 1;
      return ch;
    }

    function readOptionalBracket(): string | null {
      skipSpaces();
      if (pos < src.length && src[pos] === '[') {
        pos += 1;
        let depth = 1;
        const start = pos;
        while (pos < src.length && depth > 0) {
          if (src[pos] === '[') depth += 1;
          else if (src[pos] === ']') depth -= 1;
          if (depth > 0) pos += 1;
        }
        const inner = src.slice(start, pos);
        if (pos < src.length && src[pos] === ']') pos += 1;
        return inner;
      }
      return null;
    }

    function renderMatrixEnv(envName: string, body: string): string {
      const rows = body.trim().split(/\\\\/);
      if (envName === 'aligned' || envName === 'align' || envName === 'align*' || envName === 'gathered') {
        const rowHtml = rows.map(r => {
          const cols = r.split('&').map(c => '<span class="math-align-cell">' + renderLatexInner(c.trim()) + '</span>').join('');
          return '<span class="math-align-row">' + cols + '</span>';
        }).join('');
        return '<span class="math-aligned">' + rowHtml + '</span>';
      }
      if (envName === 'cases') {
        const rowHtml = rows.map(r => {
          const cols = r.split('&').map(c => '<span class="math-mat-cell">' + renderLatexInner(c.trim()) + '</span>').join('');
          return '<span class="math-mat-row">' + cols + '</span>';
        }).join('');
        return '<span class="math-matrix math-matrix-cases"><span class="math-mat-body">' + rowHtml + '</span></span>';
      }
      const delimClass = envName === 'pmatrix' ? 'math-matrix-p'
        : envName === 'bmatrix' ? 'math-matrix-b'
        : envName === 'vmatrix' || envName === 'Vmatrix' ? 'math-matrix-v'
        : envName === 'Bmatrix' ? 'math-matrix-B'
        : 'math-matrix-plain';
      const rowHtml = rows.map(r => {
        const cols = r.split('&').map(c => '<span class="math-mat-cell">' + renderLatexInner(c.trim()) + '</span>').join('');
        return '<span class="math-mat-row">' + cols + '</span>';
      }).join('');
      return '<span class="math-matrix ' + delimClass + '"><span class="math-mat-body">' + rowHtml + '</span></span>';
    }

    const out: string[] = [];

    while (pos < src.length) {
      const ch = src[pos];

      if (ch === '\\') {
        pos += 1;
        if (pos >= src.length) break;
        const next = src[pos];

        // 换行 \\
        if (next === '\\') {
          pos += 1;
          out.push('<br/>');
          continue;
        }
        // 转义符号 \, \; \: \! \{ \} \% \_ \& \# \$ \|
        if (!/[A-Za-z]/.test(next)) {
          pos += 1;
          if (next === ',' || next === ';' || next === ':') out.push('\u2009');
          else if (next === '!') { /* thin negative space */ }
          else if (next === ' ') out.push('\u00a0');
          else if (next === '|') out.push('\u2225');
          else out.push(escapeHtml(next));
          continue;
        }

        const cmdStart = pos;
        while (pos < src.length && /[A-Za-z]/.test(src[pos])) pos += 1;
        const cmd = src.slice(cmdStart, pos);

        if (cmd === 'begin') {
          const envName = readBracedGroup().trim();
          const endToken = '\\end{' + envName + '}';
          const endIdx = src.indexOf(endToken, pos);
          if (endIdx >= 0) {
            const envBody = src.slice(pos, endIdx);
            pos = endIdx + endToken.length;
            out.push(renderMatrixEnv(envName, envBody));
          } else {
            const envBody = src.slice(pos);
            pos = src.length;
            out.push(renderMatrixEnv(envName, envBody));
          }
          continue;
        }
        if (cmd === 'end') {
          readBracedGroup();
          continue;
        }
        if (cmd === 'left' || cmd === 'right' || cmd === 'big' || cmd === 'Big' || cmd === 'bigg' || cmd === 'Bigg') {
          skipSpaces();
          if (pos < src.length && src[pos] === '.') {
            pos += 1; // \left. 或 \right. 不可见定界符
          }
          continue;
        }
        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac' || cmd === 'cfrac') {
          const num = readBracedGroup();
          const den = readBracedGroup();
          out.push('<span class="math-frac"><span class="math-num">' + renderLatexInner(num) + '</span><span class="math-den">' + renderLatexInner(den) + '</span></span>');
          continue;
        }
        if (cmd === 'sqrt') {
          const idx = readOptionalBracket();
          const rad = readBracedGroup();
          const idxHtml = idx ? '<sup class="math-root-idx">' + renderLatexInner(idx) + '</sup>' : '';
          out.push('<span class="math-sqrt">' + idxHtml + '<span class="math-rad">\u221a</span><span class="math-radicand">' + renderLatexInner(rad) + '</span></span>');
          continue;
        }
        if (cmd === 'text' || cmd === 'mathrm' || cmd === 'operatorname' || cmd === 'textrm' || cmd === 'mbox') {
          const inner = readBracedGroup();
          out.push('<span class="math-rm">' + escapeHtml(inner) + '</span>');
          continue;
        }
        if (cmd === 'mathbf' || cmd === 'boldsymbol' || cmd === 'bm' || cmd === 'textbf') {
          const inner = readBracedGroup();
          out.push('<strong class="math-bf">' + renderLatexInner(inner) + '</strong>');
          continue;
        }
        if (cmd === 'mathit' || cmd === 'textit') {
          const inner = readBracedGroup();
          out.push('<em>' + renderLatexInner(inner) + '</em>');
          continue;
        }
        if (cmd === 'mathcal' || cmd === 'mathscr') {
          const inner = readBracedGroup();
          out.push('<span class="math-cal">' + renderLatexInner(inner) + '</span>');
          continue;
        }
        if (cmd === 'mathbb') {
          const inner = readBracedGroup();
          let mapped = '';
          for (let i = 0; i < inner.length; i++) {
            const c = inner[i];
            mapped += BLACKBOARD_MAP[c] || escapeHtml(c);
          }
          out.push('<span class="math-bb">' + mapped + '</span>');
          continue;
        }
        if (cmd === 'hat' || cmd === 'bar' || cmd === 'overline' || cmd === 'vec' || cmd === 'tilde' || cmd === 'dot') {
          const inner = readBracedGroup();
          const cls = cmd === 'overline' || cmd === 'bar' ? 'math-overline' : 'math-accent';
          const mark = cmd === 'hat' ? '\u0302' : cmd === 'vec' ? '\u20d7' : cmd === 'tilde' ? '\u0303' : cmd === 'dot' ? '\u0307' : '';
          out.push('<span class="' + cls + '">' + renderLatexInner(inner) + mark + '</span>');
          continue;
        }
        if (cmd === 'underline') {
          const inner = readBracedGroup();
          out.push('<span class="math-underline">' + renderLatexInner(inner) + '</span>');
          continue;
        }
        if (cmd === 'limits' || cmd === 'nolimits' || cmd === 'displaystyle' || cmd === 'textstyle') {
          continue;
        }
        if (Object.prototype.hasOwnProperty.call(LATEX_SYMBOLS, cmd)) {
          if (FUNCTION_OPS[cmd]) {
            out.push('<span class="math-op">' + escapeHtml(LATEX_SYMBOLS[cmd]) + '</span>');
          } else {
            out.push(escapeHtml(LATEX_SYMBOLS[cmd]));
          }
          continue;
        }
        // 未知命令安全转义输出
        out.push('<span class="math-rm">' + escapeHtml(cmd) + '</span>');
        continue;
      }

      if (ch === '^') {
        pos += 1;
        const sup = readBracedGroup();
        out.push('<sup>' + renderLatexInner(sup) + '</sup>');
        continue;
      }

      if (ch === '_') {
        pos += 1;
        const sub = readBracedGroup();
        out.push('<sub>' + renderLatexInner(sub) + '</sub>');
        continue;
      }

      if (ch === '{') {
        const grp = readBracedGroup();
        out.push(renderLatexInner(grp));
        continue;
      }

      if (ch === '}') {
        pos += 1;
        continue;
      }

      if (ch === '~') {
        pos += 1;
        out.push('\u00a0');
        continue;
      }

      if (ch === '-') {
        pos += 1;
        out.push('\u2212');
        continue;
      }

      pos += 1;
      out.push(escapeHtml(ch));
    }

    return out.join('');
  }

  function renderLatex(tex: string, displayMode?: boolean): string {
    const body = renderLatexInner(tex);
    if (displayMode) {
      return '<div class="math-block">' + body + '</div>';
    }
    return '<span class="math-inline">' + body + '</span>';
  }

  // ---------- 安全链接校验 ----------
  function sanitizeUrl(url: string): string | null {
    const trimmed = String(url || '').trim();
    if (/^(https?:\/\/|mailto:)/i.test(trimmed)) {
      return trimmed;
    }
    return null;
  }

  // ---------- 离线 Markdown + LaTeX 数学主渲染入口 ----------
  function renderMarkdownMath(raw: unknown): string {
    const input = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');
    const tokens: string[] = [];
    const blockTokenSet: Record<string, boolean> = {};

    function stash(html: string, isBlock?: boolean): string {
      const id = '@@MMTOK' + tokens.length + '@@';
      tokens.push(html);
      if (isBlock) blockTokenSet[id] = true;
      return id;
    }

    // 1. 保护围栏代码块 ```lang ... ```
    let text = input.replace(/```([A-Za-z0-9_+-]*)[ \t]*\n([\s\S]*?)```/g, (_m, lang: string, code: string) => {
      const cleanLang = escapeHtml((lang || '').trim());
      const cleanCode = escapeHtml(code.replace(/\n$/, ''));
      const header = '<div class="md-code-head">' +
        '<span class="md-code-lang">' + (cleanLang || 'text') + '</span>' +
        '<button type="button" class="md-copy-btn" data-copy-code="1">复制</button>' +
      '</div>';
      const html = '<div class="md-code-block">' + header + '<pre><code>' + cleanCode + '</code></pre></div>';
      return '\n' + stash(html, true) + '\n';
    });

    // 兼容无换行的简写围栏代码块 ```code```
    text = text.replace(/```([^`\n]+)```/g, (_m, code: string) => {
      const html = '<div class="md-code-block"><div class="md-code-head"><span class="md-code-lang">text</span><button type="button" class="md-copy-btn" data-copy-code="1">复制</button></div><pre><code>' + escapeHtml(code.trim()) + '</code></pre></div>';
      return '\n' + stash(html, true) + '\n';
    });

    // 2. 保护行内代码 `...`
    text = text.replace(/`([^`\n]+)`/g, (_m, code: string) => {
      return stash('<code>' + escapeHtml(code) + '</code>', false);
    });

    // 3. 保护块级 LaTeX 数学公式：$$...$$ 与 \[...\]
    text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) => {
      return '\n' + stash(renderLatex(tex.trim(), true), true) + '\n';
    });
    text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_m, tex: string) => {
      return '\n' + stash(renderLatex(tex.trim(), true), true) + '\n';
    });

    // 4. 保护行内 LaTeX 数学公式：\(...\) 与 $...$（避开货币如 $100 / $100 to $200）
    text = text.replace(/\\\(([^\n]+?)\\\)/g, (_m, tex: string) => {
      return stash(renderLatex(tex.trim(), false), false);
    });

    text = replaceInlineDollarMath(text, (tex: string) => stash(renderLatex(tex, false), false));

    // 5. 逐行解析块级 Markdown（标题、分割线、表格、引用、有序/无序列表、段落）
    const lines = text.split('\n');
    const blocks: string[] = [];
    let i = 0;

    function renderInline(line: string): string {
      let s = escapeHtml(line);
      // 安全链接 [text](url)
      s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawUrl: string) => {
        const unescapedUrl = rawUrl.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
        const safe = sanitizeUrl(unescapedUrl);
        if (!safe) {
          return label;
        }
        return '<a class="md-link" href="' + escapeHtml(safe) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
      });
      // 粗体 **...**
      s = s.replace(/\*\*([^\n*](?:[^\n]*?[^\n*])?)\*\*/g, '<strong>$1</strong>');
      // 删除线 ~~...~~
      s = s.replace(/~~([^\n~](?:[^\n]*?[^\n~])?)~~/g, '<del>$1</del>');
      // 斜体 *...*（避免与列表或乘号冲突）
      s = s.replace(/(^|[^*\w])\*([^\s*](?:[^\n*]*?[^\s*])?)\*(?!\*)/g, '$1<em>$2</em>');
      return s;
    }

    function isTableSeparator(line: string): boolean {
      const t = line.trim();
      if (t.indexOf('|') < 0 || t.indexOf('-') < 0) return false;
      const cells = splitTableRow(t);
      return cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c));
    }

    function splitTableRow(line: string): string[] {
      let t = line.trim();
      if (t.startsWith('|')) t = t.slice(1);
      if (t.endsWith('|')) t = t.slice(0, -1);
      return t.split('|').map(c => c.trim());
    }

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      // 独立块级占位符（代码块或块级数学公式）
      if (blockTokenSet[trimmed]) {
        blocks.push(trimmed);
        i += 1;
        continue;
      }

      // 水平分割线 --- / *** / ___
      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        blocks.push('<hr class="md-hr"/>');
        i += 1;
        continue;
      }

      // 标题 #..####
      const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        blocks.push('<h' + level + ' class="md-h' + level + '">' + renderInline(headingMatch[2]) + '</h' + level + '>');
        i += 1;
        continue;
      }

      // Markdown 表格
      if (trimmed.indexOf('|') >= 0 && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const headers = splitTableRow(trimmed);
        const sepCells = splitTableRow(lines[i + 1]);
        const aligns = sepCells.map(c => {
          if (c.startsWith(':') && c.endsWith(':')) return 'center';
          if (c.endsWith(':')) return 'right';
          return 'left';
        });
        i += 2;
        const bodyRows: string[][] = [];
        while (i < lines.length && lines[i].trim() && lines[i].trim().indexOf('|') >= 0 && !blockTokenSet[lines[i].trim()]) {
          bodyRows.push(splitTableRow(lines[i]));
          i += 1;
        }
        const thead = '<thead><tr>' + headers.map((h, idx) =>
          '<th style="text-align:' + (aligns[idx] || 'left') + '">' + renderInline(h) + '</th>'
        ).join('') + '</tr></thead>';
        const tbody = '<tbody>' + bodyRows.map(row =>
          '<tr>' + headers.map((_h, idx) =>
            '<td style="text-align:' + (aligns[idx] || 'left') + '">' + renderInline(row[idx] || '') + '</td>'
          ).join('') + '</tr>'
        ).join('') + '</tbody>';
        blocks.push('<div class="md-table-wrap"><table class="md-table">' + thead + tbody + '</table></div>');
        continue;
      }

      // 引用块 > ...
      if (/^>\s?/.test(trimmed)) {
        const qLines: string[] = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i += 1;
        }
        blocks.push('<blockquote class="md-quote">' + qLines.map(l => renderInline(l)).join('<br/>') + '</blockquote>');
        continue;
      }

      // 无序列表 - / * / +
      if (/^[-*+]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
          items.push('<li>' + renderInline(lines[i].trim().replace(/^[-*+]\s+/, '')) + '</li>');
          i += 1;
        }
        blocks.push('<ul class="md-list">' + items.join('') + '</ul>');
        continue;
      }

      // 有序列表 1. ...
      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push('<li>' + renderInline(lines[i].trim().replace(/^\d+\.\s+/, '')) + '</li>');
          i += 1;
        }
        blocks.push('<ol class="md-list">' + items.join('') + '</ol>');
        continue;
      }

      // 普通段落
      const pLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (!cur || blockTokenSet[cur]) break;
        if (/^(#{1,4})\s+/.test(cur) || /^(?:---+|\*\*\*+|___+)$/.test(cur)) break;
        if (/^>\s?/.test(cur) || /^[-*+]\s+/.test(cur) || /^\d+\.\s+/.test(cur)) break;
        if (cur.indexOf('|') >= 0 && i + 1 < lines.length && isTableSeparator(lines[i + 1])) break;
        pLines.push(renderInline(lines[i]));
        i += 1;
      }
      if (pLines.length > 0) {
        blocks.push('<p class="md-p">' + pLines.join('<br/>') + '</p>');
      }
    }

    // 6. 还原占位符
    let html = blocks.join('');
    for (let t = tokens.length - 1; t >= 0; t--) {
      const id = '@@MMTOK' + t + '@@';
      html = html.split(id).join(tokens[t]);
    }
    return html;
  }

  /**
   * 扫描单行内 $...$ 数学表达式，避开货币金额（如 $100、$100 to $200、\$5）。
   */
  function replaceInlineDollarMath(text: string, renderFn: (tex: string) => string): string {
    return text.split('\n').map(line => {
      if (line.indexOf('$') < 0) return line;
      let out = '';
      let idx = 0;
      while (idx < line.length) {
        const open = line.indexOf('$', idx);
        if (open < 0) {
          out += line.slice(idx);
          break;
        }
        const prev = open > 0 ? line[open - 1] : '';
        const next = open + 1 < line.length ? line[open + 1] : '';
        // 跳过转义 \$、$$、紧跟空白或前接字母数字的 $
        if (prev === '\\' || next === '$' || !next || /\s/.test(next) || /[A-Za-z0-9]/.test(prev)) {
          out += line.slice(idx, open + 1);
          idx = open + 1;
          continue;
        }
        // 查找同行闭合 $（遇到新的前导空白 $ 说明当前 $ 是孤立货币符号，应中止匹配）
        let close = -1;
        let scan = open + 1;
        while (scan < line.length) {
          const c = line.indexOf('$', scan);
          if (c < 0) break;
          const cPrev = line[c - 1];
          const cNext = c + 1 < line.length ? line[c + 1] : '';
          if (cPrev === '\\') {
            scan = c + 1;
            continue;
          }
          if (/\s/.test(cPrev)) {
            break;
          }
          if (cNext !== '$' && !/[0-9]/.test(cNext)) {
            close = c;
            break;
          }
          scan = c + 1;
        }
        if (close < 0) {
          out += line.slice(idx, open + 1);
          idx = open + 1;
          continue;
        }
        const inner = line.slice(open + 1, close);
        // 拒绝纯货币数字如 $100$ 或以货币数字开头接自然语言/标点的伪匹配
        if (!inner || /^\d[\d,.]*$/.test(inner) || /^\d[\d,.]*(?:\s+[A-Za-z\u4e00-\u9fff]|[，。、；：！？])/.test(inner)) {
          out += line.slice(idx, open + 1);
          idx = open + 1;
          continue;
        }
        out += line.slice(idx, open) + renderFn(inner);
        idx = close + 1;
      }
      return out;
    }).join('\n');
  }

  return {
    escapeHtml,
    extractThinkingBlocks,
    renderLatex,
    renderMarkdownMath,
  };
}

const mdMath = createMarkdownMath();
export const escapeHtml = mdMath.escapeHtml;
export const extractThinkingBlocks = mdMath.extractThinkingBlocks;
export const renderLatex = mdMath.renderLatex;
export const renderMarkdownMath = mdMath.renderMarkdownMath;
