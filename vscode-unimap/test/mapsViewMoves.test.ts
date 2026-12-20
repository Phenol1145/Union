import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as vscode from 'vscode'
import { MapsView, MAPS_TREE_MIME_TYPE, renameFolderDialog, renameMapDialog, type MapEntry } from '../src/mapsView'

const env = vi.hoisted(() => ({
    name: undefined as string | undefined,
    paths: [] as string[],
    steps: [] as string[],
}))

vi.mock('vscode', () => ({
    EventEmitter: class { event = () => ({}); fire() {} },
    window: {
        showInputBox: async () => { env.steps.push('input'); return env.name },
        showErrorMessage: (message: string) => env.steps.push(message),
    },
}))

// 仅替代扩展宿主与网关边界。移动后旧路径从清单消失，和真实 Vault 一致。
vi.mock('../src/gateway', () => ({
    gatewayClient: () => ({
        vault: {
            rename: async ({ file, newName }: { file: string; newName: string }) => {
                env.steps.push('rename ' + file)
                return { to: '项目/' + newName + '.um' }
            },
            renameEntry: async ({ path, newName }: { path: string; newName: string }) => {
                env.steps.push('renameEntry ' + path)
                return { to: newName }
            },
            list: async ({ dir }: { dir: string }) => env.paths.filter(p => p.startsWith(dir + '/')),
            move: async ({ file, targetDir }: { file: string; targetDir: string }) => {
                env.steps.push('move ' + file)
                const to = [targetDir, file.split('/').pop()].filter(Boolean).join('/')
                env.paths = env.paths.map(p => p === file || p.startsWith(file + '/') ? to + p.slice(file.length) : p)
                return { from: file, to }
            },
        },
    }),
}))

const folder: MapEntry = { kind: 'folder', path: '项目', name: '项目', mtimeMs: 0 }
const target: MapEntry = { kind: 'folder', path: '归档', name: '归档', mtimeMs: 0 }
const map: MapEntry = { kind: 'map', path: '项目/初稿.um', name: '初稿.um', mtimeMs: 0 }

beforeEach(() => {
    env.steps = []
    env.paths = [map.path, '项目/二级/草图.olook', '项目备份/旧稿.um']
    env.name = '更新'
})

describe.each([
    { kind: '导图', rename: renameMapDialog, entry: map, current: '初稿', result: '项目/更新.um', op: 'rename' },
    { kind: '文件夹', rename: renameFolderDialog, entry: folder, current: '项目', result: '更新', op: 'renameEntry' },
])('$kind 重命名', ({ rename, entry, current, result, op }) => {
    it('先等用户输入，保存失败时不更改路径', async () => {
        const path = await rename(entry, async source => {
            env.steps.push('save ' + source)
            return false
        })
        expect(path).toBeUndefined()
        expect(env.steps).toEqual(['input', 'save ' + entry.path])
    })

    it('保存完成后按原路径执行重命名', async () => {
        const path = await rename(entry, async source => {
            await Promise.resolve()
            env.steps.push('saved ' + source)
            return true
        })
        expect(path).toBe(result)
        expect(env.steps).toEqual(['input', 'saved ' + entry.path, op + ' ' + entry.path])
    })

    it('取消输入或名称不变时不触发保存', async () => {
        for (const value of [undefined, current]) {
            env.name = value
            const path = await rename(entry, async () => { throw new Error('不应保存') })
            expect(path).toBeUndefined()
        }
        expect(env.steps).toEqual(['input', 'input'])
    })
})

describe('导图树移动', () => {
    it('键盘粘贴未能保存时保留剪切源，重试成功才更新编辑器路径', async () => {
        const tree = new MapsView()
        let saved = false
        tree.setRenameHandler(async (from, to) => { env.steps.push(from + ' → ' + to) }, async source => {
            env.steps.push('save ' + source)
            return saved
        })
        tree.selectForMove(map)
        expect(await tree.executeMoveToTarget(target)).toBeUndefined()
        expect(tree.hasMoveSource()).toBe(true)
        expect(env.paths).toContain(map.path)
        expect(env.steps).toEqual(['save 项目/初稿.um'])

        saved = true
        expect(await tree.executeMoveToTarget(target)).toBe('归档/初稿.um')
        expect(tree.hasMoveSource()).toBe(false)
        expect(env.steps.slice(1)).toEqual(['save 项目/初稿.um', 'move 项目/初稿.um', '项目/初稿.um → 归档/初稿.um'])
    })

    it('拖移目录时先保存，再联动全部层级的子导图，不影响同名前缀目录', async () => {
        const tree = new MapsView()
        tree.setRenameHandler(async (from, to) => { env.steps.push(from + ' → ' + to) }, async source => {
            env.paths.push('项目/新增.um')
            env.steps.push('save ' + source)
            return true
        })
        const data = new Map([[MAPS_TREE_MIME_TYPE, { value: JSON.stringify([folder]) }]])
        await tree.handleDrop(target, data as unknown as vscode.DataTransfer, { isCancellationRequested: false } as vscode.CancellationToken)
        expect(env.steps).toEqual([
            'save 项目', 'move 项目',
            '项目/初稿.um → 归档/项目/初稿.um',
            '项目/二级/草图.olook → 归档/项目/二级/草图.olook',
            '项目/新增.um → 归档/项目/新增.um',
        ])
    })

    it('拖移多个条目时取消保存会中止后续移动', async () => {
        const tree = new MapsView()
        tree.setRenameHandler(async () => { env.steps.push('renamed') }, async path => {
            env.steps.push('save ' + path)
            return false
        })
        const data = new Map([[MAPS_TREE_MIME_TYPE, { value: [folder, { ...map, path: '项目备份/旧稿.um' }] }]])
        await tree.handleDrop(target, data as unknown as vscode.DataTransfer, { isCancellationRequested: false } as vscode.CancellationToken)
        expect(env.steps).toEqual(['save 项目'])
        expect(env.paths).toContain(map.path)
    })
})
