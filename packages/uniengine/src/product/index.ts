/**
 * Union Engine 非纳管终端产物导出与固化服务（Product Export / Bake Boundary）
 *
 * 核心不变量：
 * - `productRoot` 与 `workspaceRoot` / `vaultRoot` 严格隔离；
 * - 本服务拥有独立的目录读取/列出/原子写入边界，刻意不接入 `VaultKernel` 与 `PointerKernel` 索引；
 * - `bake(...)` 将动态的 Transition State（Pointer / 含 pointerRef 的 Unimap）求值为自包含的 Completed State 静态产物（Markdown / Mermaid / JSON / HTML）。
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isMindMapDocument, parseUmFile } from '@uni/unimap-engine';
import type { MindMapDocument, MindMapNode, UmFile } from '@uni/unimap-engine';
import {
  canonicalizeCode,
  canonicalizeMarkdown,
  canonicalizeUnimap,
  projectPointer,
  sha256Hex,
} from '../kernels/index.js';
import type {
  EngineKernels,
  PointerProjectionResult,
  PolymorphicProjection,
} from '../kernels/index.js';
import type { UniVault } from '../vault/index.js';
import { stripSlotMarkers } from '../unidit/anchoring.js';
import type { UniditSidecarEngine } from '../unidit/index.js';

import type { DocNode } from '@uni/presentation';
import { bake, DocExportError, reopenOffline, type DocExportOptions, type Target } from './docExport.js';

export * from './docExport.js';
export * from '../abstract/unique/index.js';
export * from './directories.js';
export * from './materialsStorage.js';

export type ProductBakeFormat = 'markdown' | 'mermaid' | 'json' | 'html';

export interface ProductInfoResult {
  workspaceRoot: string;
  vaultRoot: string;
  productRoot: string;
  exists: boolean;
  artifactCount: number;
}

export interface ProductListEntry {
  name: string;
  relPath: string;
  type: 'dir' | 'file';
  size?: number;
  mtimeMs?: number;
}

export interface ProductReadResult {
  relPath: string;
  content: string;
  size: number;
  mtimeMs: number;
}

export interface ProductBakeInput {
  targetType: 'pointer' | 'unimap_file' | 'unimap_doc' | 'workspace_file';
  target?: string;
  idOrAlias?: string;
  file?: string;
  document?: MindMapDocument | UmFile;
  projection?: PolymorphicProjection;
  params?: Record<string, unknown>;
  format?: ProductBakeFormat;
  outRelPath?: string;
  writeManifest?: boolean;
  strict?: boolean;
  refreshBindings?: boolean;
  stripUniditMarkers?: boolean;
}

export interface ProductBakeManifest {
  workspaceRoot: string;
  productRoot: string;
  outRelPath: string;
  absPath: string;
  format: ProductBakeFormat;
  sourceType: 'pointer' | 'unimap_file' | 'unimap_doc' | 'workspace_file';
  sourceId: string;
  canonicalHash: string | null;
  resolvedRefsCount: number;
  strippedMarkersCount: number;
  bakedAt: number;
  contentHash: string;
}

export interface ProductBakeResult {
  content: string;
  outRelPath: string;
  absPath: string;
  manifest: ProductBakeManifest;
}

interface FrozenPointerEvaluation {
  ref: string;
  resolved: boolean;
  projection?: PointerProjectionResult;
  fallbackText?: string;
  error?: string;
}

interface FrozenMindMapNode {
  id: string;
  text: string;
  note?: string;
  pointerEvaluation?: FrozenPointerEvaluation;
  children: FrozenMindMapNode[];
}

function normalizeProductRelPath(relPath: string): string {
  const posix = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!posix || posix === '.') return '';
  const parts = posix.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..' || p.includes('\0'))) {
    throw new Error(`ProductExportService 安全错误：路径不允许包含 ".." 或非法字符 (${relPath})`);
  }
  return parts.join('/');
}

// Resolve existing ancestors without creating the requested directories. A shared
// symlinked ancestor such as /tmp is safe if the two actual roots remain disjoint.
function physicalRoot(root: string): string {
  let existing = root;
  while (!fs.lstatSync(existing, { throwIfNoEntry: false })) {
    const parent = path.dirname(existing);
    if (parent === existing) throw new DocExportError('INVALID_OUTPUT_PATH');
    existing = parent;
  }
  return path.resolve(fs.realpathSync.native(existing), path.relative(existing, root));
}

function rootsOverlap(first: string, second: string): boolean {
  const contains = (relative: string) => !path.isAbsolute(relative) &&
    relative !== '..' && !relative.startsWith('..' + path.sep);
  return contains(path.relative(first, second)) || contains(path.relative(second, first));
}

function formatExtension(format: ProductBakeFormat): string {
  switch (format) {
    case 'markdown':
      return 'md';
    case 'mermaid':
      return 'mmd';
    case 'json':
      return 'json';
    case 'html':
      return 'html';
  }
}

function slugifyName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^vault:\/\//i, '')
    .replace(/^ptr:/i, 'ptr-')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (cleaned || 'product').slice(0, 48);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeMermaidText(text: string): string {
  return text.replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim() || 'node';
}

function writeFileAtomic(absPath: string, content: string | Buffer, validate?: (tmpPath: string) => void): void {
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  const fd = fs.openSync(tmpPath, 'wx', validate ? 0o600 : 0o666);
  try {
    try {
      fs.writeFileSync(fd, content, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    validate?.(tmpPath);
    fs.renameSync(tmpPath, absPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

function parsePointerRefField(rawRef: unknown): {
  idOrAlias: string;
  projection?: PolymorphicProjection;
  params?: Record<string, unknown>;
} | null {
  if (typeof rawRef === 'string' && rawRef.trim()) {
    return { idOrAlias: rawRef.trim() };
  }
  if (rawRef && typeof rawRef === 'object' && !Array.isArray(rawRef)) {
    const obj = rawRef as Record<string, unknown>;
    const idOrAlias =
      typeof obj.idOrAlias === 'string' && obj.idOrAlias.trim()
        ? obj.idOrAlias.trim()
        : typeof obj.id === 'string' && obj.id.trim()
          ? obj.id.trim()
          : typeof obj.uri === 'string' && obj.uri.trim()
            ? obj.uri.trim()
            : '';
    if (!idOrAlias) return null;
    const projection =
      typeof obj.projection === 'string' ? (obj.projection as PolymorphicProjection) : undefined;
    const params =
      obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)
        ? (obj.params as Record<string, unknown>)
        : undefined;
    return { idOrAlias, projection, params };
  }
  return null;
}

function extractMindMapDocument(raw: MindMapDocument | UmFile): MindMapDocument {
  if (raw && typeof raw === 'object' && 'document' in raw && raw.document) {
    const doc = (raw as UmFile).document;
    if (isMindMapDocument(doc)) return doc;
  }
  if (isMindMapDocument(raw)) return raw;
  throw new Error('目标导图文档不是有效的 MindMapDocument');
}

function renderFrozenNodeMarkdown(node: FrozenMindMapNode, depth = 0): string[] {
  const indent = '  '.repeat(depth);
  const lines: string[] = [`${indent}- **${node.text}**`];
  if (node.note) {
    lines.push(`${indent}  - Note: ${node.note}`);
  }
  if (node.pointerEvaluation) {
    if (node.pointerEvaluation.resolved && node.pointerEvaluation.projection) {
      const p = node.pointerEvaluation.projection;
      lines.push(`${indent}  - Projection (\`${p.projection}\` / \`${p.pointerId}\`): ${p.summaryText}`);
      for (const mdLine of p.markdown.split(/\r?\n/)) {
        lines.push(`${indent}    ${mdLine}`);
      }
    } else {
      lines.push(`${indent}  - ${node.pointerEvaluation.fallbackText ?? '[unresolved]'}`);
    }
  }
  for (const child of node.children) {
    lines.push(...renderFrozenNodeMarkdown(child, depth + 1));
  }
  return lines;
}

function renderFrozenTreeMermaid(docName: string, root: FrozenMindMapNode): string {
  const lines = ['flowchart TD'];
  let counter = 0;
  const walk = (node: FrozenMindMapNode, parentSym?: string): void => {
    const sym = `n${counter++}`;
    let label = escapeMermaidText(node.text);
    if (node.pointerEvaluation) {
      if (node.pointerEvaluation.resolved && node.pointerEvaluation.projection) {
        label = `${label} | ${escapeMermaidText(node.pointerEvaluation.projection.summaryText)}`;
      } else if (node.pointerEvaluation.fallbackText) {
        label = `${label} | ${escapeMermaidText(node.pointerEvaluation.fallbackText)}`;
      }
    }
    lines.push(`  ${sym}["${label}"]`);
    if (parentSym) {
      lines.push(`  ${parentSym} --> ${sym}`);
    }
    for (const child of node.children) {
      walk(child, sym);
    }
  };
  void docName;
  walk(root);
  return lines.join('\n');
}

export class ProductExportService {
  public readonly workspaceRoot: string;
  public readonly productRoot: string;

  constructor(options: { workspaceRoot: string; productRoot: string }) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.productRoot = path.resolve(options.productRoot);
  }

  private resolveSafePath(relPath: string): string {
    const norm = normalizeProductRelPath(relPath);
    const abs = path.resolve(this.productRoot, norm);
    const rootWithSep = this.productRoot.endsWith(path.sep)
      ? this.productRoot
      : `${this.productRoot}${path.sep}`;
    if (abs !== this.productRoot && !abs.startsWith(rootWithSep)) {
      throw new Error(`ProductExportService 安全错误：路径越界 (${relPath})`);
    }
    return abs;
  }

  /** 查看非纳管产物根目录元信息与产物文件计数 */
  public info(): ProductInfoResult {
    let exists = false;
    try {
      exists = fs.existsSync(this.productRoot) && fs.statSync(this.productRoot).isDirectory();
    } catch {
      exists = false;
    }

    let artifactCount = 0;
    if (exists) {
      const countDir = (absDir: string): void => {
        const dirents = fs.readdirSync(absDir, { withFileTypes: true });
        for (const d of dirents) {
          if (d.name.startsWith('.')) continue;
          const childAbs = path.join(absDir, d.name);
          if (d.isDirectory()) {
            countDir(childAbs);
          } else if (d.isFile()) {
            artifactCount += 1;
          }
        }
      };
      countDir(this.productRoot);
    }

    return {
      workspaceRoot: this.workspaceRoot,
      vaultRoot: this.workspaceRoot,
      productRoot: this.productRoot,
      exists,
      artifactCount,
    };
  }

  /** 列出 productRoot 下指定相对子目录条目（带路径防穿越守卫） */
  public list(relDir = ''): ProductListEntry[] {
    const normDir = normalizeProductRelPath(relDir);
    const absDir = this.resolveSafePath(normDir);
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return [];
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    const entries: ProductListEntry[] = [];
    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      if (!d.isDirectory() && !d.isFile()) continue;
      const childRel = normDir ? `${normDir}/${d.name}` : d.name;
      const childAbs = path.join(absDir, d.name);
      let size: number | undefined;
      let mtimeMs: number | undefined;
      try {
        const st = fs.statSync(childAbs);
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch {
        // ignore transient stat error
      }
      entries.push({
        name: d.name,
        relPath: childRel,
        type: d.isDirectory() ? 'dir' : 'file',
        size,
        mtimeMs,
      });
    }
    return entries;
  }

  /** 原子写入 UTF-8 文本到 productRoot 内部相对路径（带防目录穿越守卫） */
  public writeText(
    relPath: string,
    content: string
  ): { outRelPath: string; absPath: string; contentHash: string } {
    const norm = normalizeProductRelPath(relPath);
    if (!norm) {
      throw new Error('ProductExportService: outRelPath 必须为非空文件路径');
    }
    const absPath = this.resolveSafePath(norm);
    writeFileAtomic(absPath, content);
    return {
      outRelPath: norm,
      absPath,
      contentHash: sha256Hex(content),
    };
  }

  /** Publish only the verified document. Its path, hashes and loss receipt stay with the host. */
  public publishDoc<T extends Target>(doc: DocNode, target: T, outRelPath: string, options: DocExportOptions = {}) {
    const parts = outRelPath.split(/[\\/]/);
    if (parts.some(part => !part || part === '..' || part === '.' || /[:\0]/.test(part)) ||
        path.extname(outRelPath) !== '.' + target || rootsOverlap(this.productRoot, this.workspaceRoot)) {
      throw new DocExportError('INVALID_OUTPUT_PATH');
    }
    const norm = normalizeProductRelPath(outRelPath);
    const absPath = this.resolveSafePath(norm);
    const artifact = bake(doc, target, options);
    if (rootsOverlap(physicalRoot(this.productRoot), physicalRoot(this.workspaceRoot))) {
      throw new DocExportError('INVALID_OUTPUT_PATH');
    }
    // Do not follow a pre-existing shortcut from the product directory into a managed workspace.
    let current = this.productRoot;
    for (const part of ['', ...parts]) {
      current = path.join(current, part);
      if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new DocExportError('INVALID_OUTPUT_PATH');
      }
    }
    writeFileAtomic(absPath, artifact.content, tmp => {
      if (options.authorize && options.authorize() !== true) throw new DocExportError('EXPORT_DENIED');
      if (!fs.lstatSync(tmp).isFile()) throw new DocExportError('READBACK_FAILED');
      const bytes = fs.readFileSync(tmp);
      if (!bytes.equals(Buffer.from(artifact.content))) throw new DocExportError('READBACK_FAILED');
      // The paged reader has already verified this exact buffer before publication.
      if (target === 'html' || target === 'svg') reopenOffline({ target, content: bytes.toString('utf8') });
    });
    return { ...artifact, outRelPath: norm, absPath };
  }

  /** 读取 productRoot 内静态产物 UTF-8 文本 */
  public readText(relPath: string): ProductReadResult {
    const norm = normalizeProductRelPath(relPath);
    if (!norm) {
      throw new Error('ProductExportService: relPath 必须为非空文件路径');
    }
    const abs = this.resolveSafePath(norm);
    if (!fs.existsSync(abs)) {
      throw new Error(`产物文件不存在 (${norm})`);
    }
    const st = fs.statSync(abs);
    if (!st.isFile()) {
      throw new Error(`产物路径不是常规文件 (${norm})`);
    }
    return {
      relPath: norm,
      content: fs.readFileSync(abs, 'utf8'),
      size: st.size,
      mtimeMs: st.mtimeMs,
    };
  }

  /**
   * 固化导出（Transition State -> Completed State）：
   * 将 Pointer 或含 pointerRef 的导图求值为自包含的静态文本产物并原子写入 productRoot。
   */
  public async bake(
    input: ProductBakeInput,
    deps: { kernels: EngineKernels; vault?: UniVault; unidit?: UniditSidecarEngine }
  ): Promise<ProductBakeResult> {
    const format: ProductBakeFormat = input.format ?? 'markdown';
    if (!['markdown', 'mermaid', 'json', 'html'].includes(format)) {
      throw new Error(`无效的导出格式: ${String(format)}`);
    }

    let sourceId = '';
    let canonicalHash: string | null = null;
    let resolvedRefsCount = 0;
    let content = '';
    let titleForDefaultName = 'product';

    if (input.targetType === 'pointer') {
      const target = input.idOrAlias ?? input.target;
      if (!target || typeof target !== 'string') {
        throw new Error('product.bake (targetType=pointer) 必须提供 idOrAlias 或 target');
      }
      sourceId = target;
      const projMode = input.projection ?? (format === 'mermaid' ? 'graph' : undefined);
      const projected = projectPointer(
        deps.kernels.pointer,
        target,
        projMode,
        input.params ?? {},
        { vault: deps.kernels.vault }
      );
      canonicalHash = projected.canonicalHash;
      resolvedRefsCount = 1;
      titleForDefaultName = projected.label || projected.pointerId;

      if (format === 'markdown') {
        content = projected.markdown;
      } else if (format === 'mermaid') {
        if (typeof projected.payload.mermaid === 'string') {
          content = projected.payload.mermaid;
        } else {
          const graphProj = projectPointer(
            deps.kernels.pointer,
            target,
            'graph',
            input.params ?? {},
            { vault: deps.kernels.vault }
          );
          content = String(graphProj.payload.mermaid ?? `flowchart TD\n  n0["${escapeMermaidText(projected.label)}"]`);
        }
      } else if (format === 'json') {
        content = JSON.stringify(projected, null, 2);
      } else {
        content = [
          '<!DOCTYPE html>',
          '<html lang="en">',
          '<head>',
          '  <meta charset="utf-8">',
          `  <title>${escapeHtml(projected.label)}</title>`,
          '</head>',
          '<body>',
          `  <h1>${escapeHtml(projected.label)}</h1>`,
          `  <p>Pointer: <code>${escapeHtml(projected.pointerId)}</code> | Kind: <code>${escapeHtml(projected.kind)}</code> | Projection: <code>${escapeHtml(projected.projection)}</code></p>`,
          `  <p>${escapeHtml(projected.summaryText)}</p>`,
          `  <pre>${escapeHtml(projected.markdown)}</pre>`,
          '</body>',
          '</html>',
        ].join('\n');
      }
    } else if (input.targetType === 'unimap_file' || input.targetType === 'unimap_doc') {
      let doc: MindMapDocument;
      if (input.targetType === 'unimap_file') {
        const file = input.file ?? input.target;
        if (!file || typeof file !== 'string') {
          throw new Error('product.bake (targetType=unimap_file) 必须提供 file 或 target');
        }
        sourceId = file;
        if (deps.vault) {
          const wrapper = await deps.vault.readMap(file);
          doc = extractMindMapDocument(wrapper);
        } else {
          const rawText = deps.kernels.vault.readText(file);
          const wrapper = parseUmFile(rawText, file);
          doc = extractMindMapDocument(wrapper);
        }
      } else {
        if (!input.document) {
          throw new Error('product.bake (targetType=unimap_doc) 必须提供 document');
        }
        doc = extractMindMapDocument(input.document);
        sourceId = doc.id || doc.name || 'unimap_doc';
      }

      titleForDefaultName = doc.name || sourceId;
      try {
        canonicalHash = canonicalizeUnimap(doc).canonicalHash;
      } catch {
        canonicalHash = null;
      }

      const freezeNode = (node: MindMapNode): FrozenMindMapNode => {
        const dataRec = node.data as Record<string, unknown> | undefined;
        const parsedRef = parsePointerRefField(dataRec?.pointerRef);
        let pointerEvaluation: FrozenPointerEvaluation | undefined;

        if (parsedRef) {
          const projMode = input.projection ?? parsedRef.projection;
          try {
            const proj = projectPointer(
              deps.kernels.pointer,
              parsedRef.idOrAlias,
              projMode,
              { ...(parsedRef.params ?? {}), ...(input.params ?? {}) },
              { vault: deps.kernels.vault }
            );
            resolvedRefsCount += 1;
            pointerEvaluation = {
              ref: parsedRef.idOrAlias,
              resolved: true,
              projection: proj,
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (input.strict === true) {
              throw err;
            }
            pointerEvaluation = {
              ref: parsedRef.idOrAlias,
              resolved: false,
              fallbackText: `[unresolved: ${parsedRef.idOrAlias}]`,
              error: msg,
            };
          }
        }

        return {
          id: node.id,
          text: node.text,
          ...(typeof node.data?.note === 'string' && node.data.note ? { note: node.data.note } : {}),
          ...(pointerEvaluation ? { pointerEvaluation } : {}),
          children: (node.children ?? []).map(freezeNode),
        };
      };

      const frozenRoot = freezeNode(doc.root);

      if (format === 'markdown') {
        content = [`# ${doc.name}`, '', ...renderFrozenNodeMarkdown(frozenRoot)].join('\n');
      } else if (format === 'mermaid') {
        content = renderFrozenTreeMermaid(doc.name, frozenRoot);
      } else if (format === 'json') {
        content = JSON.stringify(
          {
            documentId: doc.id,
            documentName: doc.name,
            canonicalHash,
            resolvedRefsCount,
            root: frozenRoot,
          },
          null,
          2
        );
      } else {
        const mdBody = [`# ${doc.name}`, '', ...renderFrozenNodeMarkdown(frozenRoot)].join('\n');
        content = [
          '<!DOCTYPE html>',
          '<html lang="en">',
          '<head>',
          '  <meta charset="utf-8">',
          `  <title>${escapeHtml(doc.name)}</title>`,
          '</head>',
          '<body>',
          `  <h1>${escapeHtml(doc.name)}</h1>`,
          `  <p>Resolved Refs: ${resolvedRefsCount}${canonicalHash ? ` | CanonicalHash: <code>${escapeHtml(canonicalHash)}</code>` : ''}</p>`,
          `  <pre>${escapeHtml(mdBody)}</pre>`,
          '</body>',
          '</html>',
        ].join('\n');
      }
    } else if (input.targetType === 'workspace_file') {
      const file = input.file ?? input.target;
      if (!file || typeof file !== 'string') {
        throw new Error('product.bake (targetType=workspace_file) 必须提供 file 或 target');
      }
      sourceId = file;
      titleForDefaultName = path.posix.basename(file.replace(/\\/g, '/')) || file;

      if (deps.unidit) {
        if (input.refreshBindings) {
          deps.unidit.sync({ dstRelPath: file });
        }
        const staleCheck = deps.unidit.checkStale({ dstRelPath: file });
        resolvedRefsCount = staleCheck.checkedCount;
        if (input.strict === true && (staleCheck.staleCount > 0 || staleCheck.conflictCount > 0)) {
          throw new Error(
            `product.bake strict 模式阻断: ${file} 存在 ${staleCheck.staleCount} 条 stale 与 ${staleCheck.conflictCount} 条 conflict 绑定`
          );
        }
      }

      const rawText = deps.kernels.vault.readText(file);
      const lowerFile = file.toLowerCase();
      try {
        if (lowerFile.endsWith('.md') || lowerFile.endsWith('.markdown')) {
          canonicalHash = canonicalizeMarkdown(rawText).canonical.canonicalHash;
        } else if (lowerFile.endsWith('.ts') || lowerFile.endsWith('.tsx')) {
          canonicalHash = canonicalizeCode(rawText, { language: 'ts' }).canonical.canonicalHash;
        } else if (lowerFile.endsWith('.js') || lowerFile.endsWith('.mjs') || lowerFile.endsWith('.cjs')) {
          canonicalHash = canonicalizeCode(rawText, { language: 'js' }).canonical.canonicalHash;
        } else if (lowerFile.endsWith('.um') || lowerFile.endsWith('.olook')) {
          canonicalHash = canonicalizeUnimap(rawText).canonicalHash;
        } else {
          canonicalHash = sha256Hex(rawText);
        }
      } catch {
        canonicalHash = sha256Hex(rawText);
      }

      if (format === 'markdown') {
        content = rawText;
      } else if (format === 'mermaid') {
        content = `flowchart TD\n  n0["${escapeMermaidText(titleForDefaultName)}"]`;
      } else if (format === 'json') {
        const cleanedForJson =
          input.stripUniditMarkers !== false ? stripSlotMarkers(rawText).content : rawText;
        content = JSON.stringify(
          {
            file,
            canonicalHash,
            resolvedRefsCount,
            content: cleanedForJson,
          },
          null,
          2
        );
      } else {
        const cleanedForHtml =
          input.stripUniditMarkers !== false ? stripSlotMarkers(rawText).content : rawText;
        content = [
          '<!DOCTYPE html>',
          '<html lang="en">',
          '<head>',
          '  <meta charset="utf-8">',
          `  <title>${escapeHtml(titleForDefaultName)}</title>`,
          '</head>',
          '<body>',
          `  <h1>${escapeHtml(titleForDefaultName)}</h1>`,
          `  <pre>${escapeHtml(cleanedForHtml)}</pre>`,
          '</body>',
          '</html>',
        ].join('\n');
      }
    } else {
      throw new Error(`不支持的 targetType: ${String(input.targetType)}`);
    }

    let strippedMarkersCount = 0;
    if (input.stripUniditMarkers !== false) {
      const stripped = stripSlotMarkers(content);
      content = stripped.content;
      strippedMarkersCount = stripped.strippedCount;
    }

    const bakedAt = Date.now();
    const ext = formatExtension(format);
    const outRelPath = input.outRelPath
      ? normalizeProductRelPath(input.outRelPath)
      : `${slugifyName(titleForDefaultName)}-${bakedAt}.${ext}`;
    if (!outRelPath) {
      throw new Error('outRelPath 不能为空');
    }

    const absPath = this.resolveSafePath(outRelPath);
    writeFileAtomic(absPath, content);

    const contentHash = sha256Hex(content);
    const manifest: ProductBakeManifest = {
      workspaceRoot: this.workspaceRoot,
      productRoot: this.productRoot,
      outRelPath,
      absPath,
      format,
      sourceType: input.targetType,
      sourceId,
      canonicalHash,
      resolvedRefsCount,
      strippedMarkersCount,
      bakedAt,
      contentHash,
    };

    if (input.writeManifest === true) {
      const manifestAbs = this.resolveSafePath(`${outRelPath}.manifest.json`);
      writeFileAtomic(manifestAbs, JSON.stringify(manifest, null, 2));
    }

    return {
      content,
      outRelPath,
      absPath,
      manifest,
    };
  }
}
