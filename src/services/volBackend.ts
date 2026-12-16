import type { AnyDocument } from '@/types'
import { filenameFor, makeWrapper, type OLookFile } from './olookFile'

/**
 * 卷后端通用逻辑：索引、按 id 读写、改名时删除旧物理文件
 * （tripleVol / vscodeVol 只需提供各自的 IO 传输层）
 */

export interface VolIndex {
    byId: Map<string, AnyDocument>
    /** 文档 id → 实际 .olook 文件名（名称派生后仍能定位旧文件） */
    fileById: Map<string, string>
    /** 卷内全部物理文件名（含暂未解析成功的文件，用于重名去重） */
    files: string[]
}

export interface VolIO {
    /** 列出卷内全部 .olook 文件名 */
    list(): Promise<string[]>
    /** 读一个 .olook 文件，返回其包装内容 */
    readFile(file: string): Promise<OLookFile>
    /** 写一个 .olook 文件（原子性由实现负责）。file 可能是卷内名，也可能是宿主允许的绝对路径 */
    writeFile(file: string, wrapper: OLookFile): Promise<void>
    /** 删除一个 .olook 文件；文件不存在视为成功 */
    removeFile(file: string): Promise<void>
}

export interface VolBackendOptions {
    /**
     * 文件名解析器：文档 → 实际写入的文件名/路径。
     * 默认 filenameFor；宿主可为特定文档锁定文件（如 VSCode 自定义编辑器
     * 打开的文件在卷目录之外，必须写回原路径）。
     */
    resolveFile?(doc: AnyDocument): string
}

export function createVolBackend(io: VolIO, options: VolBackendOptions = {}) {
    const resolveFile = options.resolveFile ?? filenameFor
    let indexPromise: Promise<VolIndex> | null = null

    /**
     * 重名去重：干净语义名不含 id 后缀，写入前若目标文件已被
     * 其他文档（或未知文件）占用，追加 `(1)`、`(2)` 序号直到空闲。
     */
    function dedupe(file: string, docId: string, index: VolIndex): string {
        const ext = file.endsWith('.olook') ? '.olook' : file.endsWith('.um') ? '.um' : ''
        if (!ext) return file
        const occupied = new Set(index.files)
        for (const [id, known] of index.fileById) {
            if (id !== docId) occupied.add(known)
        }
        if (!occupied.has(file)) return file
        const stem = file.slice(0, file.length - ext.length)
        let n = 1
        while (occupied.has(`${stem}(${n})${ext}`)) n += 1
        return `${stem}(${n})${ext}`
    }

    const backend = {
        async write(doc: AnyDocument): Promise<string> {
            let file = resolveFile(doc)
            // 索引不可用（如服务端瞬时离线）时跳过去重，尽力直写
            let index: VolIndex | null = null
            try {
                index = await backend.index()
            } catch {
                index = null
            }
            if (index) {
                const own = index.fileById.get(doc.id)
                if (file !== own) file = dedupe(file, doc.id, index)
            }
            await io.writeFile(file, makeWrapper(doc))

            if (index) {
                // 增量维护索引：名称变化时按“实际旧文件名”删除，不能用可能已改名的快照反推
                const existing = index.byId.get(doc.id)
                const oldFile = index.fileById.get(doc.id) ?? (existing ? resolveFile(existing) : undefined)
                if (oldFile && oldFile !== file) {
                    await io.removeFile(oldFile)
                    index.files = index.files.filter(f => f !== oldFile)
                }
                index.byId.set(doc.id, doc)
                index.fileById.set(doc.id, file)
                if (!index.files.includes(file)) index.files.push(file)
            }
            return file
        },

        /** 全量读卷建索引（doc.id → document）；卷内文件数量级小，首访一次 */
        async index(): Promise<VolIndex> {
            if (!indexPromise) {
                indexPromise = (async () => {
                    const byId = new Map<string, AnyDocument>()
                    const fileById = new Map<string, string>()
                    const files = await io.list()
                    await Promise.all(files.map(async file => {
                        try {
                            const wrapper = await io.readFile(file)
                            byId.set(wrapper.document.id, wrapper.document)
                            fileById.set(wrapper.document.id, file)
                        } catch (err) {
                            console.warn(`[volBackend] 跳过无法解析的文件: ${file}`, err)
                        }
                    }))
                    return { byId, fileById, files }
                })()
            }
            return indexPromise
        },

        async get(id: string): Promise<AnyDocument | undefined> {
            const index = await backend.index()
            const doc = index.byId.get(id)
            if (doc) return doc
            // 索引可能过期（用户在外部放了新文件），刷新一次再查
            indexPromise = null
            return (await backend.index()).byId.get(id)
        },

        async getAll(): Promise<AnyDocument[]> {
            const docs = Array.from((await backend.index()).byId.values())
            return docs.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        },

        async delete(id: string): Promise<void> {
            const index = await backend.index()
            const doc = index.byId.get(id)
            if (!doc) return
            const file = index.fileById.get(id) ?? resolveFile(doc)
            await io.removeFile(file)
            index.byId.delete(id)
            index.fileById.delete(id)
            index.files = index.files.filter(f => f !== file)
        },

        /** 供宿主卷变更后强制重建索引 */
        invalidateIndex(): void {
            indexPromise = null
        },
    }

    return backend
}

export type VolBackendCore = ReturnType<typeof createVolBackend>

/** db.ts 依赖的完整卷后端形状 */
export interface VolBackend extends VolBackendCore {
    readonly active: boolean
    probe(): Promise<boolean>
}
