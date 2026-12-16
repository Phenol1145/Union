import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { GatewayRemoteClient } from '../../packages/gateway-client/dist/index.js'
import { startGatewayServer } from '../../packages/uniengine/dist/gateway/server.js'
import { mountThinClientNamespaces } from '../../packages/uniengine/dist/gateway/extend.js'
import { UniGateway } from '../../packages/uniengine/dist/index.js'

/**
 * 薄客户端测试挂具：在测试进程内启动真实 UniGateway（含 Thin Client 扩展命名空间）
 * 并提供 @uni/gateway-client 远程客户端 —— 与已安装插件完全相同的数据通路。
 */

export interface Harness {
  vaultRoot: string
  client: GatewayRemoteClient
  stop(): Promise<void>
}

/** 挂在 globalThis：vi.resetModules() 后各模块实例仍共享同一挂具（测试隔离需要） */
const globalHolder = globalThis as unknown as { __unimapHarnessState?: { current: Harness | null } }
export const harnessState: { current: Harness | null } = (globalHolder.__unimapHarnessState ??= { current: null })

export async function startHarnessVault(): Promise<Harness> {
  if (harnessState.current) return harnessState.current
  const vaultRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'unimap-thin-harness-'))
  const gateway = await UniGateway.createDefault({ vaultRoot })
  mountThinClientNamespaces(gateway)
  const running = await startGatewayServer({ gateway, port: 0 })
  const client = new GatewayRemoteClient({
    serverUrl: `http://127.0.0.1:${running.port}`,
    client: 'vitest-harness',
  })
  const harness: Harness = {
    vaultRoot,
    client,
    stop: async () => {
      client.dispose()
      await running.dispose()
      await gateway.dispose()
      await fs.promises.rm(vaultRoot, { recursive: true, force: true })
      harnessState.current = null
    },
  }
  harnessState.current = harness
  return harness
}

/** 直接写入 vault 内的物理文件（构造测试前置数据用） */
export async function writeVaultFile(harness: Harness, rel: string, content: string): Promise<string> {
  const abs = path.join(harness.vaultRoot, rel)
  await fs.promises.mkdir(path.dirname(abs), { recursive: true })
  await fs.promises.writeFile(abs, content, 'utf8')
  return abs
}

export function umWrapperJson(id: string, name: string): string {
  return JSON.stringify({
    version: '1.0.0',
    app: 'Unimap',
    created: Date.now(),
    modified: Date.now(),
    document: {
      id,
      name,
      root: { id: `root-${id}`, text: name, children: [] },
      layout: 'mind',
      theme: 'light',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  }, null, 2)
}

/**
 * vi.mock('../vscode-unimap/src/gateway') 的标准工厂：
 * 把插件网关装配层指向本测试挂具（真实远端客户端 + WS 事件透传）。
 */
export function makeUnimapGatewayMock() {
  return {
    CLIENT_ID: 'vitest-harness',
    serverUrlFromConfig: () => 'http://127.0.0.1:0',
    gatewayClient: () => harnessState.current!.client,
    resetGatewayClient: () => harnessState.current!.client,
    onGatewayEvent: (handler: (ev: unknown) => void) => ({
      dispose: () => {
        void handler
      },
    }),
    pingServer: async () => ({
      serverUrl: 'http://harness',
      vaultName: 'harness-vault',
      vaultRoot: harnessState.current?.vaultRoot ?? '',
      mapCount: 0,
    }),
  }
}
