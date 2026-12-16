import * as vscode from 'vscode'
import * as path from 'path'
import * as fs from 'fs'
import {
    resolveDatasetAsync,
    saveDatasetWithFallback,
    type DatasetReadRpcLike,
    type ResolvedDatasetResult
} from './protocol'
import {
    DatasetChangeRelay,
    type DatasetChangeNotification,
    type GatewayEventSourceLike
} from './datasetEvents'
import { gatewayClient, subscribeGatewayEvents } from '../office/datasetBridge'

export type { DatasetChangeNotification } from './datasetEvents'

export interface VaultManagerOptions {
    /** 可选注入的 dataset.* RPC 客户端（缺省使用全局 gatewayClient().dataset） */
    datasetClient?: DatasetReadRpcLike | null
    /** 可选注入的 Gateway 事件流来源（缺省订阅全局 GatewayRemoteClient WS） */
    gatewayEventSource?: GatewayEventSourceLike | null
    /** `.unimap/kernels.db*` 防抖毫秒数，默认 300ms */
    kernelsDbDebounceMs?: number
}

export class VaultManager {
    private static instance: VaultManager | undefined
    private _onDidChangeDataset = new vscode.EventEmitter<DatasetChangeNotification>()
    public readonly onDidChangeDataset = this._onDidChangeDataset.event

    private watchers: vscode.FileSystemWatcher[] = []
    private readonly relay: DatasetChangeRelay
    private readonly injectedDatasetClient?: DatasetReadRpcLike | null

    private constructor(options: VaultManagerOptions = {}) {
        this.injectedDatasetClient = options.datasetClient
        this.relay = new DatasetChangeRelay(
            (ev) => this._onDidChangeDataset.fire(ev),
            { kernelsDbDebounceMs: options.kernelsDbDebounceMs ?? 300 }
        )
        this.initWatchers()
        this.initGatewaySubscription(options.gatewayEventSource)
    }

    public static getInstance(): VaultManager {
        if (!VaultManager.instance) {
            VaultManager.instance = new VaultManager()
        }
        return VaultManager.instance
    }

    /** 仅在已初始化时释放单例（避免 deactivate 反向新建实例触发连接） */
    public static disposeIfInitialized(): void {
        VaultManager.instance?.dispose()
    }

    /** 创建独立实例（用于隔离测试，不影响全局单例） */
    public static createIsolated(options: VaultManagerOptions): VaultManager {
        return new VaultManager(options)
    }

    private getDatasetClient(): DatasetReadRpcLike | null {
        if (this.injectedDatasetClient !== undefined) {
            return this.injectedDatasetClient
        }
        try {
            return gatewayClient().dataset
        } catch {
            return null
        }
    }

    private initWatchers() {
        // 1. 保留旧版 JSON 文件监听：.unimap/datasets 与 .unidataset
        const w1 = vscode.workspace.createFileSystemWatcher('**/.unimap/datasets/**/*.json')
        const w2 = vscode.workspace.createFileSystemWatcher('**/.unidataset/**/*.json')
        // 2. Phase 5 兼容监听：DbKernel SQLite 数据库及 WAL/SHM 变更（适度防抖）
        const w3 = vscode.workspace.createFileSystemWatcher('**/.unimap/kernels.db*')

        const handleLegacyFileChange = (e: vscode.Uri) => {
            this.relay.notifyLegacyJsonFile(e.fsPath)
        }
        const handleKernelsDbChange = (e: vscode.Uri) => {
            this.relay.notifyKernelsDbChange(e.fsPath)
        }

        w1.onDidChange(handleLegacyFileChange)
        w1.onDidCreate(handleLegacyFileChange)
        w1.onDidDelete(handleLegacyFileChange)
        w2.onDidChange(handleLegacyFileChange)
        w2.onDidCreate(handleLegacyFileChange)
        w2.onDidDelete(handleLegacyFileChange)
        w3.onDidChange(handleKernelsDbChange)
        w3.onDidCreate(handleKernelsDbChange)
        w3.onDidDelete(handleKernelsDbChange)

        this.watchers.push(w1, w2, w3)
    }

    private initGatewaySubscription(customSource?: GatewayEventSourceLike | null) {
        if (customSource === null) return
        const source: GatewayEventSourceLike = customSource ?? {
            onEvent: (handler) => subscribeGatewayEvents(handler)
        }
        // 连接失败静默降级：attachGateway 内部吸收异常，绝不阻断本地监听
        this.relay.attachGateway(source)
    }

    /**
     * 解析当前生效的 Vault 目录根路径
     */
    public resolveVaultRoot(documentUri?: vscode.Uri): string {
        const configPath = vscode.workspace.getConfiguration('unidoc').get<string>('vaultPath')
        if (configPath && configPath.trim()) {
            const expanded = configPath.startsWith('~')
                ? path.join(process.env.HOME || '', configPath.slice(1))
                : configPath
            return path.resolve(expanded)
        }

        if (documentUri && documentUri.scheme === 'file') {
            let current = path.dirname(documentUri.fsPath)
            while (current && current !== path.dirname(current)) {
                if (
                    fs.existsSync(path.join(current, '.unimap')) ||
                    fs.existsSync(path.join(current, '.unidataset'))
                ) {
                    return current
                }
                current = path.dirname(current)
            }
        }

        const wsFolders = vscode.workspace.workspaceFolders
        if (wsFolders && wsFolders.length > 0) {
            return wsFolders[0].uri.fsPath
        }

        return process.cwd()
    }

    /**
     * 解析数据集并返回完整元信息（Gateway 权威内核优先，离线平滑降级回退本地旧 JSON）
     */
    public async resolveDatasetWithSource(
        vaultRoot: string,
        protocolUri: string
    ): Promise<ResolvedDatasetResult> {
        return resolveDatasetAsync(vaultRoot, protocolUri, {
            datasetClient: this.getDatasetClient()
        })
    }

    /**
     * 读取指定协议 URI 对应的数据集实体内容（Gateway dataset.read 优先，离线回退本地 JSON）
     */
    public async readDatasetSnapshot(vaultRoot: string, protocolUri: string): Promise<unknown | null> {
        const resolved = await this.resolveDatasetWithSource(vaultRoot, protocolUri)
        return resolved.exists ? resolved.data : null
    }

    /**
     * 将正文中对活块的修改反向写回数据集（Gateway dataset.save 优先，离线降级写回本地 JSON）
     */
    public async writeDatasetSnapshot(vaultRoot: string, protocolUri: string, data: unknown): Promise<boolean> {
        const res = await saveDatasetWithFallback(vaultRoot, protocolUri, data, {
            datasetClient: this.getDatasetClient()
        })
        if (!res.ok && res.error) {
            console.error('Failed to write dataset snapshot:', res.error)
        }
        return res.ok
    }

    public dispose() {
        this.relay.dispose()
        this.watchers.forEach((w) => w.dispose())
        this.watchers = []
        this._onDidChangeDataset.dispose()
        if (VaultManager.instance === this) {
            VaultManager.instance = undefined
        }
    }
}
