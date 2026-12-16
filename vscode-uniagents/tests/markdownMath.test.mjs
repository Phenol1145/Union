import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  escapeHtml,
  extractThinkingBlocks,
  renderLatex,
  renderMarkdownMath,
} from '../src/markdownMath.ts';

describe('markdownMath.extractThinkingBlocks', () => {
  it('extracts single and multiple <think> blocks cleanly', () => {
    const res = extractThinkingBlocks('<think>\nstep 1\nstep 2\n</think>\n\nFinal **answer**');
    assert.deepEqual(res.thinking, ['step 1\nstep 2']);
    assert.equal(res.body, 'Final **answer**');

    const multi = extractThinkingBlocks('<think>a</think>mid<think>b</think>end');
    assert.deepEqual(multi.thinking, ['a', 'b']);
    assert.equal(multi.body, 'mid\nend');
  });

  it('handles unclosed streaming <think> blocks gracefully', () => {
    const res = extractThinkingBlocks('Prefix\n<think>streaming thought...');
    assert.deepEqual(res.thinking, ['streaming thought...']);
    assert.equal(res.body, 'Prefix');
  });

  it('returns empty thinking array when no <think> tag exists', () => {
    const res = extractThinkingBlocks('Plain reply');
    assert.deepEqual(res.thinking, []);
    assert.equal(res.body, 'Plain reply');
  });
});

describe('markdownMath.renderLatex', () => {
  it('renders Greek letters, operators, fractions, roots, scripts, and blackboard bold', () => {
    const html = renderLatex('\\frac{\\alpha + \\beta}{\\sqrt{x^2 + y_1}} \\leq \\infty, \\forall x \\in \\mathbb{R}', false);
    assert.ok(html.includes('class="math-inline"'));
    assert.ok(html.includes('class="math-frac"'));
    assert.ok(html.includes('class="math-sqrt"'));
    assert.ok(html.includes('\u03b1') && html.includes('\u03b2'));
    assert.ok(html.includes('<sup>2</sup>') && html.includes('<sub>1</sub>'));
    assert.ok(html.includes('\u2264') && html.includes('\u221e') && html.includes('\u2200') && html.includes('\u2208') && html.includes('\u211d'));
  });

  it('renders display mode math blocks and matrices/aligned blocks', () => {
    const block = renderLatex('\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}', true);
    assert.ok(block.startsWith('<div class="math-block">'));
    assert.ok(block.includes('math-matrix-p'));
    assert.ok(block.includes('math-mat-cell'));

    const aligned = renderLatex('\\begin{aligned} x &= 1 \\\\ y &= 2 \\end{aligned}', true);
    assert.ok(aligned.includes('math-aligned'));
    assert.ok(aligned.includes('math-align-row'));
  });

  it('escapes raw HTML inside LaTeX to prevent XSS', () => {
    const html = renderLatex('\\text{<img src=x onerror=alert(1)>}', false);
    assert.ok(!html.includes('<img'));
    assert.ok(html.includes('&lt;img'));
  });
});

describe('markdownMath.renderMarkdownMath', () => {
  it('renders headings, lists, blockquotes, horizontal rules, emphasis, and tables', () => {
    const md = [
      '# Title H1',
      '## Subtitle H2',
      'Paragraph with **bold**, *italic*, ~~strike~~, and `inlineCode`.',
      '',
      '> Quote line 1',
      '> Quote line 2',
      '',
      '- item a',
      '- item b',
      '',
      '1. first',
      '2. second',
      '',
      '---',
      '',
      '| Col A | Col B |',
      '| :--- | ---: |',
      '| 1 | 2 |',
    ].join('\n');
    const html = renderMarkdownMath(md);
    assert.ok(html.includes('<h1 class="md-h1">Title H1</h1>'));
    assert.ok(html.includes('<h2 class="md-h2">Subtitle H2</h2>'));
    assert.ok(html.includes('<strong>bold</strong>'));
    assert.ok(html.includes('<em>italic</em>'));
    assert.ok(html.includes('<del>strike</del>'));
    assert.ok(html.includes('<code>inlineCode</code>'));
    assert.ok(html.includes('<blockquote class="md-quote">Quote line 1<br/>Quote line 2</blockquote>'));
    assert.ok(html.includes('<ul class="md-list"><li>item a</li><li>item b</li></ul>'));
    assert.ok(html.includes('<ol class="md-list"><li>first</li><li>second</li></ol>'));
    assert.ok(html.includes('<hr class="md-hr"/>'));
    assert.ok(html.includes('<table class="md-table">'));
    assert.ok(html.includes('<th style="text-align:right">Col B</th>'));
  });

  it('renders fenced code blocks with language header and Copy button without inline handlers', () => {
    const html = renderMarkdownMath('```ts\nconst x = "$100 + <tag>";\n```');
    assert.ok(html.includes('class="md-code-block"'));
    assert.ok(html.includes('<span class="md-code-lang">ts</span>'));
    assert.ok(html.includes('data-copy-code="1"'));
    assert.ok(html.includes('<pre><code>const x = &quot;$100 + &lt;tag&gt;&quot;;</code></pre>'));
    assert.ok(!/\son[a-z]+\s*=/i.test(html));
  });

  it('supports safe links and blocks javascript: URLs and raw XSS payloads', () => {
    const html = renderMarkdownMath('[Docs](https://example.com) and [Bad](javascript:alert(1)) and <script>x=1</script>');
    assert.ok(html.includes('<a class="md-link" href="https://example.com"'));
    assert.ok(!html.includes('javascript:'));
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;'));
  });

  it('renders display and inline LaTeX math while ignoring currency like $100', () => {
    const md = [
      'Price is $100 and range is $100 to $200.',
      'Inline math: $E = mc^2$ and \\(\\sum_{i=1}^n x_i\\).',
      '',
      '$$',
      '\\int_0^\\infty e^{-x} dx = 1',
      '$$',
    ].join('\n');
    const html = renderMarkdownMath(md);
    assert.ok(html.includes('Price is $100 and range is $100 to $200.'), 'currency must not trigger math');
    assert.ok(html.includes('<span class="math-inline">E = mc<sup>2</sup></span>'));
    assert.ok(html.includes('\u2211'));
    assert.ok(html.includes('<div class="math-block">'));
    assert.ok(html.includes('\u222b'));
    assert.equal(escapeHtml('<a>'), '&lt;a&gt;');
  });
});
