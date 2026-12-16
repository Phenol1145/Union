import { DatasetCategory, DatasetItem } from '../core/types.js';
import { assertDatasetItem, validateDatasetItem } from '../core/validator.js';
import { computeContentHash } from '../core/hash.js';
import { IVaultFileSystem, VAULT_PATHS, WatcherSubscription } from '../fs/types.js';
import { normalizeVaultPath } from '../fs/pathUtils.js';
import { BacklinkRegistry, HostTarget } from '../protocol/backlinks.js';
import { parseDatasetUri } from '../protocol/uri.js';
import { ResolvedSliceResult, resolveReferenceSlice } from '../protocol/resolver.js';
import { DatasetEvent, IDatasetEventGateway } from './types.js';
import { WriteSuppressor } from './suppressor.js';
import { KeyedDebouncer } from './debouncer.js';
import { MemoryEventGateway } from './gateway.js';

export interface DatasetHubOptions {
  fs: IVaultFileSystem;
  sessionId?: string;
  gateway?: IDatasetEventGateway;
  backlinks?: BacklinkRegistry;
  suppressor?: WriteSuppressor;
  debouncer?: KeyedDebouncer;
}

export class DatasetHub {
  public readonly fs: IVaultFileSystem;
  public readonly sessionId: string;
  public readonly backlinks: BacklinkRegistry;
  public readonly suppressor: WriteSuppressor;
  public readonly debouncer: KeyedDebouncer;
  public readonly gateway: IDatasetEventGateway;

  private fsSubscription?: WatcherSubscription;
  private gatewaySubscription?: { dispose(): void };

  private changeListeners = new Set<(event: DatasetEvent) => void>();
  private invalidationListeners = new Set<(host: HostTarget, uri: string) => void>();

  constructor(options: DatasetHubOptions) {
    this.fs = options.fs;
    this.sessionId = options.sessionId || `session_${Math.random().toString(36).slice(2)}_${Date.now()}`;
    this.backlinks = options.backlinks || new BacklinkRegistry();
    this.suppressor = options.suppressor || new WriteSuppressor();
    this.debouncer = options.debouncer || new KeyedDebouncer();
    this.gateway = options.gateway || new MemoryEventGateway();

    this.initListeners();
  }

  private initListeners(): void {
    // 1. Subscribe to Gateway events (cross-software/cross-tab updates)
    this.gatewaySubscription = this.gateway.subscribe((event) => {
      // Filter out our own broadcasts
      if (event.sourceId === this.sessionId) return;
      this.dispatchInternalEvent(event);
    });

    // 2. Subscribe to local FileSystem watcher
    this.fsSubscription = this.fs.watch('**', async (filePath, changeType) => {
      const parsed = VAULT_PATHS.parseDatasetFile(filePath);
      if (!parsed) return;

      const norm = normalizeVaultPath(filePath);

      if (changeType === 'deleted') {
        const event: DatasetEvent = {
          type: 'dataset:deleted',
          category: parsed.category,
          id: parsed.id,
          version: 0,
          contentHash: '',
          sourceId: this.sessionId,
          timestamp: Date.now(),
        };
        this.dispatchInternalEvent(event);
        return;
      }

      // Read file content and check write suppression
      try {
        const text = await this.fs.readText(norm);
        const hash = computeContentHash(text);

        // Echo check: If this was written by ourselves, suppress it!
        if (this.suppressor.isSuppressed(norm, hash)) {
          return;
        }

        const parsedJson = JSON.parse(text) as unknown;
        const validation = validateDatasetItem(parsedJson);
        if (!validation.valid) {
          console.warn(`[DatasetHub] Invalid dataset item in file ${norm}`);
          return;
        }

        const item = parsedJson as DatasetItem;
        const event: DatasetEvent = {
          type: changeType === 'created' ? 'dataset:created' : 'dataset:updated',
          category: item.meta.category,
          id: item.meta.id,
          version: item.meta.version,
          contentHash: hash,
          sourceId: this.sessionId,
          timestamp: Date.now(),
        };

        // Broadcast to other sessions/tabs
        this.gateway.broadcast(event);
        this.dispatchInternalEvent(event);
      } catch {
        // File may be locked or midway in writing
      }
    });
  }

  private dispatchInternalEvent(event: DatasetEvent): void {
    // Notify change listeners
    for (const listener of this.changeListeners) {
      try {
        listener(event);
      } catch (e) {
        console.error('[DatasetHub] Change listener error:', e);
      }
    }

    // Invalidate affected backlinks
    const affectedHosts = this.backlinks.getAffectedHosts(event.category, event.id);
    if (affectedHosts.length > 0) {
      const uri = `unidataset://${event.category}/${event.id}`;
      for (const host of affectedHosts) {
        for (const listener of this.invalidationListeners) {
          try {
            listener(host, uri);
          } catch (e) {
            console.error('[DatasetHub] Invalidation listener error:', e);
          }
        }
      }
    }
  }

  public async loadDataset<T extends DatasetCategory = DatasetCategory>(
    category: T,
    id: string
  ): Promise<DatasetItem<T> | null> {
    const filePath = VAULT_PATHS.datasetFile(category, id);
    if (!(await this.fs.exists(filePath))) {
      return null;
    }
    const text = await this.fs.readText(filePath);
    const parsed = JSON.parse(text) as unknown;
    assertDatasetItem<T>(parsed);
    return parsed;
  }

  public async saveDataset(item: DatasetItem, options?: { debounceMs?: number }): Promise<void> {
    assertDatasetItem(item);

    const runSave = async () => {
      const filePath = VAULT_PATHS.datasetFile(item.meta.category, item.meta.id);
      const jsonStr = JSON.stringify(item, null, 2);
      const hash = computeContentHash(jsonStr);

      // Record in-flight write for echo suppression
      this.suppressor.recordWrite(filePath, hash);

      // Write to storage
      await this.fs.writeText(filePath, jsonStr);

      // Broadcast event
      const event: DatasetEvent = {
        type: 'dataset:updated',
        category: item.meta.category,
        id: item.meta.id,
        version: item.meta.version,
        contentHash: hash,
        sourceId: this.sessionId,
        timestamp: Date.now(),
      };
      this.gateway.broadcast(event);
      this.dispatchInternalEvent(event);
    };

    if (options?.debounceMs && options.debounceMs > 0) {
      const key = `${item.meta.category}/${item.meta.id}`;
      return await this.debouncer.debounce(key, runSave, options.debounceMs);
    } else {
      return await runSave();
    }
  }

  public async deleteDataset(category: DatasetCategory, id: string): Promise<void> {
    const filePath = VAULT_PATHS.datasetFile(category, id);
    if (await this.fs.exists(filePath)) {
      await this.fs.deleteFile(filePath);
    }
    const event: DatasetEvent = {
      type: 'dataset:deleted',
      category,
      id,
      version: 0,
      contentHash: '',
      sourceId: this.sessionId,
      timestamp: Date.now(),
    };
    this.gateway.broadcast(event);
    this.dispatchInternalEvent(event);
  }

  public async resolve(uri: string): Promise<ResolvedSliceResult> {
    const ref = parseDatasetUri(uri);
    if (!ref) {
      return {
        status: 'not-found',
        meta: {
          id: '',
          category: 'docs',
          title: '',
          version: 0,
          createdAt: 0,
          updatedAt: 0,
          schemaVersion: '1.0.0',
        },
      };
    }

    const item = await this.loadDataset(ref.category, ref.id);
    if (!item) {
      return {
        status: 'not-found',
        selector: ref.parsedFragment,
        meta: {
          id: ref.id,
          category: ref.category,
          title: '',
          version: 0,
          createdAt: 0,
          updatedAt: 0,
          schemaVersion: '1.0.0',
        },
      };
    }

    return resolveReferenceSlice(item, ref.parsedFragment);
  }

  public async bindReference(host: HostTarget, uri: string): Promise<ResolvedSliceResult> {
    const ref = parseDatasetUri(uri);
    if (!ref) {
      throw new Error(`Invalid unidataset URI: ${uri}`);
    }

    // Register in backlink registry
    this.backlinks.register(host, ref.category, ref.id);

    // Resolve initial slice
    return await this.resolve(uri);
  }

  public unbindReference(host: HostTarget, uri?: string): void {
    if (uri) {
      const ref = parseDatasetUri(uri);
      if (ref) {
        this.backlinks.unregister(host, ref.category, ref.id);
      }
    } else {
      this.backlinks.unregister(host);
    }
  }

  public onDatasetChanged(handler: (event: DatasetEvent) => void): { dispose(): void } {
    this.changeListeners.add(handler);
    return {
      dispose: () => {
        this.changeListeners.delete(handler);
      },
    };
  }

  public onReferenceInvalidated(
    handler: (host: HostTarget, uri: string) => void
  ): { dispose(): void } {
    this.invalidationListeners.add(handler);
    return {
      dispose: () => {
        this.invalidationListeners.delete(handler);
      },
    };
  }

  public dispose(): void {
    this.fsSubscription?.dispose();
    this.gatewaySubscription?.dispose();
    this.changeListeners.clear();
    this.invalidationListeners.clear();
    this.suppressor.clear();
    this.debouncer.clear();
    this.backlinks.clear();
  }
}
