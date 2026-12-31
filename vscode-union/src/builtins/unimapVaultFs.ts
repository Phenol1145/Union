import { createHash } from 'node:crypto'
import path from 'node:path'
import { TextDecoder } from 'node:util'
import type * as vscode from 'vscode'
import type { GatewayRemoteClient, GatewayServerEvent, VaultListEntry } from '@uni/gateway-client'

export const mapFile = /\.(um|olook|mmd|mermaid)$/i
export const scopeOf = (root: string) => 'vault=' + createHash('sha256').update(root).digest('hex')

export const vaultQuery = /^(vault=[a-f0-9]{64})(?:&resource=([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}))?$/

export function mapUri(code: typeof import('vscode'), file: string, scope: string, resourceId?: string) {
  const query = resourceId === undefined ? scope : scope + '&resource=' + resourceId
  if (!vaultQuery.test(query) || !safePath(file) || !mapFile.test(file)) throw new Error('导图引用无效。')
  return code.Uri.from({ scheme: 'unimap-vault', path: '/' + file, query })
}

export function safePath(rel: string) {
  return !/[\\:\x00-\x1f]|%(?:2e|2f|5c|00|25)/i.test(rel) &&
    rel.split('/').every(segment => segment && !segment.startsWith('.') && segment.trim() === segment)
}

// vault.info also enumerates every map. Use it only for a legacy server.
export async function currentRoot(remote: GatewayRemoteClient): Promise<string> {
  if (typeof remote.server?.info === 'function') {
    try {
      const info = await remote.server.info()
      if (info?.ok === false) throw new Error('无法确认网关状态')
      if (typeof info?.vaultRoot === 'string' && info.vaultRoot.trim()) return info.vaultRoot
    } catch (error) {
      if ((error as { code?: string })?.code !== 'METHOD_NOT_FOUND') throw error
    }
  }
  const info = await remote.vault.info()
  if (typeof info?.root !== 'string' || !info.root.trim()) throw new Error('无法确认资料库身份')
  return info.root
}

function excluded(file: string, patterns: readonly string[]) {
  return patterns.some(pattern => {
    const glob = pattern.replace(/\\/g, '/').replace(/^\//, '')
    if (!glob) return false
    if (file === glob || file.startsWith(glob + '/')) return true
    if (typeof path.matchesGlob === 'function') return path.matchesGlob(file, glob)
    // The minimum VS Code target still runs Node 18 without path.matchesGlob.
    const expr = glob.split(/(\*\*\/|\*\*|\*|\?)/).map(part => {
      if (part === '**/') return '(?:.*/)?'
      if (part === '**') return '.*'
      if (part === '*') return '[^/]*'
      if (part === '?') return '[^/]'
      return part.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')
    }).join('')
    return new RegExp('^' + expr + '$').test(file)
  })
}

type Binding = { identity: string; expectedHash?: string; statHash?: string; mtime: number }
type Watch = { uri: vscode.Uri; scope?: string; resourceId?: string; rel: string; recursive: boolean; excludes: readonly string[] }

/** Only the gateway resolves Vault paths. No URI is interpreted as a local filesystem path. */
export function createMapFileSystem(
  code: typeof import('vscode'),
  client: () => GatewayRemoteClient,
  refresh: () => void,
): { provider: vscode.FileSystemProvider; dispose(): void } {
  const changes = new code.EventEmitter<vscode.FileChangeEvent[]>()
  const errors = code.FileSystemError
  const kind = code.FileChangeType
  const watchers = new Set<Watch>()
  const bindings = new Map<string, Binding>()
  let subscription: { remote: GatewayRemoteClient; stop: () => void } | undefined
  let activeScope: string | undefined
  let disposed = false

  function relative(uri: vscode.Uri, fileOnly = false): string {
    const rel = uri.path.slice(1)
    const query = vaultQuery.exec(uri.query)
    if (uri.scheme !== 'unimap-vault' || !uri.path.startsWith('/') || uri.authority || uri.fragment ||
        (uri.query && !query) ||
        (rel && !safePath(rel)) || ((fileOnly || query?.[2]) && !mapFile.test(rel))) throw errors.NoPermissions(uri)
    return rel
  }

  function event(file: string, type: vscode.FileChangeType) {
    if (disposed || !safePath(file)) return
    const sent = new Set<string>()
    for (const { uri, scope, resourceId, rel, recursive, excludes } of watchers) {
      if ((scope && activeScope && scope !== activeScope) || sent.has(uri.query)) continue
      if (resourceId && file !== rel) continue
      if (file !== rel) {
        const dir = rel ? rel + '/' : ''
        if (!file.startsWith(dir) || (!recursive && file.slice(dir.length).includes('/'))) continue
      }
      if (excluded(file, excludes)) continue
      sent.add(uri.query)
      changes.fire([{ uri: uri.with({ path: '/' + file }), type }])
    }
  }

  function receive(ev: GatewayServerEvent) {
    if (disposed) return
    if (ev.type === 'vault-switched') {
      activeScope = ev.payload.root ? scopeOf(ev.payload.root) : undefined
      refresh()
      return
    }
    if (ev.type !== 'rpc' || !ev.ok) return
    const { method, detail } = ev
    if (ev.ns === 'storage.vfs') {
      if (method === 'write' && detail?.file) event(detail.file, kind.Changed)
      if (method === 'change' || method === 'write') refresh()
      return
    }
    if (ev.ns !== 'vault') return
    if (!['writeText','write','rename','renameEntry','move','delete','ensureFolder','deleteFolder','splitToFolder','folderToMap'].includes(method)) return
    const file = detail?.file ?? detail?.path ?? detail?.dir
    if (file) event(file, /^(delete|rename|move)/.test(method) ? kind.Deleted :
      method === 'ensureFolder' ? kind.Created : kind.Changed)
    refresh()
  }

  function subscribe(remote: GatewayRemoteClient) {
    if (!watchers.size || subscription?.remote === remote) return
    subscription?.stop()
    subscription = { remote, stop: remote.onEvent(receive) }
  }

  async function request<T>(uri: vscode.Uri, run: () => Promise<T>): Promise<T> {
    if (disposed) throw errors.Unavailable('资料库连接已关闭')
    try {
      return await run()
    } catch (error) {
      switch ((error as {code?: string})?.code) {
        case 'NOT_FOUND': throw errors.FileNotFound(uri)
        case 'FORBIDDEN': case 'UNAUTHORIZED': throw errors.NoPermissions(uri)
        case 'METHOD_NOT_FOUND': throw errors.Unavailable('当前服务版本不支持此导图操作')
        case 'NETWORK_ERROR': case 'TIMEOUT': case 'INTERNAL': throw errors.Unavailable('暂时无法连接资料库')
        case 'INVALID_PARAMS': throw errors.NoPermissions('导图内容或路径无效')
        case 'CONFLICT': throw errors.Unavailable('资料库或文件已变化，请重新打开导图')
        default: throw error
      }
    }
  }

  // A legacy URI has no scope. Pin it on first use and never silently retarget
  // an already open document after switching Vaults or server endpoints.
  async function bind(uri: vscode.Uri, rel: string) {
    const remote = client()
    subscribe(remote)
    const root = await request(uri, () => currentRoot(remote))
    const scope = scopeOf(root)
    const endpoint = remote.currentServerUrl
    const query = vaultQuery.exec(uri.query)
    const key = uri.query + ':' + rel
    const identity = JSON.stringify([endpoint,root])
    const binding = bindings.get(key) ?? { identity, mtime: 0 }
    if (remote !== client() || (query && query[1] !== scope) || binding.identity !== identity) {
      throw errors.NoPermissions('资料库已切换，请从当前库重新打开文件')
    }
    if (mapFile.test(rel)) bindings.set(key, binding)
    activeScope = scope
    const verify = async () => {
      const latest = await request(uri, () => currentRoot(remote))
      if (disposed || root !== latest || endpoint !== remote.currentServerUrl || remote !== client()) {
        throw errors.NoPermissions('读取期间资料库或连接已切换')
      }
    }
    return { remote, root, verify, binding, resourceId: query?.[2] }
  }

  type Resource = { file: string; hash: string }
  async function readResource(uri: vscode.Uri, file: string, session: Awaited<ReturnType<typeof bind>>) {
    const { remote, root, resourceId, verify, binding } = session
    const result = await request(uri, () => remote.call<Resource & { text: string }>('storage.vfs', 'read', {
      file, resourceId, expectedVaultRoot: root,
    }))
    await verify()
    if (result.file !== file || !result.hash || typeof result.text !== 'string') throw errors.Unavailable(uri)
    // stat must observe external changes without acknowledging them for a later save.
    if (binding.statHash !== result.hash) {
      binding.statHash = result.hash
      binding.mtime = Math.max(Date.now(), binding.mtime + 1)
    }
    return result
  }

  function entries(uri: vscode.Uri, remote: GatewayRemoteClient, dir: string) {
    return request(uri, () => remote.vault.listEntries({ dir }))
  }

  const deny = (uri: vscode.Uri): never => { throw errors.NoPermissions(uri) }
  const provider: vscode.FileSystemProvider = {
    onDidChangeFile: changes.event,
    watch(uri, opts) {
      const query = vaultQuery.exec(uri.query)
      const watch = { uri, scope: query?.[1], resourceId: query?.[2], rel: relative(uri), ...opts }
      watchers.add(watch)
      subscribe(client())
      return { dispose() {
        watchers.delete(watch)
        if (!watchers.size) {
          subscription?.stop()
          subscription = undefined
        }
      } }
    },
    async stat(uri) {
      const rel = relative(uri)
      const session = await bind(uri, rel)
      const { remote, verify } = session
      if (session.resourceId) {
        const { text } = await readResource(uri, rel, session)
        return { type: code.FileType.File, ctime: 0, mtime: session.binding.mtime, size: Buffer.byteLength(text, 'utf8') }
      }
      if (!rel) return { type: code.FileType.Directory, ctime: 0, mtime: 0, size: 0 }
      const parent = rel.slice(0, Math.max(0,rel.lastIndexOf('/')))
      const item = (await entries(uri, remote, parent)).find(entry => entry.path === rel)
      if (!item) throw errors.FileNotFound(uri)
      const mtime = item.mtimeMs || 0
      if (item.kind === 'folder') return { type: code.FileType.Directory, ctime:0, mtime, size:0 }
      if (!mapFile.test(rel)) throw errors.NoPermissions(uri)
      const { text } = await request(uri, () => remote.vault.readText({ file:rel }))
      await verify()
      return { type:code.FileType.File, ctime:0, mtime, size:Buffer.byteLength(text, 'utf8') }
    },
    async readDirectory(uri) {
      const rel = relative(uri)
      if (vaultQuery.exec(uri.query)?.[2]) throw errors.FileNotADirectory(uri)
      const { remote, verify } = await bind(uri, rel)
      const children: VaultListEntry[] = await entries(uri, remote, rel)
      await verify()
      const prefix = rel ? rel + '/' : ''
      const result: [string, vscode.FileType][] = []
      for (const entry of children) {
        if (!entry.path.startsWith(prefix) || !safePath(entry.path)) continue
        const name = entry.path.slice(prefix.length)
        if (name.includes('/')) continue
        if (entry.kind === 'folder') result.push([name, code.FileType.Directory])
        else if (entry.kind === 'map' && mapFile.test(name)) result.push([name, code.FileType.File])
      }
      return result
    },
    async readFile(uri) {
      const file = relative(uri, true)
      const session = await bind(uri, file)
      if (session.resourceId) {
        const { text, hash } = await readResource(uri, file, session)
        session.binding.expectedHash = hash
        return Buffer.from(text, 'utf8')
      }
      const { remote, verify } = session
      const { text } = await request(uri, () => remote.vault.readText({ file }))
      await verify()
      return Buffer.from(text, 'utf8')
    },
    async writeFile(uri, data, options) {
      const file = relative(uri, true)
      const text = new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(data)
      const { remote, root, verify, resourceId, binding } = await bind(uri, file)
      if (resourceId) {
        if (!options.overwrite) throw errors.FileExists(uri)
        const expectedHash = binding.expectedHash
        if (!expectedHash) throw errors.Unavailable('请先读取当前导图，再保存修改。')
        await verify()
        const result = await request(uri, () => remote.call<Resource>('storage.vfs', 'write', {
          file, resourceId, expectedVaultRoot: root, text, expectedHash,
        }))
        await verify()
        if (result.file !== file || !result.hash) throw errors.Unavailable(uri)
        binding.expectedHash = result.hash
        event(file, kind.Changed)
        refresh()
        return
      }
      const exists = await request(uri, async () => {
        try {
          await remote.vault.readText({ file })
          return true
        } catch (error) {
          if ((error as {code?: string})?.code === 'NOT_FOUND') return false
          throw error
        }
      })
      if (exists && !options.overwrite) throw errors.FileExists(uri)
      if (!exists && !options.create) throw errors.FileNotFound(uri)
      const params = { file, text, expectedVaultRoot: root, create: options.create, overwrite: options.overwrite }
      await verify()
      await request(uri, () => remote.vault.writeText(params))
      event(file, exists ? kind.Changed : kind.Created)
      refresh()
    },
    createDirectory: deny,
    delete: deny,
    rename: deny,
  }

  return { provider, dispose() {
    if (disposed) return
    disposed = true
    subscription?.stop()
    watchers.clear()
    bindings.clear()
    changes.dispose()
  } }
}
