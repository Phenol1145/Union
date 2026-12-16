import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest'
import {
    harnessState,
    makeUnimapGatewayMock,
    startHarnessVault,
    umWrapperJson,
    writeVaultFile,
    type Harness,
} from './helpers/gatewayHarness'

/**
 * 薄客户端化后，树图互转核心计算在 UniEngine Server 完成：
 * 插件侧 splitMapNodeToFolder(file, nodeId) / convertFolderToMap(dir) 只做远端调度。
 */

vi.mock('../vscode-unimap/src/gateway', () => makeUnimapGatewayMock())

vi.mock('vscode', () => ({
    workspace: {
        getConfiguration: vi.fn(() => ({
            get: vi.fn(),
        })),
    },
}))

import { convertFolderToMap, splitMapNodeToFolder } from '../vscode-unimap/src/volFs'

let harness: Harness

beforeAll(async () => {
    harness = await startHarnessVault()
})

afterAll(async () => {
    await harness?.stop()
})

describe('volFs: 文件树 <-> 导图双向转换（远端 UniEngine 调度）', () => {
    it('splitMapNodeToFolder: 服务端按 nodeId 拆分，文件名与子节点文本绑定', async () => {
        // 在远端 vault 构造一棵两层子树导图
        const wrapper = JSON.parse(umWrapperJson('doc_split', '技术方案'))
        wrapper.document.root = {
            id: 'n_root',
            text: '技术方案',
            children: [
                {
                    id: 'c1',
                    text: '前端架构',
                    children: [
                        { id: 'c1_1', text: 'Vue 3 画布', children: [] },
                        { id: 'c1_2', text: 'Pinia 状态', children: [] },
                    ],
                },
                {
                    id: 'c2',
                    text: '存储后端',
                    children: [
                        { id: 'c2_1', text: 'Vault 引擎', children: [] },
                    ],
                },
            ],
        }
        await harness.client.vault.write({ file: '技术方案.um', document: wrapper })

        const res = await splitMapNodeToFolder('技术方案.um', 'n_root', '')
        expect(res.folderPath.split('/').pop()).toBe('技术方案')
        expect(res.createdFiles).toHaveLength(2)
        expect(res.createdFiles.map(f => f.split('/').pop()).sort()).toEqual(['前端架构.um', '存储后端.um'])

        const file1 = res.createdFiles.find(f => f.endsWith('前端架构.um'))!
        const raw1 = (await harness.client.vault.read({ file: file1 })) as {
            app?: string
            document?: { name?: string; root?: { text?: string } }
        }
        expect(raw1.app).toBe('Unimap')
        expect(raw1.document?.name).toBe('前端架构')
        expect(raw1.document?.root?.text).toBe('前端架构')
    })

    it('convertFolderToMap: 服务端聚合目录为思维导图', async () => {
        // 在远端 vault 构造目录结构
        await writeVaultFile(harness, '项目文档/readme.txt', 'hello')
        await writeVaultFile(harness, '项目文档/sub/note.txt', 'world')

        const res = await convertFolderToMap('项目文档')
        expect(res.file.endsWith('.um')).toBe(true)
        const agg = (await harness.client.vault.read({ file: res.file })) as {
            document?: { name?: string; root?: { text?: string; children?: unknown[] } }
        }
        expect(agg.document?.root?.text).toContain('项目文档')
        expect((agg.document?.root?.children ?? []).length).toBeGreaterThan(0)
    })
})

void harnessState
