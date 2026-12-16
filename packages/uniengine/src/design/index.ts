/**
 * UniDesign Engine — 统一装配门面（DesignSubengine）
 *
 * 严格遵循副作用边界：零裸 `node:fs`、零裸 `fetch`。
 * - 存储与图谱：`DbKernel` + `PointerKernel` (`DesignStore`)
 * - 网络桥接：`WebKernel` (`PenpotBridge`)
 * - 成品固化：`ProductFileWriter` (`DesignBakeService`)
 */
import type { DecomposeOptions, DecomposeResult, EngineKernels, PointerNode } from '../kernels/index.js';
import { DesignBakeService, assertSafeDesignOutDirRelPath } from './bake.js';
import { PenpotBridge, PENPOT_CONFIG_META_KEY } from './penpotBridge.js';
import {
  DesignStore,
  computeDesignCanonicalHash,
  designBoardAlias,
  designComponentAlias,
  designFileAlias,
  designPageAlias,
  designTokenSetAlias,
  type UpsertDesignBoardInput,
  type UpsertDesignComponentInput,
  type UpsertDesignFileInput,
  type UpsertDesignPageInput,
  type UpsertTokenSetInput,
} from './store.js';
import {
  boardToCss,
  escapeXml,
  parseSvgToNodes,
  renderBoardSvg,
  type ParsedSvgBoard,
  type RenderBoardSvgOptions,
} from './svgEngine.js';
import {
  compileTokens,
  computeContrastRatio,
  flattenW3CTokenTree,
  parseHexColor,
  resolveTokenSet,
  toKebabTokenName,
  type ResolveTokenSetOptions,
} from './tokenEngine.js';
import type {
  DesignBakeInput,
  DesignBakeResult,
  DesignBoardRecord,
  DesignComponentRecord,
  DesignFileRecord,
  DesignHealthResult,
  DesignInfoResult,
  DesignLayoutMode,
  DesignPageRecord,
  DesignShapeNode,
  DesignSubengineOptions,
  DesignTokenCompileFormat,
  DesignTokenResolveResult,
  DesignWhereUsedResult,
  PenpotBridgeConfig,
  PenpotPullInput,
  PenpotPullResult,
  PenpotPushInput,
  PenpotPushResult,
  PenpotStatusResult,
  W3CTokenSetRecord,
  WcagContrastResult,
} from './types.js';

export * from './types.js';
export {
  DesignStore,
  computeDesignCanonicalHash,
  designBoardAlias,
  designComponentAlias,
  designFileAlias,
  designPageAlias,
  designTokenSetAlias,
  type UpsertDesignBoardInput,
  type UpsertDesignComponentInput,
  type UpsertDesignFileInput,
  type UpsertDesignPageInput,
  type UpsertTokenSetInput,
} from './store.js';
export {
  compileTokens,
  computeContrastRatio,
  flattenW3CTokenTree,
  parseHexColor,
  resolveTokenSet,
  toKebabTokenName,
  type ResolveTokenSetOptions,
} from './tokenEngine.js';
export {
  boardToCss,
  escapeXml,
  parseSvgToNodes,
  renderBoardSvg,
  type ParsedSvgBoard,
  type RenderBoardSvgOptions,
} from './svgEngine.js';
export { PenpotBridge, PENPOT_CONFIG_META_KEY } from './penpotBridge.js';
export { DesignBakeService, assertSafeDesignOutDirRelPath } from './bake.js';

export interface ImportSvgBoardInput {
  fileId: string;
  pageId?: string;
  boardId?: string;
  name: string;
  svgText: string;
  tokenSetId?: string;
  layoutMode?: DesignLayoutMode;
  cssLayoutProps?: Record<string, string | number>;
}

export interface InstantiateComponentInput {
  boardId: string;
  componentId: string;
  instanceId?: string;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  overrides?: Record<string, unknown>;
}

export class DesignSubengine {
  public readonly kernels: EngineKernels;
  public readonly store: DesignStore;
  public readonly penpotBridge: PenpotBridge;
  public readonly bakeService: DesignBakeService;
  public readonly materialsRoot: string;
  public readonly workspaceRoot: string;
  public readonly productRoot: string;

  public readonly tokens: {
    resolve: (tokenSetIdOrSlug: string, options?: ResolveTokenSetOptions & { fileId?: string }) => DesignTokenResolveResult;
    project: (
      tokenSetIdOrSlug: string,
      format: DesignTokenCompileFormat,
      options?: ResolveTokenSetOptions & { fileId?: string }
    ) => { format: DesignTokenCompileFormat; code: string; resolved: DesignTokenResolveResult };
    contrast: (fgHex: string, bgHex: string) => WcagContrastResult;
  };

  public readonly penpot: {
    configure: (config: PenpotBridgeConfig) => PenpotBridgeConfig;
    status: () => Promise<PenpotStatusResult>;
    pull: (input: PenpotPullInput) => Promise<PenpotPullResult>;
    push: (input: PenpotPushInput) => Promise<PenpotPushResult>;
  };

  constructor(options: DesignSubengineOptions) {
    this.kernels = options.kernels;
    this.materialsRoot = options.materialsRoot ?? options.materialStorage?.materialsRoot ?? '';
    this.workspaceRoot = options.workspaceRoot ?? options.kernels.vault.vaultRoot;
    this.productRoot = options.productRoot ?? '';

    this.store = new DesignStore(options.kernels);
    this.penpotBridge = new PenpotBridge(options.kernels, this.store, options.penpotConfig);
    this.bakeService = new DesignBakeService(this.store, options.writeProductFile);

    this.tokens = {
      resolve: (tokenSetIdOrSlug, resolveOpts = {}) => {
        const ts = this.store.getTokenSet(tokenSetIdOrSlug, resolveOpts.fileId);
        if (!ts) {
          throw new Error(`DesignTokenSet 不存在: ${tokenSetIdOrSlug}`);
        }
        return resolveTokenSet(ts, {
          ...resolveOpts,
          getTokenSet:
            resolveOpts.getTokenSet ??
            ((idOrSlug) => this.store.getTokenSet(idOrSlug, ts.fileId)),
        });
      },
      project: (tokenSetIdOrSlug, format, resolveOpts = {}) => {
        const resolved = this.tokens.resolve(tokenSetIdOrSlug, resolveOpts);
        const code = compileTokens(resolved, format);
        return { format, code, resolved };
      },
      contrast: (fgHex, bgHex) => computeContrastRatio(fgHex, bgHex),
    };

    this.penpot = {
      configure: (cfg) => this.penpotBridge.configure(cfg),
      status: () => this.penpotBridge.status(),
      pull: (input) => this.penpotBridge.pullFile(input),
      push: (input) => this.penpotBridge.pushFile(input),
    };
  }

  public info(): DesignInfoResult {
    return {
      materialsRoot: this.materialsRoot,
      workspaceRoot: this.workspaceRoot,
      productRoot: this.productRoot,
      counts: this.store.getCounts(),
      penpotConfigured: Boolean(this.penpotBridge.getConfig().baseUrl),
    };
  }

  public health(): DesignHealthResult {
    const dbOpen = !this.kernels.db.isClosed();
    return {
      ok: dbOpen,
      dbOpen,
      counts: dbOpen
        ? this.store.getCounts()
        : { files: 0, pages: 0, boards: 0, components: 0, tokenSets: 0 },
      penpotConfigured: Boolean(this.penpotBridge.getConfig().baseUrl),
    };
  }

  // ---------- File / Page / Board / Component / Token CRUD ----------

  public createFile(input: UpsertDesignFileInput): DesignFileRecord {
    return this.store.upsertFile(input);
  }

  public upsertFile(input: UpsertDesignFileInput): DesignFileRecord {
    return this.store.upsertFile(input);
  }

  public getFile(idOrPtrOrAlias: string): DesignFileRecord | null {
    return this.store.getFile(idOrPtrOrAlias);
  }

  public listFiles(): DesignFileRecord[] {
    return this.store.listFiles();
  }

  public deleteFile(idOrPtr: string): { id: string; deleted: boolean } {
    return this.store.deleteFile(idOrPtr);
  }

  public upsertPage(input: UpsertDesignPageInput): DesignPageRecord {
    return this.store.upsertPage(input);
  }

  public getPage(idOrPtrOrAlias: string): DesignPageRecord | null {
    return this.store.getPage(idOrPtrOrAlias);
  }

  public listPages(fileId: string): DesignPageRecord[] {
    return this.store.listPages(fileId);
  }

  public deletePage(idOrPtr: string): { id: string; deleted: boolean } {
    return this.store.deletePage(idOrPtr);
  }

  public upsertBoard(input: UpsertDesignBoardInput): DesignBoardRecord {
    return this.store.upsertBoard(input);
  }

  public getBoard(idOrPtrOrAlias: string): DesignBoardRecord | null {
    return this.store.getBoard(idOrPtrOrAlias);
  }

  public listBoards(filter?: { fileId?: string; pageId?: string }): DesignBoardRecord[] {
    return this.store.listBoards(filter);
  }

  public deleteBoard(idOrPtr: string): { id: string; deleted: boolean } {
    return this.store.deleteBoard(idOrPtr);
  }

  public upsertComponent(input: UpsertDesignComponentInput): DesignComponentRecord {
    return this.store.upsertComponent(input);
  }

  public getComponent(idOrPtrOrAlias: string): DesignComponentRecord | null {
    return this.store.getComponent(idOrPtrOrAlias);
  }

  public listComponents(fileId?: string): DesignComponentRecord[] {
    return this.store.listComponents(fileId);
  }

  public deleteComponent(idOrPtr: string): { id: string; deleted: boolean } {
    return this.store.deleteComponent(idOrPtr);
  }

  public upsertTokenSet(input: UpsertTokenSetInput): W3CTokenSetRecord {
    return this.store.upsertTokenSet(input);
  }

  public getTokenSet(idOrSlugOrPtr: string, fileId?: string): W3CTokenSetRecord | null {
    return this.store.getTokenSet(idOrSlugOrPtr, fileId);
  }

  public listTokenSets(fileId?: string): W3CTokenSetRecord[] {
    return this.store.listTokenSets(fileId);
  }

  public deleteTokenSet(idOrPtr: string, fileId?: string): { id: string; deleted: boolean } {
    return this.store.deleteTokenSet(idOrPtr, fileId);
  }

  // ---------- SVG / Component Instantiation / Graph ----------

  public renderBoardSvg(
    boardIdOrPtr: string,
    options: Omit<RenderBoardSvgOptions, 'componentsMap'> & { tokenSetId?: string } = {}
  ): { svg: string; css: string; board: DesignBoardRecord } {
    const board = this.store.getBoard(boardIdOrPtr);
    if (!board) {
      throw new Error(`DesignBoard 不存在: ${boardIdOrPtr}`);
    }

    const components = this.store.listComponents(board.fileId);
    const componentsMap = new Map<string, DesignComponentRecord>();
    for (const c of components) {
      componentsMap.set(c.id, c);
      componentsMap.set(c.pointerId, c);
    }

    let resolvedTokens = options.resolvedTokens;
    if (!resolvedTokens) {
      const file = this.store.getFile(board.fileId);
      const tsId = options.tokenSetId ?? board.tokenSetId ?? file?.defaultTokenSetId;
      if (tsId) {
        const ts = this.store.getTokenSet(tsId, board.fileId);
        if (ts) {
          resolvedTokens = resolveTokenSet(ts, {
            getTokenSet: (idOrSlug) => this.store.getTokenSet(idOrSlug, board.fileId),
          });
        }
      }
    }

    const svg = renderBoardSvg(board, {
      componentsMap,
      resolvedTokens,
      resolveMaterialUri: options.resolveMaterialUri,
    });
    const css = boardToCss(board, resolvedTokens);
    return { svg, css, board };
  }

  public importSvgBoard(input: ImportSvgBoardInput): DesignBoardRecord {
    const file = this.store.getFile(input.fileId);
    if (!file) {
      throw new Error(`DesignFile 不存在: ${input.fileId}`);
    }
    let pageId = input.pageId;
    if (!pageId) {
      const pages = this.store.listPages(file.id);
      if (pages.length > 0) {
        pageId = pages[0]!.id;
      } else {
        const page = this.store.upsertPage({ fileId: file.id, name: 'Page 1', index: 0 });
        pageId = page.id;
      }
    }
    const parsed = parseSvgToNodes(input.svgText);
    return this.store.upsertBoard({
      id: input.boardId,
      fileId: file.id,
      pageId,
      name: input.name,
      width: parsed.width,
      height: parsed.height,
      layoutMode: input.layoutMode ?? 'none',
      cssLayoutProps: input.cssLayoutProps ?? {},
      nodes: parsed.nodes,
      tokenSetId: input.tokenSetId,
    });
  }

  public instantiateComponent(input: InstantiateComponentInput): {
    board: DesignBoardRecord;
    instanceNode: DesignShapeNode;
  } {
    const board = this.store.getBoard(input.boardId);
    if (!board) {
      throw new Error(`DesignBoard 不存在: ${input.boardId}`);
    }
    const component = this.store.getComponent(input.componentId);
    if (!component) {
      throw new Error(`DesignComponent 不存在: ${input.componentId}`);
    }
    const instanceId =
      input.instanceId ?? `inst-${component.id}-${board.nodes.length + 1}`;
    const instanceNode: DesignShapeNode = {
      id: instanceId,
      name: input.name ?? component.name,
      type: 'component_instance',
      x: input.x ?? 0,
      y: input.y ?? 0,
      width: input.width ?? 160,
      height: input.height ?? 48,
      componentId: component.id,
      ...(input.overrides ? { overrides: input.overrides } : {}),
    };
    const updatedBoard = this.store.upsertBoard({
      id: board.id,
      fileId: board.fileId,
      pageId: board.pageId,
      name: board.name,
      width: board.width,
      height: board.height,
      nodes: [...board.nodes, instanceNode],
    });
    return { board: updatedBoard, instanceNode };
  }

  public composeFile(fileId: string): PointerNode {
    return this.store.composeFile(fileId);
  }

  public decompose(ptrOrId: string, options?: DecomposeOptions): DecomposeResult {
    return this.store.decompose(ptrOrId, options);
  }

  public whereUsed(ptrOrId: string): DesignWhereUsedResult {
    return this.store.whereUsed(ptrOrId);
  }

  public bake(input: DesignBakeInput): DesignBakeResult {
    return this.bakeService.bake(input);
  }
}
