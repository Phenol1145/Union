import { describe, it, after } from 'node:test'
import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'
import type { GatewayServerEvent } from '@uni/gateway-client'
import {
    DatasetChangeRelay,
    WILDCARD_DATASET_URI,
    mapGatewayEventToDatasetChange,
    parseLegacyDatasetFileChange,
    type DatasetChangeNotification,
    type GatewayEventSourceLike
} from '../src/core/datasetEvents'

describe('Unidoc DatasetChangeRelay（Gateway WS + kernels.db 防抖 + 旧 JSON 监听）', () => {
    it('Gateway WS 推送 dataset save / delete / syncZotero 与 vault-switched 触发对应刷新事件', () => {
        const received: DatasetChangeNotification[] = []
        const holder: { handler: ((ev: GatewayServerEvent) => void) | null } = { handler: null }
        let unsubscribed = false

        const fakeSource: GatewayEventSourceLike = {
            onEvent: (handler) => {
                holder.handler = handler
                return () => {
                    unsubscribed = true
                    holder.handler = null
                }
            }
        }

        const relay = new DatasetChangeRelay((ev) => received.push(ev), { kernelsDbDebounceMs: 25 })
        assert.equal(relay.attachGateway(fakeSource), true)
        assert.ok(holder.handler)
        const dispatch = holder.handler

        // 1. dataset.save 精确命中 category/id
        dispatch({
            type: 'rpc',
            ns: 'dataset',
            method: 'save',
            ok: true,
            detail: { category: 'tables', id: 'metrics_q4' },
            ts: Date.now()
        })

        // 2. dataset.delete 精确命中 category/id
        dispatch({
            type: 'rpc',
            ns: 'dataset',
            method: 'delete',
            ok: true,
            detail: { category: 'graphs', id: 'arch_graph' },
            ts: Date.now()
        })

        // 3. dataset.syncZotero 缺省回落 literature/papers
        dispatch({
            type: 'rpc',
            ns: 'dataset',
            method: 'syncZotero',
            ok: true,
            ts: Date.now()
        })

        // 4. vault-switched 触发全量通配刷新
        dispatch({
            type: 'vault-switched',
            payload: { root: '/tmp/vault-b', name: 'VaultB' },
            ts: Date.now()
        })

        // 5. 无关事件（非 dataset、read/list 只读调用、失败 rpc、hello）一律忽略
        dispatch({ type: 'hello', clients: 2 })
        dispatch({
            type: 'rpc',
            ns: 'dataset',
            method: 'list',
            ok: true,
            ts: Date.now()
        })
        dispatch({
            type: 'rpc',
            ns: 'dataset',
            method: 'save',
            ok: false,
            detail: { category: 'tables', id: 'failed_save' },
            ts: Date.now()
        })
        dispatch({
            type: 'rpc',
            ns: 'vault',
            method: 'write',
            ok: true,
            detail: { file: 'index.um' },
            ts: Date.now()
        })

        assert.equal(received.length, 4)
        assert.equal(received[0].uri, 'unidataset://tables/metrics_q4')
        assert.equal(received[0].source, 'gateway')
        assert.equal(received[0].method, 'save')

        assert.equal(received[1].uri, 'unidataset://graphs/arch_graph')
        assert.equal(received[1].method, 'delete')

        assert.equal(received[2].uri, 'unidataset://literature/papers')
        assert.equal(received[2].method, 'syncZotero')

        assert.equal(received[3].uri, WILDCARD_DATASET_URI)
        assert.equal(received[3].vaultSwitched, true)
        assert.equal(received[3].filePath, '/tmp/vault-b')

        // 6. dispose() 干净退订
        relay.dispose()
        assert.equal(unsubscribed, true)
    })

    it('Gateway 连接/订阅异常时静默降级，不影响本地监听', () => {
        const received: DatasetChangeNotification[] = []
        const brokenSource: GatewayEventSourceLike = {
            onEvent: () => {
                throw new Error('WS handshake failed')
            }
        }
        const relay = new DatasetChangeRelay((ev) => received.push(ev), { kernelsDbDebounceMs: 20 })
        assert.equal(relay.attachGateway(brokenSource), false)

        // 本地旧 JSON 监听仍可正常工作
        relay.notifyLegacyJsonFile('/vault/.unimap/datasets/tables/kpi.json')
        assert.equal(received.length, 1)
        assert.equal(received[0].uri, 'unidataset://tables/kpi')
        assert.equal(received[0].source, 'file')
        relay.dispose()
    })

    it('kernels.db* 连续变更按防抖合并为一次刷新，且 dispose() 取消挂起定时器', async () => {
        const received: DatasetChangeNotification[] = []
        const relay = new DatasetChangeRelay((ev) => received.push(ev), { kernelsDbDebounceMs: 30 })

        relay.notifyKernelsDbChange('/vault/.unimap/kernels.db-wal')
        relay.notifyKernelsDbChange('/vault/.unimap/kernels.db-shm')
        relay.notifyKernelsDbChange('/vault/.unimap/kernels.db')

        assert.equal(received.length, 0)
        await new Promise((r) => setTimeout(r, 60))
        assert.equal(received.length, 1)
        assert.equal(received[0].uri, WILDCARD_DATASET_URI)
        assert.equal(received[0].source, 'kernels-db')
        assert.equal(received[0].filePath, '/vault/.unimap/kernels.db')

        // 触发后立即 dispose：不应再触发
        relay.notifyKernelsDbChange('/vault/.unimap/kernels.db-wal')
        relay.dispose()
        await new Promise((r) => setTimeout(r, 60))
        assert.equal(received.length, 1)
    })

    it('辅助映射函数覆盖旧路径正则与无 detail 的 dataset.save', () => {
        assert.equal(
            parseLegacyDatasetFileChange('/a/.unidataset/datasets/literature/papers.json')?.uri,
            'unidataset://literature/papers'
        )
        assert.equal(
            parseLegacyDatasetFileChange('/a/.unimap/datasets/tables/t1.json')?.uri,
            'unidataset://tables/t1'
        )
        assert.equal(parseLegacyDatasetFileChange('/a/random/file.json'), null)

        const noDetail = mapGatewayEventToDatasetChange({
            type: 'rpc',
            ns: 'dataset',
            method: 'save',
            ok: true,
            ts: 1
        })
        assert.equal(noDetail?.uri, WILDCARD_DATASET_URI)
    })
})

describe('VaultManager 集成验证（mock vscode：kernels.db* watcher + Gateway WS + dataset.read）', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unidoc-vm-test-'))
    const mockVscodePath = path.join(tempDir, 'mockVscode.cjs')
    const nodeRequire = createRequire(__filename)
    const moduleApi = nodeRequire('node:module') as {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        _resolveFilename: (...args: any[]) => string
    }
    const originalResolveFilename = moduleApi._resolveFilename

    it('VaultManager 注册 kernels.db* watcher 并响应 WS 事件与 Gateway-first readDatasetSnapshot', async () => {
        const mockSource = [
            "'use strict'",
            'const watchers = []',
            'class EventEmitter {',
            '  constructor() { this.listeners = new Set() }',
            '  get event() {',
            '    const self = this',
            '    return (l) => { self.listeners.add(l); return { dispose: () => self.listeners.delete(l) } }',
            '  }',
            '  fire(d) { for (const l of Array.from(this.listeners)) l(d) }',
            '  dispose() { this.listeners.clear() }',
            '}',
            'const workspace = {',
            '  workspaceFolders: [],',
            '  getConfiguration: () => ({ get: () => "" }),',
            '  createFileSystemWatcher: (glob) => {',
            '    const changeE = new EventEmitter()',
            '    const createE = new EventEmitter()',
            '    const deleteE = new EventEmitter()',
            '    const w = {',
            '      glob, disposed: false,',
            '      onDidChange: changeE.event, onDidCreate: createE.event, onDidDelete: deleteE.event,',
            '      fireChange: (fsPath) => changeE.fire({ fsPath }),',
            '      dispose() { this.disposed = true; changeE.dispose(); createE.dispose(); deleteE.dispose() }',
            '    }',
            '    watchers.push(w)',
            '    return w',
            '  }',
            '}',
            'module.exports = { EventEmitter, workspace, __watchers: watchers }'
        ].join('\n')

        fs.writeFileSync(mockVscodePath, mockSource)
        const mockVscodeRealPath = fs.realpathSync(mockVscodePath)

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        moduleApi._resolveFilename = function patched(this: any, request: string, ...rest: any[]) {
            if (request === 'vscode') return mockVscodeRealPath
            return originalResolveFilename.apply(this, [request, ...rest])
        }

        const requireHere = createRequire(__filename)
        const mockVscode = requireHere('vscode') as {
            __watchers: Array<{ glob: string; disposed: boolean; fireChange: (p: string) => void }>
        }
        const { VaultManager } = requireHere('../src/core/vaultWatcher') as typeof import('../src/core/vaultWatcher')

        const wsHolder: { handler: ((ev: GatewayServerEvent) => void) | null } = { handler: null }
        let wsUnsubscribed = false
        const vm = VaultManager.createIsolated({
            kernelsDbDebounceMs: 25,
            datasetClient: {
                read: async ({ category, id }) => ({ id, category, fromKernelDb: true })
            },
            gatewayEventSource: {
                onEvent: (h) => {
                    wsHolder.handler = h
                    return () => {
                        wsUnsubscribed = true
                        wsHolder.handler = null
                    }
                }
            }
        })

        // 1. 验证三个 watcher 均已注册（含 **/.unimap/kernels.db*）
        const globs = mockVscode.__watchers.map((w) => w.glob)
        assert.ok(globs.includes('**/.unimap/datasets/**/*.json'))
        assert.ok(globs.includes('**/.unidataset/**/*.json'))
        assert.ok(globs.includes('**/.unimap/kernels.db*'))

        const events: DatasetChangeNotification[] = []
        vm.onDidChangeDataset((ev) => events.push(ev))

        // 2. WS 事件驱动 VaultManager.onDidChangeDataset 刷新
        assert.ok(wsHolder.handler)
        wsHolder.handler({
            type: 'rpc',
            ns: 'dataset',
            method: 'save',
            ok: true,
            detail: { category: 'tables', id: 'live_tbl' },
            ts: Date.now()
        })
        assert.equal(events.length, 1)
        assert.equal(events[0].uri, 'unidataset://tables/live_tbl')

        // 3. kernels.db* 文件变化防抖触发刷新
        const kernelsWatcher = mockVscode.__watchers.find((w) => w.glob === '**/.unimap/kernels.db*')!
        kernelsWatcher.fireChange('/vault/.unimap/kernels.db-wal')
        kernelsWatcher.fireChange('/vault/.unimap/kernels.db')
        await new Promise((r) => setTimeout(r, 55))
        assert.equal(events.length, 2)
        assert.equal(events[1].uri, WILDCARD_DATASET_URI)
        assert.equal(events[1].source, 'kernels-db')

        // 4. readDatasetSnapshot 经 Gateway 优先解析
        const snap = await vm.readDatasetSnapshot(tempDir, 'unidataset://tables/live_tbl')
        assert.deepEqual(snap, { id: 'live_tbl', category: 'tables', fromKernelDb: true })

        // 5. dispose 干净清理全部 watcher 与 WS 订阅
        vm.dispose()
        assert.equal(wsUnsubscribed, true)
        assert.ok(mockVscode.__watchers.every((w) => w.disposed))
    })

    after(() => {
        moduleApi._resolveFilename = originalResolveFilename
        fs.rmSync(tempDir, { recursive: true, force: true })
    })
})
