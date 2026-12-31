/**
 * GatewayRemoteClient - UniGateway 纯前端远程客户端
 *
 * - 请求通道：标准 fetch → POST ${serverUrl}/rpc（JSON 线协议）
 * - 事件通道：标准 WebSocket → ${wsUrl}/ws（自动重连 + 指数退避）
 * - serverUrl 支持 'auto' / 省略：经 discovery 自动发现活跃实例
 *   （UNI_SERVER_URL → ~/.union/active-server.json 健康探活自愈 → 默认兜底），
 *   活跃实例切换（uni server use）后无需重建客户端即可无缝迁移。
 * - 零本地 C++ / Node 原生绑定依赖：浏览器、VSCode Webview、扩展宿主均可运行，
 *   UniGateway 在另一台电脑上时只需把 serverUrl 配置为远端 IP。
 */
import {
  DiscoveryOptions,
  envServerUrl,
  loadActiveServerMeta,
  probeServerHealth,
  resolveActiveServerUrl,
} from './discovery.js';
import {
  AgentTelemetrySessionView,
  AgentsApi,
  AnkiApi,
  CacheApi,
  CardsApi,
  ChemApi,
  DatasetApi,
  DbApi,
  DesignApi,
  GatewayClientError,
  GatewayErrorCode,
  GatewayHealth,
  GatewayRequest,
  GatewayResponse,
  GatewayServerEvent,
  LabApi,
  ManagerApi,
  MaterialsApi,
  OfficeApi,
  PointerApi,
  ProductApi,
  PtcApi,
  QuoteApi,
  SearchApi,
  ServerApi,
  StorageApi,
  SystemApi,
  TimeApi,
  UniditApi,
  VaultApi,
} from './types.js';
import { DEFAULT_UNIGATEWAY_SERVER_URL, NormalizedEndpoints, normalizeServerUrl } from './urlUtil.js';
import { RawWsChannel, WsFactory, defaultWsFactory } from './wsChannel.js';

export { DEFAULT_UNIGATEWAY_SERVER_URL, DEFAULT_UNIENGINE_SERVER_URL, normalizeServerUrl } from './urlUtil.js';

export interface GatewayRemoteOptions {
  /**
   * UniGateway 地址（http(s)://host:port）。
   * 传入 'auto' 或省略：经 discovery 自动发现活跃实例（免配置连通）；
   * 显式 URL 优先级最高，直接绑定。
   */
  serverUrl?: string;
  /** 鉴权令牌（服务端未开启鉴权时可省略） */
  token?: string;
  /** Opt-in desktop credential resolver, excluded from remote and scoped sessions. */
  localOwnerToken?: (httpBase: string) => string | undefined;
  /** 客户端标识（服务端事件回显，用于自写识别） */
  client?: string;
  /** 单请求超时（毫秒），默认 30s */
  timeoutMs?: number;
  /** fetch 实现（默认全局 fetch；测试可注入） */
  fetchFn?: typeof fetch;
  /** 独立网关按已授权的操作 ID 订阅。旧后端使用原事件模式。 */
  eventOperationId?: string;
  /** WebSocket 工厂（默认自动选择全局 WebSocket 或内置 Node 实现） */
  wsFactory?: WsFactory;
  /** 自动发现选项（serverUrl='auto'/省略时生效；stateDir / 探针超时可注入） */
  discovery?: DiscoveryOptions;
}

export type { NormalizedEndpoints };

/** serverUrl 视为自动发现的条件：省略 / 空 / 'auto'（大小写不敏感） */
export function isAutoServerUrl(serverUrl: string | undefined): boolean {
  const t = (serverUrl ?? '').trim().toLowerCase();
  return t === '' || t === 'auto';
}

let requestCounter = 0;

export class GatewayRemoteClient {
  public readonly vault: VaultApi;
  public readonly dataset: DatasetApi;
  public readonly db: DbApi;
  public readonly agents: AgentsApi;
  public readonly pointer: PointerApi;
  public readonly cache: CacheApi;
  public readonly cards: CardsApi;
  public readonly anki: AnkiApi;
  public readonly office: OfficeApi;
  public readonly ptc: PtcApi;
  public readonly lab: LabApi;
  public readonly quote: QuoteApi;
  public readonly product: ProductApi;
  public readonly unidit: UniditApi;
  public readonly materials: MaterialsApi;
  public readonly design: DesignApi;
  public readonly manager: ManagerApi;
  public readonly storage: StorageApi;
  public readonly search: SearchApi;
  public readonly time: TimeApi;
  public readonly chem: ChemApi;
  public readonly server: ServerApi;
  public readonly system: SystemApi;

  private readonly fetchFn: typeof fetch;
  private readonly wsFactory: WsFactory;
  private readonly timeoutMs: number;

  // ---------- 自动发现（serverUrl='auto'/省略） ----------
  private readonly autoDiscovery: boolean;
  private readonly discoveryOptions: DiscoveryOptions;
  /** 当前生效端点（auto 模式下随活跃实例切换而重绑） */
  private endpoints: NormalizedEndpoints;
  /** auto 模式当前已绑定的活跃 URL（null = 尚未绑定） */
  private boundUrl: string | null;
  /** 端点同步去重（并发请求共享一次发现） */
  private endpointSync: Promise<void> | null = null;

  // ---------- 事件通道（懒连接 + 自动重连） ----------
  private eventHandlers = new Set<(ev: GatewayServerEvent) => void>();
  private eventChannel: RawWsChannel | null = null;
  private eventChannelUrl: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private channelDisposed = false;
  /** rebind 主动关闭旧通道时抑制 onClose 触发的退避重连 */
  private rebindingChannel = false;

  constructor(private readonly options: GatewayRemoteOptions = {}) {
    this.fetchFn = options.fetchFn ?? (globalThis.fetch.bind(globalThis) as typeof fetch);
    // Independent UniGateway sessions authenticate through operation subscriptions.
    this.wsFactory = options.wsFactory ?? defaultWsFactory(options.eventOperationId ? undefined : options.token);
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.autoDiscovery = isAutoServerUrl(options.serverUrl);
    this.discoveryOptions = {
      ...options.discovery,
      fetchFn: options.discovery?.fetchFn ?? this.fetchFn,
    };
    this.endpoints = normalizeServerUrl(
      this.autoDiscovery ? DEFAULT_UNIGATEWAY_SERVER_URL : options.serverUrl!
    );
    this.boundUrl = this.autoDiscovery ? null : this.endpoints.httpBase;

    const call = <T>(namespace: string, method: string): ((params?: unknown) => Promise<T>) =>
      (params?: unknown) => this.call<T>(namespace, method, (params ?? {}) as Record<string, unknown>);

    this.vault = {
      read: call('vault', 'read'),
      write: call('vault', 'write'),
      list: call('vault', 'list'),
      listEntries: call('vault', 'listEntries'),
      splitToFolder: call('vault', 'splitToFolder'),
      folderToMap: call('vault', 'folderToMap'),
      rename: call('vault', 'rename'),
      move: call('vault', 'move'),
      delete: call('vault', 'delete'),
      writeConflictCopy: call('vault', 'writeConflictCopy'),
      readText: call('vault', 'readText'),
      writeText: call('vault', 'writeText'),
      ensureFolder: call('vault', 'ensureFolder'),
      deleteFolder: call('vault', 'deleteFolder'),
      renameEntry: call('vault', 'renameEntry'),
      info: call('vault', 'info'),
      listVaults: call('vault', 'listVaults'),
      switchVault: call('vault', 'switchVault'),
      importFolder: call('vault', 'importFolder'),
      readSourceSlice: call('vault', 'readSourceSlice'),
      syncPointers: call('vault', 'syncPointers'),
      categorizeFile: call('vault', 'categorizeFile'),
    } as unknown as VaultApi;
    this.dataset = {
      list: call('dataset', 'list'),
      read: call('dataset', 'read'),
      save: call('dataset', 'save'),
      delete: call('dataset', 'delete'),
      syncZotero: call('dataset', 'syncZotero'),
      zoteroHealth: call('dataset', 'zoteroHealth'),
      listVirtualFolders: call('dataset', 'listVirtualFolders'),
      createVirtualFolder: call('dataset', 'createVirtualFolder'),
      assignVirtualFolder: call('dataset', 'assignVirtualFolder'),
      removeFromVirtualFolder: call('dataset', 'removeFromVirtualFolder'),
      queryConsole: call('dataset', 'queryConsole'),
      get: call('dataset', 'get'),
      syncFiles: call('dataset', 'syncFiles'),
    } as unknown as DatasetApi;
    this.db = {
      queryTable: call('db', 'queryTable'),
      saveTable: call('db', 'saveTable'),
      queryMemory: call('db', 'queryMemory'),
      writeMemory: call('db', 'writeMemory'),
      archiveMemory: call('db', 'archiveMemory'),
    } as unknown as DbApi;
    this.agents = {
      dispatch: call('agents', 'dispatch'),
      getStatus: call('agents', 'getStatus'),
      terminate: call('agents', 'terminate'),
      getTelemetry: call('agents', 'getTelemetry'),
      archive: call('agents', 'archive'),
      listArchived: call('agents', 'listArchived'),
      restore: call('agents', 'restore'),
      purge: call('agents', 'purge'),
      listTypes: call('agents', 'listTypes'),
      createSession: call('agents', 'createSession'),
      renameSession: call('agents', 'renameSession'),
      getMessages: call('agents', 'getMessages'),
      sendMessage: call('agents', 'sendMessage'),
      metaListSlots: call('agents', 'metaListSlots'),
      metaGetSlot: call('agents', 'metaGetSlot'),
      metaSpawnSlot: call('agents', 'metaSpawnSlot'),
      metaDeliver: call('agents', 'metaDeliver'),
      metaStop: call('agents', 'metaStop'),
      metaCompact: call('agents', 'metaCompact'),
      metaTransform: call('agents', 'metaTransform'),
      metaFork: call('agents', 'metaFork'),
      metaSimulateCrash: call('agents', 'metaSimulateCrash'),
      metaPid0Status: call('agents', 'metaPid0Status'),
      metaPid0Repair: call('agents', 'metaPid0Repair'),
      metaTrim: call('agents', 'metaTrim'),
      metaCompactRange: call('agents', 'metaCompactRange'),
      metaForkAt: call('agents', 'metaForkAt'),
      sessions: {
        list: call('agents.sessions', 'list'),
        get: call('agents.sessions', 'get'),
        resume: call('agents.sessions', 'resume'),
      },
      meta: {
        dshInfo: call('agents.meta', 'dshInfo'),
        dshProbe: call('agents.meta', 'dshProbe'),
        dshSwitchSlot: call('agents.meta', 'dshSwitchSlot'),
        dshCatalog: call('agents.meta', 'dshCatalog'),
        renameSlot: call('agents.meta', 'renameSlot'),
        reparentSlot: call('agents.meta', 'reparentSlot'),
        exportSupervisionUm: call('agents.meta', 'exportSupervisionUm'),
        syncSupervisionFromUm: call('agents.meta', 'syncSupervisionFromUm'),
      },
      dsh: {
        status: call('agents.dsh', 'status'),
        probe: call('agents.dsh', 'probe'),
        switchSlot: call('agents.dsh', 'switchSlot'),
        rollback: call('agents.dsh', 'rollback'),
        install: call('agents.dsh', 'install'),
        update: call('agents.dsh', 'update'),
        doctor: call('agents.dsh', 'doctor'),
        presets: {
          list: call('agents.dsh.presets', 'list'),
          upsert: call('agents.dsh.presets', 'upsert'),
          delete: call('agents.dsh.presets', 'delete'),
          setDefault: call('agents.dsh.presets', 'setDefault'),
        },
        plugins: {
          list: call('agents.dsh.plugins', 'list'),
          install: call('agents.dsh.plugins', 'install'),
          remove: call('agents.dsh.plugins', 'remove'),
          setEnabled: call('agents.dsh.plugins', 'setEnabled'),
        },
        skills: {
          list: call('agents.dsh.skills', 'list'),
        },
        patch: {
          get: call('agents.dsh.patch', 'get'),
          reset: call('agents.dsh.patch', 'reset'),
        },
      },
    } as unknown as AgentsApi;
    this.pointer = {
      resolve: call('pointer', 'resolve'),
      register: call('pointer', 'register'),
      selfHeal: call('pointer', 'selfHeal'),
      createAtom: call('pointer', 'createAtom'),
      resolvePointer: call('pointer', 'resolvePointer'),
      compose: call('pointer', 'compose'),
      decompose: call('pointer', 'decompose'),
      whereUsed: call('pointer', 'whereUsed'),
      ancestors: call('pointer', 'ancestors'),
      link: call('pointer', 'link'),
      cypher: call('pointer', 'cypher'),
      sql: call('pointer', 'sql'),
      canonicalize: call('pointer', 'canonicalize'),
      compareCanonical: call('pointer', 'compareCanonical'),
      findEquivalent: call('pointer', 'findEquivalent'),
      listProjections: call('pointer', 'listProjections'),
      project: call('pointer', 'project'),
    } as unknown as PointerApi;
    this.cache = {
      get: call('cache', 'get'),
      set: call('cache', 'set'),
      getStats: call('cache', 'getStats'),
      invalidate: call('cache', 'invalidate'),
    } as unknown as CacheApi;
    const makeCardsApi = (ns: string): CardsApi => ({
      backendInfo: call(ns, 'backendInfo'),
      listDecks: call(ns, 'listDecks'),
      upsertDeck: call(ns, 'upsertDeck'),
      deleteDeck: call(ns, 'deleteDeck'),
      listLectures: call(ns, 'listLectures'),
      upsertLecture: call(ns, 'upsertLecture'),
      deleteLecture: call(ns, 'deleteLecture'),
      setNoteLectures: call(ns, 'setNoteLectures'),
      addNotesToLecture: call(ns, 'addNotesToLecture'),
      removeNotesFromLecture: call(ns, 'removeNotesFromLecture'),
      listModels: call(ns, 'listModels'),
      upsertModel: call(ns, 'upsertModel'),
      deleteModel: call(ns, 'deleteModel'),
      listCards: call(ns, 'listCards'),
      upsertNote: call(ns, 'upsertNote'),
      deleteNotes: call(ns, 'deleteNotes'),
      getQueue: call(ns, 'getQueue'),
      answer: call(ns, 'answer'),
      undo: call(ns, 'undo'),
      setCardState: call(ns, 'setCardState'),
      stats: call(ns, 'stats'),
      previewNote: call(ns, 'previewNote'),
      seedDemo: call(ns, 'seedDemo'),
      importApkg: call(ns, 'importApkg'),
      exportApkg: call(ns, 'exportApkg'),
      optimizeFsrs: call(ns, 'optimizeFsrs'),
      artifacts: {
        list: call(`${ns}.artifacts`, 'list'),
        get: call(`${ns}.artifacts`, 'get'),
        upsert: call(`${ns}.artifacts`, 'upsert'),
        delete: call(`${ns}.artifacts`, 'delete'),
      },
    }) as unknown as CardsApi;
    this.cards = makeCardsApi('cards');
    this.anki = makeCardsApi('anki');
    this.office = {
      health: call('office', 'health'),
      convert: call('office', 'convert'),
      inspect: call('office', 'inspect'),
      renderPreview: call('office', 'renderPreview'),
      parseDocument: call('office', 'parseDocument'),
      indexToPointers: call('office', 'indexToPointers'),
    } as unknown as OfficeApi;
    this.ptc = {
      execute: call('ptc', 'execute'),
      health: call('ptc', 'health'),
      listSessions: call('ptc', 'listSessions'),
      inspectVars: call('ptc', 'inspectVars'),
      resetSession: call('ptc', 'resetSession'),
      closeSession: call('ptc', 'closeSession'),
    } as unknown as PtcApi;
    this.lab = {
      health: call('lab', 'health'),
      listTraces: call('lab', 'listTraces'),
      recordTrace: call('lab', 'recordTrace'),
      clearTraces: call('lab', 'clearTraces'),
      analytics: Object.assign(call('lab', 'analytics'), {
        changeSeries: call('lab.analytics', 'changeSeries'),
      }),
      kernels: {
        list: call('lab.kernels', 'list'),
        get: call('lab.kernels', 'get'),
        upsert: call('lab.kernels', 'upsert'),
        delete: call('lab.kernels', 'delete'),
      },
      ptc: {
        exec: call('lab.ptc', 'exec'),
      },
      listNotebooks: call('lab', 'listNotebooks'),
      openNotebook: call('lab', 'openNotebook'),
      saveNotebook: call('lab', 'saveNotebook'),
      executeCell: call('lab', 'executeCell'),
      exportTracesAsNotebook: call('lab', 'exportTracesAsNotebook'),
    } as unknown as LabApi;
    this.quote = {
      resolveDoi: call('quote', 'resolveDoi'),
      resolveArxiv: call('quote', 'resolveArxiv'),
      formatCitation: call('quote', 'formatCitation'),
      upsertPaper: call('quote', 'upsertPaper'),
      createExcerpt: call('quote', 'createExcerpt'),
      getPaper: call('quote', 'getPaper'),
      listExcerpts: call('quote', 'listExcerpts'),
      exportBibtex: call('quote', 'exportBibtex'),
      health: call('quote', 'health'),
    } as unknown as QuoteApi;
    this.product = {
      info: call('product', 'info'),
      list: call('product', 'list'),
      read: call('product', 'read'),
      bake: call('product', 'bake'),
    } as unknown as ProductApi;
    this.unidit = {
      extract: call('unidit', 'extract'),
      bind: call('unidit', 'bind'),
      listBindings: call('unidit', 'listBindings'),
      checkStale: call('unidit', 'checkStale'),
      sync: call('unidit', 'sync'),
      pushBack: call('unidit', 'pushBack'),
      detach: call('unidit', 'detach'),
      exportSidecar: call('unidit', 'exportSidecar'),
      listClusters: call('unidit', 'listClusters'),
      propagateUnimap: call('unidit', 'propagateUnimap'),
      updatePolicy: call('unidit', 'updatePolicy'),
      listShelf: call('unidit', 'listShelf'),
      stageShelf: call('unidit', 'stageShelf'),
      pinShelf: call('unidit', 'pinShelf'),
      removeShelf: call('unidit', 'removeShelf'),
      clearShelf: call('unidit', 'clearShelf'),
      types: {
        list: call('unidit.types', 'list'),
        get: call('unidit.types', 'get'),
        upsert: call('unidit.types', 'upsert'),
        delete: call('unidit.types', 'delete'),
        project: call('unidit.types', 'project'),
        extract: call('unidit.types', 'extract'),
      },
      clusters: {
        exportUdc: call('unidit.clusters', 'exportUdc'),
      },
      umt: {
        get: call('unidit.umt', 'get'),
        save: call('unidit.umt', 'save'),
      },
    } as unknown as UniditApi;
    this.storage = {
      zones: {
        list: call('storage.zones', 'list'),
        ensure: call('storage.zones', 'ensure'),
      },
      views: {
        list: call('storage.views', 'list'),
        get: call('storage.views', 'get'),
        upsert: call('storage.views', 'upsert'),
        delete: call('storage.views', 'delete'),
        query: call('storage.views', 'query'),
      },
      meta: {
        get: call('storage.meta', 'get'),
        upsert: call('storage.meta', 'upsert'),
        delete: call('storage.meta', 'delete'),
        listKeys: call('storage.meta', 'listKeys'),
        patchField: call('storage.meta', 'patchField'),
      },
      schema: {
        get: call('storage.schema', 'get'),
        upsertField: call('storage.schema', 'upsertField'),
        deleteField: call('storage.schema', 'deleteField'),
      },
      mounts: {
        list: call('storage.mounts', 'list'),
        upsert: call('storage.mounts', 'upsert'),
        add: call('storage.mounts', 'add'),
        update: call('storage.mounts', 'update'),
        delete: call('storage.mounts', 'delete'),
      },
      systemTables: {
        list: call('storage.systemTables', 'list'),
        query: call('storage.systemTables', 'query'),
        patchRow: call('storage.systemTables', 'patchRow'),
      },
      closure: {
        init: call('storage.closure', 'init'),
        inspect: call('storage.closure', 'inspect'),
        resolve: call('storage.closure', 'resolve'),
        pin: call('storage.closure', 'pin'),
        unpin: call('storage.closure', 'unpin'),
      },
    } as unknown as StorageApi;
    this.search = {
      health: call('search', 'health'),
      query: call('search', 'query'),
      fetch: call('search', 'fetch'),
      capture: call('search', 'capture'),
      readStored: call('search', 'readStored'),
      searchStored: call('search', 'searchStored'),
      clip: call('search', 'clip'),
      events: {
        list: call('search', 'events.list'),
        get: call('search', 'events.get'),
        clear: call('search', 'events.clear'),
      },
      tabs: {
        list: call('search', 'tabs.list'),
        open: call('search', 'tabs.open'),
        close: call('search', 'tabs.close'),
      },
      bookmarks: {
        list: call('search', 'bookmarks.list'),
        add: call('search', 'bookmarks.add'),
        delete: call('search', 'bookmarks.delete'),
      },
      cdp: {
        status: call('search', 'cdp.status'),
        doctor: call('search', 'cdp.doctor'),
        start: call('search', 'cdp.start'),
        stop: call('search', 'cdp.stop'),
        navigate: call('search', 'cdp.navigate'),
        back: call('search', 'cdp.back'),
        forward: call('search', 'cdp.forward'),
        reload: call('search', 'cdp.reload'),
        resize: call('search', 'cdp.resize'),
        input: call('search', 'cdp.input'),
        screenshot: call('search', 'cdp.screenshot'),
        extract: call('search', 'cdp.extract'),
      },
    } as unknown as SearchApi;
    this.time = {
      activities: {
        tree: call('time', 'activities.tree'),
        create: call('time', 'activities.create'),
        update: call('time', 'activities.update'),
        delete: call('time', 'activities.delete'),
        setDefaultChild: call('time', 'activities.setDefaultChild'),
      },
      timetables: {
        list: call('time', 'timetables.list'),
        upsert: call('time', 'timetables.upsert'),
        delete: call('time', 'timetables.delete'),
      },
      clock: {
        status: call('time', 'clock.status'),
        start: call('time', 'clock.start'),
        pause: call('time', 'clock.pause'),
        resume: call('time', 'clock.resume'),
        nextSegment: call('time', 'clock.nextSegment'),
        stop: call('time', 'clock.stop'),
      },
      entries: {
        list: call('time', 'entries.list'),
        delete: call('time', 'entries.delete'),
      },
      stats: {
        summary: call('time', 'stats.summary'),
      },
      files: {
        sync: call('time', 'files.sync'),
      },
    } as unknown as TimeApi;
    this.chem = {
      samples: {
        list: call('chem', 'samples.list'),
        get: call('chem', 'samples.get'),
      },
      parse: call('chem', 'parse'),
      emit: call('chem', 'emit'),
      analyze: call('chem', 'analyze'),
      measure: call('chem', 'measure'),
      transform: {
        supercell: call('chem', 'transform.supercell'),
      },
    } as unknown as ChemApi;
    this.materials = {
      info: call('materials', 'info'),
      ingest: call('materials', 'ingest'),
      list: call('materials', 'list'),
      search: call('materials', 'search'),
      get: call('materials', 'get'),
      updateMeta: call('materials', 'updateMeta'),
      delete: call('materials', 'delete'),
      attach: call('materials', 'attach'),
      annotate: call('materials', 'annotate'),
      listAnnotations: call('materials', 'listAnnotations'),
      deleteAnnotation: call('materials', 'deleteAnnotation'),
      exportBibliography: call('materials', 'exportBibliography'),
      exportAnnotationsProduct: call('materials', 'exportAnnotationsProduct'),
      importFolder: call('materials', 'importFolder'),
      syncZotero: call('materials', 'syncZotero'),
      migrateLegacyDatasets: call('materials', 'migrateLegacyDatasets'),
      tagCreate: call('materials', 'tagCreate'),
      tagUpdate: call('materials', 'tagUpdate'),
      tagDelete: call('materials', 'tagDelete'),
      tagAssign: call('materials', 'tagAssign'),
      tagUnassign: call('materials', 'tagUnassign'),
      tagTree: call('materials', 'tagTree'),
      collectionCreate: call('materials', 'collectionCreate'),
      collectionUpdate: call('materials', 'collectionUpdate'),
      collectionDelete: call('materials', 'collectionDelete'),
      collectionAddItems: call('materials', 'collectionAddItems'),
      collectionRemoveItems: call('materials', 'collectionRemoveItems'),
      collectionTree: call('materials', 'collectionTree'),
      smartCollectionCreate: call('materials', 'smartCollectionCreate'),
      smartCollectionDelete: call('materials', 'smartCollectionDelete'),
      smartCollectionEval: call('materials', 'smartCollectionEval'),
    } as unknown as MaterialsApi;
    this.design = {
      health: call('design', 'health'),
      info: call('design', 'info'),
      fileCreate: call('design', 'fileCreate'),
      fileGet: call('design', 'fileGet'),
      fileList: call('design', 'fileList'),
      fileDelete: call('design', 'fileDelete'),
      pageUpsert: call('design', 'pageUpsert'),
      pageList: call('design', 'pageList'),
      boardUpsert: call('design', 'boardUpsert'),
      boardGet: call('design', 'boardGet'),
      boardList: call('design', 'boardList'),
      boardDelete: call('design', 'boardDelete'),
      boardRenderSvg: call('design', 'boardRenderSvg'),
      boardImportSvg: call('design', 'boardImportSvg'),
      componentUpsert: call('design', 'componentUpsert'),
      componentList: call('design', 'componentList'),
      componentInstantiate: call('design', 'componentInstantiate'),
      tokensList: call('design', 'tokensList'),
      tokensGet: call('design', 'tokensGet'),
      tokensSet: call('design', 'tokensSet'),
      tokensResolve: call('design', 'tokensResolve'),
      tokensProject: call('design', 'tokensProject'),
      tokensContrast: call('design', 'tokensContrast'),
      whereUsed: call('design', 'whereUsed'),
      penpotConfigure: call('design', 'penpotConfigure'),
      penpotStatus: call('design', 'penpotStatus'),
      penpotPull: call('design', 'penpotPull'),
      penpotPush: call('design', 'penpotPush'),
      bake: call('design', 'bake'),
    } as unknown as DesignApi;
    this.manager = {
      health: call('manager', 'health'),
      info: call('manager', 'info'),
      projectCreate: call('manager', 'projectCreate'),
      projectGet: call('manager', 'projectGet'),
      projectList: call('manager', 'projectList'),
      projectUpdate: call('manager', 'projectUpdate'),
      workflowTarget: call('manager', 'workflowTarget'),
      workflowIssueCreate: call('manager', 'workflowIssueCreate'),
      workflowStatus: call('manager', 'workflowStatus'),
      issueCreate: call('manager', 'issueCreate'),
      issueGet: call('manager', 'issueGet'),
      issueList: call('manager', 'issueList'),
      issueUpdate: call('manager', 'issueUpdate'),
      issueDelete: call('manager', 'issueDelete'),
      issueBulkUpdate: call('manager', 'issueBulkUpdate'),
      commentAdd: call('manager', 'commentAdd'),
      commentList: call('manager', 'commentList'),
      cycleCreate: call('manager', 'cycleCreate'),
      cycleList: call('manager', 'cycleList'),
      cycleUpdate: call('manager', 'cycleUpdate'),
      cycleBurndown: call('manager', 'cycleBurndown'),
      moduleCreate: call('manager', 'moduleCreate'),
      moduleList: call('manager', 'moduleList'),
      moduleUpdate: call('manager', 'moduleUpdate'),
      moduleSummary: call('manager', 'moduleSummary'),
      milestoneCreate: call('manager', 'milestoneCreate'),
      milestoneList: call('manager', 'milestoneList'),
      milestoneUpdate: call('manager', 'milestoneUpdate'),
      linkAdd: call('manager', 'linkAdd'),
      linkRemove: call('manager', 'linkRemove'),
      linkGraph: call('manager', 'linkGraph'),
      blockingChain: call('manager', 'blockingChain'),
      agentDispatch: call('manager', 'agentDispatch'),
      planeConfigure: call('manager', 'planeConfigure'),
      planeStatus: call('manager', 'planeStatus'),
      planeSync: call('manager', 'planeSync'),
      planeWebhook: call('manager', 'planeWebhook'),
      bake: call('manager', 'bake'),
    } as unknown as ManagerApi;
    this.server = {
      info: call('server', 'info'),
    } as unknown as ServerApi;
    this.system = {
      prepareShutdown: call('system', 'prepareShutdown'),
      registerPage: call('system', 'registerPage'),
      unregisterPage: call('system', 'unregisterPage'),
      getSessionSnapshot: call('system', 'getSessionSnapshot'),
      ackSessionRestore: call('system', 'ackSessionRestore'),
      protocolInfo: call('system', 'protocolInfo'),
    } as unknown as SystemApi;
  }

  /** 当前生效的服务端端点（诊断用；auto 模式返回最近一次绑定的端点） */
  public get endpoints_(): NormalizedEndpoints {
    return this.endpoints;
  }

  /** 当前绑定的服务端 HTTP 基址（auto 模式发现完成后即为活跃实例地址） */
  public get currentServerUrl(): string {
    return this.endpoints.httpBase;
  }

  private nextRequestId(): string {
    requestCounter += 1;
    return `rreq_${Date.now().toString(36)}_${requestCounter}`;
  }

  // ---------- 自动发现端点同步 ----------

  /**
   * 确保端点就绪：
   * - 显式 URL：静态绑定，直接返回；
   * - auto 模式：每次调用先廉价读取活跃指针（~/.union/active-server.json），
   *   仅当 URL 变化时才探活并重绑 —— `uni server use` 切换后下一次请求即无缝迁移。
   */
  private async ensureEndpoints(force = false): Promise<NormalizedEndpoints> {
    if (!this.autoDiscovery) return this.endpoints;
    if (!this.endpointSync) {
      this.endpointSync = this.syncAutoEndpoints(force).finally(() => {
        this.endpointSync = null;
      });
    }
    await this.endpointSync;
    return this.endpoints;
  }

  private async syncAutoEndpoints(force: boolean): Promise<void> {
    if (!force && this.boundUrl) {
      // 环境变量为显式覆盖语义：始终最先生效
      const fromEnv = envServerUrl(this.discoveryOptions);
      if (fromEnv) {
        if (fromEnv !== this.boundUrl) this.rebind(fromEnv);
        return;
      }
      // 快路径：只廉价读指针，无网络开销
      const meta = await loadActiveServerMeta(this.discoveryOptions);
      const raw = meta?.serverUrl?.trim();
      if (!raw) return; // 指针缺失：保持当前绑定，故障路径由 force 兜底
      const url = normalizeServerUrl(raw).httpBase;
      if (url === this.boundUrl) return;
      if (await probeServerHealth(url, this.fetchFn, this.discoveryOptions.probeTimeoutMs)) {
        this.rebind(url);
        return;
      }
      // 新指针不健康 → 落入完整自愈链
    }
    const resolved = await resolveActiveServerUrl(undefined, this.discoveryOptions);
    if (resolved !== this.boundUrl) this.rebind(resolved);
  }

  /** 重绑端点；若 WS 事件通道已连接旧实例则立即迁移到新活跃实例 */
  private rebind(url: string): void {
    this.endpoints = normalizeServerUrl(url);
    this.boundUrl = this.endpoints.httpBase;
    if (this.eventChannel && this.eventChannelUrl !== this.endpoints.wsUrl) {
      this.rebindingChannel = true;
      try {
        this.eventChannel.close();
      } catch {
        // 通道已死时忽略
      }
      this.rebindingChannel = false;
      this.eventChannel = null;
      this.eventChannelUrl = null;
      if (this.eventHandlers.size > 0 && !this.channelDisposed) {
        this.connectEvents();
      }
    }
  }

  /** 网络失败后（auto 模式）强制重新发现；端点变化返回 true（调用方可安全重试） */
  private async selfHealAfterNetworkError(): Promise<boolean> {
    if (!this.autoDiscovery) return false;
    const before = this.endpoints.httpBase;
    await this.ensureEndpoints(true);
    return this.endpoints.httpBase !== before;
  }

  /** 健康探测：GET /health（auto 模式下失败自愈重试一次） */
  public async ping(timeoutMs = 4000): Promise<GatewayHealth> {
    const endpoints = await this.ensureEndpoints();
    try {
      return await this.pingOnce(endpoints, timeoutMs);
    } catch (err) {
      if (
        err instanceof GatewayClientError &&
        err.code === 'NETWORK_ERROR' &&
        (await this.selfHealAfterNetworkError())
      ) {
        return this.pingOnce(this.endpoints, timeoutMs);
      }
      throw err;
    }
  }

  private async pingOnce(endpoints: NormalizedEndpoints, timeoutMs: number): Promise<GatewayHealth> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchFn(`${endpoints.httpBase}/health`, {
        method: 'GET',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        throw new GatewayClientError('NETWORK_ERROR', `/health 返回 ${res.status}`);
      }
      return (await res.json()) as GatewayHealth;
    } catch (err) {
      if (err instanceof GatewayClientError) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      const code: GatewayErrorCode = /abort/i.test(reason) ? 'TIMEOUT' : 'NETWORK_ERROR';
      throw new GatewayClientError(code, `/health 探测失败 (${endpoints.httpBase}): ${reason}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** 原始请求保留业务错误响应。传输失败或协议错误时抛出 GatewayClientError。 */
  public async request(
    ns: string,
    method: string,
    params?: Record<string, unknown>
  ): Promise<GatewayResponse> {
    const request = this.buildRequest(ns, method, params);
    const endpoints = await this.ensureEndpoints();
    try {
      return await this.dispatchRequest(endpoints, request);
    } catch (err) {
      if (
        err instanceof GatewayClientError &&
        err.code === 'NETWORK_ERROR' &&
        (await this.selfHealAfterNetworkError()) &&
        this.endpoints.httpBase !== endpoints.httpBase
      ) {
        // 请求从未抵达旧实例（连接层失败），切换到新活跃实例重试一次是安全的
        return this.dispatchRequest(this.endpoints, request);
      }
      throw err;
    }
  }

  private buildRequest(ns: string, method: string, params?: Record<string, unknown>): GatewayRequest {
    const request: GatewayRequest = {
      id: this.nextRequestId(),
      ns,
      method,
      params: params ?? {},
      ts: Date.now(),
    };
    if (this.options.client) request.client = this.options.client;
    if (this.options.token) request.auth = { token: this.options.token };
    return request;
  }

  private ownerFor(endpoint: NormalizedEndpoints): string | undefined {
    if (!this.options.localOwnerToken || this.options.token || this.options.eventOperationId ||
        !/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}$/.test(endpoint.httpBase)) return;
    return this.options.localOwnerToken(endpoint.httpBase);
  }

  private async dispatchRequest(
    endpoints: NormalizedEndpoints,
    request: GatewayRequest
  ): Promise<GatewayResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    // Resolve again for each attempt. Never carry a credential through auto-rebinding.
    const owner = this.ownerFor(endpoints);
    const token = owner ?? this.options.token;
    if (token) headers['Authorization'] = 'Bearer ' + token;
    try {
      res = await this.fetchFn(`${endpoints.httpBase}/rpc`, {
        method: 'POST',
        headers,
        body: JSON.stringify(owner ? { ...request, auth: { token: owner } } : request),
        ...(owner && { redirect: 'error' as const }),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const reason = err instanceof Error ? err.message : String(err);
      const code: GatewayErrorCode = /abort/i.test(reason) ? 'TIMEOUT' : 'NETWORK_ERROR';
      throw new GatewayClientError(code, `无法连接 UniGateway (${endpoints.httpBase}): ${reason}`);
    }
    clearTimeout(timer);

    if (!res.ok) {
      throw new GatewayClientError('NETWORK_ERROR', `网关 HTTP ${res.status} (${request.ns}.${request.method})`);
    }
    let body: GatewayResponse;
    try {
      body = (await res.json()) as GatewayResponse;
    } catch {
      // 已收到响应，原请求可能已生效。协议错误不能触发切换实例后重放。
      throw new GatewayClientError('INTERNAL', `网关响应不可解析 (${request.ns}.${request.method})`);
    }
    if (
      !body || typeof body !== 'object' || Array.isArray(body) ||
      typeof body.ok !== 'boolean' || body.id !== request.id ||
      body.ns !== request.ns || body.method !== request.method ||
      (body.error !== undefined &&
        (body.ok || !body.error || typeof body.error.code !== 'string' || typeof body.error.message !== 'string'))
    ) {
      throw new GatewayClientError('INTERNAL', `网关响应无效或不匹配 (${request.ns}.${request.method})`);
    }
    return body;
  }

  /** 语义化调用：成功解包 result，失败抛 GatewayClientError */
  public async call<T = unknown>(
    ns: string,
    method: string,
    params?: Record<string, unknown>
  ): Promise<T> {
    const response = await this.request(ns, method, params);
    if (response.ok !== true) {
      throw new GatewayClientError(
        response.error?.code ?? 'INTERNAL',
        response.error?.message ?? '网关调用失败',
        response.error?.details,
        response
      );
    }
    return response.result as T;
  }

  // ---------- 事件通道 ----------

  /** 订阅服务端事件；返回取消订阅函数。首个订阅者会触发 WS 连接。 */
  public onEvent(handler: (ev: GatewayServerEvent) => void): () => void {
    this.eventHandlers.add(handler);
    if (!this.eventChannel && !this.channelDisposed) this.connectEvents();
    return () => {
      this.eventHandlers.delete(handler);
      if (this.options.eventOperationId && this.eventHandlers.size === 0) this.eventChannel?.close(1000);
    };
  }

  private connectEvents(): void {
    if (this.channelDisposed || this.eventChannel) return;
    const openChannel = (): void => {
      if (this.channelDisposed || this.eventChannel) return;
      this.eventChannelUrl = this.endpoints.wsUrl;
      const owner = this.options.wsFactory ? undefined : this.ownerFor(this.endpoints);
      const factory = owner ? defaultWsFactory(owner) : this.wsFactory;
      this.eventChannel = factory(this.endpoints.wsUrl, {
        onOpen: () => {
          this.reconnectAttempt = 0;
          const operationId = this.options.eventOperationId;
          if (operationId) {
            this.eventChannel?.send(JSON.stringify({type: 'subscribe', token: this.options.token, operationId}));
          }
        },
        onMessage: text => {
          let ev: GatewayServerEvent;
          try {
            ev = JSON.parse(text) as GatewayServerEvent;
          } catch {
            return;
          }
          if (this.options.eventOperationId && (
            (ev?.type !== 'subscribed' && ev?.type !== 'operation') ||
            ev.operationId !== this.options.eventOperationId
          )) return;
          for (const handler of Array.from(this.eventHandlers)) {
            try {
              handler(ev);
            } catch {
              // 单个订阅者异常不影响其他订阅者
            }
          }
        },
        onClose: (code) => {
          this.eventChannel = null;
          this.eventChannelUrl = null;
          if (this.rebindingChannel) return; // rebind 迁移通道，无需退避重连
          // Explicit replacement or denial ends the session. Do not evict its replacement by reconnecting.
          if (code === 1008 || (this.options.eventOperationId && code === 1000)) return;
          this.scheduleReconnect();
        },
        onError: () => {
          // onClose 会随后触发并调度重连
        },
      });
    };
    if (this.autoDiscovery) {
      // auto 模式：先同步活跃端点再连接（重连时自然迁移到新活跃实例）
      void this.ensureEndpoints().then(openChannel, () => undefined);
    } else {
      openChannel();
    }
  }

  private scheduleReconnect(): void {
    if (this.channelDisposed || this.reconnectTimer) return;
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 6);
    const delay = Math.min(500 * 2 ** (this.reconnectAttempt - 1), 10_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.eventHandlers.size > 0 && !this.channelDisposed) this.connectEvents();
    }, delay);
  }

  /** 释放事件通道（RPC 通道无状态，无需释放） */
  public dispose(): void {
    this.channelDisposed = true;
    this.eventHandlers.clear();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.eventChannel?.close();
    this.eventChannel = null;
  }
}

/** 快捷工厂 */
export function createGatewayRemoteClient(options?: GatewayRemoteOptions): GatewayRemoteClient {
  return new GatewayRemoteClient(options);
}

export type { AgentTelemetrySessionView };
