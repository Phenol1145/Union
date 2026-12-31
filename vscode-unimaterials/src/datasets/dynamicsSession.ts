import { randomBytes } from 'node:crypto'
import type { GatewayRemoteClient } from '@uni/gateway-client'
import type { DatasetVfsBinding, HostWebviewPanelLike } from './singleHostEngine'
import { buildDynamicsHtml } from './dynamicsHtml'

type Row = Record<string, unknown>
export interface GraphSnapshot {
    data: Row
    hash: string
}

function row(value: unknown): value is Row {
    return !!value && typeof value === 'object' && !Array.isArray(value)
}

function within(value: unknown, min: number, max: number): value is number {
    return typeof value === 'number' && value >= min && value <= max
}

// The canvas normalizes missing fields and may omit edges it cannot draw.
// Save only settings belonging to known type IDs, never its reconstructed graph.
export function applyDynamics(graph: Row, input: unknown): Row {
    if (!row(input)) throw new Error('无效的动力学参数')
    const data = { ...graph }
    if (within(input.bgRadius, 30, 600)) data.bgRadius = input.bgRadius
    const types = new Set<string>()
    for (const key of ['nodeTypes', 'edgeTypes']) {
        const source = graph[key]
        if (!Array.isArray(source)) continue
        const edits = new Map<string, Row>()
        const changes = input[key]
        if (Array.isArray(changes)) {
            for (const item of changes) if (row(item) && typeof item.id === 'string') edits.set(item.id, item)
        }
        data[key] = source.map(original => {
            if (!row(original) || typeof original.id !== 'string') return original
            if (key === 'nodeTypes') types.add(original.id)
            const edit = edits.get(original.id)
            if (!edit) return original
            const next = { ...original }
            if (key === 'nodeTypes') {
                if (typeof edit.color === 'string' && /^#[0-9a-f]{6}$/i.test(edit.color)) next.color = edit.color
            } else {
                if (typeof edit.directed === 'boolean') next.directed = edit.directed
                if (within(edit.accelSplit, 0, 1)) next.accelSplit = edit.accelSplit
                if (row(edit.params)) {
                    const params = row(original.params) ? { ...original.params } : {}
                    if (within(edit.params.linkStrength, -1, 1)) params.linkStrength = edit.params.linkStrength
                    if (within(edit.params.linkRadius, 20, 400)) params.linkRadius = edit.params.linkRadius
                    next.params = params
                }
            }
            return next
        })
    }
    if (row(input.bgMatrix)) {
        const matrix = row(graph.bgMatrix) ? { ...graph.bgMatrix } : {}
        // The canvas emits a complete sparse matrix. An omitted cell among
        // editable types means zero, not "keep the previous force".
        for (const [from, source] of Object.entries(matrix)) {
            if (!types.has(from) || !row(source) || from === '__proto__') continue
            const forces = { ...source }
            for (const to of Object.keys(forces)) {
                if (types.has(to) && typeof forces[to] === 'number') delete forces[to]
            }
            if (Object.keys(forces).length) matrix[from] = forces
            else delete matrix[from]
        }
        for (const [from, source] of Object.entries(input.bgMatrix)) {
            if (!types.has(from) || !row(source) || from === '__proto__') continue
            const prev = matrix[from]
            const forces = row(prev) ? { ...prev } : {}
            for (const [to, force] of Object.entries(source)) {
                if (types.has(to) && to !== '__proto__' && within(force, -1, 1) && force !== 0) forces[to] = force
            }
            if (Object.keys(forces).length) matrix[from] = forces
        }
        data.bgMatrix = matrix
    }
    data.updatedAt = Date.now()
    return data
}

export function bindDynamicsPanel(
    panel: HostWebviewPanelLike, client: GatewayRemoteClient, id: string, binding: DatasetVfsBinding,
    sync: { autoSync: boolean; autoSyncDelayMs: number },
    content: (data: Row, id: string) => Row,
    onSave: (before: GraphSnapshot, saved: GraphSnapshot) => void,
    onClose: () => void,
) {
    const target = { ...binding, category: 'graphs', id, includeTensor: false }
    let current: GraphSnapshot | undefined
    let initialized = false
    let disposed = false
    let dirty = false
    let busy = false
    let conflicted = false
    const post = (msg: Row) => disposed ? undefined : panel.webview.postMessage?.(msg)
    const message = (e: unknown) => e instanceof Error ? e.message : '无法访问图谱，请检查资料库连接。'
    const version = (value: string) => {
        if (typeof value !== 'string' || !value.trim()) throw new Error('缺少图谱版本，请重新加载')
        return value
    }

    async function load(reload: boolean, discard = false) {
        if (busy || (!reload && dirty)) return
        busy = true
        try {
            const result = await client.call<GraphSnapshot>('storage.vfs', 'readDataset', target)
            if (disposed) return
            // The user may have started editing while a background refresh was in flight.
            if (dirty && !discard) {
                await post({ type: 'external-change', kind: 'changed' })
                return
            }
            if (!row(result?.data) || result.data.id !== id) throw new Error('图谱原件不匹配')
            current = { data: content(result.data, id), hash: version(result.hash) }
            dirty = conflicted = false
            if (typeof current.data.name === 'string') panel.title = '动力学模拟 · ' + current.data.name
            await post({ type: reload && initialized ? 'external-change' : 'init', kind: 'changed', data: current.data, ...sync })
            initialized = true
        } catch (e) {
            await post({ type: reload && initialized ? 'external-change' : 'init', error: message(e), ...sync })
        } finally {
            busy = false
        }
    }

    async function save(msg: Row) {
        const reply = { type: 'save-result', seq: msg.seq, auto: msg.auto === true }
        if (!current || busy || conflicted) {
            await post({ ...reply, ok: false, conflict: conflicted, error: '图谱未就绪或已变更，请重新加载' })
            return
        }
        busy = true
        try {
            const before = current
            const data = applyDynamics(before.data, msg.data)
            const result = await client.call<{ hash: string }>('storage.vfs', 'saveDataset', {
                ...target, expectedHash: before.hash, data,
            })
            current = { data, hash: version(result?.hash) }
            dirty = false
            onSave(before, current)
            await post({ ...reply, ok: true, savedAt: Date.now() })
        } catch (e) {
            dirty = true
            conflicted = (e as { code?: string })?.code === 'CONFLICT'
            await post({ ...reply, ok: false, conflict: conflicted, error: message(e) })
        } finally {
            busy = false
        }
    }

    const listener = panel.webview.onDidReceiveMessage?.(msg => {
        if (disposed || !row(msg)) return
        switch (msg.type) {
            case 'ready': return load(false)
            case 'reload': return load(true, msg.discard === true)
            case 'dirty': dirty = msg.value === true; break
            case 'dynamics-save': return save(msg)
        }
    })
    panel.onDidDispose(() => {
        disposed = true
        listener?.dispose()
        onClose()
    })
    panel.webview.options = { enableScripts: true, localResourceRoots: [] }
    panel.webview.html = buildDynamicsHtml(randomBytes(16).toString('hex'))
    return {
        panel,
        refresh() {
            if (dirty || busy) return post({ type: 'external-change', kind: 'changed' })
            return load(true)
        },
    }
}
