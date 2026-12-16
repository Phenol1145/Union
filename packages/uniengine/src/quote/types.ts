/**
 * Quote Subengine — 文献、摘录与引用溯源领域类型定义
 *
 * 对照 DESCRIPTION.md §3.1 (For Human: quote subengine)：
 * 所有结构化论文与摘录实体均通过 Pointer Kernel（`quote.paper` / `quote.excerpt`）
 * 统一寻址与 compose/decompose 抽象，实现跨 map / card / office Subengine 的原生复用。
 */
import type { DecomposeResult, PointerNode } from '../kernels/index.js';

export const QUOTE_PAPER_KIND = 'quote.paper' as const;
export const QUOTE_EXCERPT_KIND = 'quote.excerpt' as const;

export const QUOTE_CITATION_STYLES = [
  'bibtex',
  'apa',
  'ieee',
  'mla',
  'chicago',
  'gbt7714',
] as const;

export type QuoteCitationStyle = (typeof QUOTE_CITATION_STYLES)[number];

/** 标准化论文输入载荷（兼容 Crossref / arXiv 解析结果与外部手动/Zotero 录入） */
export interface QuotePaperInput {
  title: string;
  authors?: string[];
  year?: number | string;
  venue?: string;
  itemType?: string;
  doi?: string;
  arxivId?: string;
  url?: string;
  pdfUrl?: string;
  abstract?: string;
  citeKey?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  date?: string;
  tags?: string[];
  /** 可选外部来源键（如 Zotero item key），自动绑定 unipapers://<sourceKey> 别名 */
  sourceKey?: string;
  /** 可选额外外部 URI 别名 */
  aliases?: string[];
  /** 可选扩展字段 */
  extra?: Record<string, unknown>;
}

/** 归一化后的论文元数据（持久化于 quote.paper PointerNode.props） */
export interface NormalizedQuotePaper {
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  itemType: string;
  doi?: string;
  arxivId?: string;
  url?: string;
  pdfUrl?: string;
  abstract?: string;
  citeKey: string;
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  date?: string;
  tags: string[];
  sourceKey?: string;
  extra?: Record<string, unknown>;
}

/** upsertPaper 返回记录 */
export interface QuotePaperRecord {
  id: string;
  kind: typeof QUOTE_PAPER_KIND;
  label: string;
  aliases: string[];
  paper: NormalizedQuotePaper;
  node: PointerNode;
  created: boolean;
}

/** 摘录原子节点视图（quote.excerpt） */
export interface QuoteExcerptRecord {
  id: string;
  kind: typeof QUOTE_EXCERPT_KIND;
  label: string;
  paperId: string;
  paperTitle: string;
  citeKey?: string;
  quoteText: string;
  note?: string;
  page?: string;
  color?: string;
  tags: string[];
  locator?: string;
  aliases: string[];
  createdAt: number;
  updatedAt: number;
  node: PointerNode;
}

/** createExcerpt 输入 */
export interface CreateExcerptInput {
  paper?: QuotePaperInput;
  paperIdOrAlias?: string;
  quoteText: string;
  note?: string;
  page?: string | number;
  color?: string;
  tags?: string[];
  alias?: string;
  aliases?: string[];
  locator?: string;
  extra?: Record<string, unknown>;
}

/** createExcerpt 返回值（论文节点 + 新摘录原子节点，已完成 compose 归属） */
export interface CreateExcerptResult {
  paper: QuotePaperRecord;
  excerpt: QuoteExcerptRecord;
}

/** getPaper 返回值（经 PointerKernel.decompose(id, { depth: 1 }) 展开全部摘录） */
export interface QuotePaperDetail extends QuotePaperRecord {
  excerpts: QuoteExcerptRecord[];
  excerptCount: number;
  decomposed: DecomposeResult;
}

/** listExcerpts 检索参数 */
export interface ListExcerptsOptions {
  paperIdOrAlias?: string;
  query?: string;
  limit?: number;
}

/** formatCitation 返回值 */
export interface FormatCitationResult {
  style: QuoteCitationStyle;
  citeKey: string;
  text: string;
}

/** exportBibtex 参数 */
export interface ExportBibtexOptions {
  /** 可选论文 Pointer ID 或别名列表；省略时导出全部已索引论文 */
  paperIds?: string[];
  /** 可选 Vault 相对路径（如 references.bib）；指定时经 Vault Kernel 原子落盘 */
  targetVaultPath?: string;
}

/** exportBibtex 返回值 */
export interface ExportBibtexResult {
  bibtex: string;
  count: number;
  paperIds: string[];
  writtenPath?: string;
  contentHash?: string;
}

/** health 统计返回值 */
export interface QuoteHealthResult {
  ok: boolean;
  paperCount: number;
  excerptCount: number;
  supportedStyles: QuoteCitationStyle[];
}
