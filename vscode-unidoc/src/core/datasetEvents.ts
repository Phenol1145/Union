import type { GatewayServerEvent } from '@uni/gateway-client'

/** 数据集变更通知载荷（兼容旧 { uri, filePath } 契约并扩展来源元数据） */
export interface DatasetChangeNotification {
    /** 变更目标 URI：精确 `unidataset://<category>/<id>` 或通配刷新 `unidataset://*` */
    uri: string
    /** 关联本地路径（旧 JSON 监听 / kernels.db / vault-switched 根路径；WS RPC 事件可为空串） */
    filePath: string
    /** 事件来源 */
    source?: 'file' | 'kernels-db' | 'gateway'
    /** 触发本次刷新的 RPC 方法名（如 save / delete / syncZotero） */
    method?: string
    /** 是否为 Vault 切换引发的全量刷新 */
    vaultSwitched?: boolean
}

export const WILDCARD_DATASET_URI = 'unidataset://*'

const DATASET_REFRESH_METHODS = new Set<string>(['save', 'delete', 'syncZotero'])

/**
 * 将本地旧 JSON 文件路径解析为数据集变更事件。
 * 兼容 `.unimap/datasets/<cat>/<id>.json`、`.unidataset/<cat>/<id>.json`、`.unidataset/datasets/<cat>/<id>.json`。
 */
export function parseLegacyDatasetFileChange(filePath: string): DatasetChangeNotification | null {
    const norm = filePath.replace(/\\/g, '/')
    const match = norm.match(/\.(unimap\/datasets|unidataset(?:\/datasets)?)\/([a-z]+)\/([^/]+)\.json$/i)
    if (!match) return null
    const category = match[2].toLowerCase()
    const id = match[3]
    return {
        uri: `unidataset://${category}/${id}`,
        filePath,
        source: 'file'
    }
}

/**
 * 将 UniEngine Gateway WebSocket 事件映射为数据集刷新通知；无关事件返回 null。
 * 监听范围：
 * - `rpc`（`ok !== false`，`ns === 'dataset'`，且 `method` 为 `save` / `delete` / `syncZotero`）
 * - `vault-switched`（服务端切换 Vault 触发全量刷新）
 */
export function mapGatewayEventToDatasetChange(ev: GatewayServerEvent): DatasetChangeNotification | null {
    if (!ev || typeof ev !== 'object') return null

    if (ev.type === 'vault-switched') {
        return {
            uri: WILDCARD_DATASET_URI,
            filePath: ev.payload?.root ?? '',
            source: 'gateway',
            vaultSwitched: true
        }
    }

    if (ev.type === 'rpc' && ev.ok && ev.ns === 'dataset' && DATASET_REFRESH_METHODS.has(ev.method)) {
        const isZoteroSync = ev.method === 'syncZotero'
        const category = ev.detail?.category ?? (isZoteroSync ? 'literature' : undefined)
        const id = ev.detail?.id ?? (isZoteroSync ? 'papers' : undefined)
        const uri = category && id ? `unidataset://${category}/${id}` : WILDCARD_DATASET_URI
        return {
            uri,
            filePath: ev.detail?.path ?? ev.detail?.file ?? '',
            source: 'gateway',
            method: ev.method
        }
    }

    return null
}

export interface GatewayEventSourceLike {
    onEvent(handler: (ev: GatewayServerEvent) => void): () => void
}

/**
 * 数据集变更事件中继器（零 vscode 依赖，便于 VaultManager 复用与单元测试）：
 * - 负责订阅 Gateway WS 事件流（连接/订阅失败静默降级）；
 * - 负责对 `.unimap/kernels.db*` 变更做适度防抖合并；
 * - `dispose()` 干净退订并取消挂起定时器。
 */
export class DatasetChangeRelay {
    private unsubGateway: (() => void) | null = null
    private kernelsDbTimer: ReturnType<typeof setTimeout> | null = null
    private latestKernelsDbPath = ''
    private disposed = false

    constructor(
        private readonly emit: (event: DatasetChangeNotification) => void,
        private readonly options: {
            kernelsDbDebounceMs?: number
        } = {}
    ) {}

    /** 绑定 Gateway WS 事件流；连接或订阅抛错时静默降级不中断宿主 */
    public attachGateway(source: GatewayEventSourceLike | null | undefined): boolean {
        this.detachGateway()
        if (this.disposed || !source) return false
        try {
            this.unsubGateway = source.onEvent((ev) => {
                if (this.disposed) return
                const mapped = mapGatewayEventToDatasetChange(ev)
                if (mapped) {
                    this.emit(mapped)
                }
            })
            return true
        } catch {
            this.unsubGateway = null
            return false
        }
    }

    /** 退订当前 Gateway WS 通道 */
    public detachGateway(): void {
        if (this.unsubGateway) {
            try {
                this.unsubGateway()
            } catch {
                // ignore unsubscribe error
            }
            this.unsubGateway = null
        }
    }

    /** 处理旧版 JSON 文件变更（立即可精确路由到 unidataset://<cat>/<id>） */
    public notifyLegacyJsonFile(filePath: string): void {
        if (this.disposed) return
        const mapped = parseLegacyDatasetFileChange(filePath)
        if (mapped) {
            this.emit(mapped)
        }
    }

    /** 处理 `.unimap/kernels.db*`（含 -wal/-shm）文件变动，适度防抖合并为一次通配刷新 */
    public notifyKernelsDbChange(filePath: string): void {
        if (this.disposed) return
        this.latestKernelsDbPath = filePath
        if (this.kernelsDbTimer) {
            clearTimeout(this.kernelsDbTimer)
        }
        const delayMs = this.options.kernelsDbDebounceMs ?? 300
        this.kernelsDbTimer = setTimeout(() => {
            this.kernelsDbTimer = null
            if (this.disposed) return
            this.emit({
                uri: WILDCARD_DATASET_URI,
                filePath: this.latestKernelsDbPath,
                source: 'kernels-db'
            })
        }, delayMs)
    }

    /** 干净释放全部监听与挂起定时器 */
    public dispose(): void {
        this.disposed = true
        this.detachGateway()
        if (this.kernelsDbTimer) {
            clearTimeout(this.kernelsDbTimer)
            this.kernelsDbTimer = null
        }
    }
}
