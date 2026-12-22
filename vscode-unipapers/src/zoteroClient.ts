import type { GatewayRemoteClient } from '@uni/gateway-client';
import * as os from 'os';
import * as path from 'path';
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

export interface ZoteroClientOptions {
  /** Legacy setting only. The extension never selects a network destination. */
  baseUrl?: string;
  zoteroDataDir?: string;
  getGateway?: () => Pick<GatewayRemoteClient, 'call'>;
  onUnavailable?: () => void;
}

/** Detect local attachment IDs. Only the gateway may request an approved network read. */
export class ZoteroClient {
  private zoteroDataDir: string;

  constructor(private readonly opts: ZoteroClientOptions = {}) {
    this.zoteroDataDir = expandHome(opts.zoteroDataDir || '~/Zotero');
  }

  public updateConfig(opts: ZoteroClientOptions): void {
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
    _timeoutMs = 1500
  ): Promise<ZoteroItem[]> {
    if (!/^[A-Z0-9]{8}$/.test(attachmentKey)) throw new Error('无效的 Zotero 附件标识');
    try {
      const result = await this.opts.getGateway?.().call<ZoteroItem[]>('dataset', 'zoteroAnnotations', { attachmentKey });
      if (!Array.isArray(result)) throw new Error('invalid response');
      return result.sort((a, b) =>
        String(a.data.annotationSortIndex || '').localeCompare(String(b.data.annotationSortIndex || ''))
      );
    } catch {
      this.opts.onUnavailable?.();
      throw new Error('Zotero 批注读取不可用，请检查 UniGateway 与 UniFlowEngine 授权。');
    }
  }
}
