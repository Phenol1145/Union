import { describe, it } from 'node:test'
import * as assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
    SOFFICE_CANDIDATE_PATHS,
    createDebouncedCallback,
    launchInLibreOffice,
    resolveSofficePath
} from '../src/office/libreOfficeLaunch'

describe('UniOffice LibreOffice 桌面端联动 · soffice 解析', () => {
    it('显式配置优先于环境变量与探测', () => {
        assert.equal(resolveSofficePath('  /custom/soffice ', () => false, { UNI_SOFFICE_PATH: '/env/soffice' }), '/custom/soffice')
    })

    it('UNI_SOFFICE_PATH 环境变量次优先', () => {
        assert.equal(resolveSofficePath('', () => false, { UNI_SOFFICE_PATH: ' /env/soffice ' }), '/env/soffice')
        // 环境变量为空且可探测 → 落到候选位姿
        assert.equal(resolveSofficePath(undefined, () => true, {}), SOFFICE_CANDIDATE_PATHS[0])
    })

    it('无配置无环境变量时按候选位姿探测，均未命中返回 null', () => {
        const existing = new Set([SOFFICE_CANDIDATE_PATHS[0], '/Applications/LibreOffice.app/Contents/MacOS/soffice'])
        assert.equal(resolveSofficePath('', (p) => existing.has(p), {}), SOFFICE_CANDIDATE_PATHS[0])
        assert.equal(resolveSofficePath('', () => false, {}), null)
    })

    it('候选位姿覆盖 macOS Homebrew / 应用包与 Linux 标准路径', () => {
        assert.ok(SOFFICE_CANDIDATE_PATHS.includes('/usr/local/bin/soffice'))
        assert.ok(SOFFICE_CANDIDATE_PATHS.includes('/Applications/LibreOffice.app/Contents/MacOS/soffice'))
        assert.ok(SOFFICE_CANDIDATE_PATHS.includes('/usr/bin/soffice'))
    })
})

describe('UniOffice LibreOffice 桌面端联动 · 拉起', () => {
    it('launchInLibreOffice 以 detached 模式用文件路径调用 soffice', () => {
        const calls: Array<{ command: string; args: string[]; options: { detached: boolean; stdio: string } }> = []
        let unrefed = false
        const fakeChild = new EventEmitter() as EventEmitter & { unref: () => void }
        fakeChild.unref = () => {
            unrefed = true
        }
        const child = launchInLibreOffice('/vault/报告.docx', {
            sofficePath: '/usr/local/bin/soffice',
            spawnFn: (command: string, args: string[], options: { detached: boolean; stdio: 'ignore' }) => {
                calls.push({ command, args, options })
                return fakeChild as unknown as import('node:child_process').ChildProcess
            }
        })
        assert.equal(child, fakeChild)
        assert.ok(unrefed, 'detached 子进程应 unref 不阻塞宿主')
        assert.deepEqual(calls, [
            {
                command: '/usr/local/bin/soffice',
                args: ['/vault/报告.docx'],
                options: { detached: true, stdio: 'ignore' }
            }
        ])
    })
})

describe('UniOffice LibreOffice 桌面端联动 · 热重载去抖', () => {
    it('连续事件收敛为最后一次回调', async () => {
        const fired: string[] = []
        const debounced = createDebouncedCallback((v: string) => fired.push(v), 20)
        debounced.schedule('a')
        debounced.schedule('b')
        debounced.schedule('c')
        await new Promise((resolve) => setTimeout(resolve, 60))
        assert.deepEqual(fired, ['c'])
    })

    it('cancel 后不再触发', async () => {
        const fired: string[] = []
        const debounced = createDebouncedCallback((v: string) => fired.push(v), 20)
        debounced.schedule('x')
        debounced.cancel()
        await new Promise((resolve) => setTimeout(resolve, 60))
        assert.deepEqual(fired, [])
    })
})
