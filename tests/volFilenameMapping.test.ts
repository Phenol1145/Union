import { describe, expect, it } from 'vitest'
import { createVolBackend, type VolIO } from '@/services/volBackend'
import { filenameFor, makeWrapper, type OLookFile } from '@/services/olookFile'
import type { MindMapDocument } from '@/types'

/**
 * 文件名物理映射自证：
 * - filenameFor 生成干净语义名（无 -hash/-id 后缀），显示名 = 磁盘文件名
 * - 存储层（volBackend）对重名追加 (1)/(2) 序号，绝不覆盖他人文件
 * - 改名后旧物理文件被删除；再次保存不漂移到新序号
 */

function memIo(seed: Record<string, OLookFile> = {}): VolIO & { files: Map<string, OLookFile> } {
    const files = new Map(Object.entries(seed))
    return {
        files,
        async list() { return Array.from(files.keys()) },
        async readFile(file: string) {
            const w = files.get(file)
            if (!w) throw new Error(`no such file: ${file}`)
            return w
        },
        async writeFile(file: string, wrapper: OLookFile) { files.set(file, wrapper) },
        async removeFile(file: string) { files.delete(file) },
    }
}

function doc(id: string, name: string): MindMapDocument {
    return {
        id,
        name,
        type: 'mindmap',
        root: { id: `${id}-root`, text: name, children: [], isExpanded: true },
        layout: 'mind',
        theme: 'light',
        version: '1.0.0',
        createdAt: 1,
        updatedAt: 1,
    }
}

describe('filenameFor 干净语义名', () => {
    it('直接采用 slug(name).um，不含 id/hash 后缀', () => {
        expect(filenameFor(doc('doc-1234', '项目规划 Roadmap'))).toBe('项目规划_Roadmap.um')
        expect(filenameFor(doc('', ''))).toBe('map.um')
    })
})

describe('volBackend 重名序号去重', () => {
    it('同名第二/三篇文档追加 (1)/(2)，且各自持有独立物理文件', async () => {
        const io = memIo()
        const backend = createVolBackend(io)

        const f1 = await backend.write(doc('a', '架构设计'))
        const f2 = await backend.write(doc('b', '架构设计'))
        const f3 = await backend.write(doc('c', '架构设计'))

        expect(f1).toBe('架构设计.um')
        expect(f2).toBe('架构设计(1).um')
        expect(f3).toBe('架构设计(2).um')
        expect(Array.from(io.files.keys()).sort()).toEqual(['架构设计(1).um', '架构设计(2).um', '架构设计.um'])
    })

    it('未解析成功的占位文件同样参与去重（不覆盖他人文件）', async () => {
        const seed: Record<string, OLookFile> = {
            '占位.um': { version: '1.0.0', app: 'Unimap', created: 0, modified: 0, document: doc('other', '占位') },
        }
        const io = memIo(seed)
        const backend = createVolBackend(io)

        const file = await backend.write(doc('new', '占位'))
        expect(file).toBe('占位(1).um')
        // 原文件内容未被覆盖（仍是 other 的文档）
        expect(io.files.get('占位.um')?.document.id).toBe('other')
    })

    it('改名写入新文件并删除旧物理文件；重名目标追加序号', async () => {
        const io = memIo()
        const backend = createVolBackend(io)
        await backend.write(doc('a', '旧名称'))
        await backend.write(doc('b', '目标名'))

        // a 改名为「目标名」→ 与 b 冲突 → 落在 目标名(1).um，旧文件被物理删除
        const renamed = await backend.write(doc('a', '目标名'))
        expect(renamed).toBe('目标名(1).um')
        expect(io.files.has('旧名称.um')).toBe(false)
        expect(io.files.has('目标名.um')).toBe(true)
        expect(io.files.has('目标名(1).um')).toBe(true)
    })

    it('同名重复保存不漂移：始终写回同一物理文件', async () => {
        const io = memIo()
        const backend = createVolBackend(io)
        await backend.write(doc('a', '稳定文档'))
        await backend.write(doc('b', '稳定文档'))

        const again1 = await backend.write(doc('a', '稳定文档'))
        const again2 = await backend.write(doc('a', '稳定文档'))
        expect(again1).toBe('稳定文档.um')
        expect(again2).toBe('稳定文档.um')
        expect(Array.from(io.files.keys()).sort()).toEqual(['稳定文档(1).um', '稳定文档.um'])
    })

    it('resolveFile 锁定路径（自定义编辑器）时原样写回，不去重不改名', async () => {
        const io = memIo()
        const backend = createVolBackend(io, {
            resolveFile: d => (d.id === 'pinned' ? '/vault/外部导图.um' : filenameFor(d)),
        })

        const file = await backend.write(doc('pinned', '外部导图'))
        expect(file).toBe('/vault/外部导图.um')
        expect(io.files.has('/vault/外部导图.um')).toBe(true)
    })

    it('makeWrapper 仍生成 Unimap 标准包装', () => {
        const w = makeWrapper(doc('a', 'x'))
        expect(w.app).toBe('Unimap')
        expect(w.document.id).toBe('a')
    })
})
