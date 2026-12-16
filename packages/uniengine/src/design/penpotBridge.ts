/**
 * UniDesign Penpot 桥接适配器
 *
 * 严格遵循副作用边界：零裸 `node:fs`、零裸 `fetch`。
 * 全部 HTTP 请求一律经 `kernels.web` (`WebKernel`) 受控发出，
 * 配置持久化于 `DbKernel` (`kv_meta`)。
 */
import type { EngineKernels } from '../kernels/index.js';
import { WebKernelError } from '../kernels/index.js';
import type { DesignStore } from './store.js';
import type {
  DesignShapeNode,
  PenpotBridgeConfig,
  PenpotPullInput,
  PenpotPullResult,
  PenpotPushInput,
  PenpotPushResult,
  PenpotStatusResult,
  W3CTokenTree,
} from './types.js';

export const PENPOT_CONFIG_META_KEY = 'design.penpot.config';

interface PenpotShapeLike {
  id?: string;
  name?: string;
  type?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fills?: Array<{ fillColor?: string; fillOpacity?: number }>;
  strokes?: Array<{ strokeColor?: string; strokeWidth?: number }>;
  content?: unknown;
  shapes?: string[];
  componentId?: string;
}

interface PenpotPageLike {
  id?: string;
  name?: string;
  background?: string;
  objects?: Record<string, PenpotShapeLike>;
}

interface PenpotFilePayload {
  id?: string;
  name?: string;
  revn?: number | string;
  teamId?: string;
  data?: {
    pages?: string[];
    pagesIndex?: Record<string, PenpotPageLike>;
    components?: Record<
      string,
      { id?: string; name?: string; objects?: Record<string, PenpotShapeLike> }
    >;
    tokens?: W3CTokenTree;
  };
}

function normalizeBaseUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim().replace(/\/+$/, '');
  return trimmed || undefined;
}

function mapPenpotShape(shapeId: string, shape: PenpotShapeLike): DesignShapeNode {
  const rawType = (shape.type ?? 'rect').toLowerCase();
  const type =
    rawType === 'frame'
      ? 'frame'
      : rawType === 'circle' || rawType === 'ellipse'
        ? 'ellipse'
        : rawType === 'text'
          ? 'text'
          : rawType === 'path'
            ? 'path'
            : rawType === 'image'
              ? 'image'
              : shape.componentId
                ? 'component_instance'
                : 'rect';
  const fill = shape.fills?.[0]?.fillColor;
  const stroke = shape.strokes?.[0]?.strokeColor;
  const strokeWidth = shape.strokes?.[0]?.strokeWidth;
  return {
    id: shape.id ?? shapeId,
    name: shape.name ?? shapeId,
    type,
    x: Number(shape.x ?? 0),
    y: Number(shape.y ?? 0),
    width: Number(shape.width ?? 100),
    height: Number(shape.height ?? 100),
    ...(fill ? { fill } : {}),
    ...(stroke ? { stroke } : {}),
    ...(strokeWidth !== undefined ? { strokeWidth } : {}),
    ...(shape.componentId ? { componentId: shape.componentId } : {}),
    ...(typeof shape.content === 'string' ? { text: shape.content } : {}),
  };
}

export class PenpotBridge {
  private config: PenpotBridgeConfig;

  constructor(
    private readonly kernels: EngineKernels,
    private readonly store: DesignStore,
    initialConfig: PenpotBridgeConfig = {}
  ) {
    const persisted = this.kernels.db.getMeta<PenpotBridgeConfig>(PENPOT_CONFIG_META_KEY);
    this.config = {
      ...(persisted ?? {}),
      ...initialConfig,
    };
    if (Object.keys(initialConfig).length > 0) {
      this.kernels.db.setMeta(PENPOT_CONFIG_META_KEY, this.config);
    }
  }

  public getConfig(): PenpotBridgeConfig {
    return {
      ...(this.config.baseUrl ? { baseUrl: this.config.baseUrl } : {}),
      ...(this.config.mcpUrl ? { mcpUrl: this.config.mcpUrl } : {}),
      ...(this.config.pluginWsUrl ? { pluginWsUrl: this.config.pluginWsUrl } : {}),
      ...(this.config.teamId ? { teamId: this.config.teamId } : {}),
      ...(this.config.timeoutMs ? { timeoutMs: this.config.timeoutMs } : {}),
      ...(this.config.accessToken ? { accessToken: '***' } : {}),
    };
  }

  public configure(next: PenpotBridgeConfig): PenpotBridgeConfig {
    this.config = {
      ...this.config,
      ...next,
      ...(next.baseUrl !== undefined ? { baseUrl: normalizeBaseUrl(next.baseUrl) } : {}),
    };
    this.kernels.db.setMeta(PENPOT_CONFIG_META_KEY, this.config);
    return this.getConfig();
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      accept: 'application/json',
    };
    if (this.config.accessToken) {
      headers.authorization = `Token ${this.config.accessToken}`;
    }
    return headers;
  }

  public async status(): Promise<PenpotStatusResult> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl);
    if (!baseUrl) {
      return {
        configured: false,
        reachability: 'unconfigured',
      };
    }

    const started = Date.now();
    const probeUrl = `${baseUrl}/api/rpc/command/get-profile`;
    try {
      const res = await this.kernels.web.fetchRaw(probeUrl, {
        method: 'GET',
        headers: this.buildHeaders(),
        timeoutMs: this.config.timeoutMs ?? 5000,
        cacheTtlMs: false,
      });
      const latencyMs = Date.now() - started;

      if (res.status === 401 || res.status === 403) {
        return {
          configured: true,
          reachability: 'auth_error',
          baseUrl,
          mcpUrl: this.config.mcpUrl,
          pluginWsUrl: this.config.pluginWsUrl,
          latencyMs,
          error: `Penpot 鉴权失败 (HTTP ${res.status})`,
        };
      }
      if (!res.ok) {
        return {
          configured: true,
          reachability: 'unreachable',
          baseUrl,
          mcpUrl: this.config.mcpUrl,
          pluginWsUrl: this.config.pluginWsUrl,
          latencyMs,
          error: `Penpot 返回非成功状态 HTTP ${res.status}`,
        };
      }

      let profile: Record<string, unknown> | undefined;
      let serverVersion: string | undefined;
      try {
        const parsed = JSON.parse(res.bodyText) as Record<string, unknown>;
        profile = parsed;
        if (typeof parsed.version === 'string') serverVersion = parsed.version;
      } catch {
        // 非 JSON 探针响应亦视为可达
      }

      return {
        configured: true,
        reachability: 'reachable',
        baseUrl,
        ...(this.config.mcpUrl ? { mcpUrl: this.config.mcpUrl } : {}),
        ...(this.config.pluginWsUrl ? { pluginWsUrl: this.config.pluginWsUrl } : {}),
        latencyMs,
        ...(serverVersion ? { serverVersion } : {}),
        ...(profile ? { profile } : {}),
      };
    } catch (err) {
      const latencyMs = Date.now() - started;
      const msg =
        err instanceof WebKernelError ? err.message : err instanceof Error ? err.message : String(err);
      return {
        configured: true,
        reachability: 'unreachable',
        baseUrl,
        ...(this.config.mcpUrl ? { mcpUrl: this.config.mcpUrl } : {}),
        ...(this.config.pluginWsUrl ? { pluginWsUrl: this.config.pluginWsUrl } : {}),
        latencyMs,
        error: msg,
      };
    }
  }

  public async pullFile(input: PenpotPullInput): Promise<PenpotPullResult> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl);
    if (!baseUrl) {
      return {
        ok: false,
        configured: false,
        reachability: 'unconfigured',
        pagesImported: 0,
        boardsImported: 0,
        componentsImported: 0,
        tokenSetsImported: 0,
        error: 'Penpot 未配置 baseUrl',
      };
    }

    const url = `${baseUrl}/api/rpc/command/get-file?id=${encodeURIComponent(input.penpotFileId)}`;
    try {
      const res = await this.kernels.web.fetchRaw(url, {
        method: 'GET',
        headers: this.buildHeaders(),
        timeoutMs: this.config.timeoutMs ?? 10000,
        cacheTtlMs: false,
      });

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          configured: true,
          reachability: 'auth_error',
          pagesImported: 0,
          boardsImported: 0,
          componentsImported: 0,
          tokenSetsImported: 0,
          error: `Penpot 鉴权失败 (HTTP ${res.status})`,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          configured: true,
          reachability: 'unreachable',
          pagesImported: 0,
          boardsImported: 0,
          componentsImported: 0,
          tokenSetsImported: 0,
          error: `Penpot 拉取失败 (HTTP ${res.status})`,
        };
      }

      const raw = JSON.parse(res.bodyText) as PenpotFilePayload | { result: PenpotFilePayload };
      const payload: PenpotFilePayload =
        'result' in raw && raw.result ? raw.result : (raw as PenpotFilePayload);

      const rev = payload.revn !== undefined ? String(payload.revn) : undefined;
      const file = this.store.upsertFile({
        id: input.fileId,
        name: input.name ?? payload.name ?? `Penpot-${input.penpotFileId}`,
        syncMode: 'penpot-pull',
        penpotFileId: payload.id ?? input.penpotFileId,
        penpotTeamId: payload.teamId ?? this.config.teamId,
        lastSyncedRev: rev,
      });

      let tokenSetsImported = 0;
      if (payload.data?.tokens && Object.keys(payload.data.tokens).length > 0) {
        this.store.upsertTokenSet({
          fileId: file.id,
          slug: 'penpot-tokens',
          name: 'Penpot Tokens',
          tokens: payload.data.tokens,
        });
        tokenSetsImported += 1;
      }

      let componentsImported = 0;
      if (payload.data?.components) {
        for (const [cmpId, cmp] of Object.entries(payload.data.components)) {
          const cmpNodes = cmp.objects
            ? Object.entries(cmp.objects).map(([oid, obj]) => mapPenpotShape(oid, obj))
            : [];
          this.store.upsertComponent({
            id: cmp.id ?? cmpId,
            fileId: file.id,
            name: cmp.name ?? cmpId,
            nodes: cmpNodes,
            penpotComponentId: cmp.id ?? cmpId,
          });
          componentsImported += 1;
        }
      }

      let pagesImported = 0;
      let boardsImported = 0;
      const pageIds = payload.data?.pages ?? Object.keys(payload.data?.pagesIndex ?? {});
      for (let i = 0; i < pageIds.length; i += 1) {
        const pid = pageIds[i]!;
        const pData = payload.data?.pagesIndex?.[pid];
        if (!pData) continue;
        const page = this.store.upsertPage({
          id: `${file.id}-${pid}`,
          fileId: file.id,
          name: pData.name ?? `Page ${i + 1}`,
          index: i,
          background: pData.background,
          penpotPageId: pData.id ?? pid,
        });
        pagesImported += 1;

        const objs = pData.objects ?? {};
        const frames = Object.entries(objs).filter(
          ([oid, obj]) => oid !== '00000000-0000-0000-0000-000000000000' && obj.type === 'frame'
        );
        if (frames.length > 0) {
          for (const [fid, frameObj] of frames) {
            const childShapes = (frameObj.shapes ?? [])
              .map((cid) => (objs[cid] ? mapPenpotShape(cid, objs[cid]!) : null))
              .filter((x): x is DesignShapeNode => x !== null);
            this.store.upsertBoard({
              id: `${file.id}-${fid}`,
              fileId: file.id,
              pageId: page.id,
              name: frameObj.name ?? fid,
              width: Number(frameObj.width ?? 800),
              height: Number(frameObj.height ?? 600),
              x: frameObj.x,
              y: frameObj.y,
              nodes: childShapes,
              penpotBoardId: frameObj.id ?? fid,
            });
            boardsImported += 1;
          }
        } else {
          const looseShapes = Object.entries(objs)
            .filter(([oid]) => oid !== '00000000-0000-0000-0000-000000000000')
            .map(([oid, obj]) => mapPenpotShape(oid, obj));
          if (looseShapes.length > 0) {
            this.store.upsertBoard({
              id: `${file.id}-${pid}-board`,
              fileId: file.id,
              pageId: page.id,
              name: `${page.name} Board`,
              width: 1200,
              height: 800,
              nodes: looseShapes,
            });
            boardsImported += 1;
          }
        }
      }

      return {
        ok: true,
        configured: true,
        reachability: 'reachable',
        file: this.store.getFile(file.id) ?? file,
        pagesImported,
        boardsImported,
        componentsImported,
        tokenSetsImported,
        ...(rev ? { rev } : {}),
      };
    } catch (err) {
      const msg =
        err instanceof WebKernelError ? err.message : err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        configured: true,
        reachability: 'unreachable',
        pagesImported: 0,
        boardsImported: 0,
        componentsImported: 0,
        tokenSetsImported: 0,
        error: msg,
      };
    }
  }

  public async pushFile(input: PenpotPushInput): Promise<PenpotPushResult> {
    const file = this.store.getFile(input.fileId);
    if (!file) {
      return {
        ok: false,
        configured: Boolean(normalizeBaseUrl(this.config.baseUrl)),
        reachability: normalizeBaseUrl(this.config.baseUrl) ? 'unreachable' : 'unconfigured',
        fileId: input.fileId,
        error: `DesignFile 不存在: ${input.fileId}`,
      };
    }

    const baseUrl = normalizeBaseUrl(this.config.baseUrl);
    if (!baseUrl) {
      return {
        ok: false,
        configured: false,
        reachability: 'unconfigured',
        fileId: file.id,
        error: 'Penpot 未配置 baseUrl',
      };
    }

    const penpotFileId = input.penpotFileId ?? file.penpotFileId;
    if (!penpotFileId) {
      return {
        ok: false,
        configured: true,
        reachability: 'reachable',
        fileId: file.id,
        error: '缺少目标 penpotFileId',
      };
    }

    const pages = this.store.listPages(file.id);
    const boards = this.store.listBoards({ fileId: file.id });
    const components = this.store.listComponents(file.id);
    const tokenSets = this.store.listTokenSets(file.id);

    const url = `${baseUrl}/api/rpc/command/update-file`;
    try {
      const res = await this.kernels.web.fetchRaw(url, {
        method: 'POST',
        headers: {
          ...this.buildHeaders(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          id: penpotFileId,
          revn: file.lastSyncedRev ? Number(file.lastSyncedRev) : 0,
          comment: input.comment ?? 'UniDesign sync push',
          snapshot: {
            file,
            pages,
            boards,
            components,
            tokenSets,
          },
        }),
        timeoutMs: this.config.timeoutMs ?? 10000,
        cacheTtlMs: false,
      });

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          configured: true,
          reachability: 'auth_error',
          fileId: file.id,
          penpotFileId,
          error: `Penpot 鉴权失败 (HTTP ${res.status})`,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          configured: true,
          reachability: 'unreachable',
          fileId: file.id,
          penpotFileId,
          error: `Penpot 回推失败 (HTTP ${res.status})`,
        };
      }

      let rev: string | undefined;
      try {
        const parsed = JSON.parse(res.bodyText) as { revn?: number | string; result?: { revn?: number | string } };
        const rawRev = parsed.revn ?? parsed.result?.revn;
        if (rawRev !== undefined) rev = String(rawRev);
      } catch {
        // ignore non-JSON rev
      }

      if (rev) {
        this.store.upsertFile({
          id: file.id,
          name: file.name,
          penpotFileId,
          lastSyncedRev: rev,
        });
      }

      return {
        ok: true,
        configured: true,
        reachability: 'reachable',
        fileId: file.id,
        penpotFileId,
        ...(rev ? { rev } : {}),
      };
    } catch (err) {
      const msg =
        err instanceof WebKernelError ? err.message : err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        configured: true,
        reachability: 'unreachable',
        fileId: file.id,
        penpotFileId,
        error: msg,
      };
    }
  }
}
