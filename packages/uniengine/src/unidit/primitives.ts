/**
 * Unidit 范畴原语提取器、跨范畴函子投影器与可逆透镜回写器
 *
 * 严格遵循副作用边界：零裸 `node:fs` 导入，全部文件 IO 经 `VaultKernel`，全部节点索引经 `PointerKernel`。
 */
import * as path from 'node:path';
import {
  isMindMapDocument,
  parseUmFile,
  serializeUmFile,
} from '@uni/unimap-engine';
import type { MindMapDocument, MindMapNode, UmFile } from '@uni/unimap-engine';
import {
  canonicalizeCode,
  canonicalizeMarkdown,
  canonicalizeQuiver,
  canonicalizeUnimap,
  computeSha256,
  normalizeAtomText,
  normalizeRelPath,
  sha256Hex,
  stableCanonicalJson,
  toVaultUri,
} from '../kernels/index.js';
import type { EngineKernels, PointerNode } from '../kernels/index.js';
import {
  findMindMapNode,
  inferTargetSyntaxFromPath,
  locateAstSymbol,
  locateMarkdownHeading,
  normalizeLineEndings,
  replaceAstSymbol,
  replaceMarkdownHeadingSection,
  sliceLineRange,
} from './anchoring.js';
import type {
  UniditBindingRecord,
  UniditExtractInput,
  UniditExtractedPrimitive,
  UniditTargetSyntax,
} from './types.js';

export function ensureVaultFilePointer(kernels: EngineKernels, rawRelPath: string): PointerNode {
  const relPath = normalizeRelPath(rawRelPath);
  if (!relPath) {
    throw new Error('relPath 不能为空');
  }
  const uri = toVaultUri(relPath);
  const existing = kernels.pointer.resolve(uri);
  const content = kernels.vault.readTextIfExists(relPath);
  const contentHash = content !== null ? computeSha256(content) : null;
  if (existing) {
    if (contentHash && existing.contentHash !== contentHash) {
      return kernels.pointer.updateNode(existing.id, {
        contentHash,
        props: { relPath, name: path.posix.basename(relPath) },
      });
    }
    return existing;
  }
  return kernels.pointer.createAtom({
    kind: 'vault.file',
    label: path.posix.basename(relPath),
    alias: uri,
    contentHash,
    props: {
      relPath,
      name: path.posix.basename(relPath),
    },
  });
}

function ensureSubPrimitivePointer(
  kernels: EngineKernels,
  opts: {
    alias: string;
    kind: string;
    label: string;
    canonicalHash: string;
    props: Record<string, unknown>;
    readOnly?: boolean;
  }
): PointerNode | null {
  const existing = kernels.pointer.resolve(opts.alias);
  if (opts.readOnly) {
    return existing;
  }
  if (existing) {
    return kernels.pointer.updateNode(existing.id, {
      kind: opts.kind,
      label: opts.label,
      canonicalHash: opts.canonicalHash,
      props: opts.props,
    });
  }
  return kernels.pointer.createAtom({
    kind: opts.kind,
    label: opts.label,
    alias: opts.alias,
    canonicalHash: opts.canonicalHash,
    props: opts.props,
  });
}

function inferCodeLanguageFromPath(relPath: string): 'ts' | 'js' | null {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'ts';
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return 'js';
  }
  return null;
}

function isMarkdownPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown');
}

function isUnimapPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return lower.endsWith('.um') || lower.endsWith('.olook');
}

function renderMindMapSubtreeMarkdown(node: MindMapNode, depth = 0): string[] {
  const lines: string[] = [];
  if (depth === 0) {
    lines.push(`# ${node.text}`);
    if (node.data?.note) {
      lines.push('', node.data.note);
    }
  } else {
    const indent = '  '.repeat(depth - 1);
    lines.push(`${indent}- ${node.text}`);
    if (node.data?.note) {
      lines.push(`${indent}  - Note: ${node.data.note}`);
    }
  }
  for (const child of node.children ?? []) {
    lines.push(...renderMindMapSubtreeMarkdown(child, depth + 1));
  }
  return lines;
}

function parseMarkdownOutlineToMindMapChildren(
  mdText: string,
  baseIdPrefix: string
): { title?: string; note?: string; children: MindMapNode[] } {
  const lines = normalizeLineEndings(mdText).split('\n');
  let title: string | undefined;
  const noteLines: string[] = [];
  const rootChildren: MindMapNode[] = [];
  const stack: Array<{ indent: number; node: MindMapNode }> = [];
  let seq = 0;

  const makeNode = (text: string): MindMapNode => {
    seq += 1;
    return {
      id: `${baseIdPrefix}_n${seq}`,
      text,
      isExpanded: true,
      children: [],
    };
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      if (!title && headingMatch[1].length === 1) {
        title = headingMatch[2].trim();
        continue;
      }
      const level = headingMatch[1].length;
      const node = makeNode(headingMatch[2].trim());
      while (stack.length > 0 && stack[stack.length - 1].indent >= level) {
        stack.pop();
      }
      if (stack.length === 0) {
        rootChildren.push(node);
      } else {
        stack[stack.length - 1].node.children.push(node);
      }
      stack.push({ indent: level, node });
      continue;
    }

    const listMatch = /^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+(.+)$/.exec(rawLine);
    if (listMatch) {
      const indent = Math.floor(listMatch[1].replace(/\t/g, '  ').length / 2) + 10;
      const itemText = listMatch[2].trim();
      if (itemText.startsWith('Note:') && stack.length > 0) {
        const lastNode = stack[stack.length - 1].node;
        lastNode.data = { ...(lastNode.data ?? {}), note: itemText.slice(5).trim() };
        continue;
      }
      const node = makeNode(itemText);
      while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
        stack.pop();
      }
      if (stack.length === 0) {
        rootChildren.push(node);
      } else {
        stack[stack.length - 1].node.children.push(node);
      }
      stack.push({ indent, node });
      continue;
    }

    if (stack.length === 0) {
      noteLines.push(trimmed);
    }
  }

  return {
    title,
    note: noteLines.length > 0 ? noteLines.join('\n') : undefined,
    children: rootChildren,
  };
}

export function extractPrimitive(
  kernels: EngineKernels,
  input: UniditExtractInput,
  options: { readOnly?: boolean } = {}
): UniditExtractedPrimitive {
  const level = input.level ?? 'L3';
  const readOnly = options.readOnly === true;

  let resolvedNode: PointerNode | null = null;
  const idOrAlias = input.pointerId ?? input.idOrAlias;
  if (idOrAlias) {
    resolvedNode = kernels.pointer.resolve(idOrAlias);
    if (!resolvedNode) {
      throw new Error(`源 Pointer 不存在: ${idOrAlias}`);
    }
  }

  const relPathRaw =
    input.vaultRelPath ??
    (typeof resolvedNode?.props?.relPath === 'string'
      ? resolvedNode.props.relPath
      : typeof resolvedNode?.props?.filePath === 'string'
        ? resolvedNode.props.filePath
        : undefined);

  const symbol =
    input.symbol ??
    (typeof resolvedNode?.props?.symbol === 'string' ? resolvedNode.props.symbol : undefined);
  const heading =
    input.heading ??
    (typeof resolvedNode?.props?.heading === 'string' ? resolvedNode.props.heading : undefined);
  const nodeId =
    input.nodeId ??
    (typeof resolvedNode?.props?.nodeId === 'string' ? resolvedNode.props.nodeId : undefined);
  const startLine =
    input.startLine ??
    (typeof resolvedNode?.props?.startLine === 'number' ? resolvedNode.props.startLine : undefined);
  const endLine =
    input.endLine ??
    (typeof resolvedNode?.props?.endLine === 'number' ? resolvedNode.props.endLine : undefined);

  // 1) 基于 Vault 文件的源码 / Markdown / Unimap / 文本原语抽离
  if (relPathRaw) {
    const relPath = normalizeRelPath(relPathRaw);
    const fileText = kernels.vault.readText(relPath);
    const fileNode = readOnly
      ? kernels.pointer.resolve(toVaultUri(relPath))
      : ensureVaultFilePointer(kernels, relPath);

    const codeLang = inferCodeLanguageFromPath(relPath);
    if (codeLang) {
      if (symbol) {
        const located = locateAstSymbol(fileText, symbol, codeLang);
        if (!located) {
          throw new Error(`在 ${relPath} 中未找到符号 "${symbol}"`);
        }
        const canonical = canonicalizeCode(located.text, { language: codeLang, level }).canonical;
        const alias = `unidit://code/${relPath}#${located.symbolPath}`;
        const ptr = ensureSubPrimitivePointer(kernels, {
          alias,
          kind: located.kind,
          label: located.symbolPath,
          canonicalHash: canonical.canonicalHash,
          props: {
            relPath,
            symbol: located.symbolPath,
            language: codeLang,
            startLine: located.startLine,
            endLine: located.endLine,
            code: located.text,
          },
          readOnly,
        });
        return {
          pointerId: ptr?.id ?? resolvedNode?.id ?? fileNode?.id ?? alias,
          srcKind: located.kind,
          label: located.symbolPath,
          relPath,
          canonicalKind: 'code',
          canonicalHash: canonical.canonicalHash,
          canonicalJson: canonical.canonicalJson,
          canonicalForm: canonical.canonicalForm,
          text: located.text,
          language: codeLang,
          symbol: located.symbolPath,
          startLine: located.startLine,
          endLine: located.endLine,
        };
      }

      if (startLine !== undefined) {
        const sliced = sliceLineRange(fileText, startLine, endLine);
        const canonical = canonicalizeCode(sliced.text, { language: codeLang, level }).canonical;
        const alias = `unidit://slice/${relPath}#L${sliced.startLine}-L${sliced.endLine}`;
        const ptr = ensureSubPrimitivePointer(kernels, {
          alias,
          kind: `code.${codeLang}`,
          label: `${path.posix.basename(relPath)}:${sliced.startLine}-${sliced.endLine}`,
          canonicalHash: canonical.canonicalHash,
          props: {
            relPath,
            language: codeLang,
            startLine: sliced.startLine,
            endLine: sliced.endLine,
            code: sliced.text,
          },
          readOnly,
        });
        return {
          pointerId: ptr?.id ?? resolvedNode?.id ?? fileNode?.id ?? alias,
          srcKind: `code.${codeLang}`,
          label: `${path.posix.basename(relPath)}:${sliced.startLine}-${sliced.endLine}`,
          relPath,
          canonicalKind: 'code',
          canonicalHash: canonical.canonicalHash,
          canonicalJson: canonical.canonicalJson,
          canonicalForm: canonical.canonicalForm,
          text: sliced.text,
          language: codeLang,
          startLine: sliced.startLine,
          endLine: sliced.endLine,
        };
      }

      const canonical = canonicalizeCode(fileText, { language: codeLang, level }).canonical;
      const effectiveNode =
        fileNode && !readOnly
          ? kernels.pointer.updateNode(fileNode.id, { canonicalHash: canonical.canonicalHash })
          : fileNode;
      return {
        pointerId: effectiveNode?.id ?? resolvedNode?.id ?? toVaultUri(relPath),
        srcKind: `code.${codeLang}`,
        label: path.posix.basename(relPath),
        relPath,
        canonicalKind: 'code',
        canonicalHash: canonical.canonicalHash,
        canonicalJson: canonical.canonicalJson,
        canonicalForm: canonical.canonicalForm,
        text: fileText,
        language: codeLang,
      };
    }

    if (isMarkdownPath(relPath)) {
      if (heading) {
        const located = locateMarkdownHeading(fileText, heading);
        if (!located) {
          throw new Error(`在 ${relPath} 中未找到 Markdown 标题 "${heading}"`);
        }
        const canonical = canonicalizeMarkdown(located.sectionText).canonical;
        const alias = `unidit://md/${relPath}#${located.headingPath}`;
        const ptr = ensureSubPrimitivePointer(kernels, {
          alias,
          kind: 'doc.section',
          label: located.title || located.headingPath,
          canonicalHash: canonical.canonicalHash,
          props: {
            relPath,
            heading: located.headingPath,
            level: located.level,
            startLine: located.startLine,
            endLine: located.endLine,
            text: located.sectionText,
          },
          readOnly,
        });
        return {
          pointerId: ptr?.id ?? resolvedNode?.id ?? fileNode?.id ?? alias,
          srcKind: 'doc.section',
          label: located.title || located.headingPath,
          relPath,
          canonicalKind: 'markdown',
          canonicalHash: canonical.canonicalHash,
          canonicalJson: canonical.canonicalJson,
          canonicalForm: canonical.canonicalForm,
          text: located.sectionText,
          headingPath: located.headingPath,
          startLine: located.startLine,
          endLine: located.endLine,
        };
      }

      if (startLine !== undefined) {
        const sliced = sliceLineRange(fileText, startLine, endLine);
        const canonical = canonicalizeMarkdown(sliced.text).canonical;
        const alias = `unidit://slice/${relPath}#L${sliced.startLine}-L${sliced.endLine}`;
        const ptr = ensureSubPrimitivePointer(kernels, {
          alias,
          kind: 'doc.section',
          label: `${path.posix.basename(relPath)}:${sliced.startLine}-${sliced.endLine}`,
          canonicalHash: canonical.canonicalHash,
          props: {
            relPath,
            startLine: sliced.startLine,
            endLine: sliced.endLine,
            text: sliced.text,
          },
          readOnly,
        });
        return {
          pointerId: ptr?.id ?? resolvedNode?.id ?? fileNode?.id ?? alias,
          srcKind: 'doc.section',
          label: `${path.posix.basename(relPath)}:${sliced.startLine}-${sliced.endLine}`,
          relPath,
          canonicalKind: 'markdown',
          canonicalHash: canonical.canonicalHash,
          canonicalJson: canonical.canonicalJson,
          canonicalForm: canonical.canonicalForm,
          text: sliced.text,
          startLine: sliced.startLine,
          endLine: sliced.endLine,
        };
      }

      const canonical = canonicalizeMarkdown(fileText).canonical;
      const effectiveNode =
        fileNode && !readOnly
          ? kernels.pointer.updateNode(fileNode.id, { canonicalHash: canonical.canonicalHash })
          : fileNode;
      return {
        pointerId: effectiveNode?.id ?? resolvedNode?.id ?? toVaultUri(relPath),
        srcKind: 'doc.markdown',
        label: path.posix.basename(relPath),
        relPath,
        canonicalKind: 'markdown',
        canonicalHash: canonical.canonicalHash,
        canonicalJson: canonical.canonicalJson,
        canonicalForm: canonical.canonicalForm,
        text: fileText,
      };
    }

    if (isUnimapPath(relPath)) {
      const wrapper = parseUmFile(fileText, relPath);
      if (isMindMapDocument(wrapper.document)) {
        const doc = wrapper.document;
        if (nodeId) {
          const targetNode = findMindMapNode(doc, nodeId);
          if (!targetNode) {
            throw new Error(`在 ${relPath} 中未找到导图节点 "${nodeId}"`);
          }
          const subDoc: MindMapDocument = { ...doc, root: targetNode };
          const canonical = canonicalizeUnimap(subDoc);
          const alias = `unidit://um/${doc.id}#${nodeId}`;
          const ptr = ensureSubPrimitivePointer(kernels, {
            alias,
            kind: 'unimap.node',
            label: targetNode.text,
            canonicalHash: canonical.canonicalHash,
            props: {
              relPath,
              docId: doc.id,
              docName: doc.name,
              nodeId,
              text: targetNode.text,
              subtree: targetNode,
            },
            readOnly,
          });
          return {
            pointerId: ptr?.id ?? resolvedNode?.id ?? fileNode?.id ?? alias,
            srcKind: 'unimap.node',
            label: targetNode.text,
            relPath,
            canonicalKind: 'unimap',
            canonicalHash: canonical.canonicalHash,
            canonicalJson: canonical.canonicalJson,
            canonicalForm: canonical.canonicalForm,
            text: renderMindMapSubtreeMarkdown(targetNode).join('\n'),
            nodeId,
            docId: doc.id,
            data: { docId: doc.id, docName: doc.name, node: targetNode },
          };
        }

        const canonical = canonicalizeUnimap(doc);
        const effectiveNode =
          fileNode && !readOnly
            ? kernels.pointer.updateNode(fileNode.id, { canonicalHash: canonical.canonicalHash })
            : fileNode;
        return {
          pointerId: effectiveNode?.id ?? resolvedNode?.id ?? toVaultUri(relPath),
          srcKind: 'unimap.doc',
          label: doc.name || path.posix.basename(relPath),
          relPath,
          canonicalKind: 'unimap',
          canonicalHash: canonical.canonicalHash,
          canonicalJson: canonical.canonicalJson,
          canonicalForm: canonical.canonicalForm,
          text: renderMindMapSubtreeMarkdown(doc.root).join('\n'),
          docId: doc.id,
          data: { docId: doc.id, docName: doc.name, node: doc.root },
        };
      }
      const canonical = canonicalizeUnimap(wrapper);
      return {
        pointerId: fileNode?.id ?? resolvedNode?.id ?? toVaultUri(relPath),
        srcKind: 'unimap.doc',
        label: path.posix.basename(relPath),
        relPath,
        canonicalKind: 'unimap',
        canonicalHash: canonical.canonicalHash,
        canonicalJson: canonical.canonicalJson,
        canonicalForm: canonical.canonicalForm,
        text: fileText,
      };
    }

    // 其余文件类型（.tex / .txt / .udoc / .json 等）
    const sliced = startLine !== undefined ? sliceLineRange(fileText, startLine, endLine) : null;
    const bodyText = sliced ? sliced.text : fileText;
    let canonicalKind = 'text';
    let canonicalForm: unknown = { text: normalizeAtomText(bodyText, { preserveIndent: true }) };
    let canonicalJson = stableCanonicalJson(canonicalForm);
    let canonicalHash = sha256Hex(canonicalJson);

    if (relPath.toLowerCase().endsWith('.json')) {
      try {
        const parsed = JSON.parse(bodyText) as Record<string, unknown>;
        if (Array.isArray(parsed.objects) && Array.isArray(parsed.morphisms)) {
          const q = canonicalizeQuiver(parsed as never);
          canonicalKind = q.kind;
          canonicalForm = q.canonicalForm;
          canonicalJson = q.canonicalJson;
          canonicalHash = q.canonicalHash;
        }
      } catch {
        // 退回文本 SHA-256
      }
    }

    const alias = sliced
      ? `unidit://slice/${relPath}#L${sliced.startLine}-L${sliced.endLine}`
      : toVaultUri(relPath);
    const ptr = sliced
      ? ensureSubPrimitivePointer(kernels, {
          alias,
          kind: 'text.fragment',
          label: `${path.posix.basename(relPath)}:${sliced.startLine}-${sliced.endLine}`,
          canonicalHash,
          props: {
            relPath,
            startLine: sliced.startLine,
            endLine: sliced.endLine,
            text: bodyText,
          },
          readOnly,
        })
      : fileNode && !readOnly
        ? kernels.pointer.updateNode(fileNode.id, { canonicalHash })
        : fileNode;

    return {
      pointerId: ptr?.id ?? resolvedNode?.id ?? alias,
      srcKind: sliced ? 'text.fragment' : 'vault.file',
      label: sliced
        ? `${path.posix.basename(relPath)}:${sliced.startLine}-${sliced.endLine}`
        : path.posix.basename(relPath),
      relPath,
      canonicalKind,
      canonicalHash,
      canonicalJson,
      canonicalForm,
      text: bodyText,
      startLine: sliced?.startLine,
      endLine: sliced?.endLine,
    };
  }

  // 2) 非文件直接绑定的 Pointer 原子 / 复合节点（quote.* / dataset.table / unimap.node / code.* / note.*）
  if (!resolvedNode) {
    throw new Error('extract 必须提供有效的 pointerId、idOrAlias 或 vaultRelPath');
  }

  const props = resolvedNode.props ?? {};
  const kind = resolvedNode.kind;

  if (kind.startsWith('code.') && typeof props.code === 'string') {
    const lang = props.language === 'js' ? 'js' : 'ts';
    const canonical = canonicalizeCode(props.code, { language: lang, level }).canonical;
    return {
      pointerId: resolvedNode.id,
      srcKind: kind,
      label: resolvedNode.label,
      canonicalKind: 'code',
      canonicalHash: canonical.canonicalHash,
      canonicalJson: canonical.canonicalJson,
      canonicalForm: canonical.canonicalForm,
      text: props.code,
      language: lang,
      data: props,
    };
  }

  if (props.node && typeof props.node === 'object') {
    const nodeObj = props.node as MindMapNode;
    const canonical = canonicalizeUnimap({
      id: typeof props.docId === 'string' ? props.docId : resolvedNode.id,
      name: resolvedNode.label,
      layout: 'mind',
      theme: 'fresh',
      createdAt: resolvedNode.createdAt,
      updatedAt: resolvedNode.updatedAt,
      version: '1.0.0',
      root: nodeObj,
    });
    return {
      pointerId: resolvedNode.id,
      srcKind: kind,
      label: resolvedNode.label,
      canonicalKind: 'unimap',
      canonicalHash: canonical.canonicalHash,
      canonicalJson: canonical.canonicalJson,
      canonicalForm: canonical.canonicalForm,
      text: renderMindMapSubtreeMarkdown(nodeObj).join('\n'),
      data: props,
    };
  }

  if (Array.isArray(props.objects) && Array.isArray(props.morphisms)) {
    const q = canonicalizeQuiver({
      objects: props.objects as never,
      morphisms: props.morphisms as never,
    });
    return {
      pointerId: resolvedNode.id,
      srcKind: kind,
      label: resolvedNode.label,
      canonicalKind: 'quiver',
      canonicalHash: q.canonicalHash,
      canonicalJson: q.canonicalJson,
      canonicalForm: q.canonicalForm,
      text: JSON.stringify(props, null, 2),
      data: props,
    };
  }

  // quote.excerpt / quote.paper / dataset.table / card.note / 通用原子
  const form = {
    kind,
    label: normalizeAtomText(resolvedNode.label),
    props,
  };
  const canonicalJson = stableCanonicalJson(form);
  const canonicalHash = sha256Hex(canonicalJson);
  const text =
    typeof props.quoteText === 'string'
      ? props.quoteText
      : typeof props.text === 'string'
        ? props.text
        : typeof props.content === 'string'
          ? props.content
          : typeof props.note === 'string'
            ? props.note
            : resolvedNode.label;

  return {
    pointerId: resolvedNode.id,
    srcKind: kind,
    label: resolvedNode.label,
    canonicalKind: kind,
    canonicalHash,
    canonicalJson,
    canonicalForm: form,
    text,
    data: props,
  };
}

export function isProjectionReversible(
  srcKind: string,
  dstSyntax: UniditTargetSyntax,
  projection?: string
): boolean {
  if (projection === 'badge') return false;
  if (srcKind.startsWith('quote.') || srcKind.startsWith('dataset.')) return false;
  if (srcKind === 'doc.section' || srcKind === 'doc.markdown') {
    return dstSyntax === '.md' || dstSyntax === '.um' || dstSyntax === '.txt';
  }
  if (srcKind === 'unimap.node' || srcKind === 'unimap.doc') {
    return dstSyntax === '.um' || dstSyntax === '.md' || dstSyntax === '.txt';
  }
  if (srcKind.startsWith('code.')) {
    return dstSyntax === '.ts' || dstSyntax === '.js' || dstSyntax === '.md';
  }
  return dstSyntax === '.md' || dstSyntax === '.txt' || dstSyntax === '.tex';
}

function escapeTex(text: string): string {
  return text.replace(/([%&#_{}])/g, '\\$1');
}

function makeSafeIdentifier(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+/, '');
  if (!cleaned) return 'Fragment';
  return /^[0-9]/.test(cleaned) ? `N_${cleaned}` : cleaned;
}

function renderMindMapLatex(node: MindMapNode, depth = 0): string[] {
  if (depth === 0) {
    const lines = [`\\section{${escapeTex(node.text)}}`];
    if (node.data?.note) lines.push(escapeTex(node.data.note));
    if (node.children && node.children.length > 0) {
      lines.push('\\begin{itemize}');
      for (const child of node.children) {
        lines.push(...renderMindMapLatex(child, depth + 1));
      }
      lines.push('\\end{itemize}');
    }
    return lines;
  }
  const indent = '  '.repeat(depth);
  const lines = [`${indent}\\item ${escapeTex(node.text)}`];
  if (node.data?.note) {
    lines.push(`${indent}  (${escapeTex(node.data.note)})`);
  }
  if (node.children && node.children.length > 0) {
    lines.push(`${indent}\\begin{itemize}`);
    for (const child of node.children) {
      lines.push(...renderMindMapLatex(child, depth + 1));
    }
    lines.push(`${indent}\\end{itemize}`);
  }
  return lines;
}

export function projectPrimitiveToSyntax(
  primitive: UniditExtractedPrimitive,
  dstSyntax: UniditTargetSyntax,
  projection?: string,
  params: Record<string, unknown> = {}
): { fragment: string; projection: string; reversible: boolean } {
  const effectiveProj =
    projection && projection.trim()
      ? projection.trim()
      : `${primitive.srcKind}->${dstSyntax}`;
  const reversible = isProjectionReversible(primitive.srcKind, dstSyntax, projection);
  const data = primitive.data ?? {};

  // badge 投影：轻量单行摘要
  if (projection === 'badge') {
    const badgeText = `[${primitive.srcKind}] ${primitive.label} (${primitive.pointerId})`;
    if (dstSyntax === '.ts' || dstSyntax === '.js') {
      return { fragment: `// ${badgeText}`, projection: effectiveProj, reversible: false };
    }
    if (dstSyntax === '.tex') {
      return { fragment: `% ${badgeText}`, projection: effectiveProj, reversible: false };
    }
    return { fragment: `\`${badgeText}\``, projection: effectiveProj, reversible: false };
  }

  // Table 数据切片投影
  if (Array.isArray(data.header) || Array.isArray(data.rows)) {
    const header = Array.isArray(data.header) ? data.header.map(String) : [];
    const rows = Array.isArray(data.rows)
      ? (data.rows as unknown[]).map((r) => (Array.isArray(r) ? r.map(String) : [String(r)]))
      : [];
    if (dstSyntax === '.md') {
      const cols = header.length > 0 ? header : (rows[0]?.map((_, i) => `col_${i + 1}`) ?? ['value']);
      const headLine = `| ${cols.join(' | ')} |`;
      const sepLine = `| ${cols.map(() => '---').join(' | ')} |`;
      const bodyLines = rows.map((r) => `| ${cols.map((_, i) => r[i] ?? '').join(' | ')} |`);
      return {
        fragment: [headLine, sepLine, ...bodyLines].join('\n'),
        projection: effectiveProj,
        reversible,
      };
    }
    if (dstSyntax === '.tex') {
      const cols = header.length > 0 ? header : (rows[0]?.map((_, i) => `col_${i + 1}`) ?? ['value']);
      const spec = cols.map(() => 'l').join(' ');
      const lines = [
        `\\begin{tabular}{${spec}}`,
        `${cols.map(escapeTex).join(' & ')} \\\\`,
        '\\hline',
        ...rows.map((r) => `${cols.map((_, i) => escapeTex(r[i] ?? '')).join(' & ')} \\\\`),
        '\\end{tabular}',
      ];
      return { fragment: lines.join('\n'), projection: effectiveProj, reversible };
    }
    if (dstSyntax === '.ts' || dstSyntax === '.js') {
      const ident = makeSafeIdentifier(primitive.label);
      return {
        fragment: `export const ${ident} = ${JSON.stringify({ header, rows }, null, 2)}${dstSyntax === '.ts' ? ' as const' : ''};`,
        projection: effectiveProj,
        reversible,
      };
    }
  }

  // Quote / Excerpt 投影
  if (primitive.srcKind.startsWith('quote.')) {
    const quoteText = typeof data.quoteText === 'string' ? data.quoteText : primitive.text;
    const citeKey = typeof data.citeKey === 'string' ? data.citeKey : primitive.label;
    const page = data.page !== undefined ? String(data.page) : undefined;
    if (dstSyntax === '.tex') {
      const citePart = citeKey ? `\\cite{${citeKey}}` : '';
      return {
        fragment: `\\begin{quote}\n${escapeTex(quoteText)}\n\\end{quote}${citePart ? `\n${citePart}` : ''}`,
        projection: effectiveProj,
        reversible: false,
      };
    }
    if (dstSyntax === '.ts' || dstSyntax === '.js') {
      return {
        fragment: `/**\n * ${quoteText.replace(/\*\//g, '* /')}\n * Cite: ${citeKey}${page ? ` (p. ${page})` : ''}\n */`,
        projection: effectiveProj,
        reversible: false,
      };
    }
    if (dstSyntax === '.md') {
      const lines = [`> ${normalizeLineEndings(quoteText).replace(/\n/g, '\n> ')}`];
      lines.push('');
      lines.push(`- Cite: \`@${citeKey}\`${page ? ` (p. ${page})` : ''}`);
      return { fragment: lines.join('\n'), projection: effectiveProj, reversible: false };
    }
  }

  // Code 原语投影
  if (primitive.srcKind.startsWith('code.')) {
    const lang = primitive.language ?? 'ts';
    const cleanCode = normalizeLineEndings(primitive.text).replace(/\n+$/, '');
    if (dstSyntax === '.md') {
      const includeHeader = params.includeHeader === true;
      const block = `\`\`\`${lang}\n${cleanCode}\n\`\`\``;
      return {
        fragment: includeHeader ? `### ${primitive.label}\n\n${block}` : block,
        projection: effectiveProj,
        reversible,
      };
    }
    if (dstSyntax === '.tex') {
      return {
        fragment: `\\begin{lstlisting}[language=${lang}]\n${cleanCode}\n\\end{lstlisting}`,
        projection: effectiveProj,
        reversible,
      };
    }
    if (dstSyntax === '.ts' || dstSyntax === '.js') {
      return { fragment: cleanCode, projection: effectiveProj, reversible };
    }
    if (dstSyntax === '.udoc') {
      return {
        fragment: JSON.stringify(
          { type: 'code-card', label: primitive.label, language: lang, code: cleanCode },
          null,
          2
        ),
        projection: effectiveProj,
        reversible: false,
      };
    }
    return { fragment: cleanCode, projection: effectiveProj, reversible };
  }

  // Unimap 节点 / 子树投影
  if (primitive.srcKind === 'unimap.node' || primitive.srcKind === 'unimap.doc') {
    const node = data.node as MindMapNode | undefined;
    if (dstSyntax === '.md') {
      const md = node ? renderMindMapSubtreeMarkdown(node).join('\n') : primitive.text;
      return { fragment: md, projection: effectiveProj, reversible };
    }
    if (dstSyntax === '.tex') {
      const tex = node
        ? renderMindMapLatex(node).join('\n')
        : `\\section{${escapeTex(primitive.label)}}\n${escapeTex(primitive.text)}`;
      return { fragment: tex, projection: effectiveProj, reversible: false };
    }
    if (dstSyntax === '.ts' || dstSyntax === '.js') {
      const ident = makeSafeIdentifier(primitive.label);
      const payload = node
        ? { text: node.text, children: (node.children ?? []).map((c) => c.text) }
        : { text: primitive.text };
      return {
        fragment: `export const ${ident} = ${JSON.stringify(payload, null, 2)}${dstSyntax === '.ts' ? ' as const' : ''};`,
        projection: effectiveProj,
        reversible: false,
      };
    }
    if (dstSyntax === '.um') {
      const docName = typeof data.docName === 'string' ? data.docName : primitive.label;
      const docId = typeof data.docId === 'string' ? data.docId : primitive.pointerId;
      const doc: MindMapDocument = {
        id: docId,
        name: docName,
        layout: 'mind',
        theme: 'fresh',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        version: '1.0.0',
        root: node ?? {
          id: 'root',
          text: primitive.label,
          isExpanded: true,
          children: [],
        },
      };
      return { fragment: serializeUmFile(doc), projection: effectiveProj, reversible };
    }
  }

  // Markdown 节 / 文本片段投影
  const cleanText = normalizeLineEndings(primitive.text).replace(/\n+$/, '');
  if (dstSyntax === '.tex') {
    const lines = cleanText.split('\n').map((line) => {
      const h = /^(#{1,3})\s+(.+)$/.exec(line.trim());
      if (h) {
        const cmd = h[1].length === 1 ? 'section' : h[1].length === 2 ? 'subsection' : 'subsubsection';
        return `\\${cmd}{${escapeTex(h[2])}}`;
      }
      return escapeTex(line);
    });
    return { fragment: lines.join('\n'), projection: effectiveProj, reversible };
  }
  if (dstSyntax === '.ts' || dstSyntax === '.js') {
    const commentLines = cleanText
      .split('\n')
      .map((l) => ` * ${l.replace(/\*\//g, '* /')}`);
    return {
      fragment: `/**\n${commentLines.join('\n')}\n */`,
      projection: effectiveProj,
      reversible: false,
    };
  }
  if (dstSyntax === '.um') {
    const parsed = parseMarkdownOutlineToMindMapChildren(cleanText, 'um');
    const doc: MindMapDocument = {
      id: `doc_${primitive.pointerId.replace(/[^a-zA-Z0-9]/g, '')}`,
      name: parsed.title ?? primitive.label,
      layout: 'mind',
      theme: 'fresh',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      version: '1.0.0',
      root: {
        id: 'root',
        text: parsed.title ?? primitive.label,
        isExpanded: true,
        ...(parsed.note ? { data: { note: parsed.note } } : {}),
        children: parsed.children,
      },
    };
    return { fragment: serializeUmFile(doc), projection: effectiveProj, reversible };
  }
  if (dstSyntax === '.udoc') {
    return {
      fragment: JSON.stringify(
        {
          type: 'unidit-block',
          sourcePointerId: primitive.pointerId,
          kind: primitive.srcKind,
          label: primitive.label,
          body: cleanText,
        },
        null,
        2
      ),
      projection: effectiveProj,
      reversible: false,
    };
  }
  if (dstSyntax === '.txt') {
    const plain = cleanText
      .replace(/^#{1,6}[ \t]+/gm, '')
      .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1');
    return { fragment: plain, projection: effectiveProj, reversible };
  }

  return { fragment: cleanText, projection: effectiveProj, reversible };
}

export function computeFragmentCanonicalHash(
  fragment: string,
  syntax: UniditTargetSyntax
): string {
  const clean = normalizeLineEndings(fragment);
  if (syntax === '.md') {
    return canonicalizeMarkdown(clean).canonical.canonicalHash;
  }
  if (syntax === '.ts' || syntax === '.js') {
    return canonicalizeCode(clean, {
      language: syntax === '.js' ? 'js' : 'ts',
      level: 'L3',
    }).canonical.canonicalHash;
  }
  if (syntax === '.um') {
    try {
      return canonicalizeUnimap(clean).canonicalHash;
    } catch {
      return sha256Hex(normalizeAtomText(clean, { preserveIndent: true }));
    }
  }
  return sha256Hex(normalizeAtomText(clean, { preserveIndent: true }));
}

export function applyPushBackToSource(
  kernels: EngineKernels,
  binding: UniditBindingRecord,
  editedFragment: string,
  dryRun = false
): {
  srcRelPath: string;
  applied: boolean;
  previousSrcHash: string;
  nextSrcHash: string;
  updatedSourceText: string;
} {
  if (binding.policy !== 'two-way-lens') {
    throw new Error(
      `pushBack 仅允许 policy='two-way-lens' 的绑定（当前为 ${binding.policy}）`
    );
  }
  if (!isProjectionReversible(binding.srcKind, binding.dstSyntax, binding.projection)) {
    throw new Error(
      `当前绑定不可逆（srcKind=${binding.srcKind}, dstSyntax=${binding.dstSyntax}, projection=${binding.projection}）`
    );
  }

  const srcNode = kernels.pointer.getNode(binding.srcPointerId);
  if (!srcNode) {
    throw new Error(`源 Pointer 不存在: ${binding.srcPointerId}`);
  }
  const srcRelPath =
    typeof srcNode.props?.relPath === 'string' ? srcNode.props.relPath : '';
  if (!srcRelPath) {
    throw new Error(`源 Pointer 缺少 relPath，无法回写源文件: ${binding.srcPointerId}`);
  }

  const currentSource = kernels.vault.readText(srcRelPath);
  const previousSrcHash = binding.srcCanonicalHash;
  let updatedSourceText = currentSource;

  if (binding.srcKind === 'unimap.node' || binding.srcKind === 'unimap.doc') {
    const wrapper = parseUmFile(currentSource, srcRelPath);
    if (!isMindMapDocument(wrapper.document)) {
      throw new Error(`源导图不是 MindMapDocument: ${srcRelPath}`);
    }
    const doc: MindMapDocument = JSON.parse(JSON.stringify(wrapper.document)) as MindMapDocument;
    const targetNodeId =
      typeof srcNode.props?.nodeId === 'string' ? srcNode.props.nodeId : doc.root.id;
    const targetNode = findMindMapNode(doc, targetNodeId);
    if (!targetNode) {
      throw new Error(`源导图中未找到目标节点 ${targetNodeId}`);
    }

    if (binding.dstSyntax === '.um') {
      const editedWrapper = parseUmFile(editedFragment, '<pushBack>');
      if (!isMindMapDocument(editedWrapper.document)) {
        throw new Error('回写的 .um 片段不是有效的 MindMapDocument');
      }
      const editedRoot = editedWrapper.document.root;
      targetNode.text = editedRoot.text;
      if (editedRoot.data) targetNode.data = { ...(targetNode.data ?? {}), ...editedRoot.data };
      targetNode.children = editedRoot.children ?? [];
    } else {
      const parsed = parseMarkdownOutlineToMindMapChildren(
        editedFragment,
        `${targetNodeId}_pb`
      );
      if (parsed.title) targetNode.text = parsed.title;
      if (parsed.note !== undefined) {
        targetNode.data = { ...(targetNode.data ?? {}), note: parsed.note };
      }
      if (parsed.children.length > 0) {
        targetNode.children = parsed.children;
      }
    }

    doc.updatedAt = Date.now();
    const app: 'Unimap' | 'OneLook' =
      wrapper.app === 'OneLook' || srcRelPath.toLowerCase().endsWith('.olook')
        ? 'OneLook'
        : 'Unimap';
    updatedSourceText = serializeUmFile(doc, {
      app,
      version: wrapper.version,
      modified: doc.updatedAt,
    });
  } else if (binding.srcKind === 'doc.section' || binding.srcKind === 'doc.markdown') {
    let mdNext = editedFragment;
    if (binding.dstSyntax === '.um') {
      const parsed = parseUmFile(editedFragment, '<pushBack>');
      if (!isMindMapDocument(parsed.document)) {
        throw new Error('回写的 .um 片段不是有效的 MindMapDocument');
      }
      mdNext = renderMindMapSubtreeMarkdown(parsed.document.root).join('\n');
    }
    const heading =
      typeof srcNode.props?.heading === 'string' ? srcNode.props.heading : '';
    if (heading) {
      const res = replaceMarkdownHeadingSection(currentSource, heading, mdNext);
      if (!res.replaced) {
        throw new Error(`源 Markdown 文件中未找到标题 "${heading}"`);
      }
      updatedSourceText = res.content;
    } else if (
      typeof srcNode.props?.startLine === 'number' &&
      typeof srcNode.props?.endLine === 'number'
    ) {
      const sliced = sliceLineRange(
        currentSource,
        srcNode.props.startLine,
        srcNode.props.endLine
      );
      updatedSourceText =
        currentSource.slice(0, sliced.startOffset) +
        normalizeLineEndings(mdNext).replace(/\n+$/, '') +
        currentSource.slice(sliced.endOffset);
    } else {
      updatedSourceText = normalizeLineEndings(mdNext);
    }
  } else if (binding.srcKind.startsWith('code.')) {
    const lang = srcNode.props?.language === 'js' ? 'js' : 'ts';
    const symbol = typeof srcNode.props?.symbol === 'string' ? srcNode.props.symbol : '';
    if (symbol) {
      const res = replaceAstSymbol(currentSource, symbol, editedFragment, lang);
      if (!res.replaced) {
        throw new Error(`源代码中未找到符号 "${symbol}"`);
      }
      updatedSourceText = res.content;
    } else if (
      typeof srcNode.props?.startLine === 'number' &&
      typeof srcNode.props?.endLine === 'number'
    ) {
      const sliced = sliceLineRange(
        currentSource,
        srcNode.props.startLine,
        srcNode.props.endLine
      );
      updatedSourceText =
        currentSource.slice(0, sliced.startOffset) +
        normalizeLineEndings(editedFragment).replace(/\n+$/, '') +
        currentSource.slice(sliced.endOffset);
    } else {
      updatedSourceText = normalizeLineEndings(editedFragment);
    }
  } else {
    if (
      typeof srcNode.props?.startLine === 'number' &&
      typeof srcNode.props?.endLine === 'number'
    ) {
      const sliced = sliceLineRange(
        currentSource,
        srcNode.props.startLine,
        srcNode.props.endLine
      );
      updatedSourceText =
        currentSource.slice(0, sliced.startOffset) +
        normalizeLineEndings(editedFragment).replace(/\n+$/, '') +
        currentSource.slice(sliced.endOffset);
    } else {
      updatedSourceText = normalizeLineEndings(editedFragment);
    }
  }

  if (!dryRun) {
    kernels.vault.writeTextAtomic(srcRelPath, updatedSourceText);
  }

  const nextExtracted = extractPrimitive(
    kernels,
    {
      vaultRelPath: srcRelPath,
      symbol: typeof srcNode.props?.symbol === 'string' ? srcNode.props.symbol : undefined,
      heading: typeof srcNode.props?.heading === 'string' ? srcNode.props.heading : undefined,
      nodeId: typeof srcNode.props?.nodeId === 'string' ? srcNode.props.nodeId : undefined,
      startLine:
        typeof srcNode.props?.startLine === 'number' ? srcNode.props.startLine : undefined,
      endLine: typeof srcNode.props?.endLine === 'number' ? srcNode.props.endLine : undefined,
    },
    { readOnly: dryRun }
  );

  return {
    srcRelPath,
    applied: !dryRun,
    previousSrcHash,
    nextSrcHash: nextExtracted.canonicalHash,
    updatedSourceText,
  };
}
