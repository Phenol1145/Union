/**
 * UniDesign Bake 管线 — product.bake (\beta_bake o \beta_strip)
 *
 * 严格遵循副作用边界：零裸 `node:fs` 导入、零裸 `fetch` 导入。
 * 全部成品输出均通过宿主注入的 `ProductFileWriter` 写入 `productRoot` (P)。
 */
import { stripSlotMarkers } from '../unidit/anchoring.js';
import type { DesignStore } from './store.js';
import { boardToCss, escapeXml, renderBoardSvg } from './svgEngine.js';
import { compileTokens, resolveTokenSet } from './tokenEngine.js';
import type {
  DesignBakeArtifact,
  DesignBakeInput,
  DesignBakeResult,
  DesignBakeTarget,
  DesignBoardRecord,
  DesignComponentRecord,
  DesignFileRecord,
  DesignTokenResolveResult,
  ProductFileWriter,
} from './types.js';

const PTR_ANCHOR_ATTR_RE = /\s+data-(?:ptr|pointer-id|unidit-[a-z0-9-]+)="[^"]*"/gi;
const PTR_URI_COMMENT_RE = /<!--\s*(?:ptr:[0-9A-Za-z]+|@unidit:[^>]*)-->\s*\n?/gi;
const PTR_ULID_RE = /\bptr:[0-9A-HJKMNP-TV-Z]{26}\b/g;

export function assertSafeDesignOutDirRelPath(relPath: string): string {
  const trimmed = relPath.trim();
  if (!trimmed) {
    throw new Error('安全错误：outDirRelPath 不能为空');
  }
  if (trimmed.includes('\0')) {
    throw new Error(`安全错误：outDirRelPath 包含非法空字符 (${relPath})`);
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(`安全错误：outDirRelPath 必须为相对 productRoot 的路径，禁止绝对路径 (${relPath})`);
  }
  const posix = trimmed.replace(/\\/g, '/');
  const parts = posix.split('/').filter((seg) => seg && seg !== '.');
  if (parts.length === 0 || parts.some((seg) => seg === '..')) {
    throw new Error(`安全错误：outDirRelPath 不允许包含 ".." 目录穿越 (${relPath})`);
  }
  return parts.join('/');
}

function slugifySegment(raw: string, fallback = 'item'): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || fallback;
}

function stripInternalAnchors(raw: string): { content: string; strippedCount: number } {
  const slotStripped = stripSlotMarkers(raw);
  let count = slotStripped.strippedCount;
  let content = slotStripped.content;

  content = content.replace(PTR_ANCHOR_ATTR_RE, () => {
    count += 1;
    return '';
  });
  content = content.replace(PTR_URI_COMMENT_RE, () => {
    count += 1;
    return '';
  });
  content = content.replace(PTR_ULID_RE, () => {
    count += 1;
    return 'stripped-ref';
  });

  return { content, strippedCount: count };
}

function renderOfflineDesignSpecHtml(params: {
  title: string;
  file: DesignFileRecord;
  boards: Array<{ board: DesignBoardRecord; svg: string; css: string }>;
  components: DesignComponentRecord[];
  resolvedTokens?: DesignTokenResolveResult;
}): string {
  const { title, file, boards, components, resolvedTokens } = params;
  const tokenRows = resolvedTokens
    ? Object.values(resolvedTokens.tokens)
        .map((tok) => {
          const valStr = typeof tok.value === 'string' ? tok.value : JSON.stringify(tok.value);
          const isHex = typeof tok.value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(tok.value.trim());
          const swatch = isHex
            ? `<span class="swatch" style="background:${escapeXml(tok.value)}"></span>`
            : '';
          return `<tr>
            <td><code>${escapeXml(tok.path)}</code></td>
            <td><code>--${escapeXml(tok.kebabName)}</code></td>
            <td>${swatch}<code>${escapeXml(valStr)}</code></td>
            <td>${escapeXml(tok.type ?? 'unknown')}</td>
          </tr>`;
        })
        .join('\n')
    : '';

  const contrastRows = resolvedTokens?.contrastPairs
    .map(
      (cp) => `<tr>
        <td><code>${escapeXml(cp.foregroundPath)}</code> (${escapeXml(cp.foregroundHex)})</td>
        <td><code>${escapeXml(cp.backgroundPath)}</code> (${escapeXml(cp.backgroundHex)})</td>
        <td>${cp.ratio}:1</td>
        <td>${cp.aa ? 'PASS' : 'FAIL'}</td>
        <td>${cp.aaa ? 'PASS' : 'FAIL'}</td>
      </tr>`
    )
    .join('\n') ?? '';

  const boardSections = boards
    .map(
      ({ board, svg, css }) => `<section class="board-card">
        <h3>${escapeXml(board.name)} <span class="meta">(${board.width} x ${board.height} | layout: ${escapeXml(board.layoutMode)})</span></h3>
        <div class="svg-preview">${svg}</div>
        <details>
          <summary>CSS Layout Rules</summary>
          <pre><code>${escapeXml(css)}</code></pre>
        </details>
      </section>`
    )
    .join('\n');

  const componentList = components
    .map(
      (cmp) => `<li><strong>${escapeXml(cmp.name)}</strong> (${escapeXml(cmp.id)}) - ${cmp.variants.length} variants, ${cmp.nodes.length} nodes</li>`
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeXml(title)}</title>
  <style>
    :root { color-scheme: light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; padding: 32px; background: #f8fafc; color: #0f172a; line-height: 1.5; }
    h1, h2, h3 { margin-top: 0; }
    .container { max-width: 1120px; margin: 0 auto; }
    .header { border-bottom: 1px solid #cbd5e1; padding-bottom: 16px; margin-bottom: 24px; }
    .meta { color: #475569; font-size: 0.9rem; font-weight: 400; }
    .panel { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin-bottom: 24px; }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #e2e8f0; }
    th { background: #f1f5f9; }
    .swatch { display: inline-block; width: 14px; height: 14px; border-radius: 3px; border: 1px solid #94a3b8; vertical-align: middle; margin-right: 6px; }
    .board-card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin-bottom: 20px; }
    .svg-preview { overflow: auto; border: 1px dashed #cbd5e1; padding: 12px; background: #f8fafc; margin-bottom: 12px; }
    pre { background: #0f172a; color: #f8fafc; padding: 12px; border-radius: 6px; overflow: auto; font-size: 0.85rem; }
  </style>
</head>
<body>
  <div class="container">
    <header class="header">
      <h1>${escapeXml(title)}</h1>
      <div class="meta">File: ${escapeXml(file.name)} (${escapeXml(file.id)}) | Schema: ${escapeXml(file.schemaVersion)}</div>
    </header>

    <section class="panel">
      <h2>Boards (${boards.length})</h2>
      ${boardSections || '<p class="meta">No boards included.</p>'}
    </section>

    <section class="panel">
      <h2>Design Tokens</h2>
      ${
        tokenRows
          ? `<table><thead><tr><th>Token Path</th><th>CSS Var</th><th>Value</th><th>Type</th></tr></thead><tbody>${tokenRows}</tbody></table>`
          : '<p class="meta">No token set resolved.</p>'
      }
      ${
        contrastRows
          ? `<h3>WCAG 2.1 Contrast Checks</h3><table><thead><tr><th>Foreground</th><th>Background</th><th>Ratio</th><th>AA</th><th>AAA</th></tr></thead><tbody>${contrastRows}</tbody></table>`
          : ''
      }
    </section>

    <section class="panel">
      <h2>Components (${components.length})</h2>
      ${componentList ? `<ul>${componentList}</ul>` : '<p class="meta">No components registered.</p>'}
    </section>
  </div>
</body>
</html>
`;
}

export class DesignBakeService {
  constructor(
    private readonly store: DesignStore,
    private readonly writeProductFile?: ProductFileWriter
  ) {}

  private requireWriter(): ProductFileWriter {
    if (!this.writeProductFile) {
      throw new Error('DesignSubengine 未配置 writeProductFile 写入器，无法执行 product.bake');
    }
    return this.writeProductFile;
  }

  public bake(input: DesignBakeInput): DesignBakeResult {
    const writer = this.requireWriter();
    const file = this.store.getFile(input.fileId);
    if (!file) {
      throw new Error(`DesignFile 不存在: ${input.fileId}`);
    }

    const rawOutDir = input.outDirRelPath ?? `design/${slugifySegment(file.id, 'design')}`;
    const outDirRelPath = assertSafeDesignOutDirRelPath(rawOutDir);
    const targets: DesignBakeTarget[] =
      input.targets && input.targets.length > 0
        ? input.targets
        : ['svg', 'tokens-json', 'tokens-css', 'tailwind', 'html'];
    const stripAnchors = input.stripAnchors !== false;

    const allBoards = this.store.listBoards({ fileId: file.id });
    const selectedBoards =
      input.boardIds && input.boardIds.length > 0
        ? allBoards.filter((b) => input.boardIds!.includes(b.id) || input.boardIds!.includes(b.pointerId))
        : allBoards;

    const components = this.store.listComponents(file.id);
    const componentsMap = new Map<string, DesignComponentRecord>();
    for (const c of components) {
      componentsMap.set(c.id, c);
      componentsMap.set(c.pointerId, c);
    }

    const targetTokenSetId = input.tokenSetId ?? file.defaultTokenSetId ?? this.store.listTokenSets(file.id)[0]?.id;
    const tokenSet = targetTokenSetId ? this.store.getTokenSet(targetTokenSetId, file.id) : null;
    const resolvedTokens = tokenSet
      ? resolveTokenSet(tokenSet, {
          getTokenSet: (idOrSlug) => this.store.getTokenSet(idOrSlug, file.id),
        })
      : undefined;

    const artifacts: DesignBakeArtifact[] = [];
    let strippedAnchorsCount = 0;

    const emitFile = (kind: string, relPath: string, rawContent: string): void => {
      let finalContent = rawContent;
      if (stripAnchors) {
        const stripped = stripInternalAnchors(rawContent);
        finalContent = stripped.content;
        strippedAnchorsCount += stripped.strippedCount;
      }
      const res = writer(relPath, finalContent);
      artifacts.push({
        kind,
        relPath: res.outRelPath,
        absPath: res.absPath,
        contentHash: res.contentHash,
        byteSize: Buffer.byteLength(finalContent, 'utf8'),
      });
    };

    const renderedBoards: Array<{ board: DesignBoardRecord; svg: string; css: string }> = [];
    for (const board of selectedBoards) {
      const boardTokenSet = board.tokenSetId
        ? this.store.getTokenSet(board.tokenSetId, file.id)
        : null;
      const boardResolved = boardTokenSet
        ? resolveTokenSet(boardTokenSet, {
            getTokenSet: (idOrSlug) => this.store.getTokenSet(idOrSlug, file.id),
          })
        : resolvedTokens;
      const svg = renderBoardSvg(board, {
        componentsMap,
        resolvedTokens: boardResolved,
      });
      const css = boardToCss(board, boardResolved);
      const cleanSvg = stripAnchors ? stripInternalAnchors(svg).content : svg;
      renderedBoards.push({ board, svg: cleanSvg, css });

      if (targets.includes('svg')) {
        const boardSlug = slugifySegment(board.id, 'board');
        emitFile('svg', `${outDirRelPath}/boards/${boardSlug}.svg`, svg);
      }
    }

    if (resolvedTokens) {
      if (targets.includes('tokens-json')) {
        emitFile('tokens-json', `${outDirRelPath}/tokens.json`, compileTokens(resolvedTokens, 'w3c'));
      }
      if (targets.includes('tokens-css')) {
        const boardCssBlocks = renderedBoards.map((b) => b.css).join('\n');
        const combinedCss = `${compileTokens(resolvedTokens, 'css')}${boardCssBlocks ? `\n${boardCssBlocks}` : ''}`;
        emitFile('tokens-css', `${outDirRelPath}/tokens.css`, combinedCss);
      }
      if (targets.includes('tailwind')) {
        emitFile('tailwind', `${outDirRelPath}/tailwind.preset.cjs`, compileTokens(resolvedTokens, 'tailwind'));
      }
      if (targets.includes('ts')) {
        emitFile('ts', `${outDirRelPath}/tokens.ts`, compileTokens(resolvedTokens, 'ts'));
      }
    } else if (targets.includes('tokens-css') && renderedBoards.length > 0) {
      const boardCssBlocks = renderedBoards.map((b) => b.css).join('\n');
      emitFile('tokens-css', `${outDirRelPath}/tokens.css`, boardCssBlocks);
    }

    if (targets.includes('html')) {
      const specHtml = renderOfflineDesignSpecHtml({
        title: input.title ?? `${file.name} Design Specification`,
        file,
        boards: renderedBoards,
        components,
        resolvedTokens,
      });
      emitFile('html', `${outDirRelPath}/design-spec.html`, specHtml);
    }

    return {
      fileId: file.id,
      outDirRelPath,
      artifacts,
      strippedAnchorsCount,
      bakedAt: Date.now(),
    };
  }
}
