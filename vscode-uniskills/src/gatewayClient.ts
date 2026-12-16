import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:47290'

export interface ActiveServerMeta {
  serverUrl?: string
  token?: string
  materialsRoot?: string
  workspaceRoot?: string
  vaultRoot?: string
}

export interface MaterialsMountRecord {
  id?: string
  absPath: string
  role: string
  label?: string
  ownerPlugin?: string
}

export interface GatewayConnection {
  serverUrl: string
  token?: string
  activeMeta?: ActiveServerMeta | null
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

export function readActiveServerMeta(stateDir?: string): ActiveServerMeta | null {
  const baseDir = stateDir || process.env.UNI_STATE_DIR || path.join(os.homedir(), '.union')
  const filePath = path.join(baseDir, 'active-server.json')
  try {
    if (!fs.existsSync(filePath)) return null
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as ActiveServerMeta
    if (!parsed || typeof parsed !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

export function resolveGatewayConnection(explicitServerUrl?: string): GatewayConnection {
  const activeMeta = readActiveServerMeta()
  const trimmed = (explicitServerUrl ?? '').trim()
  if (trimmed && trimmed.toLowerCase() !== 'auto') {
    return {
      serverUrl: normalizeUrl(trimmed),
      token: activeMeta?.token,
      activeMeta,
    }
  }
  const envUrl = (process.env.UNI_SERVER_URL ?? '').trim()
  if (envUrl && envUrl.toLowerCase() !== 'auto') {
    return {
      serverUrl: normalizeUrl(envUrl),
      token: activeMeta?.token,
      activeMeta,
    }
  }
  if (activeMeta?.serverUrl && activeMeta.serverUrl.trim()) {
    return {
      serverUrl: normalizeUrl(activeMeta.serverUrl),
      token: activeMeta.token,
      activeMeta,
    }
  }
  return {
    serverUrl: DEFAULT_GATEWAY_URL,
    token: activeMeta?.token,
    activeMeta,
  }
}

let rpcSeq = 0

export async function callGatewayRpc<T = unknown>(
  conn: GatewayConnection,
  ns: string,
  method: string,
  params: Record<string, unknown> = {},
  clientId = 'vscode-uniskills',
  timeoutMs = 2500,
): Promise<T | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    rpcSeq += 1
    const body: Record<string, unknown> = {
      id: `uniskill_${Date.now().toString(36)}_${rpcSeq}`,
      ns,
      method,
      params,
      ts: Date.now(),
      client: clientId,
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (conn.token) {
      headers['Authorization'] = `Bearer ${conn.token}`
      body.auth = { token: conn.token }
    }
    const res = await fetch(`${conn.serverUrl}/rpc`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!res.ok) return null
    const json = (await res.json()) as { ok?: boolean; result?: T }
    if (!json || json.ok === false) return null
    return (json.result ?? null) as T | null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export interface ResolvedMaterialsContext {
  materialsRoot: string
  gatewayOnline: boolean
  serverUrl: string
  source: 'override' | 'gateway' | 'active-server' | 'workspace' | 'home-fallback'
}

export async function resolveMaterialsRoot(options: {
  explicitServerUrl?: string
  rootOverride?: string
  workspaceFolder?: string
}): Promise<ResolvedMaterialsContext> {
  const conn = resolveGatewayConnection(options.explicitServerUrl)
  const override = (options.rootOverride ?? '').trim()

  const matInfo = await callGatewayRpc<{ materialsRoot?: string; workspaceRoot?: string }>(
    conn,
    'materials',
    'info',
    {},
  )
  if (override) {
    return {
      materialsRoot: path.resolve(override),
      gatewayOnline: Boolean(matInfo),
      serverUrl: conn.serverUrl,
      source: 'override',
    }
  }
  if (matInfo?.materialsRoot && matInfo.materialsRoot.trim()) {
    return {
      materialsRoot: path.resolve(matInfo.materialsRoot),
      gatewayOnline: true,
      serverUrl: conn.serverUrl,
      source: 'gateway',
    }
  }

  const vaultInfo = await callGatewayRpc<{
    materialsRoot?: string
    workspaceRoot?: string
    root?: string
  }>(conn, 'vault', 'info', {})
  if (vaultInfo?.materialsRoot && vaultInfo.materialsRoot.trim()) {
    return {
      materialsRoot: path.resolve(vaultInfo.materialsRoot),
      gatewayOnline: true,
      serverUrl: conn.serverUrl,
      source: 'gateway',
    }
  }
  const vaultBase = vaultInfo?.workspaceRoot || vaultInfo?.root
  if (vaultBase && vaultBase.trim()) {
    return {
      materialsRoot: path.resolve(vaultBase, 'Materials'),
      gatewayOnline: true,
      serverUrl: conn.serverUrl,
      source: 'gateway',
    }
  }

  if (conn.activeMeta?.materialsRoot && conn.activeMeta.materialsRoot.trim()) {
    return {
      materialsRoot: path.resolve(conn.activeMeta.materialsRoot),
      gatewayOnline: false,
      serverUrl: conn.serverUrl,
      source: 'active-server',
    }
  }

  if (options.workspaceFolder && options.workspaceFolder.trim()) {
    return {
      materialsRoot: path.resolve(options.workspaceFolder, 'Materials'),
      gatewayOnline: false,
      serverUrl: conn.serverUrl,
      source: 'workspace',
    }
  }

  return {
    materialsRoot: path.join(os.homedir(), '.union', 'materials'),
    gatewayOnline: false,
    serverUrl: conn.serverUrl,
    source: 'home-fallback',
  }
}

export async function registerMaterialsMount(
  conn: GatewayConnection,
  input: { absPath: string; label: string; ownerPlugin: string },
): Promise<boolean> {
  const res = await callGatewayRpc<{ mount?: MaterialsMountRecord }>(
    conn,
    'storage.mounts',
    'add',
    {
      role: 'materials',
      absPath: path.resolve(input.absPath),
      label: input.label,
      ownerPlugin: input.ownerPlugin,
    },
  )
  return Boolean(res)
}

export async function listPluginMounts(
  conn: GatewayConnection,
  ownerPlugin: string,
): Promise<MaterialsMountRecord[]> {
  const res = await callGatewayRpc<{ mounts?: MaterialsMountRecord[] } | MaterialsMountRecord[]>(
    conn,
    'storage.mounts',
    'list',
    { role: 'materials' },
  )
  if (!res) return []
  const list = Array.isArray(res) ? res : Array.isArray(res.mounts) ? res.mounts : []
  return list.filter(
    (m) =>
      m &&
      typeof m.absPath === 'string' &&
      m.absPath.trim().length > 0 &&
      m.ownerPlugin === ownerPlugin,
  )
}
