import * as path from 'path'
import * as fs from 'fs'
import { DatasetCategory, LiveBindingContract } from './types'

export interface ParsedProtocolUri {
    scheme: 'unidataset' | 'unidoc' | 'unimap' | 'unknown'
    raw: string
    category: DatasetCategory | 'block' | 'map' | 'custom'
    targetId: string
    subId?: string // 针对 blockId / nodeId
    query: Record<string, string>
    anchor?: string
}

const KNOWN_CATEGORIES = new Set<string>([
    'tables',
    'graphs',
    'code',
    'literature',
    'docs',
    'web',
    'materials',
    'mixed'
])

/**
 * 解析 Uni- 拓扑协议 URI
 * 样例：
 * - unidataset://tables/quarterly_kpi?view=matrix
 * - unidataset://literature/attention_is_all_you_need#cite
 * - unidataset://code/main_ts?start=10&end=45
 * - unidoc://block/research_doc_2026/blk_summary
 * - unimap://node/architecture_overview/node_core_engine
 */
export function parseProtocolUri(uri: string): ParsedProtocolUri {
    if (!uri || typeof uri !== 'string') {
        return {
            scheme: 'unknown',
            raw: uri || '',
            category: 'custom',
            targetId: '',
            query: {}
        }
    }

    const trimmed = uri.trim()
    let urlString = trimmed

    // 处理无双斜杠的简写情况，如 unidataset:tables/kpi
    if (urlString.startsWith('unidataset:') && !urlString.startsWith('unidataset://')) {
        urlString = 'unidataset://' + urlString.slice('unidataset:'.length)
    } else if (urlString.startsWith('unidoc:') && !urlString.startsWith('unidoc://')) {
        urlString = 'unidoc://' + urlString.slice('unidoc:'.length)
    } else if (urlString.startsWith('unimap:') && !urlString.startsWith('unimap://')) {
        urlString = 'unimap://' + urlString.slice('unimap:'.length)
    }

    try {
        const parsed = new URL(urlString)
        const scheme = parsed.protocol.replace(':', '') as ParsedProtocolUri['scheme']
        const query: Record<string, string> = {}
        parsed.searchParams.forEach((val, key) => {
            query[key] = val
        })

        const anchor = parsed.hash ? parsed.hash.replace(/^#/, '') : undefined

        if (scheme === 'unidataset') {
            const host = parsed.host // 例如 tables 或 vaultName
            const pathname = parsed.pathname.replace(/^\/+/, '') // 例如 quarterly_kpi 或 tables/quarterly_kpi

            let category: DatasetCategory | 'custom' = 'custom'
            let targetId = ''

            if (KNOWN_CATEGORIES.has(host)) {
                category = host as DatasetCategory
                targetId = pathname
            } else {
                const parts = pathname.split('/')
                if (parts.length >= 2 && KNOWN_CATEGORIES.has(parts[0])) {
                    category = parts[0] as DatasetCategory
                    targetId = parts.slice(1).join('/')
                } else if (parts.length >= 1) {
                    category = 'tables'
                    targetId = parts[0]
                }
            }

            return {
                scheme: 'unidataset',
                raw: trimmed,
                category,
                targetId: cleanIdentifier(targetId),
                query,
                anchor
            }
        }

        if (scheme === 'unidoc') {
            // unidoc://block/<docId>/<blockId>
            const host = parsed.host
            const pathname = parsed.pathname.replace(/^\/+/, '')
            const parts = pathname.split('/')

            if (host === 'block') {
                return {
                    scheme: 'unidoc',
                    raw: trimmed,
                    category: 'block',
                    targetId: cleanIdentifier(parts[0] || ''),
                    subId: parts[1] ? cleanIdentifier(parts[1]) : undefined,
                    query,
                    anchor
                }
            }

            return {
                scheme: 'unidoc',
                raw: trimmed,
                category: 'block',
                targetId: cleanIdentifier(host),
                subId: parts[0] ? cleanIdentifier(parts[0]) : undefined,
                query,
                anchor
            }
        }

        if (scheme === 'unimap') {
            // unimap://node/<mapId>/<nodeId>
            const host = parsed.host
            const pathname = parsed.pathname.replace(/^\/+/, '')
            const parts = pathname.split('/')

            if (host === 'node') {
                return {
                    scheme: 'unimap',
                    raw: trimmed,
                    category: 'map',
                    targetId: cleanIdentifier(parts[0] || ''),
                    subId: parts[1] ? cleanIdentifier(parts[1]) : undefined,
                    query,
                    anchor
                }
            }

            return {
                scheme: 'unimap',
                raw: trimmed,
                category: 'map',
                targetId: cleanIdentifier(host),
                subId: parts[0] ? cleanIdentifier(parts[0]) : undefined,
                query,
                anchor
            }
        }

        return {
            scheme: 'unknown',
            raw: trimmed,
            category: 'custom',
            targetId: cleanIdentifier(parsed.pathname),
            query,
            anchor
        }
    } catch {
        // Fallback 正则解析
        const match = trimmed.match(/^([a-z]+):\/\/([^/?#]+)(?:\/([^?#]+))?(?:\?([^#]*))?(?:#(.*))?$/i)
        if (match) {
            const [, schemeStr, host, pathPart, queryStr, hashPart] = match
            const query: Record<string, string> = {}
            if (queryStr) {
                queryStr.split('&').forEach((p) => {
                    const [k, v] = p.split('=')
                    if (k) query[decodeURIComponent(k)] = decodeURIComponent(v || '')
                })
            }
            return {
                scheme: (schemeStr as ParsedProtocolUri['scheme']) || 'unknown',
                raw: trimmed,
                category: KNOWN_CATEGORIES.has(host) ? (host as DatasetCategory) : 'custom',
                targetId: cleanIdentifier(pathPart || host),
                query,
                anchor: hashPart
            }
        }

        return {
            scheme: 'unknown',
            raw: trimmed,
            category: 'custom',
            targetId: trimmed,
            query: {}
        }
    }
}

function cleanIdentifier(id: string): string {
    return id.replace(/\\/g, '/').replace(/^\/+/, '')
}

/** 构造数据集 URI */
export function buildDatasetUri(
    category: DatasetCategory,
    id: string,
    query?: Record<string, string>,
    anchor?: string
): string {
    let uri = `unidataset://${category}/${encodeURIComponent(id)}`
    if (query && Object.keys(query).length > 0) {
        const q = Object.entries(query)
            .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
            .join('&')
        uri += `?${q}`
    }
    if (anchor) {
        uri += `#${encodeURIComponent(anchor)}`
    }
    return uri
}

/** 构造文档块 URI */
export function buildBlockUri(docId: string, blockId: string): string {
    return `unidoc://block/${encodeURIComponent(docId)}/${encodeURIComponent(blockId)}`
}

/** 构造思维导图节点 URI */
export function buildUnimapUri(mapId: string, nodeId: string): string {
    return `unimap://node/${encodeURIComponent(mapId)}/${encodeURIComponent(nodeId)}`
}

/**
 * 在 Vault 目录内解析数据集文件的绝对物理路径（兼容 Phase 5 前的旧 JSON 布局）
 * 兼容三种本地目录布局：
 * 1. <vaultRoot>/.unimap/datasets/<category>/<id>.json (Unimap 旧规范)
 * 2. <vaultRoot>/.unidataset/<category>/<id>.json (Unidataset 旧规范)
 * 3. <vaultRoot>/.unidataset/datasets/<category>/<id>.json (Unidataset 嵌套旧规范)
 *
 * 注：Phase 5 起权威数据集已收归 `<vaultRoot>/.unimap/kernels.db`（KernelDatasetStore），
 * 运行时预览与刷新请优先使用 `resolveDatasetAsync` 经 Gateway `dataset.read` 读取，
 * 本同步函数用于向后兼容及 Gateway 离线降级回退。
 */
export function resolveDatasetFile(
    vaultRoot: string,
    parsed: ParsedProtocolUri
): { filePath: string; exists: boolean } | null {
    if (parsed.scheme !== 'unidataset' || !parsed.targetId) {
        return null
    }

    const safeId = path.basename(parsed.targetId).replace(/[^A-Za-z0-9_.-]/g, '_')
    const fileName = safeId.endsWith('.json') ? safeId : `${safeId}.json`
    const resolvedRoot = path.resolve(vaultRoot)

    // 优先排查 .unimap/datasets
    const p1 = path.join(resolvedRoot, '.unimap', 'datasets', parsed.category, fileName)
    if (fs.existsSync(p1)) {
        return { filePath: p1, exists: true }
    }

    // 备选排查 .unidataset/<category> 与 .unidataset/datasets/<category>
    const p2 = path.join(resolvedRoot, '.unidataset', parsed.category, fileName)
    if (fs.existsSync(p2)) {
        return { filePath: p2, exists: true }
    }

    const p3 = path.join(resolvedRoot, '.unidataset', 'datasets', parsed.category, fileName)
    if (fs.existsSync(p3)) {
        return { filePath: p3, exists: true }
    }

    // 默认返回 p1 作为目标保存位置
    return { filePath: p1, exists: false }
}

/** Gateway `dataset.*` 最小 RPC 契约（便于单测注入与运行期解耦） */
export interface DatasetReadRpcLike {
    read(params: { category: string; id: string }): Promise<unknown>
    save?(params: { category: string; id: string; data: unknown }): Promise<{ id: string }>
}

/** 异步数据集解析结果（区分 Gateway 权威内核与本地旧 JSON 降级来源） */
export interface ResolvedDatasetResult {
    exists: boolean
    source: 'gateway' | 'local' | 'none'
    category: string
    id: string
    data: unknown | null
    /** 若存在本地旧路径，附带物理文件路径供降级或排查使用 */
    filePath?: string
    /** Gateway 读取异常时留存诊断信息（静默降级不抛出） */
    gatewayError?: unknown
}

/**
 * 异步解析数据集引用（Phase 5 权威解析链）：
 * 1. 优先调用 `GatewayRemoteClient.dataset.read(category, id)` 拉取 `KernelDatasetStore`（`kernels.db`）权威数据；
 * 2. 当 Gateway 离线、不可达或未命中时平滑降级回退读取本地旧 JSON 文件（`.unimap/datasets` / `.unidataset`）。
 */
export async function resolveDatasetAsync(
    vaultRoot: string,
    uriOrParsed: string | ParsedProtocolUri,
    options?: { datasetClient?: DatasetReadRpcLike | null }
): Promise<ResolvedDatasetResult> {
    const parsed = typeof uriOrParsed === 'string' ? parseProtocolUri(uriOrParsed) : uriOrParsed
    if (parsed.scheme !== 'unidataset' || !parsed.targetId) {
        return {
            exists: false,
            source: 'none',
            category: parsed.category,
            id: parsed.targetId,
            data: null
        }
    }

    const localResolved = resolveDatasetFile(vaultRoot, parsed)
    let gatewayError: unknown

    // 1. 优先经 Gateway dataset.read 拉取 KernelDatasetStore 权威数据
    if (options?.datasetClient && KNOWN_CATEGORIES.has(parsed.category)) {
        try {
            const remoteData = await options.datasetClient.read({
                category: parsed.category,
                id: parsed.targetId
            })
            if (remoteData !== null && remoteData !== undefined) {
                return {
                    exists: true,
                    source: 'gateway',
                    category: parsed.category,
                    id: parsed.targetId,
                    data: remoteData,
                    filePath: localResolved?.filePath
                }
            }
        } catch (err) {
            gatewayError = err
        }
    }

    // 2. Gateway 离线 / 未命中 → 平滑降级回退本地旧 JSON 文件
    if (localResolved && localResolved.exists) {
        try {
            const raw = await fs.promises.readFile(localResolved.filePath, 'utf8')
            const data = JSON.parse(raw) as unknown
            return {
                exists: true,
                source: 'local',
                category: parsed.category,
                id: parsed.targetId,
                data,
                filePath: localResolved.filePath,
                gatewayError
            }
        } catch {
            // 本地 JSON 损坏或不可读 → 按未命中返回
        }
    }

    return {
        exists: false,
        source: 'none',
        category: parsed.category,
        id: parsed.targetId,
        data: null,
        filePath: localResolved?.filePath,
        gatewayError
    }
}

/**
 * 异步写回数据集（活块双向同步）：
 * 1. 优先经 Gateway `dataset.save(category, id, data)` 写入 `KernelDatasetStore`；
 * 2. Gateway 不可达时降级原子写回本地旧 JSON 文件。
 */
export async function saveDatasetWithFallback(
    vaultRoot: string,
    uriOrParsed: string | ParsedProtocolUri,
    data: unknown,
    options?: { datasetClient?: DatasetReadRpcLike | null }
): Promise<{ ok: boolean; source: 'gateway' | 'local' | 'none'; filePath?: string; error?: unknown }> {
    const parsed = typeof uriOrParsed === 'string' ? parseProtocolUri(uriOrParsed) : uriOrParsed
    if (parsed.scheme !== 'unidataset' || !parsed.targetId) {
        return { ok: false, source: 'none' }
    }

    const localResolved = resolveDatasetFile(vaultRoot, parsed)

    if (options?.datasetClient?.save && KNOWN_CATEGORIES.has(parsed.category)) {
        try {
            await options.datasetClient.save({
                category: parsed.category,
                id: parsed.targetId,
                data
            })
            return { ok: true, source: 'gateway', filePath: localResolved?.filePath }
        } catch {
            // Gateway 离线或不可写 → 降级写回本地 JSON
        }
    }

    if (!localResolved) {
        return { ok: false, source: 'none' }
    }

    try {
        await fs.promises.mkdir(path.dirname(localResolved.filePath), { recursive: true })
        const tmp = `${localResolved.filePath}.${process.pid}.${Date.now()}.tmp`
        await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
        await fs.promises.rename(tmp, localResolved.filePath)
        return { ok: true, source: 'local', filePath: localResolved.filePath }
    } catch (err) {
        return { ok: false, source: 'none', filePath: localResolved.filePath, error: err }
    }
}

/**
 * 依据协议契约创建活块默认配置
 */
export function createLiveBinding(
    protocolUri: string,
    cachedSnapshot?: unknown
): LiveBindingContract {
    const parsed = parseProtocolUri(protocolUri)
    return {
        protocolUri,
        category: parsed.category,
        targetId: parsed.targetId,
        anchor: parsed.anchor || (parsed.query.start ? `${parsed.query.start}-${parsed.query.end || ''}` : undefined),
        bidirectional: true,
        cachedSnapshot,
        lastSyncMs: Date.now()
    }
}
