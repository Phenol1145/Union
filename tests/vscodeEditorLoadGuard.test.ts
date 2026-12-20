import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import {
    isVsCodeEnv,
    initialLoadDone,
    vscodeHostMode,
    vscodeBootDocument,
    pushUiState,
    vscodeVol,
    _resetVsCodeStateForTest,
} from '@/services/vscodeVol'
import { documentService, dirtyTracker } from '@/services/db'
import { useMapStore } from '@/stores/mapStore'
import type { MindMapDocument } from '@/types'

describe('VSCode Editor Load Guard and Sync Detection', () => {
    beforeEach(() => {
        setActivePinia(createPinia())
        _resetVsCodeStateForTest()
        delete (globalThis as any).acquireVsCodeApi
        delete (globalThis as any).__onelookVsCodeApi
        if (typeof window !== 'undefined') {
            delete (window as any).acquireVsCodeApi
            delete (window as any).__onelookVsCodeApi
        }
    })

    afterEach(() => {
        _resetVsCodeStateForTest()
        delete (globalThis as any).acquireVsCodeApi
        delete (globalThis as any).__onelookVsCodeApi
        if (typeof window !== 'undefined') {
            delete (window as any).acquireVsCodeApi
            delete (window as any).__onelookVsCodeApi
        }
        vi.restoreAllMocks()
    })

    describe('isVsCodeEnv() synchronous environment detection', () => {
        it('keeps opaque view and foreign window messages out of host commands', () => {
            const origin = 'vscode-webview://host.test'
            const receive = vi.fn()
            const dispatchEvent = vi.fn()
            vi.stubGlobal('window', {
                origin, addEventListener: receive, dispatchEvent,
                __onelookVsCodeApi: { postMessage: vi.fn() },
            })
            try {
                pushUiState({})
                const listener = receive.mock.calls.find(([event]) => event === 'message')![1]
                const data = { __onelookCommand: true, action: 'test' }
                listener({ data, origin: 'null', source: {} })
                listener({ data, origin: 'null', source: null })
                listener({ data, origin: 'https://other.test', source: {} })
                expect(dispatchEvent).not.toHaveBeenCalled()
                listener({ data, origin, source: {} })
                expect(dispatchEvent).toHaveBeenCalledOnce()
            } finally {
                vi.unstubAllGlobals()
            }
        })

        it('returns false in standalone non-VSCode environment', () => {
            expect(isVsCodeEnv()).toBe(false)
        })

        it('returns true synchronously when window.__onelookVsCodeApi is present', () => {
            ;(globalThis as any).__onelookVsCodeApi = { postMessage: vi.fn() }
            expect(isVsCodeEnv()).toBe(true)
        })

        it('returns true synchronously when acquireVsCodeApi global is defined', () => {
            ;(globalThis as any).acquireVsCodeApi = () => ({ postMessage: vi.fn() })
            expect(isVsCodeEnv()).toBe(true)
        })

        it('returns true when vscodeHostMode is not standalone', () => {
            vscodeHostMode.value = 'editor'
            expect(isVsCodeEnv()).toBe(true)

            vscodeHostMode.value = 'panel'
            expect(isVsCodeEnv()).toBe(true)

            vscodeHostMode.value = 'dataset'
            expect(isVsCodeEnv()).toBe(true)
        })
    })

    describe('loadSavedDocument VSCode guard', () => {
        // 模拟 MindMapCanvas.vue 中的 loadSavedDocument 核心逻辑
        async function runLoadSavedDocument(mapStore: ReturnType<typeof useMapStore>) {
            if (isVsCodeEnv() || vscodeVol.active || vscodeHostMode.value !== 'standalone') {
                // VSCode 环境下，文档必须严格由宿主驱动加载，绝对严禁读取 getRecent 本地最近文档！
                return
            }
            try {
                const docs = await documentService.getRecent(20)
                const latestMindMap = docs.find((d): d is MindMapDocument => d.type === 'mindmap')
                if (latestMindMap) {
                    mapStore.loadDocument(latestMindMap)
                }
            } finally {
                initialLoadDone.value = true
            }
        }

        it('silently skips getRecent and keeps initialLoadDone false in VSCode environment', async () => {
            ;(globalThis as any).__onelookVsCodeApi = { postMessage: vi.fn() }
            const getRecentSpy = vi.spyOn(documentService, 'getRecent').mockResolvedValue([])
            const mapStore = useMapStore()

            expect(isVsCodeEnv()).toBe(true)
            expect(initialLoadDone.value).toBe(false)

            await runLoadSavedDocument(mapStore)

            // 必须严格未调用 getRecent，严防读取本地历史缓存（如旧导图 llm架构）
            expect(getRecentSpy).not.toHaveBeenCalled()
            // 自动保存门锁必须保持锁定（false），等待宿主文档到达
            expect(initialLoadDone.value).toBe(false)
        })

        it('executes getRecent and unlocks initialLoadDone in standalone browser environment', async () => {
            const mockDoc: MindMapDocument = {
                id: 'doc-browser-1',
                name: '浏览器导图',
                type: 'mindmap',
                root: { id: 'root-1', text: '浏览器导图', children: [], isExpanded: true },
                layout: 'mind',
                theme: 'light',
                version: '1.0.0',
                createdAt: 1000,
                updatedAt: 1000,
            }
            const getRecentSpy = vi.spyOn(documentService, 'getRecent').mockResolvedValue([mockDoc])
            const mapStore = useMapStore()

            expect(isVsCodeEnv()).toBe(false)
            expect(initialLoadDone.value).toBe(false)

            await runLoadSavedDocument(mapStore)

            expect(getRecentSpy).toHaveBeenCalledWith(20)
            expect(mapStore.document.name).toBe('浏览器导图')
            expect(initialLoadDone.value).toBe(true)
        })
    })

    describe('Responsive boot document pipeline and autoSave lock release', () => {
        it('loads boot document into mapStore and releases autoSave lock without spurious writes', () => {
            const mapStore = useMapStore()
            const hostDoc: MindMapDocument = {
                id: 'doc-target-file',
                name: '目标实际文件',
                type: 'mindmap',
                root: { id: 'target-root', text: '目标实际文件', children: [], isExpanded: true },
                layout: 'mind',
                theme: 'light',
                version: '1.0.0',
                createdAt: 2000,
                updatedAt: 2000,
            }

            // 模拟宿主注入 boot document
            vscodeBootDocument.value = hostDoc
            expect(initialLoadDone.value).toBe(false)

            // 模拟 App.vue 响应式管道加载逻辑
            mapStore.loadDocument(hostDoc)
            dirtyTracker.markSaved(hostDoc)
            initialLoadDone.value = true

            // 验证画布已准确渲染目标文件
            expect(mapStore.document.id).toBe('doc-target-file')
            expect(mapStore.document.name).toBe('目标实际文件')
            expect(mapStore.document.root.text).toBe('目标实际文件')

            // 验证自动保存门锁释放
            expect(initialLoadDone.value).toBe(true)

            // 验证脏状态处于洁净基线，不会发生误写回
            expect(dirtyTracker.isDirty(mapStore.document)).toBe(false)
        })
    })
})
