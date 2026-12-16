import { parseOlook, type OLookFile } from './olookFile'
import { createVolBackend, type VolBackend } from './volBackend'

/**
 * triple 卷存储后端
 *
 * 当 UI 运行在 triple UI host（如 Triple.app）里且镜像声明了 org.star.vol 时，
 * 宿主会在同源暴露 /star/v1 文件 API，文档以 .olook 文件落在宿主侧卷目录
 * （~/.star/vols/<name>/）。探测失败则一切照旧（Dexie/IndexedDB）。
 */

const API_BASE = '/star/v1'
const PROBE_TIMEOUT_MS = 600

let active = false
let probing: Promise<boolean> | null = null

async function fetchJson(file: string, init?: RequestInit): Promise<unknown> {
    const res = await fetch(`${API_BASE}/maps/${encodeURIComponent(file)}`, init)
    if (!res.ok) {
        const err = new Error(`vol ${init?.method ?? 'GET'} failed: ${file} (${res.status})`) as Error & { status?: number }
        err.status = res.status
        throw err
    }
    return res.json()
}

const io = {
    async list(): Promise<string[]> {
        const res = await fetch(`${API_BASE}/maps`)
        if (!res.ok) throw new Error(`vol list failed: ${res.status}`)
        const data = await res.json()
        return Array.isArray(data.maps) ? data.maps.map((m: { file: string }) => m.file) : []
    },

    async readFile(file: string): Promise<OLookFile> {
        const res = await fetch(`${API_BASE}/maps/${encodeURIComponent(file)}`)
        if (!res.ok) throw new Error(`vol read failed: ${file} (${res.status})`)
        return parseOlook(await res.text(), file)
    },

    async writeFile(file: string, wrapper: OLookFile): Promise<void> {
        await fetchJson(file, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(wrapper, null, 2),
        })
    },

    async removeFile(file: string): Promise<void> {
        try {
            await fetchJson(file, { method: 'DELETE' })
        } catch (err) {
            if ((err as { status?: number }).status !== 404) throw err
        }
    },
}

const backend = createVolBackend(io)

export const tripleVol: VolBackend = {
    get active(): boolean {
        return active
    },

    /** 探测宿主 vol API；结果缓存，永不抛错 */
    probe(): Promise<boolean> {
        if (probing) return probing
        probing = (async () => {
            try {
                const controller = new AbortController()
                const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
                const res = await fetch(`${API_BASE}/config`, { signal: controller.signal })
                clearTimeout(timer)
                if (!res.ok) return false
                const config = await res.json()
                active = config?.ok === true && typeof config.vol === 'string' && config.vol.length > 0
                return active
            } catch {
                return false
            }
        })()
        return probing
    },

    write: backend.write,
    index: backend.index,
    get: backend.get,
    getAll: backend.getAll,
    delete: backend.delete,
    invalidateIndex: backend.invalidateIndex,
}
