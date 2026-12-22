import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import {
  GatewayRemoteClient,
  type CreateExcerptInput,
  type CreateExcerptResult,
  type FormatCitationResult,
  type QuoteCitationStyle,
  type QuotePaperInput,
  type QuotePaperRecord,
} from '@uni/gateway-client';
import type { ZoteroItem } from './types';

/**
 * UniGateway 网关客户端与 Quote Subengine 摘录桥接（薄客户端）
 *
 * - `materials.*`：PDF 批注持久化、列表、删除与 Product 区批注产物导出
 * - `quote.*`（Quote Subengine）：摘录 Pointer 沉淀与学术引用格式化回退
 * - 配置：unipapers.serverUrl，缺省回落 unimap.serverUrl；均未配置时自动发现活跃实例
 */

const CLIENT_ID = `vscode-unipapers-${crypto.randomUUID().slice(0, 8)}`;

let client: GatewayRemoteClient | null = null;

export function serverUrlFromConfig(): string {
  const own = vscode.workspace.getConfiguration('unipapers').get<string>('serverUrl');
  const trimmed = (own ?? '').trim();
  if (trimmed) return trimmed;
  const shared = vscode.workspace.getConfiguration('unimap').get<string>('serverUrl');
  return (shared ?? '').trim() || 'auto';
}

export function gatewayClient(): GatewayRemoteClient {
  if (!client) {
    client = new GatewayRemoteClient({ serverUrl: serverUrlFromConfig(), client: CLIENT_ID });
  }
  return client;
}

export function resetGatewayClient(): GatewayRemoteClient {
  client?.dispose();
  client = null;
  return gatewayClient();
}

/** 将 ZoteroItem 转换为 QuoteSubengine 标准化 QuotePaperInput */
export function zoteroItemToQuotePaper(item: ZoteroItem): QuotePaperInput {
  const data = item.data;
  const authors = (data.creators ?? [])
    .map((c) => {
      if (c.name?.trim()) return c.name.trim();
      return [c.firstName?.trim(), c.lastName?.trim()].filter(Boolean).join(' ');
    })
    .filter(Boolean);

  const rawDate = String(item.meta?.parsedDate || data.date || '');
  const yearMatch = rawDate.match(/\d{4}/);
  const year = yearMatch ? Number(yearMatch[0]) : undefined;

  const extraStr = String(data.extra || '');
  const archiveId = String((data as Record<string, unknown>).archiveID || '');
  const arxivMatch =
    archiveId.match(/arXiv:\s*([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/[0-9]{7}(?:v\d+)?)/i) ||
    extraStr.match(/arXiv:\s*([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/[0-9]{7}(?:v\d+)?)/i) ||
    String(data.url || '').match(
      /arxiv\.org\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/[0-9]{7}(?:v\d+)?)/i
    );

  const venue =
    data.publicationTitle?.trim() ||
    data.proceedingsTitle?.trim() ||
    data.bookTitle?.trim() ||
    undefined;

  const tags = (data.tags ?? [])
    .map((t) => (typeof t === 'string' ? t : t.tag))
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0);

  return {
    title: data.title?.trim() || '未命名文献',
    authors,
    year,
    venue,
    itemType: data.itemType || 'journalArticle',
    doi: data.DOI?.trim() || undefined,
    arxivId: arxivMatch ? arxivMatch[1].replace(/\.pdf$/i, '') : undefined,
    url: data.url?.trim() || undefined,
    abstract: data.abstractNote?.trim() || undefined,
    volume: typeof data.volume === 'string' ? data.volume : undefined,
    issue: typeof data.issue === 'string' ? data.issue : undefined,
    pages: typeof data.pages === 'string' ? data.pages : undefined,
    publisher: data.publisher?.trim() || undefined,
    date: data.date?.trim() || undefined,
    tags,
    sourceKey: item.key,
  };
}

/** 经 UniDataEngine Quote Subengine 创建摘录并 compose 到论文 Pointer 下（离线时返回 null） */
export async function createExcerptViaQuote(
  input: CreateExcerptInput
): Promise<CreateExcerptResult | null> {
  try {
    const quote = gatewayClient().quote;
    if (!quote || typeof quote.createExcerpt !== 'function') return null;
    return await quote.createExcerpt(input);
  } catch {
    return null;
  }
}

/** 经 UniDataEngine Quote Subengine 幂等注册论文节点到 Pointer Kernel（离线时返回 null） */
export async function upsertPaperViaQuote(
  paper: QuotePaperInput
): Promise<QuotePaperRecord | null> {
  try {
    const quote = gatewayClient().quote;
    if (!quote || typeof quote.upsertPaper !== 'function') return null;
    return await quote.upsertPaper({ paper });
  } catch {
    return null;
  }
}

/** 经 UniDataEngine Quote Subengine 格式化单条引用（离线时返回 null） */
export async function formatCitationViaQuote(
  paper: QuotePaperInput,
  style: QuoteCitationStyle
): Promise<FormatCitationResult | null> {
  try {
    const quote = gatewayClient().quote;
    if (!quote || typeof quote.formatCitation !== 'function') return null;
    return await quote.formatCitation({ paper, style });
  } catch {
    return null;
  }
}
