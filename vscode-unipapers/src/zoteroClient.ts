import * as http from 'http';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import { URL } from 'url';
import { ZoteroItem } from './types';

export function expandHome(filePath: string): string {
  if (!filePath) {
    return filePath;
  }
  if (filePath === '~') {
    return os.homedir();
  }
  if (filePath.startsWith('~/')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function httpGetRaw(fullUrl: string, timeoutMs = 1500): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(fullUrl);
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request(
      parsed,
      {
        method: 'GET',
        headers: { 'User-Agent': 'VSCode-UniPapers/1.3' },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out: GET ${fullUrl}`));
    });
    req.on('error', reject);
    req.end();
  });
}

export interface ZoteroClientOptions {
  baseUrl?: string;
  zoteroDataDir?: string;
}

/**
 * 轻量只读 Zotero Local API 客户端：
 * 仅用于当打开位于 zoteroDataDir/storage/<key>/ 下的 PDF 时尝试只读合并已有批注；
 * Zotero 离线或超时时一律静默忽略，绝不阻断 PDF 打开或批注流程。
 */
export class ZoteroClient {
  private baseUrl: string;
  private zoteroDataDir: string;

  constructor(opts: ZoteroClientOptions = {}) {
    this.baseUrl = (opts.baseUrl || 'http://localhost:23119').replace(/\/+$/, '');
    this.zoteroDataDir = expandHome(opts.zoteroDataDir || '~/Zotero');
  }

  public updateConfig(opts: ZoteroClientOptions): void {
    if (opts.baseUrl) {
      this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    }
    if (opts.zoteroDataDir) {
      this.zoteroDataDir = expandHome(opts.zoteroDataDir);
    }
  }

  public getStorageDir(): string {
    return path.join(this.zoteroDataDir, 'storage');
  }

  public detectAttachmentKeyFromPath(pdfFilePath: string): string | undefined {
    const normalized = path.resolve(pdfFilePath);
    const storageRoot = path.resolve(this.getStorageDir());
    if (normalized.startsWith(storageRoot + path.sep)) {
      const rel = path.relative(storageRoot, normalized);
      const key = rel.split(path.sep)[0];
      if (key && /^[A-Z0-9]{8}$/.test(key)) {
        return key;
      }
    }
    return undefined;
  }

  public async getAttachmentAnnotationsReadOnly(
    attachmentKey: string,
    timeoutMs = 1500
  ): Promise<ZoteroItem[]> {
    const res = await httpGetRaw(
      `${this.baseUrl}/api/users/0/items/${encodeURIComponent(attachmentKey)}/children?itemType=annotation&limit=500`,
      timeoutMs
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Zotero API HTTP ${res.status}`);
    }
    const parsed = JSON.parse(res.body.toString('utf-8')) as ZoteroItem[];
    return Array.isArray(parsed)
      ? parsed.sort((a, b) =>
          String(a.data.annotationSortIndex || '').localeCompare(
            String(b.data.annotationSortIndex || '')
          )
        )
      : [];
  }
}
