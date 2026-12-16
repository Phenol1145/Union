import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as vscode from 'vscode'
import type {
    ChemAnalysis,
    ChemBoundary,
    ChemDisplayAtom,
    ChemFileFormat,
    ChemLatticePlaneSpec,
    ChemMeasurement,
    ChemSampleSummary,
    ChemStructure,
} from './types'

const DEFAULT_SERVER_URL = 'http://127.0.0.1:47290'

export const CLIENT_ID = `vscode-unichem-${crypto.randomUUID().slice(0, 8)}`

interface GatewayRpcResponse<T = unknown> {
    ok: boolean
    result?: T
    error?: {
        code?: string
        message?: string
        details?: unknown
    }
}

export class ChemGatewayError extends Error {
    constructor(
        public readonly code: string,
        message: string,
        public readonly details?: unknown,
    ) {
        super(message)
        this.name = 'ChemGatewayError'
    }
}

function normalizeHttpBase(raw: string): string {
    const trimmed = raw.trim().replace(/\/+$/, '')
    if (!trimmed) return DEFAULT_SERVER_URL
    if (/^https?:\/\//i.test(trimmed)) return trimmed
    return `http://${trimmed}`
}

function readActiveServerUrlFromDisk(): string | null {
    const stateDir = process.env.UNI_STATE_DIR?.trim() || path.join(os.homedir(), '.union')
    const filePath = path.join(stateDir, 'active-server.json')
    try {
        if (!fs.existsSync(filePath)) return null
        const raw = fs.readFileSync(filePath, 'utf8')
        const parsed = JSON.parse(raw) as { serverUrl?: string; url?: string; port?: number }
        if (typeof parsed.serverUrl === 'string' && parsed.serverUrl.trim()) {
            return normalizeHttpBase(parsed.serverUrl)
        }
        if (typeof parsed.url === 'string' && parsed.url.trim()) {
            return normalizeHttpBase(parsed.url)
        }
        if (typeof parsed.port === 'number' && parsed.port > 0) {
            return `http://127.0.0.1:${parsed.port}`
        }
    } catch {
        // ignore missing or malformed active-server.json
    }
    return null
}

/**
 * Resolve UniEngine Gateway URL:
 * `unichem.serverUrl` -> `unimap.serverUrl` -> `UNI_SERVER_URL` -> `~/.union/active-server.json` -> `http://127.0.0.1:47290`
 */
export function resolveServerUrl(): string {
    const own = (vscode.workspace.getConfiguration('unichem').get<string>('serverUrl') ?? '').trim()
    if (own && own.toLowerCase() !== 'auto') return normalizeHttpBase(own)

    const shared = (vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ?? '').trim()
    if (shared && shared.toLowerCase() !== 'auto') return normalizeHttpBase(shared)

    const envUrl = (process.env.UNI_SERVER_URL ?? '').trim()
    if (envUrl && envUrl.toLowerCase() !== 'auto') return normalizeHttpBase(envUrl)

    const fromDisk = readActiveServerUrlFromDisk()
    if (fromDisk) return fromDisk

    return DEFAULT_SERVER_URL
}

export class ChemGatewayClient {
    private reqSeq = 0

    public get serverUrl(): string {
        return resolveServerUrl()
    }

    public async call<T = unknown>(
        ns: string,
        method: string,
        params: Record<string, unknown> = {},
        timeoutMs = 20_000,
    ): Promise<T> {
        const base = this.serverUrl
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        const payload = {
            id: `${CLIENT_ID}-${++this.reqSeq}`,
            ns,
            method,
            params,
            ts: Date.now(),
            client: CLIENT_ID,
        }

        let res: Response
        try {
            res = await fetch(`${base}/rpc`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                signal: controller.signal,
            })
        } catch (err) {
            clearTimeout(timer)
            const reason = err instanceof Error ? err.message : String(err)
            throw new ChemGatewayError(
                /abort/i.test(reason) ? 'TIMEOUT' : 'NETWORK_ERROR',
                `无法连接 UniEngine Server (${base}): ${reason}`,
            )
        }
        clearTimeout(timer)

        if (!res.ok) {
            throw new ChemGatewayError('NETWORK_ERROR', `网关 HTTP ${res.status} (${ns}.${method})`)
        }

        let body: GatewayRpcResponse<T>
        try {
            body = (await res.json()) as GatewayRpcResponse<T>
        } catch {
            throw new ChemGatewayError('NETWORK_ERROR', `网关响应不可解析 (${ns}.${method})`)
        }

        if (!body.ok) {
            throw new ChemGatewayError(
                body.error?.code ?? 'INTERNAL',
                body.error?.message ?? `RPC 失败 (${ns}.${method})`,
                body.error?.details,
            )
        }

        return body.result as T
    }

    // ---------- Chem Namespace Typed Methods ----------

    public samplesList(): Promise<{ samples: ChemSampleSummary[] }> {
        return this.call('chem', 'samples.list', {})
    }

    public samplesGet(params: { id: string }): Promise<{
        structure: ChemStructure
        analysis: ChemAnalysis
    }> {
        return this.call('chem', 'samples.get', params)
    }

    public parse(params: {
        fileName: string
        content: string
        format?: ChemFileFormat
        boundary?: ChemBoundary
        bondFactor?: number
        planes?: ChemLatticePlaneSpec[]
    }): Promise<{
        structure: ChemStructure
        analysis: ChemAnalysis
    }> {
        return this.call('chem', 'parse', params)
    }

    public emit(params: {
        structure: ChemStructure
        format: ChemFileFormat
    }): Promise<{
        content: string
        suggestedExt: string
    }> {
        return this.call('chem', 'emit', params)
    }

    public analyze(params: {
        structure: ChemStructure
        bondFactor?: number
        boundary?: ChemBoundary
        planes?: ChemLatticePlaneSpec[]
        xrdWavelength?: number
        xrdTwoThetaMax?: number
    }): Promise<{
        analysis: ChemAnalysis
    }> {
        return this.call('chem', 'analyze', params)
    }

    public measure(params: {
        structure: ChemStructure
        atomIndices: number[]
        displayAtoms?: ChemDisplayAtom[]
        usePbc?: boolean
    }): Promise<{
        measurement: ChemMeasurement
    }> {
        return this.call('chem', 'measure', params)
    }

    public transformSupercell(params: {
        structure: ChemStructure
        na: number
        nb: number
        nc: number
        boundary?: ChemBoundary
        bondFactor?: number
    }): Promise<{
        structure: ChemStructure
        analysis: ChemAnalysis
    }> {
        return this.call('chem', 'transform.supercell', params)
    }

    // ---------- System Page Registration ----------

    public registerPage(page: {
        id: string
        plugin: string
        viewType: string
        command: string
        args?: unknown[]
        title: string
    }): Promise<unknown> {
        return this.call('system', 'registerPage', page).catch(() => undefined)
    }

    public unregisterPage(id: string): Promise<unknown> {
        return this.call('system', 'unregisterPage', { id }).catch(() => undefined)
    }
}

let singleton: ChemGatewayClient | null = null

export function chemGateway(): ChemGatewayClient {
    if (!singleton) {
        singleton = new ChemGatewayClient()
    }
    return singleton
}

export function disposeChemGateway(): void {
    singleton = null
}
