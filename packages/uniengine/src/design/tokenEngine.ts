/**
 * UniDesign W3C Design Tokens (DTCG) 引擎
 *
 * 严格遵循副作用边界：零裸 `node:fs`、零裸 `fetch`。
 * - 递归展开 DTCG 令牌树（支持组级 `$type` 继承与 `parentSetId` 集级继承）
 * - 解析 `{group.token}` 语义别名并强制检测循环引用
 * - Hex 颜色解析与 WCAG 2.1 对比度计算（AA / AAA / AA Large）
 * - 编译投影至 `w3c` / `css` / `tailwind` / `ts` 目标产物
 */
import type {
  DesignTokenCompileFormat,
  DesignTokenResolveResult,
  ResolvedDesignToken,
  W3CTokenLeaf,
  W3CTokenSetRecord,
  W3CTokenTree,
  WcagContrastPair,
  WcagContrastResult,
} from './types.js';

const ALIAS_RE = /\{([^{}]+)\}/g;
const FULL_ALIAS_RE = /^\{([^{}]+)\}$/;

export interface FlattenedTokenEntry {
  path: string;
  rawValue: unknown;
  type?: string;
  description?: string;
  sourceSetId: string;
}

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function toKebabTokenName(path: string): string {
  return path
    .split('.')
    .map((seg) =>
      seg
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .toLowerCase()
    )
    .filter(Boolean)
    .join('-');
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isTokenLeaf(val: unknown): val is W3CTokenLeaf {
  return isPlainObject(val) && '$value' in val;
}

/** 递归展平 W3C DTCG 令牌树（支持组级 `$type` 继承） */
export function flattenW3CTokenTree(
  tree: W3CTokenTree,
  sourceSetId = 'default',
  prefix = '',
  inheritedType?: string,
  out: Record<string, FlattenedTokenEntry> = {}
): Record<string, FlattenedTokenEntry> {
  if (!isPlainObject(tree)) return out;

  const groupType = typeof tree.$type === 'string' ? tree.$type : inheritedType;
  const keys = Object.keys(tree).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const key of keys) {
    if (key.startsWith('$')) continue;
    const child = tree[key];
    const nextPath = prefix ? `${prefix}.${key}` : key;
    if (isTokenLeaf(child)) {
      const leafType = typeof child.$type === 'string' ? child.$type : groupType;
      const description = typeof child.$description === 'string' ? child.$description : undefined;
      out[nextPath] = {
        path: nextPath,
        rawValue: child.$value,
        ...(leafType ? { type: leafType } : {}),
        ...(description ? { description } : {}),
        sourceSetId,
      };
    } else if (isPlainObject(child)) {
      flattenW3CTokenTree(child as W3CTokenTree, sourceSetId, nextPath, groupType, out);
    }
  }

  return out;
}

/** 解析 Hex 颜色字符串（支持 #RGB / #RGBA / #RRGGBB / #RRGGBBAA） */
export function parseHexColor(hex: string): RgbaColor | null {
  if (typeof hex !== 'string') return null;
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]+$/.test(clean)) return null;

  if (clean.length === 3 || clean.length === 4) {
    const r = parseInt(clean[0]! + clean[0]!, 16);
    const g = parseInt(clean[1]! + clean[1]!, 16);
    const b = parseInt(clean[2]! + clean[2]!, 16);
    const a = clean.length === 4 ? parseInt(clean[3]! + clean[3]!, 16) / 255 : 1;
    return { r, g, b, a };
  }
  if (clean.length === 6 || clean.length === 8) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }
  return null;
}

function relativeLuminance(rgb: RgbaColor): number {
  const linearize = (channel: number): number => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(rgb.r) + 0.7152 * linearize(rgb.g) + 0.0722 * linearize(rgb.b);
}

/** 计算两种 Hex 颜色的 WCAG 2.1 对比度 */
export function computeContrastRatio(fgHex: string, bgHex: string): WcagContrastResult {
  const fg = parseHexColor(fgHex);
  const bg = parseHexColor(bgHex);
  if (!fg || !bg) {
    throw new Error(`无效的 Hex 颜色: fg="${fgHex}", bg="${bgHex}"`);
  }
  const lumFg = relativeLuminance(fg);
  const lumBg = relativeLuminance(bg);
  const lighter = Math.max(lumFg, lumBg);
  const darker = Math.min(lumFg, lumBg);
  const rawRatio = (lighter + 0.05) / (darker + 0.05);
  const ratio = Math.round(rawRatio * 100) / 100;
  return {
    ratio,
    aa: ratio >= 4.5,
    aaa: ratio >= 7.0,
    aaLarge: ratio >= 3.0,
  };
}

export interface ResolveTokenSetOptions {
  /** 可选用于解析 parentSetId 继承链的查找函数或映射表 */
  getTokenSet?: (idOrSlug: string) => W3CTokenSetRecord | null | undefined;
  /** 显式指定的对比度检查色对 [foregroundPath, backgroundPath] */
  contrastChecks?: Array<[string, string]>;
  /** 缺失别名时是否抛出异常（默认仅记录 warnings） */
  strict?: boolean;
}

function collectInheritanceChain(
  rootSet: W3CTokenSetRecord,
  getTokenSet?: (idOrSlug: string) => W3CTokenSetRecord | null | undefined
): W3CTokenSetRecord[] {
  const chain: W3CTokenSetRecord[] = [];
  const seen = new Set<string>();
  let current: W3CTokenSetRecord | null | undefined = rootSet;

  while (current) {
    if (seen.has(current.id)) {
      throw new Error(`DesignTokenSet 继承存在环路: ${Array.from(seen).join(' -> ')} -> ${current.id}`);
    }
    seen.add(current.id);
    chain.unshift(current);
    if (!current.parentSetId || !getTokenSet) break;
    const parent = getTokenSet(current.parentSetId);
    if (!parent) break;
    current = parent;
  }

  return chain;
}

/** 展平并递归解析 Token Set（含父集继承、别名展开、循环检测与 WCAG 对比度评估） */
export function resolveTokenSet(
  tokenSet: W3CTokenSetRecord,
  options: ResolveTokenSetOptions = {}
): DesignTokenResolveResult {
  const chain = collectInheritanceChain(tokenSet, options.getTokenSet);
  const mergedFlat: Record<string, FlattenedTokenEntry> = {};

  for (const setItem of chain) {
    flattenW3CTokenTree(setItem.tokens, setItem.id, '', undefined, mergedFlat);
  }

  const warnings: string[] = [];
  const resolvedMap = new Map<string, ResolvedDesignToken>();

  const resolveValueRecursive = (
    val: unknown,
    visiting: string[],
    chainOut: string[]
  ): unknown => {
    if (typeof val === 'string') {
      const fullMatch = val.trim().match(FULL_ALIAS_RE);
      if (fullMatch) {
        const refPath = fullMatch[1]!.trim();
        const targetResolved = resolveTokenByPath(refPath, visiting);
        if (targetResolved) {
          for (const step of targetResolved.aliasChain) {
            if (!chainOut.includes(step)) chainOut.push(step);
          }
          if (!chainOut.includes(refPath)) chainOut.push(refPath);
          return targetResolved.value;
        }
        return val;
      }

      if (ALIAS_RE.test(val)) {
        ALIAS_RE.lastIndex = 0;
        return val.replace(ALIAS_RE, (whole, refRaw: string) => {
          const refPath = refRaw.trim();
          const targetResolved = resolveTokenByPath(refPath, visiting);
          if (!targetResolved) return whole;
          for (const step of targetResolved.aliasChain) {
            if (!chainOut.includes(step)) chainOut.push(step);
          }
          if (!chainOut.includes(refPath)) chainOut.push(refPath);
          return String(targetResolved.value);
        });
      }
      return val;
    }

    if (Array.isArray(val)) {
      return val.map((item) => resolveValueRecursive(item, visiting, chainOut));
    }

    if (isPlainObject(val)) {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(val).sort()) {
        out[k] = resolveValueRecursive(val[k], visiting, chainOut);
      }
      return out;
    }

    return val;
  };

  const resolveTokenByPath = (
    tokenPath: string,
    visiting: string[]
  ): ResolvedDesignToken | null => {
    if (visiting.includes(tokenPath)) {
      const cycleStart = visiting.indexOf(tokenPath);
      const cycle = [...visiting.slice(cycleStart), tokenPath].join(' -> ');
      throw new Error(`DesignToken 别名引用存在循环依赖: ${cycle}`);
    }

    const cached = resolvedMap.get(tokenPath);
    if (cached) return cached;

    const entry = mergedFlat[tokenPath];
    if (!entry) {
      const msg = `DesignToken 引用目标不存在: {${tokenPath}}`;
      if (options.strict) {
        throw new Error(msg);
      }
      if (!warnings.includes(msg)) warnings.push(msg);
      return null;
    }

    const nextVisiting = [...visiting, tokenPath];
    const aliasChain: string[] = [];
    const resolvedVal = resolveValueRecursive(entry.rawValue, nextVisiting, aliasChain);

    const resolved: ResolvedDesignToken = {
      path: entry.path,
      kebabName: toKebabTokenName(entry.path),
      value: resolvedVal,
      rawValue: entry.rawValue,
      ...(entry.type ? { type: entry.type } : {}),
      ...(entry.description ? { description: entry.description } : {}),
      sourceSetId: entry.sourceSetId,
      aliasChain,
    };
    resolvedMap.set(tokenPath, resolved);
    return resolved;
  };

  for (const tokenPath of Object.keys(mergedFlat).sort()) {
    resolveTokenByPath(tokenPath, []);
  }

  const tokens: Record<string, ResolvedDesignToken> = {};
  const flatValues: Record<string, unknown> = {};
  for (const key of Array.from(resolvedMap.keys()).sort()) {
    const item = resolvedMap.get(key)!;
    tokens[key] = item;
    flatValues[key] = item.value;
  }

  const contrastPairs = computeAutoContrastPairs(tokens, options.contrastChecks);

  return {
    setId: tokenSet.id,
    tokens,
    flatValues,
    warnings,
    contrastPairs,
  };
}

function computeAutoContrastPairs(
  tokens: Record<string, ResolvedDesignToken>,
  explicitPairs?: Array<[string, string]>
): WcagContrastPair[] {
  const pairs: WcagContrastPair[] = [];
  const checkPair = (fgPath: string, bgPath: string): void => {
    const fgTok = tokens[fgPath];
    const bgTok = tokens[bgPath];
    if (!fgTok || !bgTok) return;
    if (typeof fgTok.value !== 'string' || typeof bgTok.value !== 'string') return;
    if (!parseHexColor(fgTok.value) || !parseHexColor(bgTok.value)) return;
    const res = computeContrastRatio(fgTok.value, bgTok.value);
    pairs.push({
      foregroundPath: fgPath,
      backgroundPath: bgPath,
      foregroundHex: fgTok.value,
      backgroundHex: bgTok.value,
      ...res,
    });
  };

  if (explicitPairs && explicitPairs.length > 0) {
    for (const [fg, bg] of explicitPairs) {
      checkPair(fg, bg);
    }
    return pairs;
  }

  const hexTokens = Object.values(tokens).filter(
    (t) => typeof t.value === 'string' && parseHexColor(t.value) !== null
  );
  const bgCandidates = hexTokens.filter((t) =>
    /(^|\.)(bg|background|surface|canvas)(\.|$)/i.test(t.path)
  );
  const fgCandidates = hexTokens.filter((t) =>
    /(^|\.)(fg|foreground|text|ink|primary|on-primary|on-surface)(\.|$)/i.test(t.path)
  );

  for (const fg of fgCandidates) {
    for (const bg of bgCandidates) {
      if (fg.path === bg.path) continue;
      checkPair(fg.path, bg.path);
    }
  }
  return pairs;
}

function formatCssValue(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => formatCssValue(item)).join(', ');
  }
  if (isPlainObject(value)) {
    // 典型 DTCG shadow 对象拼接
    if ('offsetX' in value && 'offsetY' in value) {
      const ox = formatCssValue(value.offsetX ?? '0px');
      const oy = formatCssValue(value.offsetY ?? '0px');
      const blur = formatCssValue(value.blur ?? '0px');
      const spread = value.spread !== undefined ? ` ${formatCssValue(value.spread)}` : '';
      const color = formatCssValue(value.color ?? '#000000');
      return `${ox} ${oy} ${blur}${spread} ${color}`;
    }
    return JSON.stringify(value);
  }
  return String(value ?? '');
}

function setNestedPath(root: Record<string, unknown>, parts: string[], leafValue: unknown): void {
  let cursor = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i]!;
    if (!isPlainObject(cursor[seg])) {
      cursor[seg] = {};
    }
    cursor = cursor[seg] as Record<string, unknown>;
  }
  const leafKey = parts[parts.length - 1]!;
  cursor[leafKey] = leafValue;
}

function buildW3CTreeFromResolved(resolved: DesignTokenResolveResult): W3CTokenTree {
  const root: Record<string, unknown> = {};
  for (const key of Object.keys(resolved.tokens).sort()) {
    const tok = resolved.tokens[key]!;
    const leaf: W3CTokenLeaf = {
      $value: tok.value,
      ...(tok.type ? { $type: tok.type } : {}),
      ...(tok.description ? { $description: tok.description } : {}),
    };
    setNestedPath(root, key.split('.'), leaf);
  }
  return root as W3CTokenTree;
}

function buildTailwindExtendObject(resolved: DesignTokenResolveResult): Record<string, unknown> {
  const colors: Record<string, unknown> = {};
  const spacing: Record<string, unknown> = {};
  const borderRadius: Record<string, unknown> = {};
  const fontSize: Record<string, unknown> = {};
  const fontFamily: Record<string, unknown> = {};
  const boxShadow: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};

  for (const key of Object.keys(resolved.tokens).sort()) {
    const tok = resolved.tokens[key]!;
    const parts = key.split('.');
    const head = (parts[0] ?? '').toLowerCase();
    const rest = parts.slice(1);

    if (head === 'color' || head === 'colors' || tok.type === 'color') {
      const targetParts = head === 'color' || head === 'colors' ? (rest.length > 0 ? rest : parts) : parts;
      setNestedPath(colors, targetParts, tok.value);
    } else if (head === 'spacing' || head === 'space') {
      setNestedPath(spacing, rest.length > 0 ? rest : parts, tok.value);
    } else if (head === 'radius' || head === 'borderradius' || head === 'border-radius') {
      setNestedPath(borderRadius, rest.length > 0 ? rest : parts, tok.value);
    } else if (head === 'fontsize' || head === 'font-size') {
      setNestedPath(fontSize, rest.length > 0 ? rest : parts, tok.value);
    } else if (head === 'fontfamily' || head === 'font-family') {
      setNestedPath(fontFamily, rest.length > 0 ? rest : parts, tok.value);
    } else if (head === 'shadow' || head === 'boxshadow' || tok.type === 'shadow') {
      setNestedPath(boxShadow, rest.length > 0 ? rest : parts, formatCssValue(tok.value));
    } else {
      setNestedPath(extra, parts, tok.value);
    }
  }

  const extend: Record<string, unknown> = {};
  if (Object.keys(colors).length > 0) extend.colors = colors;
  if (Object.keys(spacing).length > 0) extend.spacing = spacing;
  if (Object.keys(borderRadius).length > 0) extend.borderRadius = borderRadius;
  if (Object.keys(fontSize).length > 0) extend.fontSize = fontSize;
  if (Object.keys(fontFamily).length > 0) extend.fontFamily = fontFamily;
  if (Object.keys(boxShadow).length > 0) extend.boxShadow = boxShadow;
  for (const [k, v] of Object.entries(extra)) {
    extend[k] = v;
  }
  return extend;
}

/** 将解析后的 Design Tokens 编译为目标格式（w3c | css | tailwind | ts） */
export function compileTokens(
  resolved: DesignTokenResolveResult,
  format: DesignTokenCompileFormat
): string {
  switch (format) {
    case 'w3c': {
      const tree = buildW3CTreeFromResolved(resolved);
      return `${JSON.stringify(tree, null, 2)}\n`;
    }
    case 'css': {
      const lines = [':root {'];
      const keys = Object.keys(resolved.tokens).sort();
      for (const key of keys) {
        const tok = resolved.tokens[key]!;
        lines.push(`  --${tok.kebabName}: ${formatCssValue(tok.value)};`);
      }
      lines.push('}');
      return `${lines.join('\n')}\n`;
    }
    case 'tailwind': {
      const extend = buildTailwindExtendObject(resolved);
      const preset = {
        theme: {
          extend,
        },
      };
      return `module.exports = ${JSON.stringify(preset, null, 2)};\n`;
    }
    case 'ts': {
      const nested: Record<string, unknown> = {};
      for (const key of Object.keys(resolved.tokens).sort()) {
        setNestedPath(nested, key.split('.'), resolved.tokens[key]!.value);
      }
      return `export const designTokens = ${JSON.stringify(nested, null, 2)} as const;\n`;
    }
    default:
      throw new Error(`不支持的 Token 编译格式: ${String(format)}`);
  }
}
