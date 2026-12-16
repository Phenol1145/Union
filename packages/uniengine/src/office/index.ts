/**
 * UniEngine - Office Sub-Engine 出口 + Gateway `office.*` 命名空间
 *
 * 两大互补能力收敛于统一 `UniOfficeService`：
 * 1. 纯 JS 文档结构解析与 Pointer/Vault Kernel 深度对齐（零 LibreOffice / 零 VSCode 依赖）：
 *    - `office.parseDocument`: 通过 VaultKernel（相对路径）或安全路径读取并解析 `.docx`/`.xlsx`/`.pptx`/`.csv`/`.odt`/`.rtf` 为统一结构化模型
 *    - `office.indexToPointers`: 将文档注册为 `office.doc` 节点（绑定 `unidoc://<relPath>` / `vault://<relPath>`），
 *      并将章节 / 工作表 / 幻灯片挂接为 `office.section` / `office.sheet` / `office.slide` 子图，支持 `decompose` 与 SQL/Cypher 跨模态检索复用
 * 2. Headless LibreOffice 后端（`health` / `convert` / `inspect` / `renderPreview`）：
 *    - 隔离 `-env:UserInstallation` 临时 profile + SHA-256 LRU 转换缓存
 */
import * as crypto from 'node:crypto';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import type { UniGateway } from '../gateway/index.js';
import { GatewayError } from '../gateway/index.js';
import {
  normalizeRelPath,
  toVaultUri,
  type DecomposeResult,
  type EngineKernels,
  type FileSubEdgeSpec,
  type FileSubNodeSpec,
  type PointerNode,
} from '../kernels/index.js';
import {
  OfficeBackendError,
  OfficeCore,
  OFFICE_OUTPUT_FORMATS,
  type OfficeConvertInput,
  type OfficeCoreOptions,
  type OfficeInspectInput,
  type OfficeRenderPreviewInput,
  type OfficeTargetFormat,
} from './libreoffice.js';
import {
  detectParsedOfficeKind,
  parseOfficeDocumentBuffer,
  type OfficeDocumentSection,
  type OfficeParsedDocumentBase,
  type OfficeParsedKind,
} from './parsers/index.js';

export * from './libreoffice.js';
export * from './parsers/index.js';

export const OFFICE_DOC_KIND = 'office.doc';
export const OFFICE_SECTION_KIND = 'office.section';
export const OFFICE_SHEET_KIND = 'office.sheet';
export const OFFICE_SLIDE_KIND = 'office.slide';

export type OfficeChildPointerKind =
  | typeof OFFICE_SECTION_KIND
  | typeof OFFICE_SHEET_KIND
  | typeof OFFICE_SLIDE_KIND;

export interface OfficeParseDocumentInput {
  /** Vault 相对路径（或 vault:// / unidoc:// URI）或服务端本地安全绝对路径 */
  filePath?: string;
  /** 可选原始字节 Base64（与 filePath 二选一或同时传入） */
  contentBase64?: string;
  /** 文件名（仅传 contentBase64 时必填；传入 filePath 时可省略） */
  fileName?: string;
  /** 是否在解析完成后同步写入 Pointer Kernel 文档与内部子图 */
  indexToPointers?: boolean;
}

export interface OfficeIndexToPointersInput {
  /** Vault 相对路径（或 vault:// / unidoc:// URI）或服务端本地安全绝对路径 */
  filePath: string;
  /** 可选原始字节 Base64（若缺省则从 filePath 读取） */
  contentBase64?: string;
  /** 可选显式文件名 */
  fileName?: string;
}

export interface OfficeIndexPointersResult {
  ok: true;
  kind: OfficeParsedKind;
  filePath: string;
  fileName: string;
  contentHash: string;
  docPointerId: string;
  docNode: PointerNode;
  aliases: string[];
  children: PointerNode[];
  childKind: OfficeChildPointerKind;
  childCount: number;
  decomposed: DecomposeResult;
}

export interface OfficeParsedDocument extends OfficeParsedDocumentBase {
  indexed?: OfficeIndexPointersResult;
}

export interface UniOfficeServiceOptions extends OfficeCoreOptions {
  /** 注入四大 Kernel（支持 VaultKernel 读文件与 PointerKernel 索引子图） */
  kernels?: EngineKernels;
  /** 复用已有 LibreOffice OfficeCore（如切换 Vault 时保留转换缓存） */
  core?: OfficeCore;
}

const MAX_OFFICE_PARSE_BYTES = 64 * 1024 * 1024;

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function truncateSummary(text: string, maxChars = 240): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  return compact.length > maxChars ? `${compact.slice(0, maxChars - 1)}…` : compact;
}

function stripUriPrefix(rawPath: string): { path: string; forceVault: boolean } {
  if (rawPath.startsWith('vault://')) {
    return { path: rawPath.slice('vault://'.length), forceVault: true };
  }
  if (rawPath.startsWith('unidoc://')) {
    return { path: rawPath.slice('unidoc://'.length), forceVault: true };
  }
  return { path: rawPath, forceVault: false };
}

/**
 * UniOfficeService：统一 Office Subengine 门面
 *
 * - 纯 JS 结构解析（`parseDocument`）与 Pointer/Vault Kernel 对齐（`indexToPointers`）
 * - Headless LibreOffice 高保真管线（`health` / `convert` / `inspect` / `renderPreview`）
 */
export class UniOfficeService {
  public readonly core: OfficeCore;
  private readonly kernels?: EngineKernels;

  constructor(options: UniOfficeServiceOptions = {}) {
    this.core = options.core ?? new OfficeCore(options);
    this.kernels = options.kernels;
  }

  public health(opts?: { sofficePath?: string; force?: boolean }) {
    return this.core.health(opts);
  }

  public convert(input: OfficeConvertInput) {
    return this.core.convert(input);
  }

  public inspect(input: OfficeInspectInput) {
    return this.core.inspect(input);
  }

  public renderPreview(input: OfficeRenderPreviewInput) {
    return this.core.renderPreview(input);
  }

  /**
   * 统一结构化解析 Office 文档（.docx / .xlsx / .pptx / .csv / .odt / .rtf）
   * - 相对路径经 VaultKernel 读取（防目录穿越）
   * - 绝对路径若位于 Vault 内自动归一化为 Vault 相对路径，否则经安全文件校验读取
   * - `indexToPointers: true` 时同步挂接 `office.doc` 与 `office.section`/`office.sheet`/`office.slide` 子图
   */
  public parseDocument(input: OfficeParseDocumentInput): OfficeParsedDocument {
    const loaded = this.loadOfficeInput(input);
    const parsed = parseOfficeDocumentBuffer(loaded.bytes, loaded.fileName, {
      filePath: loaded.relPath,
    });

    if (input.indexToPointers) {
      const indexPath = loaded.relPath ?? loaded.fileName;
      const indexed = this.indexParsedDocument(parsed, {
        relPath: indexPath,
        inVault: loaded.inVault,
      });
      return { ...parsed, indexed };
    }

    return parsed;
  }

  /**
   * 将 Office 文档注册为 Pointer Kernel `office.doc` 节点（绑定 `unidoc://<relPath>` / `vault://<relPath>`）
   * 并将章节 / 工作表 / 幻灯片注册为 `office.section` / `office.sheet` / `office.slide` `decompose` 子图。
   */
  public indexToPointers(input: OfficeIndexToPointersInput): OfficeIndexPointersResult {
    if (!input || typeof input.filePath !== 'string' || !input.filePath.trim()) {
      throw GatewayError.invalidParams('`filePath` 必须为非空字符串');
    }
    const loaded = this.loadOfficeInput({
      filePath: input.filePath,
      contentBase64: input.contentBase64,
      fileName: input.fileName,
    });
    const parsed = parseOfficeDocumentBuffer(loaded.bytes, loaded.fileName, {
      filePath: loaded.relPath,
    });
    return this.indexParsedDocument(parsed, {
      relPath: loaded.relPath ?? loaded.fileName,
      inVault: loaded.inVault,
    });
  }

  // ---------- 内部实现 ----------

  private loadOfficeInput(input: OfficeParseDocumentInput): {
    bytes: Buffer;
    fileName: string;
    relPath?: string;
    inVault: boolean;
  } {
    if (!input || typeof input !== 'object') {
      throw GatewayError.invalidParams('参数必须为对象');
    }
    const rawFilePath = typeof input.filePath === 'string' ? input.filePath.trim() : '';
    const hasContent = typeof input.contentBase64 === 'string' && input.contentBase64.length > 0;
    const explicitFileName = typeof input.fileName === 'string' ? input.fileName.trim() : '';

    if (!rawFilePath && !hasContent) {
      throw GatewayError.invalidParams('`filePath` 与 `contentBase64` 必须提供其一');
    }
    if (rawFilePath.includes('\0') || explicitFileName.includes('\0')) {
      throw GatewayError.invalidParams('路径或文件名包含非法空字符');
    }

    let bytes: Buffer;
    let relPath: string | undefined;
    let inVault = false;
    let derivedFileName = explicitFileName;

    if (rawFilePath) {
      const stripped = stripUriPrefix(rawFilePath);
      const isAbs = !stripped.forceVault && path.isAbsolute(stripped.path);

      if (!isAbs) {
        let normRel: string;
        try {
          normRel = normalizeRelPath(stripped.path);
        } catch (err) {
          throw GatewayError.invalidParams(err instanceof Error ? err.message : String(err));
        }
        if (!normRel) {
          throw GatewayError.invalidParams('`filePath` 不能为 Vault 根目录');
        }
        relPath = normRel;
        inVault = true;
        if (!derivedFileName) {
          derivedFileName = path.posix.basename(normRel);
        }

        if (hasContent) {
          bytes = Buffer.from(input.contentBase64!, 'base64');
        } else {
          if (!this.kernels?.vault) {
            throw GatewayError.invalidParams(
              '相对路径读取需要挂载 VaultKernel，请提供绝对路径或 contentBase64'
            );
          }
          if (!this.kernels.vault.exists(normRel)) {
            throw GatewayError.notFound(`Office 文档不存在: ${normRel}`);
          }
          const abs = this.kernels.vault.resolveAbsPath(normRel);
          const stat = fsSync.statSync(abs);
          if (!stat.isFile()) {
            throw GatewayError.invalidParams(`目标不是文件: ${normRel}`);
          }
          if (stat.size > MAX_OFFICE_PARSE_BYTES) {
            throw GatewayError.invalidParams(`文件过大（上限 ${MAX_OFFICE_PARSE_BYTES} 字节）`);
          }
          bytes = this.kernels.vault.readBytes(normRel);
        }
      } else {
        const resolvedAbs = path.resolve(stripped.path);
        const vaultRoot = this.kernels?.vault?.vaultRoot;
        const rootWithSep = vaultRoot
          ? vaultRoot.endsWith(path.sep)
            ? vaultRoot
            : `${vaultRoot}${path.sep}`
          : '';
        if (vaultRoot && resolvedAbs.startsWith(rootWithSep)) {
          relPath = path.relative(vaultRoot, resolvedAbs).split(path.sep).join('/');
          inVault = true;
        } else {
          relPath = resolvedAbs;
          inVault = false;
        }
        if (!derivedFileName) {
          derivedFileName = path.basename(resolvedAbs);
        }

        if (hasContent) {
          bytes = Buffer.from(input.contentBase64!, 'base64');
        } else {
          let stat: fsSync.Stats;
          try {
            stat = fsSync.statSync(resolvedAbs);
          } catch {
            throw GatewayError.notFound(`Office 文档不存在: ${resolvedAbs}`);
          }
          if (!stat.isFile()) {
            throw GatewayError.invalidParams(`目标不是文件: ${resolvedAbs}`);
          }
          if (stat.size > MAX_OFFICE_PARSE_BYTES) {
            throw GatewayError.invalidParams(`文件过大（上限 ${MAX_OFFICE_PARSE_BYTES} 字节）`);
          }
          bytes = inVault && this.kernels?.vault
            ? this.kernels.vault.readBytes(relPath)
            : fsSync.readFileSync(resolvedAbs);
        }
      }
    } else {
      if (!derivedFileName) {
        throw GatewayError.invalidParams('仅提供 `contentBase64` 时必须同时提供 `fileName`（含扩展名）');
      }
      bytes = Buffer.from(input.contentBase64!, 'base64');
    }

    if (bytes.length > MAX_OFFICE_PARSE_BYTES) {
      throw GatewayError.invalidParams(`输入过大（上限 ${MAX_OFFICE_PARSE_BYTES} 字节）`);
    }
    if (!detectParsedOfficeKind(derivedFileName)) {
      throw GatewayError.invalidParams(`不支持的 Office 文档格式: ${derivedFileName}`);
    }

    return { bytes, fileName: derivedFileName, relPath, inVault };
  }

  private indexParsedDocument(
    parsed: OfficeParsedDocumentBase,
    loc: { relPath: string; inVault: boolean }
  ): OfficeIndexPointersResult {
    if (!this.kernels) {
      throw GatewayError.internal('Office 指针索引需要挂载 EngineKernels（PointerKernel / VaultKernel）');
    }
    const { db, pointer, vault } = this.kernels;

    const normalizedPath = loc.inVault
      ? normalizeRelPath(loc.relPath)
      : loc.relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const unidocAlias = `unidoc://${normalizedPath}`;
    const vaultAlias = loc.inVault ? toVaultUri(normalizedPath) : undefined;
    const aliases = vaultAlias ? [unidocAlias, vaultAlias] : [unidocAlias];

    return db.transaction(() => {
      const existing =
        pointer.resolve(unidocAlias) ?? (vaultAlias ? pointer.resolve(vaultAlias) : null);

      const docProps: Record<string, unknown> = {
        filePath: normalizedPath,
        relPath: normalizedPath,
        name: parsed.fileName,
        fileName: parsed.fileName,
        officeKind: parsed.kind,
        format: parsed.format,
        title: parsed.title,
        summary: parsed.summary,
        headingCount: parsed.headings.length,
        paragraphCount: parsed.paragraphs.length,
        sectionCount: parsed.sections.length,
        sheetCount: parsed.sheets.length,
        slideCount: parsed.slides.length,
      };

      let docNode: PointerNode;
      if (existing) {
        docNode = pointer.updateNode(existing.id, {
          kind: OFFICE_DOC_KIND,
          label: parsed.title || parsed.fileName,
          contentHash: parsed.contentHash,
          props: docProps,
        });
        for (const alias of aliases) {
          pointer.bindAlias(docNode.id, alias);
        }
      } else {
        docNode = pointer.createAtom({
          kind: OFFICE_DOC_KIND,
          label: parsed.title || parsed.fileName,
          contentHash: parsed.contentHash,
          props: docProps,
          aliases,
        });
      }

      const subNodes: FileSubNodeSpec[] = [];
      let childKind: OfficeChildPointerKind;

      if (parsed.kind === 'docx') {
        childKind = OFFICE_SECTION_KIND;
        const sections: OfficeDocumentSection[] =
          parsed.sections.length > 0
            ? parsed.sections
            : [
                {
                  index: 1,
                  title: parsed.title || parsed.fileName,
                  level: 0,
                  paragraphs: parsed.paragraphs,
                  text: parsed.rawText,
                },
              ];

        sections.forEach((sec, idx) => {
          subNodes.push({
            key: `section_${sec.index}`,
            kind: OFFICE_SECTION_KIND,
            label: sec.title || `章节 ${sec.index}`,
            alias: `${unidocAlias}#section-${sec.index}`,
            contentHash: sha256(`${sec.index}\n${sec.title}\n${sec.text}`),
            orderIndex: idx,
            props: {
              filePath: normalizedPath,
              docPointerId: docNode.id,
              officeKind: parsed.kind,
              sectionIndex: sec.index,
              level: sec.level,
              title: sec.title,
              paragraphCount: sec.paragraphs.length,
              paragraphs: sec.paragraphs,
              text: sec.text,
              summary: truncateSummary(sec.text),
            },
          });
        });
      } else if (parsed.kind === 'xlsx' || parsed.kind === 'csv') {
        childKind = OFFICE_SHEET_KIND;
        parsed.sheets.forEach((sheet, idx) => {
          const sheetIndex = idx + 1;
          const sheetText = sheet.rows.map((r) => r.join('\t')).join('\n').trim();
          const colCount = sheet.rows.reduce((max, r) => Math.max(max, r.length), 0);
          subNodes.push({
            key: `sheet_${sheetIndex}`,
            kind: OFFICE_SHEET_KIND,
            label: sheet.name || `Sheet${sheetIndex}`,
            alias: `${unidocAlias}#sheet-${sheetIndex}`,
            contentHash: sha256(`${sheet.name}\n${sheetText}`),
            orderIndex: idx,
            props: {
              filePath: normalizedPath,
              docPointerId: docNode.id,
              officeKind: parsed.kind,
              sheetIndex,
              name: sheet.name,
              rowCount: sheet.rows.length,
              colCount,
              headers: sheet.rows[0] ?? [],
              previewRows: sheet.rows.slice(0, 5),
              text: sheetText,
              summary: truncateSummary(sheetText),
            },
          });
        });
      } else {
        childKind = OFFICE_SLIDE_KIND;
        parsed.slides.forEach((slide, idx) => {
          const slideText = [slide.title, ...slide.bullets, slide.notes ?? '']
            .filter(Boolean)
            .join('\n')
            .trim();
          subNodes.push({
            key: `slide_${slide.index}`,
            kind: OFFICE_SLIDE_KIND,
            label: slide.title || `幻灯片 ${slide.index}`,
            alias: `${unidocAlias}#slide-${slide.index}`,
            contentHash: sha256(`${slide.index}\n${slideText}`),
            orderIndex: idx,
            props: {
              filePath: normalizedPath,
              docPointerId: docNode.id,
              officeKind: parsed.kind,
              slideIndex: slide.index,
              title: slide.title,
              bullets: slide.bullets,
              notes: slide.notes ?? null,
              text: slideText,
              summary: truncateSummary(slideText),
            },
          });
        });
      }

      const internalEdges: FileSubEdgeSpec[] = [];
      for (let i = 0; i + 1 < subNodes.length; i += 1) {
        internalEdges.push({
          src: subNodes[i].key!,
          dst: subNodes[i + 1].key!,
          relType: 'FOLLOWED_BY',
          orderIndex: i,
        });
      }

      const decomposed = vault.registerFileSubgraph(docNode.id, subNodes, internalEdges, {
        replace: true,
      });

      return {
        ok: true,
        kind: parsed.kind,
        filePath: normalizedPath,
        fileName: parsed.fileName,
        contentHash: parsed.contentHash,
        docPointerId: decomposed.root.id,
        docNode: decomposed.root,
        aliases: pointer.listAliases(decomposed.root.id),
        children: decomposed.members.map((m) => m.node),
        childKind,
        childCount: decomposed.members.length,
        decomposed,
      };
    });
  }
}

/** OfficeBackendError → GatewayError 结构化映射 */
function mapOfficeError(e: unknown): GatewayError {
  if (e instanceof GatewayError) return e;
  if (e instanceof OfficeBackendError) {
    switch (e.code) {
      case 'UNSUPPORTED_FORMAT':
      case 'INVALID_INPUT':
        return GatewayError.invalidParams(e.message, e.details);
      case 'TIMEOUT':
        return new GatewayError('TIMEOUT', e.message, e.details);
      default:
        return new GatewayError('INTERNAL', `LibreOffice 后端错误（${e.code}）: ${e.message}`, e.details);
    }
  }
  const msg = e instanceof Error ? e.message : String(e);
  return GatewayError.internal(msg);
}

function requireInputFile(p: Record<string, unknown>): { path?: string; contentBase64?: string; fileName: string } {
  const fileName = p.fileName;
  if (typeof fileName !== 'string' || !fileName.trim()) {
    throw GatewayError.invalidParams('`fileName` 必须为非空字符串（含扩展名）');
  }
  const hasContent = typeof p.contentBase64 === 'string' && p.contentBase64.length > 0;
  const hasPath = typeof p.path === 'string' && p.path.trim().length > 0;
  if (!hasContent && !hasPath) {
    throw GatewayError.invalidParams('`contentBase64` 与 `path` 必须提供其一');
  }
  if (typeof p.sofficePath !== 'undefined' && typeof p.sofficePath !== 'string') {
    throw GatewayError.invalidParams('`sofficePath` 必须为字符串');
  }
  return {
    fileName,
    contentBase64: hasContent ? (p.contentBase64 as string) : undefined,
    path: hasPath ? (p.path as string) : undefined,
  };
}

/**
 * 挂载 `office.*` 命名空间（health / convert / inspect / renderPreview / parseDocument / indexToPointers）。
 * 动态读取 `gateway.services.office`，支持 Vault 切换无缝重建与裸 UniGateway 独立挂载。
 */
export function mountOfficeNamespace(gateway: UniGateway, options?: UniOfficeServiceOptions): void {
  if (options || !gateway.services.office) {
    gateway.services.office = new UniOfficeService({
      ...options,
      kernels: options?.kernels ?? gateway.services.kernels,
    });
  }
  const fallbackService = gateway.services.office;
  const resolveService = (): UniOfficeService => gateway.services.office ?? fallbackService;

  gateway.registerNamespace('office', {
    /** LibreOffice 后端健康报告（二进制 / 版本 / UNO / 格式矩阵） */
    health: async (p) => {
      try {
        const sofficePath =
          typeof p?.sofficePath === 'string' && p.sofficePath.trim() ? p.sofficePath.trim() : undefined;
        const force = p?.force === true;
        return await resolveService().health({ sofficePath, force });
      } catch (e) {
        throw mapOfficeError(e);
      }
    },

    /** 格式转换：Office 全家 → pdf/docx/xlsx/pptx/odt/ods/odp/html/txt/csv/png */
    convert: async (p) => {
      try {
        const base = requireInputFile(p);
        const targetFormat = p.targetFormat;
        if (
          typeof targetFormat !== 'string' ||
          !OFFICE_OUTPUT_FORMATS.includes(targetFormat as OfficeTargetFormat)
        ) {
          throw GatewayError.invalidParams(
            `targetFormat 必须为 ${OFFICE_OUTPUT_FORMATS.join(' / ')} 之一`
          );
        }
        const input: OfficeConvertInput = {
          ...base,
          targetFormat: targetFormat as OfficeTargetFormat,
          sofficePath: typeof p.sofficePath === 'string' && p.sofficePath.trim() ? p.sofficePath.trim() : undefined,
          timeoutMs: typeof p.timeoutMs === 'number' ? p.timeoutMs : undefined,
        };
        return await resolveService().convert(input);
      } catch (e) {
        throw mapOfficeError(e);
      }
    },

    /** 结构化检视：文档标题/段落、多工作表（Calc 公式求值）、幻灯片标题/要点 */
    inspect: async (p) => {
      try {
        const base = requireInputFile(p);
        const input: OfficeInspectInput = {
          ...base,
          sofficePath: typeof p.sofficePath === 'string' && p.sofficePath.trim() ? p.sofficePath.trim() : undefined,
          timeoutMs: typeof p.timeoutMs === 'number' ? p.timeoutMs : undefined,
        };
        return await resolveService().inspect(input);
      } catch (e) {
        throw mapOfficeError(e);
      }
    },

    /** 高保真预览：LibreOffice 渲染 HTML / PDF */
    renderPreview: async (p) => {
      try {
        const base = requireInputFile(p);
        if (p.format !== undefined && p.format !== 'html' && p.format !== 'pdf') {
          throw GatewayError.invalidParams('`format` 仅支持 html / pdf');
        }
        const input: OfficeRenderPreviewInput = {
          ...base,
          format: p.format,
          sofficePath: typeof p.sofficePath === 'string' && p.sofficePath.trim() ? p.sofficePath.trim() : undefined,
          timeoutMs: typeof p.timeoutMs === 'number' ? p.timeoutMs : undefined,
        };
        return await resolveService().renderPreview(input);
      } catch (e) {
        throw mapOfficeError(e);
      }
    },

    /** 纯 JS 结构化解析（零 LibreOffice 依赖），可选同步索引至 Pointer Kernel */
    parseDocument: async (p) => {
      try {
        const filePath =
          typeof p.filePath === 'string'
            ? p.filePath
            : typeof p.path === 'string'
              ? p.path
              : undefined;
        const contentBase64 = typeof p.contentBase64 === 'string' ? p.contentBase64 : undefined;
        const fileName = typeof p.fileName === 'string' ? p.fileName : undefined;
        if (p.indexToPointers !== undefined && typeof p.indexToPointers !== 'boolean') {
          throw GatewayError.invalidParams('`indexToPointers` 必须为布尔值');
        }
        return resolveService().parseDocument({
          filePath,
          contentBase64,
          fileName,
          indexToPointers: p.indexToPointers === true,
        });
      } catch (e) {
        throw mapOfficeError(e);
      }
    },

    /** 将 Office 文档及章节/工作表/幻灯片注册为 Pointer Kernel `office.doc` 与 `decompose` 子图 */
    indexToPointers: async (p) => {
      try {
        const filePath =
          typeof p.filePath === 'string'
            ? p.filePath
            : typeof p.path === 'string'
              ? p.path
              : '';
        if (!filePath.trim()) {
          throw GatewayError.invalidParams('`filePath` 必须为非空字符串');
        }
        const contentBase64 = typeof p.contentBase64 === 'string' ? p.contentBase64 : undefined;
        const fileName = typeof p.fileName === 'string' ? p.fileName : undefined;
        return resolveService().indexToPointers({
          filePath,
          contentBase64,
          fileName,
        });
      } catch (e) {
        throw mapOfficeError(e);
      }
    },
  });
}
