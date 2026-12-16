/**
 * Unidit 双轨锚定器（Dual-Track Anchoring）
 *
 * - Track 1（Semantic Anchor）：零侵入定位与替换 Markdown 标题节、TS/JS AST 符号、Unimap 节点
 * - Track 2（Slot Anchor）：可剥离轻量槽位标记读写与 `stripSlotMarkers`（beta_strip）
 *
 * 严格遵循副作用边界：零裸 `node:fs` 导入。
 */
import ts from 'typescript';
import type { MindMapDocument, MindMapNode } from '@uni/unimap-engine';
import type { UniditTargetSyntax } from './types.js';

export interface SlotMarkers {
  open: string;
  close: string;
}

export interface LocatedSlotRange {
  slotId: string;
  syntax: UniditTargetSyntax;
  startOffset: number;
  endOffset: number;
  bodyStartOffset: number;
  bodyEndOffset: number;
  body: string;
  indent: string;
  openMarker: string;
  closeMarker: string;
}

export interface StripSlotMarkersResult {
  content: string;
  strippedCount: number;
}

export interface LocatedMarkdownHeading {
  level: number;
  title: string;
  headingPath: string;
  headingLineStart: number;
  bodyStartOffset: number;
  endOffset: number;
  sectionText: string;
  bodyText: string;
  startLine: number;
  endLine: number;
}

export interface LocatedAstSymbol {
  name: string;
  symbolPath: string;
  kind: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  text: string;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeLineEndings(text: string): string {
  return (text ?? '').replace(/\r\n?/g, '\n');
}

export function inferTargetSyntaxFromPath(relPath: string): UniditTargetSyntax {
  const lower = relPath.trim().toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return '.ts';
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return '.js';
  }
  if (lower.endsWith('.tex') || lower.endsWith('.latex')) return '.tex';
  if (lower.endsWith('.um') || lower.endsWith('.olook')) return '.um';
  if (lower.endsWith('.udoc')) return '.udoc';
  if (lower.endsWith('.txt')) return '.txt';
  return '.md';
}

// ---------- Track 2: 轻量槽位定界符 ----------

export function buildSlotMarkers(slotId: string, syntax: UniditTargetSyntax): SlotMarkers {
  const cleanId = slotId.trim();
  if (!cleanId) {
    throw new Error('slotId 不能为空');
  }
  if (syntax === '.ts' || syntax === '.js') {
    return {
      open: `/* @unidit:slot ${cleanId} */`,
      close: `/* /@unidit:slot */`,
    };
  }
  if (syntax === '.tex') {
    return {
      open: `% @unidit:slot ${cleanId}`,
      close: `% /@unidit:slot`,
    };
  }
  return {
    open: `<!-- unidit:slot ${cleanId} -->`,
    close: `<!-- /unidit:slot -->`,
  };
}

export function buildSlotBlock(
  slotId: string,
  syntax: UniditTargetSyntax,
  body: string
): string {
  const { open, close } = buildSlotMarkers(slotId, syntax);
  const cleanBody = normalizeLineEndings(body).replace(/\n+$/, '');
  return cleanBody ? `${open}\n${cleanBody}\n${close}` : `${open}\n${close}`;
}

function findNextCloseAfter(
  normalized: string,
  searchFrom: number,
  syntax: UniditTargetSyntax
): { closeStart: number; closeEnd: number; closeMarker: string } | null {
  const closePattern =
    syntax === '.ts' || syntax === '.js'
      ? /\/\*\s*\/@unidit:slot\s*\*\//g
      : syntax === '.tex'
        ? /^[ \t]*%[ \t]*\/@unidit:slot[ \t]*$/gm
        : /<!--\s*\/unidit:slot\s*-->/g;

  closePattern.lastIndex = searchFrom;
  const match = closePattern.exec(normalized);
  if (!match) return null;
  const rawMatch = match[0];
  const leadingWsMatch = /^[ \t]*/.exec(rawMatch);
  const leadingWsLen = syntax === '.tex' && leadingWsMatch ? leadingWsMatch[0].length : 0;
  return {
    closeStart: match.index + leadingWsLen,
    closeEnd: match.index + rawMatch.length,
    closeMarker: rawMatch.slice(leadingWsLen),
  };
}

export function findSlotRange(content: string, slotId: string): LocatedSlotRange | null {
  const normalized = normalizeLineEndings(content);
  const escapedId = escapeRegExp(slotId.trim());
  if (!escapedId) return null;

  const candidates: Array<{ syntax: UniditTargetSyntax; regex: RegExp }> = [
    {
      syntax: '.md',
      regex: new RegExp(`<!--\\s*unidit:slot\\s+${escapedId}\\s*-->`),
    },
    {
      syntax: '.ts',
      regex: new RegExp(`/\\*\\s*@unidit:slot\\s+${escapedId}\\s*\\*/`),
    },
    {
      syntax: '.tex',
      regex: new RegExp(`%[ \\t]*@unidit:slot[ \\t]+${escapedId}(?=[ \\t]*(?:\\n|$))`),
    },
  ];

  let best: { syntax: UniditTargetSyntax; index: number; raw: string } | null = null;
  for (const cand of candidates) {
    const m = cand.regex.exec(normalized);
    if (m && (!best || m.index < best.index)) {
      best = { syntax: cand.syntax, index: m.index, raw: m[0] };
    }
  }
  if (!best) return null;

  const lineStart = normalized.lastIndexOf('\n', best.index - 1) + 1;
  const beforeOnLine = normalized.slice(lineStart, best.index);
  const indent = /^[ \t]*$/.test(beforeOnLine) ? beforeOnLine : '';

  const openEnd = best.index + best.raw.length;
  const closeInfo = findNextCloseAfter(normalized, openEnd, best.syntax);
  if (!closeInfo) return null;

  let bodyStart = openEnd;
  if (normalized[bodyStart] === '\n') {
    bodyStart += 1;
  }

  let bodyEnd = closeInfo.closeStart;
  const closeLineStart = normalized.lastIndexOf('\n', closeInfo.closeStart - 1) + 1;
  const closeBefore = normalized.slice(closeLineStart, closeInfo.closeStart);
  if (/^[ \t]*$/.test(closeBefore) && closeLineStart >= bodyStart) {
    bodyEnd = closeLineStart > bodyStart && normalized[closeLineStart - 1] === '\n'
      ? closeLineStart - 1
      : closeLineStart;
  }

  const rawBody = bodyEnd >= bodyStart ? normalized.slice(bodyStart, bodyEnd) : '';
  return {
    slotId: slotId.trim(),
    syntax: best.syntax,
    startOffset: indent ? lineStart : best.index,
    endOffset: closeInfo.closeEnd,
    bodyStartOffset: bodyStart,
    bodyEndOffset: bodyEnd,
    body: rawBody,
    indent,
    openMarker: best.raw,
    closeMarker: closeInfo.closeMarker,
  };
}

export function replaceSlotBlock(
  content: string,
  slotId: string,
  syntax: UniditTargetSyntax,
  nextBody: string
): { content: string; replaced: boolean } {
  const normalized = normalizeLineEndings(content);
  const found = findSlotRange(normalized, slotId);
  if (!found) {
    return { content: normalized, replaced: false };
  }
  const effectiveSyntax = syntax ?? found.syntax;
  const block = buildSlotBlock(slotId, effectiveSyntax, nextBody);
  const indentedBlock = found.indent
    ? block
        .split('\n')
        .map((line) => (line.length > 0 ? `${found.indent}${line}` : line))
        .join('\n')
    : block;
  const nextContent =
    normalized.slice(0, found.startOffset) +
    indentedBlock +
    normalized.slice(found.endOffset);
  return { content: nextContent, replaced: true };
}

function markerLineMatcher(syntax?: UniditTargetSyntax): RegExp {
  const htmlOpen = '<!--\\s*unidit:slot\\s+[^\\n>]+?\\s*-->';
  const htmlClose = '<!--\\s*\\/unidit:slot\\s*-->';
  const cOpen = '\\/\\*\\s*@unidit:slot\\s+[^\\n*]+?\\s*\\*\\/';
  const cClose = '\\/\\*\\s*\\/@unidit:slot\\s*\\*\\/';
  const texOpen = '%[ \\t]*@unidit:slot[ \\t]+[^\\n]+';
  const texClose = '%[ \\t]*\\/@unidit:slot[ \\t]*';

  if (syntax === '.ts' || syntax === '.js') {
    return new RegExp(`^(?:${cOpen}|${cClose})$`);
  }
  if (syntax === '.tex') {
    return new RegExp(`^(?:${texOpen}|${texClose})$`);
  }
  if (syntax === '.md' || syntax === '.txt' || syntax === '.um' || syntax === '.udoc') {
    return new RegExp(`^(?:${htmlOpen}|${htmlClose})$`);
  }
  return new RegExp(
    `^(?:${htmlOpen}|${htmlClose}|${cOpen}|${cClose}|${texOpen}|${texClose})$`
  );
}

function inlineMarkerRegex(syntax?: UniditTargetSyntax): RegExp {
  const htmlOpen = '<!--\\s*unidit:slot\\s+[^\\n>]+?\\s*-->';
  const htmlClose = '<!--\\s*\\/unidit:slot\\s*-->';
  const cOpen = '\\/\\*\\s*@unidit:slot\\s+[^\\n*]+?\\s*\\*\\/';
  const cClose = '\\/\\*\\s*\\/@unidit:slot\\s*\\*\\/';
  const texOpen = '%[ \\t]*@unidit:slot[ \\t]+[^\\n]+';
  const texClose = '%[ \\t]*\\/@unidit:slot[ \\t]*';

  if (syntax === '.ts' || syntax === '.js') {
    return new RegExp(`(?:${cOpen}|${cClose})`, 'g');
  }
  if (syntax === '.tex') {
    return new RegExp(`(?:${texOpen}|${texClose})`, 'g');
  }
  if (syntax === '.md' || syntax === '.txt' || syntax === '.um' || syntax === '.udoc') {
    return new RegExp(`(?:${htmlOpen}|${htmlClose})`, 'g');
  }
  return new RegExp(
    `(?:${htmlOpen}|${htmlClose}|${cOpen}|${cClose}|${texOpen}|${texClose})`,
    'g'
  );
}

/**
 * 剥离算子 beta_strip：清除全部 Track 2 轻量槽位定界符，保持正文文本与缩进原样无损。
 */
export function stripSlotMarkers(
  content: string,
  syntax?: UniditTargetSyntax
): StripSlotMarkersResult {
  const normalized = normalizeLineEndings(content);
  const hadTrailingNewline = normalized.endsWith('\n');
  const lineRe = markerLineMatcher(syntax);
  const inlineRe = inlineMarkerRegex(syntax);

  const lines = normalized.split('\n');
  const keptLines: string[] = [];
  let strippedCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed && lineRe.test(trimmed)) {
      strippedCount += 1;
      continue;
    }
    let inlineMatches = 0;
    const cleaned = line.replace(inlineRe, () => {
      inlineMatches += 1;
      return '';
    });
    if (inlineMatches > 0) {
      strippedCount += inlineMatches;
      // 若行内仅剩空白，仍视为已清理空白行
      if (cleaned.trim() === '' && line.trim() !== '') {
        continue;
      }
      keptLines.push(cleaned);
    } else {
      keptLines.push(line);
    }
  }

  let result = keptLines.join('\n');
  if (hadTrailingNewline && result.length > 0 && !result.endsWith('\n')) {
    result += '\n';
  }
  return { content: result, strippedCount };
}

// ---------- Track 1: Markdown 标题锚点定位与替换 ----------

function normalizeHeadingSegment(seg: string): string {
  return seg
    .trim()
    .replace(/^#{1,6}\s+/, '')
    .replace(/[ \t]+#+\s*$/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function locateMarkdownHeading(
  content: string,
  headingPath: string
): LocatedMarkdownHeading | null {
  const normalized = normalizeLineEndings(content);
  const lines = normalized.split('\n');

  const rawSegments = headingPath
    .split(/\s*(?:>|\/)\s*/)
    .map(normalizeHeadingSegment)
    .filter(Boolean);
  if (rawSegments.length === 0) return null;

  const lineOffsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineOffsets.push(offset);
    offset += line.length + 1;
  }

  interface HeadingEntry {
    lineIdx: number;
    level: number;
    title: string;
    path: string[];
  }

  const headings: HeadingEntry[] = [];
  const stack: Array<{ level: number; title: string }> = [];
  let inFence = false;
  let fenceChar: '`' | '~' = '`';
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!inFence) {
      const fm = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (fm) {
        inFence = true;
        fenceChar = fm[1][0] as '`' | '~';
        fenceLen = fm[1].length;
        continue;
      }
    } else {
      if (
        trimmed.length >= fenceLen &&
        [...trimmed].every((ch) => ch === fenceChar)
      ) {
        inFence = false;
      }
      continue;
    }

    const atx = /^(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+[ \t]*)?$/.exec(trimmed);
    if (!atx) continue;

    const level = atx[1].length;
    const title = (atx[2] ?? '').replace(/[ \t]+#+\s*$/, '').trim();
    while (stack.length > 0 && stack[stack.length - 1].level >= level) {
      stack.pop();
    }
    stack.push({ level, title });
    headings.push({
      lineIdx: i,
      level,
      title,
      path: stack.map((s) => s.title),
    });
  }

  // 先精确匹配完整标题路径；单段时也允许匹配任意层级的标题文本
  let matchedIdx = -1;
  for (let i = 0; i < headings.length; i += 1) {
    const h = headings[i];
    const normPath = h.path.map(normalizeHeadingSegment);
    if (rawSegments.length === 1) {
      if (normalizeHeadingSegment(h.title) === rawSegments[0]) {
        matchedIdx = i;
        break;
      }
    } else if (normPath.length >= rawSegments.length) {
      const tail = normPath.slice(normPath.length - rawSegments.length);
      if (tail.every((seg, idx) => seg === rawSegments[idx])) {
        matchedIdx = i;
        break;
      }
    }
  }

  if (matchedIdx < 0) return null;
  const target = headings[matchedIdx];

  let endLineIdx = lines.length;
  for (let j = matchedIdx + 1; j < headings.length; j += 1) {
    if (headings[j].level <= target.level) {
      endLineIdx = headings[j].lineIdx;
      break;
    }
  }

  const headingLineStart = lineOffsets[target.lineIdx];
  const headingLineEnd = headingLineStart + lines[target.lineIdx].length;
  const bodyStartOffset =
    target.lineIdx + 1 < lines.length ? headingLineEnd + 1 : headingLineEnd;
  const endOffset =
    endLineIdx < lines.length ? lineOffsets[endLineIdx] : normalized.length;

  const sectionText = normalized.slice(headingLineStart, endOffset).replace(/\n+$/, '');
  const bodyText =
    endOffset > bodyStartOffset
      ? normalized.slice(bodyStartOffset, endOffset).replace(/\n+$/, '')
      : '';

  return {
    level: target.level,
    title: target.title,
    headingPath: target.path.join(' > '),
    headingLineStart,
    bodyStartOffset,
    endOffset,
    sectionText,
    bodyText,
    startLine: target.lineIdx + 1,
    endLine: endLineIdx,
  };
}

export function replaceMarkdownHeadingSection(
  content: string,
  headingPath: string,
  nextFragment: string
): { content: string; replaced: boolean; heading?: LocatedMarkdownHeading } {
  const normalized = normalizeLineEndings(content);
  const located = locateMarkdownHeading(normalized, headingPath);
  if (!located) {
    return { content: normalized, replaced: false };
  }
  const cleanFragment = normalizeLineEndings(nextFragment).replace(/\n+$/, '');
  const startsWithHeading = /^#{1,6}[ \t]+/.test(cleanFragment.trimStart());
  const replaceStart = startsWithHeading
    ? located.headingLineStart
    : located.bodyStartOffset;

  const prefix = normalized.slice(0, replaceStart);
  const suffix = normalized.slice(located.endOffset);
  const needsSepBefore =
    !startsWithHeading &&
    prefix.length > 0 &&
    !prefix.endsWith('\n');
  const needsSepAfter = suffix.length > 0 && !cleanFragment.endsWith('\n');
  const tailSep = suffix.length > 0 ? '\n\n' : '';

  const assembled =
    prefix +
    (needsSepBefore ? '\n' : '') +
    cleanFragment +
    (needsSepAfter ? tailSep : suffix.length > 0 ? '\n' : '') +
    suffix.replace(/^\n+/, '');

  return {
    content: assembled,
    replaced: true,
    heading: located,
  };
}

// ---------- Track 1: TypeScript / JavaScript AST 符号定位与替换 ----------

function getDeclarationName(node: ts.Node, sf: ts.SourceFile): string | null {
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node)) &&
    node.name
  ) {
    return node.name.getText(sf);
  }
  if (ts.isVariableStatement(node)) {
    const first = node.declarationList.declarations[0];
    if (first && ts.isIdentifier(first.name)) {
      return first.name.text;
    }
  }
  return null;
}

function getDeclarationKind(node: ts.Node): string {
  if (ts.isFunctionDeclaration(node)) return 'code.function';
  if (ts.isClassDeclaration(node)) return 'code.class';
  if (ts.isMethodDeclaration(node)) return 'code.method';
  if (ts.isPropertyDeclaration(node)) return 'code.property';
  if (ts.isInterfaceDeclaration(node)) return 'code.interface';
  if (ts.isTypeAliasDeclaration(node)) return 'code.type';
  if (ts.isEnumDeclaration(node)) return 'code.enum';
  if (ts.isVariableStatement(node)) return 'code.variable';
  return 'code.symbol';
}

export function locateAstSymbol(
  sourceText: string,
  symbolPath: string,
  language: 'ts' | 'js' = 'ts'
): LocatedAstSymbol | null {
  const normalized = normalizeLineEndings(sourceText);
  const cleanSymbol = symbolPath.trim();
  if (!cleanSymbol) return null;

  const sf = ts.createSourceFile(
    language === 'js' ? 'module.js' : 'module.ts',
    normalized,
    ts.ScriptTarget.Latest,
    true,
    language === 'js' ? ts.ScriptKind.JS : ts.ScriptKind.TS
  );

  // 支持 Class#method / Class.method / symbol
  const dotOrHash = cleanSymbol.match(/^([^.#]+)[.#]([^.#]+)$/);
  const targetParent = dotOrHash ? dotOrHash[1] : null;
  const targetMember = dotOrHash ? dotOrHash[2] : cleanSymbol;

  const buildLocated = (
    node: ts.Node,
    name: string,
    fullPath: string
  ): LocatedAstSymbol => {
    const startOffset = node.getStart(sf, false);
    const endOffset = node.getEnd();
    const startLc = sf.getLineAndCharacterOfPosition(startOffset);
    const endLc = sf.getLineAndCharacterOfPosition(endOffset);
    return {
      name,
      symbolPath: fullPath,
      kind: getDeclarationKind(node),
      startOffset,
      endOffset,
      startLine: startLc.line + 1,
      endLine: endLc.line + 1,
      text: normalized.slice(startOffset, endOffset),
    };
  };

  for (const stmt of sf.statements) {
    const topName = getDeclarationName(stmt, sf);
    if (targetParent) {
      if (ts.isClassDeclaration(stmt) && topName === targetParent) {
        for (const member of stmt.members) {
          if (
            (ts.isMethodDeclaration(member) ||
              ts.isPropertyDeclaration(member) ||
              ts.isGetAccessorDeclaration(member) ||
              ts.isSetAccessorDeclaration(member)) &&
            member.name &&
            member.name.getText(sf) === targetMember
          ) {
            return buildLocated(member, targetMember, `${targetParent}#${targetMember}`);
          }
        }
      }
      if (ts.isInterfaceDeclaration(stmt) && topName === targetParent) {
        for (const member of stmt.members) {
          if (
            (ts.isMethodSignature(member) || ts.isPropertySignature(member)) &&
            member.name &&
            member.name.getText(sf) === targetMember
          ) {
            return buildLocated(member, targetMember, `${targetParent}#${targetMember}`);
          }
        }
      }
    } else if (topName === targetMember) {
      return buildLocated(stmt, topName, topName);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === targetMember) {
          return buildLocated(stmt, targetMember, targetMember);
        }
      }
    }
  }

  return null;
}

export function replaceAstSymbol(
  sourceText: string,
  symbolPath: string,
  nextFragment: string,
  language: 'ts' | 'js' = 'ts'
): { content: string; replaced: boolean; symbol?: LocatedAstSymbol } {
  const normalized = normalizeLineEndings(sourceText);
  const located = locateAstSymbol(normalized, symbolPath, language);
  if (!located) {
    return { content: normalized, replaced: false };
  }
  const cleanFragment = normalizeLineEndings(nextFragment).replace(/\n+$/, '');
  const nextContent =
    normalized.slice(0, located.startOffset) +
    cleanFragment +
    normalized.slice(located.endOffset);
  return { content: nextContent, replaced: true, symbol: located };
}

// ---------- Track 1: Unimap 节点定位 ----------

export function findMindMapNode(doc: MindMapDocument, nodeId: string): MindMapNode | null {
  let found: MindMapNode | null = null;
  const walk = (node: MindMapNode): void => {
    if (found) return;
    if (node.id === nodeId) {
      found = node;
      return;
    }
    for (const child of node.children ?? []) {
      walk(child);
    }
  };
  walk(doc.root);
  return found;
}

export function findMindMapNodePath(
  doc: MindMapDocument,
  nodeId: string
): MindMapNode[] | null {
  const walk = (node: MindMapNode, trail: MindMapNode[]): MindMapNode[] | null => {
    const nextTrail = [...trail, node];
    if (node.id === nodeId) return nextTrail;
    for (const child of node.children ?? []) {
      const hit = walk(child, nextTrail);
      if (hit) return hit;
    }
    return null;
  };
  return walk(doc.root, []);
}

export function sliceLineRange(
  content: string,
  startLine: number,
  endLine?: number
): { text: string; startLine: number; endLine: number; startOffset: number; endOffset: number } {
  const normalized = normalizeLineEndings(content);
  const lines = normalized.split('\n');
  const s = Math.max(1, Math.min(Math.floor(startLine), lines.length));
  const e = Math.max(s, Math.min(Math.floor(endLine ?? s), lines.length));

  let startOffset = 0;
  for (let i = 0; i < s - 1; i += 1) {
    startOffset += lines[i].length + 1;
  }
  let endOffset = startOffset;
  for (let i = s - 1; i < e; i += 1) {
    endOffset += lines[i].length + (i < lines.length - 1 ? 1 : 0);
  }
  return {
    text: lines.slice(s - 1, e).join('\n'),
    startLine: s,
    endLine: e,
    startOffset,
    endOffset,
  };
}
