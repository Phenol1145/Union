import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { GatewayPackageEntry } from './dynamicViews.js'

type Response = {
  readonly protocol: number
  readonly ok: boolean
  readonly error?: string
  readonly entries: readonly GatewayPackageEntry[]
  readonly recovery: {restored: boolean; retained?: string}
  readonly retained: readonly string[]
}

const hint = '无法启动 UniGateway 动态包服务。请在受信任的完整 UniGateway 安装目录运行 unigateway link-vscode --yes 后重试。内置模块仍可使用。'
function error(code: string, detail = '') {
  return Object.assign(new Error(code + (detail ? ': ' + detail : '')), {code})
}

function requireSafe(ok: unknown): asserts ok {
  if (!ok) throw error('DYNAMIC_RUNTIME_UNAVAILABLE', hint)
}

// Cache by file identity, not by path alone. Never search PATH or read workspace settings.
const verified = new Map<string,string>()
async function verifyFile(file: string, digest: string) {
  const stat = lstatSync(file, {bigint:true})
  requireSafe(stat.isFile() && stat.nlink === 1n && realpathSync(file) === file)
  requireSafe(process.platform === 'win32' || !(stat.mode & 0o022n))
  const identity = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, digest].join(':')
  if (verified.get(file) === identity) return
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  requireSafe(hash.digest('hex') === digest)
  verified.set(file, identity)
}

async function resolveWorker() {
  const dir = join(homedir(), '.union-vscode-gateway')
  const file = join(dir, 'link.json')
  try {
    const parent = lstatSync(dir, {throwIfNoEntry:false})
    if (parent) {
      requireSafe(parent.isDirectory() && (process.platform === 'win32' ||
        (parent.uid === process.getuid?.() && !(parent.mode & 0o077))))
      const stat = lstatSync(file, {throwIfNoEntry:false})
      if (stat) {
        requireSafe(stat.isFile() && stat.nlink === 1 && stat.size <= 8192 && (process.platform === 'win32' ||
          (stat.uid === process.getuid?.() && !(stat.mode & 0o077))))
        const pin = JSON.parse(readFileSync(file, 'utf8'))
        requireSafe(pin.protocol === 1 && typeof pin.payload === 'string' && isAbsolute(pin.payload))
        const node = join(pin.payload,'runtime','node')
        const worker = join(pin.payload,'bin','unigateway-dynamic.mjs')
        await Promise.all([verifyFile(node,pin.runtime), verifyFile(worker,pin.worker)])
        return {node, worker}
      }
    }
  } catch { throw error('DYNAMIC_RUNTIME_UNAVAILABLE', hint) }
  // A compatible host can launch the identical, VSIX-bundled UniGateway worker offline.
  // A broken explicit link must never silently fall back to this path.
  if (Number(process.versions.node.split('.')[0]) < 22) {
    throw error('DYNAMIC_RUNTIME_UNAVAILABLE', '扩展宿主缺少 node:sqlite。' + hint)
  }
  return {node:process.execPath, worker:join(__dirname,'unigateway-dynamic.mjs')}
}

export async function callDynamicGateway(root: string, request: Record<string,unknown>, signal?: AbortSignal): Promise<Response> {
  if (signal?.aborted) throw error('CANCELLED')
  const {node, worker} = await resolveWorker()
  if (signal?.aborted) throw error('CANCELLED')
  const input = JSON.stringify({...request,root,protocol:1})
  const env: NodeJS.ProcessEnv = {ELECTRON_RUN_AS_NODE:'1'}
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot
  return new Promise((resolve,reject) => {
    const child = execFile(node,[worker],{
      cwd:dirname(worker), env, windowsHide:true, signal, timeout:60_000, maxBuffer:16 * 1024 ** 2,
    }, (failure,stdout) => {
      if (failure) return reject(signal?.aborted ? error('CANCELLED') : error('DYNAMIC_RUNTIME_UNAVAILABLE',hint))
      try {
        const reply: Response = JSON.parse(stdout)
        if (reply.protocol !== 1) throw error('INVALID_RESPONSE')
        if (reply.ok !== true) return reject(error(reply.error || 'INVALID_RESPONSE'))
        if (!Array.isArray(reply.entries)) throw error('INVALID_RESPONSE')
        resolve(reply)
      } catch { reject(error('INVALID_RESPONSE')) }
    })
    // The exit callback owns errors, including a worker closing stdin early.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}
