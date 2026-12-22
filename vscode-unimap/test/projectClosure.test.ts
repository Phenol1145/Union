import { describe, expect, it, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
    closureViewFilePath,
    detectWorkspaceProjectDir,
    formatClosureViewDescription,
    hasLocalUnionClosure,
    initLocalClosureFallback,
    normalizeClosureResolveResult,
    pinLocalClosureFallback,
    resolveLocalClosureFallback,
    uniqueProjectCopyPath,
    unpinLocalClosureFallback,
    type ActiveProjectClosure,
} from '../src/projectClosure'

const tempDirs: string[] = []

function makeTempProject(prefix = 'unimap-closure-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!
        try {
            fs.rmSync(dir, { recursive: true, force: true })
        } catch {
            // ignore cleanup errors
        }
    }
})

describe('UniMap 项目闭包聚焦模式 (projectClosure)', () => {
    it('detectWorkspaceProjectDir: 返回首个 file scheme 的本地工作区目录，忽略非 file scheme', () => {
        expect(detectWorkspaceProjectDir(undefined)).toBeNull()
        expect(detectWorkspaceProjectDir([])).toBeNull()
        expect(
            detectWorkspaceProjectDir([
                { uri: { scheme: 'unimap-vault', fsPath: '/virtual/vault' } },
                { uri: { scheme: 'vscode-remote', fsPath: '/remote/proj' } },
            ]),
        ).toBeNull()
        expect(
            detectWorkspaceProjectDir([
                { uri: { scheme: 'unimap-vault', fsPath: '/virtual/vault' } },
                { uri: { scheme: 'file', fsPath: '/Users/demo/project-a' } },
                { uri: { scheme: 'file', fsPath: '/Users/demo/project-b' } },
            ]),
        ).toBe('/Users/demo/project-a')
    })

    it('hasLocalUnionClosure: 精准检测 .union/unimap.usv 存在性', () => {
        const dir = makeTempProject()
        expect(hasLocalUnionClosure(null)).toBe(false)
        expect(hasLocalUnionClosure('')).toBe(false)
        expect(hasLocalUnionClosure(dir)).toBe(false)

        fs.mkdirSync(path.join(dir, '.union'), { recursive: true })
        fs.writeFileSync(closureViewFilePath(dir), '{"format":"uni-storage-view","version":1}\n', 'utf8')
        expect(hasLocalUnionClosure(dir)).toBe(true)
    })

    it('formatClosureViewDescription: 格式化项目闭包标题描述（含可写与只读计数）', () => {
        const closure: ActiveProjectClosure = {
            projectDir: '/Users/demo/alpha',
            viewPath: '/Users/demo/alpha/.union/unimap.usv',
            name: 'AlphaResearch',
            writableFiles: [
                {
                    name: 'arch.um',
                    relPath: 'arch.um',
                    absPath: '/Users/demo/alpha/arch.um',
                    physicalId: '/Users/demo/alpha/arch.um',
                    access: 'rw',
                    exists: true,
                    ext: '.um',
                },
                {
                    name: 'flow.mmd',
                    relPath: 'docs/flow.mmd',
                    absPath: '/Users/demo/alpha/docs/flow.mmd',
                    physicalId: '/Users/demo/alpha/docs/flow.mmd',
                    access: 'rw',
                    exists: true,
                    ext: '.mmd',
                },
            ],
            readonlyRefs: [
                {
                    name: 'shared.um',
                    relPath: 'shared/shared.um',
                    absPath: '/vault/shared/shared.um',
                    physicalId: 'vault://shared/shared.um',
                    access: 'ro',
                    exists: true,
                    ext: '.um',
                },
            ],
        }

        expect(formatClosureViewDescription(closure)).toBe('项目闭包: AlphaResearch (2可写 · 1只读)')
        expect(formatClosureViewDescription(closure, 'MainVault')).toBe(
            '项目闭包: AlphaResearch (2可写 · 1只读) · MainVault',
        )
    })

    it('本地 .union/unimap.usv 回退链：init / scan writable / pin / unpin / uniqueProjectCopyPath', () => {
        const dir = makeTempProject()
        fs.writeFileSync(path.join(dir, 'local-plan.um'), 'mindmap\n  root((Plan))\n', 'utf8')
        fs.mkdirSync(path.join(dir, 'sub'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'sub', 'diagram.mmd'), 'flowchart TD\n  A --> B\n', 'utf8')

        const initialized = initLocalClosureFallback(dir, 'DemoProj')
        expect(hasLocalUnionClosure(dir)).toBe(true)
        expect(initialized.name).toBe('DemoProj')
        expect(initialized.writableFiles.map(f => f.relPath)).toEqual(['local-plan.um', 'sub/diagram.mmd'])
        expect(initialized.readonlyRefs).toHaveLength(0)

        const pinned = pinLocalClosureFallback(dir, {
            physicalId: 'vault://shared/ref.um',
            relPath: 'shared/ref.um',
            absPath: '/vault/shared/ref.um',
            label: 'ref.um',
            access: 'ro',
        })
        expect(pinned.readonlyRefs).toHaveLength(1)
        expect(pinned.readonlyRefs[0]).toMatchObject({
            name: 'ref.um',
            relPath: 'shared/ref.um',
            physicalId: 'vault://shared/ref.um',
            access: 'ro',
        })

        // 幂等去重
        const pinnedAgain = pinLocalClosureFallback(dir, {
            physicalId: 'vault://shared/ref.um',
            relPath: 'shared/ref.um',
            absPath: '/vault/shared/ref.um',
            label: 'ref.um',
            access: 'ro',
        })
        expect(pinnedAgain.readonlyRefs).toHaveLength(1)

        // unpin 移除
        const unpinned = unpinLocalClosureFallback(dir, { physicalId: 'vault://shared/ref.um' })
        expect(unpinned.readonlyRefs).toHaveLength(0)

        // resolveLocalClosureFallback 读取最新状态
        const resolved = resolveLocalClosureFallback(dir)
        expect(resolved?.writableFiles).toHaveLength(2)
        expect(resolved?.readonlyRefs).toHaveLength(0)

        // uniqueProjectCopyPath 避让同名文件
        expect(uniqueProjectCopyPath(dir, 'new-map.um')).toBe(path.join(dir, 'new-map.um'))
        expect(uniqueProjectCopyPath(dir, 'local-plan.um')).toBe(path.join(dir, 'local-plan (copy).um'))
    })

    it('normalizeClosureResolveResult: 归一化服务端 storage.closure.resolve 返回结构', () => {
        const normalized = normalizeClosureResolveResult(
            {
                projectDir: '/tmp/proj',
                viewPath: '/tmp/proj/.union/unimap.usv',
                name: 'Proj',
                writableFiles: [
                    { name: 'a.um', relPath: 'a.um', absPath: '/tmp/proj/a.um', physicalId: 'p1', access: 'rw', exists: true, ext: '.um' },
                ],
                readonlyRefs: [
                    { name: 'b.mmd', relPath: 'ref/b.mmd', absPath: '/vault/ref/b.mmd', physicalId: 'vault://ref/b.mmd', access: 'ro', exists: true, ext: '.mmd' },
                ],
            },
            '/tmp/proj',
        )
        expect(normalized).not.toBeNull()
        expect(normalized?.writableFiles).toHaveLength(1)
        expect(normalized?.readonlyRefs).toHaveLength(1)
        expect(normalized?.readonlyRefs[0].access).toBe('ro')
    })

    it('package.json 声明项目闭包全部 5 个命令、closureReadonlyRef 上下文菜单且版本升至 2.0.0', () => {
        const pkg = JSON.parse(
            fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'),
        )
        expect(pkg.version).toBe('2.0.0')

        const cmds = pkg.contributes.commands as Array<{ command: string; title: string; icon?: string }>
        const byId = new Map(cmds.map(c => [c.command, c]))

        expect(byId.get('unimap.initProjectClosure')?.title).toBe(
            'UniMap: 为当前文件夹初始化项目闭包 (.union/unimap.usv)',
        )
        expect(byId.get('unimap.pinReadonlyMap')?.title).toBe(
            'UniMap: 添加只读引用导图到当前项目闭包',
        )
        expect(byId.get('unimap.unpinReadonlyMap')?.title).toBe('移除只读引用')
        expect(byId.get('unimap.forkReadonlyMapToProject')?.title).toBe('分叉复制到本项目')
        expect(byId.get('unimap.toggleClosureMode')?.title).toBe('UniMap: 切换项目闭包 / 全库视图')

        const itemContext = pkg.contributes.menus['view/item/context'] as Array<{
            command?: string
            when?: string
            group?: string
        }>
        expect(
            itemContext.some(
                m => m.command === 'unimap.unpinReadonlyMap' && m.when === 'view == unimap.maps && viewItem == closureReadonlyRef',
            ),
        ).toBe(true)
        expect(
            itemContext.some(
                m => m.command === 'unimap.forkReadonlyMapToProject' && m.when === 'view == unimap.maps && viewItem == closureReadonlyRef',
            ),
        ).toBe(true)

        const viewTitle = pkg.contributes.menus['view/title'] as Array<{
            command?: string
            when?: string
        }>
        expect(
            viewTitle.some(
                m => m.command === 'unimap.toggleClosureMode' && m.when === 'view == unimap.maps',
            ),
        ).toBe(true)
    })
})
