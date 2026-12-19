/**
 * UniDesign Local-First SVG 与 CSS Grid/Flexbox 组合引擎
 *
 * 严格遵循副作用边界：零裸 `node:fs`、零裸 `fetch`、零重型外部 XML 依赖。
 * - 将 `DesignBoardRecord` + 递归 `component_instance` 展开 + Token 绑定编译为自包含 `<svg>`
 * - 生成清洁的 CSS Flexbox / CSS Grid 布局规则
 * - 纯 TS 轻量级 SVG 解析器，将外部 `<svg>` 导入归一化为 `DesignShapeNode[]`
 */
import type {
  DesignBoardRecord,
  DesignComponentRecord,
  DesignShapeNode,
  DesignTokenResolveResult,
  ResolvedDesignToken,
} from './types.js';

export interface RenderBoardSvgOptions {
  componentsMap?: Map<string, DesignComponentRecord> | Record<string, DesignComponentRecord>;
  resolvedTokens?: DesignTokenResolveResult | Record<string, ResolvedDesignToken> | Record<string, unknown>;
  resolveMaterialUri?: (materialPtrId: string) => string | undefined;
}

export interface ParsedSvgBoard {
  width: number;
  height: number;
  viewBox?: string;
  nodes: DesignShapeNode[];
}

const ALIAS_TOKEN_RE = /^\{([^{}]+)\}$/;

const UNITLESS_CSS_PROPS = new Set([
  'opacity',
  'z-index',
  'flex-grow',
  'flex-shrink',
  'order',
  'font-weight',
  'line-height',
  'grid-column',
  'grid-row',
  'aspect-ratio',
]);

export function escapeXml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function lookupResolvedToken(
  tokenPath: string,
  resolvedTokens?: RenderBoardSvgOptions['resolvedTokens']
): unknown {
  if (!resolvedTokens) return undefined;
  const maybeResult = resolvedTokens as Partial<DesignTokenResolveResult>;
  if (maybeResult.flatValues && typeof maybeResult.flatValues === 'object') {
    if (tokenPath in maybeResult.flatValues) {
      return maybeResult.flatValues[tokenPath];
    }
  }
  if (maybeResult.tokens && typeof maybeResult.tokens === 'object') {
    const entry = maybeResult.tokens[tokenPath];
    if (entry && typeof entry === 'object' && 'value' in entry) {
      return entry.value;
    }
  }
  const rec = resolvedTokens as Record<string, unknown>;
  if (tokenPath in rec) {
    const val = rec[tokenPath];
    if (val && typeof val === 'object' && 'value' in (val as Record<string, unknown>)) {
      return (val as ResolvedDesignToken).value;
    }
    return val;
  }
  return undefined;
}

function resolvePropWithTokens<T = unknown>(
  explicitValue: T | undefined,
  bindingKey: string,
  tokenBindings: Record<string, string> | undefined,
  resolvedTokens?: RenderBoardSvgOptions['resolvedTokens']
): T | undefined {
  if (tokenBindings && bindingKey in tokenBindings) {
    const tokenVal = lookupResolvedToken(tokenBindings[bindingKey]!, resolvedTokens);
    if (tokenVal !== undefined) return tokenVal as T;
  }
  if (typeof explicitValue === 'string') {
    const m = explicitValue.trim().match(ALIAS_TOKEN_RE);
    if (m) {
      const tokenVal = lookupResolvedToken(m[1]!.trim(), resolvedTokens);
      if (tokenVal !== undefined) return tokenVal as T;
    }
  }
  return explicitValue;
}

function getComponentFromMap(
  componentId: string,
  componentsMap?: RenderBoardSvgOptions['componentsMap']
): DesignComponentRecord | undefined {
  if (!componentsMap) return undefined;
  if (componentsMap instanceof Map) {
    return componentsMap.get(componentId);
  }
  return componentsMap[componentId];
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function cloneNode(node: DesignShapeNode): DesignShapeNode {
  return {
    ...node,
    ...(node.tokenBindings ? { tokenBindings: { ...node.tokenBindings } } : {}),
    ...(node.cssLayoutProps ? { cssLayoutProps: { ...node.cssLayoutProps } } : {}),
    ...(node.overrides ? { overrides: { ...node.overrides } } : {}),
    ...(node.children ? { children: node.children.map(cloneNode) } : {}),
  };
}

function applyOverridesToNodes(
  nodes: DesignShapeNode[],
  overrides?: Record<string, unknown>
): DesignShapeNode[] {
  if (!overrides) return nodes.map(cloneNode);

  const directPropOverrides: Record<string, unknown> = {};
  const childOverrideMap = new Map<string, Record<string, unknown>>();

  for (const [k, v] of Object.entries(overrides)) {
    if (k === 'variant' || k === 'props') continue;
    if (isPlainRecord(v) && k !== 'tokenBindings' && k !== 'cssLayoutProps') {
      childOverrideMap.set(k, v);
    } else {
      directPropOverrides[k] = v;
    }
  }

  if (isPlainRecord(overrides.props)) {
    for (const [pk, pv] of Object.entries(overrides.props)) {
      if (isPlainRecord(pv) && pk !== 'tokenBindings' && pk !== 'cssLayoutProps') {
        childOverrideMap.set(pk, pv);
      } else {
        directPropOverrides[pk] = pv;
      }
    }
  }

  const applyToNode = (node: DesignShapeNode, isTopLevelSingleRoot: boolean): DesignShapeNode => {
    const cloned = cloneNode(node);
    const byId = childOverrideMap.get(cloned.id);
    const byName = !byId && cloned.name ? childOverrideMap.get(cloned.name) : undefined;
    const targetOverride = byId ?? byName;

    if (targetOverride) {
      Object.assign(cloned, targetOverride);
      if (isPlainRecord(targetOverride.tokenBindings)) {
        cloned.tokenBindings = {
          ...(cloned.tokenBindings ?? {}),
          ...(targetOverride.tokenBindings as Record<string, string>),
        };
      }
    }

    if (isTopLevelSingleRoot && Object.keys(directPropOverrides).length > 0) {
      for (const [dk, dv] of Object.entries(directPropOverrides)) {
        if (dk === 'x' || dk === 'y' || dk === 'width' || dk === 'height' || dk === 'id' || dk === 'name') {
          continue;
        }
        (cloned as unknown as Record<string, unknown>)[dk] = dv;
      }
    }

    if (cloned.children && cloned.children.length > 0) {
      cloned.children = cloned.children.map((c) => applyToNode(c, false));
    }
    return cloned;
  };

  return nodes.map((n) => applyToNode(n, nodes.length === 1));
}

function buildTransformAttr(node: DesignShapeNode, includeTranslate = false): string {
  const parts: string[] = [];
  if (includeTranslate && (node.x !== 0 || node.y !== 0)) {
    parts.push(`translate(${node.x}, ${node.y})`);
  }
  if (typeof node.rotation === 'number' && Number.isFinite(node.rotation) && node.rotation !== 0) {
    if (includeTranslate) {
      parts.push(`rotate(${node.rotation}, ${node.width / 2}, ${node.height / 2})`);
    } else {
      parts.push(`rotate(${node.rotation}, ${node.x + node.width / 2}, ${node.y + node.height / 2})`);
    }
  }
  return parts.length > 0 ? ` transform="${escapeXml(parts.join(' '))}"` : '';
}

function renderStyleAttrs(
  node: DesignShapeNode,
  resolvedTokens?: RenderBoardSvgOptions['resolvedTokens'],
  defaultFill = 'none'
): string {
  const fill = resolvePropWithTokens<string>(
    node.fill,
    'fill',
    node.tokenBindings,
    resolvedTokens
  );
  const stroke = resolvePropWithTokens<string>(
    node.stroke,
    'stroke',
    node.tokenBindings,
    resolvedTokens
  );
  const strokeWidth = resolvePropWithTokens<number | string>(
    node.strokeWidth,
    'strokeWidth',
    node.tokenBindings,
    resolvedTokens
  );
  const opacity = resolvePropWithTokens<number | string>(
    node.opacity,
    'opacity',
    node.tokenBindings,
    resolvedTokens
  );

  const attrs: string[] = [];
  attrs.push(`fill="${escapeXml(fill ?? defaultFill)}"`);
  if (stroke !== undefined && stroke !== '') {
    attrs.push(`stroke="${escapeXml(stroke)}"`);
  }
  if (strokeWidth !== undefined) {
    attrs.push(`stroke-width="${escapeXml(strokeWidth)}"`);
  }
  if (opacity !== undefined) {
    attrs.push(`opacity="${escapeXml(opacity)}"`);
  }
  return attrs.join(' ');
}

function renderNodeSvg(
  node: DesignShapeNode,
  options: RenderBoardSvgOptions,
  componentStack: string[],
  indent: string
): string {
  if (node.visible === false) return '';

  const { resolvedTokens } = options;
  const rx = resolvePropWithTokens<number | string>(
    node.rx,
    'rx',
    node.tokenBindings,
    resolvedTokens
  );

  switch (node.type) {
    case 'rect': {
      const transform = buildTransformAttr(node, false);
      const rxAttr = rx !== undefined ? ` rx="${escapeXml(rx)}"` : '';
      const style = renderStyleAttrs(node, resolvedTokens, '#E2E8F0');
      const rectTag = `${indent}<rect id="${escapeXml(node.id)}" data-name="${escapeXml(node.name)}" x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}"${rxAttr} ${style}${transform} />`;
      if (!node.children || node.children.length === 0) return rectTag;
      const childrenSvg = node.children
        .map((c) => renderNodeSvg(c, options, componentStack, `${indent}  `))
        .filter(Boolean)
        .join('\n');
      return `${indent}<g id="${escapeXml(node.id)}-group">\n${rectTag.replace(indent, `${indent}  `)}\n${childrenSvg}\n${indent}</g>`;
    }

    case 'ellipse': {
      const cx = node.x + node.width / 2;
      const cy = node.y + node.height / 2;
      const rxVal = node.width / 2;
      const ryVal = node.height / 2;
      const transform = buildTransformAttr(node, false);
      const style = renderStyleAttrs(node, resolvedTokens, '#E2E8F0');
      return `${indent}<ellipse id="${escapeXml(node.id)}" data-name="${escapeXml(node.name)}" cx="${cx}" cy="${cy}" rx="${rxVal}" ry="${ryVal}" ${style}${transform} />`;
    }

    case 'text': {
      const fontSize = resolvePropWithTokens<number | string>(
        node.fontSize,
        'fontSize',
        node.tokenBindings,
        resolvedTokens
      );
      const fontFamily = resolvePropWithTokens<string>(
        node.fontFamily,
        'fontFamily',
        node.tokenBindings,
        resolvedTokens
      );
      const fontWeight = resolvePropWithTokens<string | number>(
        node.fontWeight,
        'fontWeight',
        node.tokenBindings,
        resolvedTokens
      );
      const textContent = resolvePropWithTokens<string>(
        node.text ?? '',
        'text',
        node.tokenBindings,
        resolvedTokens
      );

      const anchor =
        node.textAlign === 'center'
          ? 'middle'
          : node.textAlign === 'right'
            ? 'end'
            : 'start';
      const xPos =
        node.textAlign === 'center'
          ? node.x + node.width / 2
          : node.textAlign === 'right'
            ? node.x + node.width
            : node.x;
      const yPos = node.y;
      const attrs = [
        `id="${escapeXml(node.id)}"`,
        `data-name="${escapeXml(node.name)}"`,
        `x="${xPos}"`,
        `y="${yPos}"`,
        `dominant-baseline="hanging"`,
        `text-anchor="${anchor}"`,
        renderStyleAttrs(node, resolvedTokens, '#0F172A'),
      ];
      if (fontSize !== undefined) attrs.push(`font-size="${escapeXml(fontSize)}"`);
      if (fontFamily !== undefined) attrs.push(`font-family="${escapeXml(fontFamily)}"`);
      if (fontWeight !== undefined) attrs.push(`font-weight="${escapeXml(fontWeight)}"`);
      const transform = buildTransformAttr(node, false);
      return `${indent}<text ${attrs.join(' ')}${transform}>${escapeXml(textContent ?? '')}</text>`;
    }

    case 'line': {
      const x2 = node.x2 ?? node.x + node.width;
      const y2 = node.y2 ?? node.y + node.height;
      const stroke =
        resolvePropWithTokens<string>(
          node.stroke,
          'stroke',
          node.tokenBindings,
          resolvedTokens
        ) ?? '#0F172A';
      const strokeWidth =
        resolvePropWithTokens<number | string>(
          node.strokeWidth,
          'strokeWidth',
          node.tokenBindings,
          resolvedTokens
        ) ?? 1;
      const opacity = resolvePropWithTokens<number | string>(
        node.opacity,
        'opacity',
        node.tokenBindings,
        resolvedTokens
      );
      const opacityAttr = opacity !== undefined ? ` opacity="${escapeXml(opacity)}"` : '';
      return `${indent}<line id="${escapeXml(node.id)}" data-name="${escapeXml(node.name)}" x1="${node.x}" y1="${node.y}" x2="${x2}" y2="${y2}" stroke="${escapeXml(stroke)}" stroke-width="${escapeXml(strokeWidth)}"${opacityAttr} />`;
    }

    case 'path': {
      const style = renderStyleAttrs(node, resolvedTokens, 'none');
      const transform = buildTransformAttr(node, true);
      return `${indent}<path id="${escapeXml(node.id)}" data-name="${escapeXml(node.name)}" d="${escapeXml(node.pathData ?? '')}" ${style}${transform} />`;
    }

    case 'image': {
      const resolvedUri =
        node.materialPtrId && options.resolveMaterialUri
          ? options.resolveMaterialUri(node.materialPtrId)
          : undefined;
      const transform = buildTransformAttr(node, false);
      const opacity = resolvePropWithTokens<number | string>(
        node.opacity,
        'opacity',
        node.tokenBindings,
        resolvedTokens
      );
      const opacityAttr = opacity !== undefined ? ` opacity="${escapeXml(opacity)}"` : '';
      if (resolvedUri) {
        return `${indent}<image id="${escapeXml(node.id)}" data-name="${escapeXml(node.name)}" x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" href="${escapeXml(resolvedUri)}"${opacityAttr}${transform} />`;
      }
      const matAttr = node.materialPtrId
        ? ` data-material-ref="${escapeXml(node.materialPtrId)}"`
        : '';
      return `${indent}<rect id="${escapeXml(node.id)}" data-name="${escapeXml(node.name)}"${matAttr} x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" fill="#E2E8F0" stroke="#94A3B8" stroke-dasharray="4 2"${opacityAttr}${transform} />`;
    }

    case 'frame': {
      const transform = buildTransformAttr(node, true);
      const fill = resolvePropWithTokens<string>(
        node.fill,
        'fill',
        node.tokenBindings,
        resolvedTokens
      );
      const stroke = resolvePropWithTokens<string>(
        node.stroke,
        'stroke',
        node.tokenBindings,
        resolvedTokens
      );
      const lines: string[] = [
        `${indent}<g id="${escapeXml(node.id)}" data-name="${escapeXml(node.name)}" data-layout="${escapeXml(node.layoutMode ?? 'none')}"${transform}>`,
      ];
      if (fill !== undefined || stroke !== undefined || rx !== undefined) {
        const rxAttr = rx !== undefined ? ` rx="${escapeXml(rx)}"` : '';
        const bgAttrs = renderStyleAttrs(node, resolvedTokens, 'none');
        lines.push(`${indent}  <rect x="0" y="0" width="${node.width}" height="${node.height}"${rxAttr} ${bgAttrs} />`);
      }
      for (const child of node.children ?? []) {
        const rendered = renderNodeSvg(child, options, componentStack, `${indent}  `);
        if (rendered) lines.push(rendered);
      }
      lines.push(`${indent}</g>`);
      return lines.join('\n');
    }

    case 'component_instance': {
      const compId = node.componentId;
      const comp = compId ? getComponentFromMap(compId, options.componentsMap) : undefined;
      const transform = buildTransformAttr(node, true);

      if (!comp || (compId && componentStack.includes(compId))) {
        return `${indent}<rect id="${escapeXml(node.id)}" data-name="${escapeXml(node.name)}" data-missing-component="${escapeXml(compId ?? '')}" x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" fill="#F1F5F9" stroke="#CBD5E1" stroke-dasharray="4 4" />`;
      }

      const variantName =
        node.overrides && typeof node.overrides.variant === 'string'
          ? node.overrides.variant
          : undefined;
      const matchedVariant = variantName
        ? comp.variants.find((v) => v.name === variantName)
        : undefined;
      const baseNodes = matchedVariant?.nodes && matchedVariant.nodes.length > 0
        ? matchedVariant.nodes
        : comp.nodes;

      const mergedOverrides = matchedVariant?.props
        ? { ...matchedVariant.props, ...(node.overrides ?? {}) }
        : node.overrides;

      const expandedNodes = applyOverridesToNodes(baseNodes, mergedOverrides);
      const nextStack = compId ? [...componentStack, compId] : componentStack;

      const lines: string[] = [
        `${indent}<g id="${escapeXml(node.id)}" data-name="${escapeXml(node.name)}" data-component-id="${escapeXml(comp.id)}"${transform}>`,
      ];
      for (const child of expandedNodes) {
        const rendered = renderNodeSvg(child, options, nextStack, `${indent}  `);
        if (rendered) lines.push(rendered);
      }
      lines.push(`${indent}</g>`);
      return lines.join('\n');
    }
  }
}

/** 将 DesignBoardRecord 编译为自包含 `<svg>` 字符串 */
export function renderBoardSvg(
  board: DesignBoardRecord,
  options: RenderBoardSvgOptions = {}
): string {
  const width = Number.isFinite(board.width) && board.width > 0 ? board.width : 800;
  const height = Number.isFinite(board.height) && board.height > 0 ? board.height : 600;
  const bg = resolvePropWithTokens<string>(
    board.background,
    'background',
    undefined,
    options.resolvedTokens
  );

  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" data-board-id="${escapeXml(board.id)}" data-board-name="${escapeXml(board.name)}">`,
  ];
  if (bg) {
    lines.push(`  <rect width="${width}" height="${height}" fill="${escapeXml(bg)}" />`);
  }
  for (const node of board.nodes) {
    const rendered = renderNodeSvg(node, options, [], '  ');
    if (rendered) lines.push(rendered);
  }
  lines.push('</svg>');
  return lines.join('\n');
}

function toCssPropName(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/_/g, '-')
    .toLowerCase();
}

function formatCssPropValue(
  cssKey: string,
  rawVal: unknown,
  resolvedTokens?: RenderBoardSvgOptions['resolvedTokens']
): string {
  let val = rawVal;
  if (typeof val === 'string') {
    const m = val.trim().match(ALIAS_TOKEN_RE);
    if (m) {
      const tok = lookupResolvedToken(m[1]!.trim(), resolvedTokens);
      if (tok !== undefined) val = tok;
    }
  }
  if (typeof val === 'number') {
    if (val === 0 || UNITLESS_CSS_PROPS.has(cssKey)) return String(val);
    return `${val}px`;
  }
  return String(val ?? '');
}

function sanitizeCssClassIdent(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'node';
}

function collectNodeCssRules(
  nodes: DesignShapeNode[],
  resolvedTokens: RenderBoardSvgOptions['resolvedTokens'] | undefined,
  rules: string[]
): void {
  for (const node of nodes) {
    const hasLayout = node.layoutMode && node.layoutMode !== 'none';
    const hasCssProps = node.cssLayoutProps && Object.keys(node.cssLayoutProps).length > 0;
    if (hasLayout || hasCssProps) {
      const decls: string[] = [];
      if (node.layoutMode === 'flex') decls.push('  display: flex;');
      else if (node.layoutMode === 'grid') decls.push('  display: grid;');

      if (node.cssLayoutProps) {
        for (const k of Object.keys(node.cssLayoutProps).sort()) {
          const cssKey = toCssPropName(k);
          const cssVal = formatCssPropValue(cssKey, node.cssLayoutProps[k], resolvedTokens);
          decls.push(`  ${cssKey}: ${cssVal};`);
        }
      }
      rules.push(`.node-${sanitizeCssClassIdent(node.id)} {\n${decls.join('\n')}\n}`);
    }
    if (node.children && node.children.length > 0) {
      collectNodeCssRules(node.children, resolvedTokens, rules);
    }
  }
}

/** 为画板及含 Flex/Grid 布局的子节点生成清洁 CSS 规则 */
export function boardToCss(
  board: DesignBoardRecord,
  resolvedTokens?: RenderBoardSvgOptions['resolvedTokens']
): string {
  const decls: string[] = [
    `  width: ${board.width}px;`,
    `  height: ${board.height}px;`,
  ];
  if (board.background) {
    decls.push(`  background: ${formatCssPropValue('background', board.background, resolvedTokens)};`);
  }
  if (board.layoutMode === 'flex') {
    decls.push('  display: flex;');
  } else if (board.layoutMode === 'grid') {
    decls.push('  display: grid;');
  }

  for (const k of Object.keys(board.cssLayoutProps ?? {}).sort()) {
    const cssKey = toCssPropName(k);
    const cssVal = formatCssPropValue(cssKey, board.cssLayoutProps[k], resolvedTokens);
    decls.push(`  ${cssKey}: ${cssVal};`);
  }

  const rules: string[] = [`.board-${sanitizeCssClassIdent(board.id)} {\n${decls.join('\n')}\n}`];
  collectNodeCssRules(board.nodes ?? [], resolvedTokens, rules);
  return `${rules.join('\n\n')}\n`;
}

// ---------- 纯 TS 轻量 SVG 解析器 ----------

interface ParsedTagToken {
  kind: 'open' | 'close' | 'self' | 'text';
  tagName?: string;
  attrs?: Record<string, string>;
  text?: string;
}

function parseAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const m of attrSource.matchAll(attrRe)) {
    const key = m[1]!;
    const val = unescapeXml(m[2] ?? m[3] ?? '');
    attrs[key] = val;
  }
  return attrs;
}

function tokenizeSvg(svgText: string): ParsedTagToken[] {
  const cleaned = svgText
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const tokens: ParsedTagToken[] = [];
  let cursor = 0;

  while (cursor < cleaned.length) {
    const lt = cleaned.indexOf('<', cursor);
    if (lt === -1) {
      const tail = cleaned.slice(cursor);
      if (tail.trim()) tokens.push({ kind: 'text', text: unescapeXml(tail) });
      break;
    }
    if (lt > cursor) {
      const chunk = cleaned.slice(cursor, lt);
      if (chunk.trim()) tokens.push({ kind: 'text', text: unescapeXml(chunk) });
    }
    const gt = cleaned.indexOf('>', lt + 1);
    if (gt === -1) break;

    const rawTag = cleaned.slice(lt + 1, gt).trim();
    cursor = gt + 1;

    if (!rawTag || rawTag.startsWith('!')) continue;
    if (rawTag.startsWith('/')) {
      const tagName = rawTag.slice(1).trim().split(/\s+/)[0]?.toLowerCase() ?? '';
      tokens.push({ kind: 'close', tagName });
      continue;
    }

    const selfClosing = rawTag.endsWith('/');
    const body = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = body.search(/\s/);
    const tagName = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).toLowerCase();
    const attrStr = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);
    tokens.push({
      kind: selfClosing ? 'self' : 'open',
      tagName,
      attrs: parseAttributes(attrStr),
    });
  }

  return tokens;
}

function parseNumAttr(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const cleaned = raw.trim().replace(/px$/i, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

function parseTranslateAttr(transform: string | undefined): { dx: number; dy: number } {
  if (!transform) return { dx: 0, dy: 0 };
  const m = transform.match(/translate\(\s*([+-]?\d+(?:\.\d+)?)(?:[\s,]+([+-]?\d+(?:\.\d+)?))?\s*\)/i);
  if (!m) return { dx: 0, dy: 0 };
  return {
    dx: Number(m[1] ?? 0) || 0,
    dy: Number(m[2] ?? 0) || 0,
  };
}

/** 轻量级纯 TS 解析器：将 `<svg>` 矢量文档归一化为 `DesignShapeNode[]` 与画板尺寸 */
export function parseSvgToNodes(svgText: string): ParsedSvgBoard {
  const tokens = tokenizeSvg(svgText);
  let width = 800;
  let height = 600;
  let viewBox: string | undefined;
  let autoIdx = 0;

  const nextId = (prefix: string, attrs?: Record<string, string>): string => {
    if (attrs?.id) return attrs.id;
    autoIdx += 1;
    return `${prefix}-${autoIdx}`;
  };

  interface FrameStackItem {
    tagName: string;
    node: DesignShapeNode | null;
    children: DesignShapeNode[];
    textBuffer: string;
    attrs: Record<string, string>;
  }

  const rootChildren: DesignShapeNode[] = [];
  const stack: FrameStackItem[] = [];

  const pushNode = (node: DesignShapeNode): void => {
    const top = stack[stack.length - 1];
    if (top) {
      top.children.push(node);
    } else {
      rootChildren.push(node);
    }
  };

  const buildShapeFromTag = (
    tagName: string,
    attrs: Record<string, string>,
    textContent = ''
  ): DesignShapeNode | null => {
    const commonStyle: Partial<DesignShapeNode> = {};
    if (attrs.fill !== undefined) commonStyle.fill = attrs.fill;
    if (attrs.stroke !== undefined) commonStyle.stroke = attrs.stroke;
    if (attrs['stroke-width'] !== undefined) {
      commonStyle.strokeWidth = parseNumAttr(attrs['stroke-width'], 1);
    }
    if (attrs.opacity !== undefined) {
      commonStyle.opacity = parseNumAttr(attrs.opacity, 1);
    }

    switch (tagName) {
      case 'rect': {
        const id = nextId('rect', attrs);
        return {
          id,
          name: attrs['data-name'] || id,
          type: 'rect',
          x: parseNumAttr(attrs.x),
          y: parseNumAttr(attrs.y),
          width: parseNumAttr(attrs.width),
          height: parseNumAttr(attrs.height),
          ...(attrs.rx !== undefined ? { rx: parseNumAttr(attrs.rx) } : {}),
          ...commonStyle,
        };
      }
      case 'circle': {
        const id = nextId('circle', attrs);
        const cx = parseNumAttr(attrs.cx);
        const cy = parseNumAttr(attrs.cy);
        const r = parseNumAttr(attrs.r);
        return {
          id,
          name: attrs['data-name'] || id,
          type: 'ellipse',
          x: cx - r,
          y: cy - r,
          width: r * 2,
          height: r * 2,
          ...commonStyle,
        };
      }
      case 'ellipse': {
        const id = nextId('ellipse', attrs);
        const cx = parseNumAttr(attrs.cx);
        const cy = parseNumAttr(attrs.cy);
        const rx = parseNumAttr(attrs.rx);
        const ry = parseNumAttr(attrs.ry);
        return {
          id,
          name: attrs['data-name'] || id,
          type: 'ellipse',
          x: cx - rx,
          y: cy - ry,
          width: rx * 2,
          height: ry * 2,
          ...commonStyle,
        };
      }
      case 'line': {
        const id = nextId('line', attrs);
        const x1 = parseNumAttr(attrs.x1);
        const y1 = parseNumAttr(attrs.y1);
        const x2 = parseNumAttr(attrs.x2);
        const y2 = parseNumAttr(attrs.y2);
        return {
          id,
          name: attrs['data-name'] || id,
          type: 'line',
          x: x1,
          y: y1,
          x2,
          y2,
          width: Math.abs(x2 - x1),
          height: Math.abs(y2 - y1),
          ...commonStyle,
        };
      }
      case 'path': {
        const id = nextId('path', attrs);
        const { dx, dy } = parseTranslateAttr(attrs.transform);
        return {
          id,
          name: attrs['data-name'] || id,
          type: 'path',
          x: dx,
          y: dy,
          width: parseNumAttr(attrs.width, 0),
          height: parseNumAttr(attrs.height, 0),
          pathData: attrs.d ?? '',
          ...commonStyle,
        };
      }
      case 'text': {
        const id = nextId('text', attrs);
        const textAnchor = attrs['text-anchor'];
        const textAlign =
          textAnchor === 'middle'
            ? 'center'
            : textAnchor === 'end'
              ? 'right'
              : textAnchor === 'start'
                ? 'left'
                : undefined;
        return {
          id,
          name: attrs['data-name'] || id,
          type: 'text',
          x: parseNumAttr(attrs.x),
          y: parseNumAttr(attrs.y),
          width: parseNumAttr(attrs.width, 0),
          height: parseNumAttr(attrs.height, 0),
          text: textContent.trim(),
          ...(attrs['font-size'] !== undefined
            ? { fontSize: parseNumAttr(attrs['font-size'], 14) }
            : {}),
          ...(attrs['font-family'] ? { fontFamily: attrs['font-family'] } : {}),
          ...(attrs['font-weight'] ? { fontWeight: attrs['font-weight'] } : {}),
          ...(textAlign ? { textAlign } : {}),
          ...commonStyle,
        };
      }
      default:
        return null;
    }
  };

  for (const tok of tokens) {
    if (tok.kind === 'text') {
      const top = stack[stack.length - 1];
      if (top && top.tagName === 'text') {
        top.textBuffer += tok.text ?? '';
      }
      continue;
    }

    if (tok.kind === 'open' || tok.kind === 'self') {
      const tag = tok.tagName!;
      const attrs = tok.attrs ?? {};

      if (tag === 'svg') {
        if (attrs.viewBox) {
          viewBox = attrs.viewBox;
          const parts = attrs.viewBox.trim().split(/[\s,]+/).map(Number);
          if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3])) {
            if (!attrs.width && parts[2]! > 0) width = parts[2]!;
            if (!attrs.height && parts[3]! > 0) height = parts[3]!;
          }
        }
        if (attrs.width) width = parseNumAttr(attrs.width, width);
        if (attrs.height) height = parseNumAttr(attrs.height, height);
        if (tok.kind === 'open') {
          stack.push({ tagName: 'svg', node: null, children: rootChildren, textBuffer: '', attrs });
        }
        continue;
      }

      if (tag === 'g') {
        const id = nextId('frame', attrs);
        const { dx, dy } = parseTranslateAttr(attrs.transform);
        const frameNode: DesignShapeNode = {
          id,
          name: attrs['data-name'] || id,
          type: 'frame',
          x: dx,
          y: dy,
          width: parseNumAttr(attrs.width, 0),
          height: parseNumAttr(attrs.height, 0),
          children: [],
        };
        if (tok.kind === 'self') {
          pushNode(frameNode);
        } else {
          stack.push({
            tagName: 'g',
            node: frameNode,
            children: frameNode.children!,
            textBuffer: '',
            attrs,
          });
        }
        continue;
      }

      if (tag === 'text' && tok.kind === 'open') {
        stack.push({
          tagName: 'text',
          node: null,
          children: [],
          textBuffer: '',
          attrs,
        });
        continue;
      }

      const shape = buildShapeFromTag(tag, attrs, '');
      if (shape) {
        if (tok.kind === 'self' || tag !== 'rect') {
          pushNode(shape);
        } else {
          pushNode(shape);
        }
      }
      continue;
    }

    if (tok.kind === 'close') {
      const top = stack[stack.length - 1];
      if (!top) continue;
      if (top.tagName === tok.tagName) {
        stack.pop();
        if (top.tagName === 'text') {
          const textShape = buildShapeFromTag('text', top.attrs, top.textBuffer);
          if (textShape) pushNode(textShape);
        } else if (top.tagName === 'g' && top.node) {
          pushNode(top.node);
        }
      }
    }
  }

  return {
    width,
    height,
    ...(viewBox ? { viewBox } : {}),
    nodes: rootChildren,
  };
}

/** The same signed geometry is used in HTML and static SVG. SVG's positive y axis points down. */
export function renderAngleSvg(hundredths: number): string {
  if (!Number.isSafeInteger(hundredths)) throw new TypeError('Invalid angle');
  const degrees = hundredths % 36000 / 100;
  const radians = -degrees * Math.PI / 180;
  const point = (r: number) => [Math.cos(radians) * r, Math.sin(radians) * r]
    .map(value => (52 + value).toFixed(3)).join(' ');
  const arc = degrees === 0 ? '' :
    `<path d="M 80 52 A 28 28 0 ${Math.abs(degrees) > 180 ? 1 : 0} ${degrees < 0 ? 1 : 0} ${point(28)}" stroke="#0f766e" fill="none" stroke-width="2.5"/>`;
  return '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" width="104" height="104" viewBox="0 0 104 104">' +
    '<circle cx="52" cy="52" r="45" fill="#f0fdfa" stroke="#99ddd4"/>' +
    '<path d="M 52 52 H 97" stroke="#536377" stroke-width="2" stroke-dasharray="4 3"/>' + arc +
    `<path d="M 52 52 L ${point(44)}" stroke="#0f766e" stroke-width="3" stroke-linecap="round"/>` +
    '<circle cx="52" cy="52" r="3" fill="#173144"/></svg>';
}
