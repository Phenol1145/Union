/**
 * UniGateway Graceful Shutdown, Auto-Save Flush & Session Restore Snapshot Service
 *
 * Responsibilities:
 * - Track live open VSCode plugin panel descriptors in memory and persist atomically
 *   to `<stateDir>/session-restore.json` (where stateDir = UNI_STATE_DIR || ~/.union).
 * - Orchestrate `system.prepareShutdown`:
 *     1. Best-effort UniManager `.umpp` profile sync
 *     2. Best-effort TableDB `.ustd` & GraphDB `.usgd` file sync
 *     3. Best-effort SQLite `PRAGMA wal_checkpoint(TRUNCATE)` on DbKernel
 *     4. Persist session restore snapshot with `pendingRestore: true`
 *     5. Broadcast `{ type: 'system.shutdown-prepare', reason, savedAt, pageCount, ts }`
 *     6. Return structured flush & snapshot summary
 * - Expose `system.protocolInfo` for UniConsole's Connection Protocol Reference Table.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { syncDatasetDbFiles } from '../dataset/index.js';
import type { UniGateway } from './index.js';
import { GatewayError } from './index.js';
import { getGatewayIdentity, type GatewayIdentity } from './identity.js';

export const SESSION_RESTORE_FILENAME = 'session-restore.json';
export const DEFAULT_SERVER_HOST = '127.0.0.1';
export const DEFAULT_SERVER_PORT = 47290;
export const DEFAULT_SERVER_URL = `http://${DEFAULT_SERVER_HOST}:${DEFAULT_SERVER_PORT}`;

export interface OpenPageDescriptor {
  id: string;
  plugin: string;
  viewType: string;
  command: string;
  args?: unknown[];
  title?: string;
  key?: string;
  updatedAt: number;
}

export interface OpenPageInput {
  id?: string;
  plugin?: string;
  viewType?: string;
  command?: string;
  args?: unknown[];
  title?: string;
  key?: string;
  updatedAt?: number;
}

export interface SessionRestoreSnapshot {
  version: 1;
  savedAt: string;
  reason: string;
  vaultRoot: string | null;
  pages: OpenPageDescriptor[];
  pendingRestore: boolean;
}

export interface RegisterPageResult {
  ok: true;
  page: OpenPageDescriptor;
  pageCount: number;
  snapshot: SessionRestoreSnapshot;
}

export interface UnregisterPageResult {
  ok: true;
  id: string;
  removed: boolean;
  pageCount: number;
  snapshot: SessionRestoreSnapshot;
}

export interface AckSessionRestoreResult {
  ok: true;
  pendingRestore: false;
  snapshot: SessionRestoreSnapshot | null;
}

export interface PrepareShutdownFlushed {
  profilesSynced: boolean;
  dbFilesSynced: boolean;
  walCheckpointed: boolean;
}

export interface PrepareShutdownResult {
  ok: true;
  savedAt: string;
  flushed: PrepareShutdownFlushed;
  snapshot: SessionRestoreSnapshot;
}

export interface ProtocolFileFormatSpec {
  ext: string;
  plugin: string;
  role: string;
}

export interface SystemProtocolInfo extends GatewayIdentity {
  serverUrl: string;
  rpcUrl: string;
  wsUrl: string;
  healthUrl: string;
  methodCount: number;
  vaultRoot: string | null;
  workspaceRoot: string | null;
  materialsRoot: string | null;
  productRoot: string | null;
  stateDir: string;
  sessionRestorePath: string;
  discoveryOrder: string[];
  supportedExtensions: string[];
  fileFormats: ProtocolFileFormatSpec[];
  ts: number;
}

export const PROTOCOL_FILE_FORMATS: ProtocolFileFormatSpec[] = [
  { ext: '.um', plugin: 'unimap', role: 'UniMap structured mindmap document (DSL / JSON)' },
  { ext: '.umt', plugin: 'unidit', role: 'UniMap Types schema definition sidecar' },
  { ext: '.ud', plugin: 'unidit', role: 'UniDit sidecar binding document' },
  { ext: '.udc', plugin: 'unidit', role: 'UniDit cluster projection export' },
  { ext: '.umpp', plugin: 'unimanager', role: 'UniManager project profile artifact' },
  { ext: '.usv', plugin: 'unistorage', role: 'UniStorage base view definition' },
  { ext: '.ustd', plugin: 'unidataset', role: 'UniDataset TableDB file artifact' },
  { ext: '.usgd', plugin: 'unidataset', role: 'UniDataset GraphDB file artifact' },
  { ext: '.uswl', plugin: 'unisearch', role: 'UniSearch web/literature list artifact' },
  { ext: '.uat', plugin: 'unicards', role: 'UniAnki card template artifact' },
  { ext: '.uap', plugin: 'unicards', role: 'UniAnki deck package artifact' },
];

export const SUPPORTED_FILE_EXTENSIONS: string[] = PROTOCOL_FILE_FORMATS.map((f) => f.ext);

export const DISCOVERY_ORDER: string[] = [
  'explicit serverUrl option',
  'UNI_SERVER_URL environment variable',
  '~/.union/active-server.json (health-probed with self-healing)',
  '~/.union/instances/<pid>.json scan',
  `default fallback ${DEFAULT_SERVER_URL}`,
];

/** Resolve Union state directory (`UNI_STATE_DIR` override or `~/.union`). */
export function resolveSessionStateDir(override?: string): string {
  const explicit = override?.trim();
  if (explicit) return path.resolve(explicit);
  const envDir = process.env.UNI_STATE_DIR?.trim();
  if (envDir) return path.resolve(envDir);
  return path.join(os.homedir(), '.union');
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const content = `${JSON.stringify(data, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as T;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function normalizePageDescriptor(input: OpenPageInput): OpenPageDescriptor {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw GatewayError.invalidParams('page descriptor must be an object');
  }
  const viewType = typeof input.viewType === 'string' ? input.viewType.trim() : '';
  const command = typeof input.command === 'string' ? input.command.trim() : '';
  const plugin = typeof input.plugin === 'string' && input.plugin.trim() ? input.plugin.trim() : 'unknown';
  const key = typeof input.key === 'string' && input.key.trim() ? input.key.trim() : undefined;
  const rawId = typeof input.id === 'string' ? input.id.trim() : '';
  const id =
    rawId ||
    (viewType && key
      ? `${viewType}:${key}`
      : viewType && command
        ? `${plugin}:${viewType}:${command}`
        : '');
  if (!id) {
    throw GatewayError.invalidParams('page descriptor requires `id` or (`viewType` + `key`/`command`)');
  }
  if (!viewType && !command) {
    throw GatewayError.invalidParams('page descriptor requires `viewType` or `command`');
  }
  const updatedAt =
    typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
      ? input.updatedAt
      : Date.now();
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : undefined;
  const args = Array.isArray(input.args) ? input.args : undefined;

  return {
    id,
    plugin,
    viewType: viewType || command,
    command: command || viewType,
    ...(args !== undefined ? { args } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(key !== undefined ? { key } : {}),
    updatedAt,
  };
}

export interface SessionRestoreServiceOptions {
  stateDir?: string;
}

/**
 * Manages live open plugin pages, atomic snapshot persistence, graceful shutdown flush,
 * and protocol metadata reporting for UniGateway.
 */
export class SessionRestoreService {
  private readonly gateway: UniGateway;
  private readonly stateDirOverride?: string;
  private readonly livePages = new Map<string, OpenPageDescriptor>();

  constructor(gateway: UniGateway, options: SessionRestoreServiceOptions = {}) {
    this.gateway = gateway;
    this.stateDirOverride = options.stateDir;
  }

  public getStateDir(): string {
    return resolveSessionStateDir(this.stateDirOverride);
  }

  public getSnapshotPath(): string {
    return path.join(this.getStateDir(), SESSION_RESTORE_FILENAME);
  }

  private getCurrentVaultRoot(): string | null {
    return this.gateway.services.vault?.root ?? this.gateway.services.workspaceRoot ?? null;
  }

  public listLivePages(): OpenPageDescriptor[] {
    return Array.from(this.livePages.values()).sort((a, b) => a.updatedAt - b.updatedAt);
  }

  /**
   * Register or update an open panel descriptor.
   * Deduplicates by `id` as well as `(viewType + key)` when `key` is present,
   * then persists atomically to `<stateDir>/session-restore.json`.
   */
  public registerOpenPage(input: OpenPageInput): RegisterPageResult {
    const page = normalizePageDescriptor(input);

    // Deduplicate by (viewType + key) if another id holds the same logical key
    if (page.key) {
      for (const [existingId, existing] of this.livePages.entries()) {
        if (existingId !== page.id && existing.viewType === page.viewType && existing.key === page.key) {
          this.livePages.delete(existingId);
        }
      }
    }

    this.livePages.set(page.id, page);
    const existing = this.getSnapshot();
    const snapshot: SessionRestoreSnapshot = {
      version: 1,
      savedAt: new Date().toISOString(),
      reason: 'page-register',
      vaultRoot: this.getCurrentVaultRoot(),
      pages: this.listLivePages(),
      pendingRestore: existing?.pendingRestore ?? false,
    };
    writeJsonAtomic(this.getSnapshotPath(), snapshot);
    return {
      ok: true,
      page,
      pageCount: this.livePages.size,
      snapshot,
    };
  }

  /**
   * Unregister a closed panel descriptor by `id` (or `viewType:key`) and persist atomically.
   */
  public unregisterOpenPage(id: string): UnregisterPageResult {
    const cleanId = id.trim();
    if (!cleanId) {
      throw GatewayError.invalidParams('parameter `id` must be a non-empty string');
    }

    let removed = this.livePages.delete(cleanId);
    if (!removed) {
      for (const [existingId, existing] of this.livePages.entries()) {
        if (existing.key && `${existing.viewType}:${existing.key}` === cleanId) {
          this.livePages.delete(existingId);
          removed = true;
          break;
        }
      }
    }

    const existing = this.getSnapshot();
    const snapshot: SessionRestoreSnapshot = {
      version: 1,
      savedAt: new Date().toISOString(),
      reason: 'page-unregister',
      vaultRoot: this.getCurrentVaultRoot(),
      pages: this.listLivePages(),
      pendingRestore: existing?.pendingRestore ?? false,
    };
    writeJsonAtomic(this.getSnapshotPath(), snapshot);
    return {
      ok: true,
      id: cleanId,
      removed,
      pageCount: this.livePages.size,
      snapshot,
    };
  }

  /**
   * Persist explicit or current live open pages to `<stateDir>/session-restore.json`
   * with `pendingRestore: true`.
   */
  public saveSnapshot(pages?: OpenPageInput[], reason = 'manual'): SessionRestoreSnapshot {
    let resolvedPages: OpenPageDescriptor[];
    if (Array.isArray(pages)) {
      const deduped = new Map<string, OpenPageDescriptor>();
      const byViewKey = new Map<string, string>();
      for (const raw of pages) {
        const normalized = normalizePageDescriptor(raw);
        if (normalized.key) {
          const composite = `${normalized.viewType}\0${normalized.key}`;
          const prevId = byViewKey.get(composite);
          if (prevId && prevId !== normalized.id) {
            deduped.delete(prevId);
          }
          byViewKey.set(composite, normalized.id);
        }
        deduped.set(normalized.id, normalized);
      }
      resolvedPages = Array.from(deduped.values()).sort((a, b) => a.updatedAt - b.updatedAt);
    } else {
      resolvedPages = this.listLivePages();
    }

    const snapshot: SessionRestoreSnapshot = {
      version: 1,
      savedAt: new Date().toISOString(),
      reason: reason.trim() || 'manual',
      vaultRoot: this.getCurrentVaultRoot(),
      pages: resolvedPages,
      pendingRestore: true,
    };
    writeJsonAtomic(this.getSnapshotPath(), snapshot);
    return snapshot;
  }

  /** Read the persisted snapshot from `<stateDir>/session-restore.json`. */
  public getSnapshot(): SessionRestoreSnapshot | null {
    const raw = readJsonSafe<Partial<SessionRestoreSnapshot>>(this.getSnapshotPath());
    if (!raw || raw.version !== 1 || !Array.isArray(raw.pages)) {
      return null;
    }
    return {
      version: 1,
      savedAt:
        typeof raw.savedAt === 'string'
          ? raw.savedAt
          : typeof raw.savedAt === 'number'
            ? new Date(raw.savedAt).toISOString()
            : new Date(0).toISOString(),
      reason: typeof raw.reason === 'string' ? raw.reason : 'unknown',
      vaultRoot: typeof raw.vaultRoot === 'string' ? raw.vaultRoot : null,
      pages: raw.pages.filter(
        (p): p is OpenPageDescriptor =>
          Boolean(p) && typeof p === 'object' && typeof p.id === 'string' && typeof p.command === 'string'
      ),
      pendingRestore: raw.pendingRestore === true,
    };
  }

  /**
   * Acknowledge that VSCode / UniConsole has restored the open pages,
   * flipping `pendingRestore: false` atomically to prevent duplicate restore loops.
   */
  public ackRestore(): AckSessionRestoreResult {
    const existing = this.getSnapshot();
    if (!existing) {
      return {
        ok: true,
        pendingRestore: false,
        snapshot: null,
      };
    }
    const updated: SessionRestoreSnapshot = {
      ...existing,
      pendingRestore: false,
    };
    writeJsonAtomic(this.getSnapshotPath(), updated);
    return {
      ok: true,
      pendingRestore: false,
      snapshot: updated,
    };
  }
}

export function getOrCreateSessionRestoreService(
  gateway: UniGateway,
  options?: SessionRestoreServiceOptions
): SessionRestoreService {
  if (!gateway.services.sessionRestore) {
    gateway.services.sessionRestore = new SessionRestoreService(gateway, options);
  }
  return gateway.services.sessionRestore;
}

/**
 * Execute the full graceful shutdown preparation sequence:
 * 1. Best-effort UniManager `.umpp` profile sync
 * 2. Best-effort TableDB `.ustd` & GraphDB `.usgd` file sync
 * 3. Best-effort SQLite `PRAGMA wal_checkpoint(TRUNCATE)` on DbKernel
 * 4. Persist session restore snapshot with `pendingRestore: true`
 * 5. Broadcast WS event `{ type: 'system.shutdown-prepare', reason, savedAt, pageCount, ts }`
 * 6. Return structured result
 */
export async function executePrepareShutdown(
  gateway: UniGateway,
  options: { reason?: string; pages?: OpenPageInput[] } = {}
): Promise<PrepareShutdownResult> {
  const service = getOrCreateSessionRestoreService(gateway);
  const reason =
    typeof options.reason === 'string' && options.reason.trim()
      ? options.reason.trim()
      : 'shutdown';

  // 1. Best-effort UniManager .umpp profiles sync
  let profilesSynced = false;
  try {
    const manager = gateway.services.manager;
    if (manager && typeof manager.syncProfiles === 'function') {
      manager.syncProfiles();
      profilesSynced = true;
    }
  } catch {
    profilesSynced = false;
  }

  // 2. Best-effort TableDB .ustd & GraphDB .usgd file artifacts sync
  let dbFilesSynced = false;
  try {
    const datasetStore = gateway.services.datasetStore;
    const vaultRoot = gateway.services.vault?.root;
    if (datasetStore) {
      syncDatasetDbFiles(datasetStore, vaultRoot);
      dbFilesSynced = true;
    }
  } catch {
    dbFilesSynced = false;
  }

  // 3. Best-effort SQLite PRAGMA wal_checkpoint(TRUNCATE) on DbKernel
  let walCheckpointed = false;
  try {
    const db = gateway.services.kernels?.db;
    if (db && !db.isClosed()) {
      db.sqlQuery('PRAGMA wal_checkpoint(TRUNCATE)');
      walCheckpointed = true;
    }
  } catch {
    walCheckpointed = false;
  }

  // 4. Persist current or explicit open-pages snapshot with pendingRestore: true
  const snapshot = service.saveSnapshot(options.pages, reason);
  const savedAt = snapshot.savedAt;

  // 5. Broadcast WS event to all connected clients
  gateway.emitGatewayEvent({
    type: 'system.shutdown-prepare',
    reason,
    savedAt,
    pageCount: snapshot.pages.length,
    ts: Date.now(),
  });

  // 6. Return structured result
  return {
    ok: true,
    savedAt,
    flushed: {
      profilesSynced,
      dbFilesSynced,
      walCheckpointed,
    },
    snapshot,
  };
}

/** Build structured connection protocol metadata for UniConsole reference table. */
export function buildSystemProtocolInfo(gateway: UniGateway): SystemProtocolInfo {
  const service = getOrCreateSessionRestoreService(gateway);
  const serverUrl = gateway.services.serverUrl ?? DEFAULT_SERVER_URL;
  const wsUrl =
    gateway.services.wsUrl ??
    `${serverUrl.replace(/^http/i, 'ws').replace(/\/+$/, '')}/ws`;
  const healthUrl = gateway.services.healthUrl ?? `${serverUrl.replace(/\/+$/, '')}/health`;
  const rpcUrl = `${serverUrl.replace(/\/+$/, '')}/rpc`;
  const vaultRoot = gateway.services.vault?.root ?? null;
  const workspaceRoot = gateway.services.workspaceRoot ?? vaultRoot;
  const materialsRoot = gateway.services.materialsRoot ?? null;
  const productRoot =
    gateway.services.productRoot ?? gateway.services.product?.productRoot ?? null;

  return {
    ...getGatewayIdentity(gateway),
    serverUrl,
    rpcUrl,
    wsUrl,
    healthUrl,
    methodCount: gateway.listMethods().length,
    vaultRoot,
    workspaceRoot,
    materialsRoot,
    productRoot,
    stateDir: service.getStateDir(),
    sessionRestorePath: service.getSnapshotPath(),
    discoveryOrder: DISCOVERY_ORDER.slice(),
    supportedExtensions: SUPPORTED_FILE_EXTENSIONS.slice(),
    fileFormats: PROTOCOL_FILE_FORMATS.map((item) => ({ ...item })),
    ts: Date.now(),
  };
}

/**
 * Mount the `system.*` namespace on a UniGateway instance.
 * Idempotent: reuses an existing `gateway.services.sessionRestore` service when present.
 */
export function mountSystemNamespace(gateway: UniGateway): SessionRestoreService {
  const service = getOrCreateSessionRestoreService(gateway);

  gateway.registerNamespace('system', {
    prepareShutdown: async (p) => {
      const reason = typeof p.reason === 'string' ? p.reason : undefined;
      const pages = Array.isArray(p.pages) ? (p.pages as OpenPageInput[]) : undefined;
      return executePrepareShutdown(gateway, { reason, pages });
    },
    registerPage: async (p) => {
      const raw =
        p.page && typeof p.page === 'object' && !Array.isArray(p.page)
          ? (p.page as OpenPageInput)
          : (p as unknown as OpenPageInput);
      return service.registerOpenPage(raw);
    },
    unregisterPage: async (p) => {
      if (typeof p.id !== 'string' || !p.id.trim()) {
        throw GatewayError.invalidParams('parameter `id` must be a non-empty string');
      }
      return service.unregisterOpenPage(p.id);
    },
    getSessionSnapshot: async () => ({
      snapshot: service.getSnapshot(),
      pages: service.listLivePages(),
    }),
    ackSessionRestore: async () => service.ackRestore(),
    protocolInfo: async () => buildSystemProtocolInfo(gateway),
  });

  return service;
}
