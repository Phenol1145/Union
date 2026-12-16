import * as crypto from 'crypto'
import * as fs from 'fs'
import * as http from 'http'
import * as https from 'https'
import * as os from 'os'
import * as path from 'path'
import * as vscode from 'vscode'
import { isReadOnlyRpcMethod } from './helpers'
import type {
    ActiveClockView,
    ActivityTreeNode,
    ClockMode,
    GatewayWsEvent,
    TimeActivity,
    TimeEntry,
    TimeStatsSummary,
    TimeTable,
    TimeTableSegment,
} from './types'

const DEFAULT_SERVER_URL = 'http://127.0.0.1:47290'

export const CLIENT_ID = `vscode-unitime-${crypto.randomUUID().slice(0, 8)}`

interface GatewayRpcResponse<T = unknown> {
    ok: boolean
    result?: T
    error?: {
        code?: string
        message?: string
        details?: unknown
    }
}

export class TimeGatewayError extends Error {
    constructor(
        public readonly code: string,
        message: string,
        public readonly details?: unknown,
    ) {
        super(message)
        this.name = 'TimeGatewayError'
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
 * `unitime.serverUrl` -> `unimap.serverUrl` -> `UNI_SERVER_URL` -> `~/.union/active-server.json` -> `http://127.0.0.1:47290`
 */
export function resolveServerUrl(): string {
    const own = (vscode.workspace.getConfiguration('unitime').get<string>('serverUrl') ?? '').trim()
    if (own && own.toLowerCase() !== 'auto') return normalizeHttpBase(own)

    const shared = (vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ?? '').trim()
    if (shared && shared.toLowerCase() !== 'auto') return normalizeHttpBase(shared)

    const envUrl = (process.env.UNI_SERVER_URL ?? '').trim()
    if (envUrl && envUrl.toLowerCase() !== 'auto') return normalizeHttpBase(envUrl)

    const fromDisk = readActiveServerUrlFromDisk()
    if (fromDisk) return fromDisk

    return DEFAULT_SERVER_URL
}

/**
 * Minimal zero-dependency RFC6455 WebSocket client for Node/Electron extension host.
 * Only used to receive server-push JSON events on `/ws`.
 */
class MinimalWsListener {
    private req: http.ClientRequest | null = null
    private socket: import('net').Socket | null = null
    private buffer: Buffer = Buffer.alloc(0)
    private closed = false

    constructor(
        private readonly httpBase: string,
        private readonly onMessage: (text: string) => void,
        private readonly onClose: () => void,
    ) {}

    public connect(): void {
        if (this.closed) return
        let url: URL
        try {
            url = new URL(`${this.httpBase}/ws`)
        } catch {
            this.onClose()
            return
        }

        const key = crypto.randomBytes(16).toString('base64')
        const isHttps = url.protocol === 'https:'
        const transport = isHttps ? https : http

        const req = transport.request({
            hostname: url.hostname,
            port: url.port ? Number(url.port) : isHttps ? 443 : 80,
            path: `${url.pathname}${url.search}`,
            method: 'GET',
            headers: {
                Connection: 'Upgrade',
                Upgrade: 'websocket',
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': key,
            },
        })
        this.req = req

        req.on('upgrade', (_res, socket, head) => {
            if (this.closed) {
                socket.destroy()
                return
            }
            this.socket = socket
            this.buffer = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0)
            if (this.buffer.length > 0) this.parseFrames()

            socket.on('data', (chunk: Buffer) => {
                if (this.closed) return
                this.buffer = Buffer.concat([this.buffer, chunk])
                this.parseFrames()
            })
            socket.on('close', () => {
                this.cleanup()
                if (!this.closed) this.onClose()
            })
            socket.on('error', () => {
                this.cleanup()
                if (!this.closed) this.onClose()
            })
        })

        req.on('response', () => {
            this.cleanup()
            if (!this.closed) this.onClose()
        })

        req.on('error', () => {
            this.cleanup()
            if (!this.closed) this.onClose()
        })

        req.end()
    }

    private parseFrames(): void {
        while (this.buffer.length >= 2) {
            const first = this.buffer[0]
            const second = this.buffer[1]
            const opcode = first & 0x0f
            const masked = (second & 0x80) !== 0
            let payloadLen = second & 0x7f
            let offset = 2

            if (payloadLen === 126) {
                if (this.buffer.length < 4) return
                payloadLen = this.buffer.readUInt16BE(2)
                offset = 4
            } else if (payloadLen === 127) {
                if (this.buffer.length < 10) return
                const high = this.buffer.readUInt32BE(2)
                const low = this.buffer.readUInt32BE(6)
                payloadLen = high * 0x100000000 + low
                offset = 10
            }

            const maskLen = masked ? 4 : 0
            if (this.buffer.length < offset + maskLen + payloadLen) return

            let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen)
            if (masked) {
                const mask = this.buffer.subarray(offset, offset + 4)
                const unmasked = Buffer.allocUnsafe(payloadLen)
                for (let i = 0; i < payloadLen; i++) {
                    unmasked[i] = payload[i] ^ mask[i % 4]
                }
                payload = unmasked
            }

            this.buffer = this.buffer.subarray(offset + maskLen + payloadLen)

            if (opcode === 0x1) {
                // Text frame
                try {
                    this.onMessage(payload.toString('utf8'))
                } catch {
                    // ignore handler errors
                }
            } else if (opcode === 0x8) {
                // Close frame
                this.close()
                this.onClose()
                return
            } else if (opcode === 0x9) {
                // Ping -> send masked Pong
                this.sendPong(payload)
            }
        }
    }

    private sendPong(payload: Buffer): void {
        if (!this.socket || this.socket.destroyed) return
        const mask = crypto.randomBytes(4)
        const len = Math.min(payload.length, 125)
        const frame = Buffer.allocUnsafe(2 + 4 + len)
        frame[0] = 0x8a // FIN + Pong
        frame[1] = 0x80 | len
        mask.copy(frame, 2)
        for (let i = 0; i < len; i++) {
            frame[6 + i] = payload[i] ^ mask[i % 4]
        }
        try {
            this.socket.write(frame)
        } catch {
            // ignore write errors
        }
    }

    private cleanup(): void {
        if (this.socket) {
            try {
                this.socket.removeAllListeners()
                this.socket.destroy()
            } catch {
                // ignore
            }
            this.socket = null
        }
        if (this.req) {
            try {
                this.req.removeAllListeners()
                this.req.destroy()
            } catch {
                // ignore
            }
            this.req = null
        }
        this.buffer = Buffer.alloc(0)
    }

    public close(): void {
        this.closed = true
        this.cleanup()
    }
}

export type TimeEventHandler = (ev: GatewayWsEvent) => void

export class TimeGatewayClient {
    private reqSeq = 0
    private listeners = new Set<TimeEventHandler>()
    private ws: MinimalWsListener | null = null
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null
    private reconnectAttempt = 0
    private disposed = false

    public get serverUrl(): string {
        return resolveServerUrl()
    }

    public async call<T = unknown>(
        ns: string,
        method: string,
        params: Record<string, unknown> = {},
        timeoutMs = 15_000,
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
            throw new TimeGatewayError(
                /abort/i.test(reason) ? 'TIMEOUT' : 'NETWORK_ERROR',
                `无法连接 UniEngine Server (${base}): ${reason}`,
            )
        }
        clearTimeout(timer)

        if (!res.ok) {
            throw new TimeGatewayError('NETWORK_ERROR', `网关 HTTP ${res.status} (${ns}.${method})`)
        }

        let body: GatewayRpcResponse<T>
        try {
            body = (await res.json()) as GatewayRpcResponse<T>
        } catch {
            throw new TimeGatewayError('NETWORK_ERROR', `网关响应不可解析 (${ns}.${method})`)
        }

        if (!body.ok) {
            throw new TimeGatewayError(
                body.error?.code ?? 'INTERNAL',
                body.error?.message ?? `RPC 失败 (${ns}.${method})`,
                body.error?.details,
            )
        }

        return body.result as T
    }

    // ---------- Time Namespace Typed Methods ----------

    public activitiesTree(): Promise<{ tree: ActivityTreeNode[]; flat: TimeActivity[] }> {
        return this.call('time', 'activities.tree', {})
    }

    public activitiesCreate(params: {
        name: string
        parentId?: string | null
        description?: string
        color?: string
        linkedIssueId?: string | null
    }): Promise<{ activity: TimeActivity; createdDefaultBucket?: TimeActivity | null }> {
        return this.call('time', 'activities.create', params)
    }

    public activitiesUpdate(params: {
        id: string
        name?: string
        description?: string
        color?: string
        linkedIssueId?: string | null
        archived?: boolean
    }): Promise<{ activity: TimeActivity }> {
        return this.call('time', 'activities.update', params)
    }

    public activitiesDelete(params: { id: string }): Promise<{ ok: boolean; deletedIds: string[] }> {
        return this.call('time', 'activities.delete', params)
    }

    public activitiesSetDefaultChild(params: {
        parentId: string
        childId: string
    }): Promise<{ parent: TimeActivity; defaultChild: TimeActivity }> {
        return this.call('time', 'activities.setDefaultChild', params)
    }

    public timetablesList(): Promise<{ timetables: TimeTable[] }> {
        return this.call('time', 'timetables.list', {})
    }

    public timetablesUpsert(params: {
        id?: string
        name: string
        description?: string
        repeatCount?: number
        segments: TimeTableSegment[]
    }): Promise<{ timetable: TimeTable }> {
        return this.call('time', 'timetables.upsert', params)
    }

    public timetablesDelete(params: { id: string }): Promise<{ ok: boolean; id: string }> {
        return this.call('time', 'timetables.delete', params)
    }

    public clockStatus(): Promise<{ active: ActiveClockView | null; serverNow: number }> {
        return this.call('time', 'clock.status', {})
    }

    public clockStart(params: {
        mode: ClockMode
        activityId: string
        timetableId?: string | null
        note?: string
    }): Promise<{ active: ActiveClockView; previousEntry?: TimeEntry | null }> {
        return this.call('time', 'clock.start', params)
    }

    public clockPause(): Promise<{ active: ActiveClockView }> {
        return this.call('time', 'clock.pause', {})
    }

    public clockResume(): Promise<{ active: ActiveClockView }> {
        return this.call('time', 'clock.resume', {})
    }

    public clockNextSegment(): Promise<{
        active: ActiveClockView | null
        finished: boolean
        entry?: TimeEntry | null
    }> {
        return this.call('time', 'clock.nextSegment', {})
    }

    public clockStop(params: { discard?: boolean } = {}): Promise<{
        active: null
        entry?: TimeEntry | null
    }> {
        return this.call('time', 'clock.stop', params)
    }

    public entriesList(
        params: { activityId?: string; limit?: number; sinceTs?: number } = {},
    ): Promise<{ entries: TimeEntry[] }> {
        return this.call('time', 'entries.list', params)
    }

    public entriesDelete(params: { id: string }): Promise<{ ok: boolean; id: string }> {
        return this.call('time', 'entries.delete', params)
    }

    public statsSummary(): Promise<TimeStatsSummary> {
        return this.call('time', 'stats.summary', {})
    }

    public vaultInfo(): Promise<{ root?: string; path?: string; vaultRoot?: string }> {
        return this.call('vault', 'info', {})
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

    // ---------- WebSocket Event Subscription ----------

    /**
     * Subscribe to relevant mutating `time` events from other clients.
     * CRITICAL: Ignores events from self (`ev.client === CLIENT_ID`) and read-only methods
     * so idle traffic stays strictly 0 RPC/s.
     */
    public onMutationEvent(handler: TimeEventHandler): vscode.Disposable {
        this.listeners.add(handler)
        this.ensureWsConnected()
        return new vscode.Disposable(() => {
            this.listeners.delete(handler)
            if (this.listeners.size === 0) {
                this.closeWs()
            }
        })
    }

    public reconnectWs(): void {
        this.closeWs()
        this.reconnectAttempt = 0
        if (this.listeners.size > 0 && !this.disposed) {
            this.ensureWsConnected()
        }
    }

    private ensureWsConnected(): void {
        if (this.disposed || this.ws || this.listeners.size === 0) return
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer)
            this.reconnectTimer = null
        }

        const ws = new MinimalWsListener(
            this.serverUrl,
            (raw) => {
                this.reconnectAttempt = 0
                this.handleRawWsMessage(raw)
            },
            () => {
                this.ws = null
                this.scheduleReconnect()
            },
        )
        this.ws = ws
        ws.connect()
    }

    private handleRawWsMessage(raw: string): void {
        let ev: GatewayWsEvent
        try {
            ev = JSON.parse(raw) as GatewayWsEvent
        } catch {
            return
        }
        if (!ev || typeof ev !== 'object') return

        // Ignore own RPC echoes
        if (ev.client && ev.client === CLIENT_ID) return

        // Only react to `time` namespace mutations (or explicit time events)
        const eventType = ev.type || ev.event || ''
        if (eventType === 'rpc') {
            if (ev.ns !== 'time') return
            if (isReadOnlyRpcMethod(ev.method)) return
        } else if (ev.ns && ev.ns !== 'time') {
            return
        } else if (!ev.ns && !eventType.startsWith('time.')) {
            return
        }

        for (const listener of Array.from(this.listeners)) {
            try {
                listener(ev)
            } catch {
                // ignore listener errors
            }
        }
    }

    private scheduleReconnect(): void {
        if (this.disposed || this.listeners.size === 0 || this.reconnectTimer) return
        const delayMs = Math.min(30_000, 1_500 * Math.pow(2, Math.min(this.reconnectAttempt, 5)))
        this.reconnectAttempt += 1
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null
            this.ensureWsConnected()
        }, delayMs)
    }

    private closeWs(): void {
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer)
            this.reconnectTimer = null
        }
        if (this.ws) {
            this.ws.close()
            this.ws = null
        }
    }

    public dispose(): void {
        this.disposed = true
        this.listeners.clear()
        this.closeWs()
    }
}

let singleton: TimeGatewayClient | null = null

export function timeGateway(): TimeGatewayClient {
    if (!singleton) {
        singleton = new TimeGatewayClient()
    }
    return singleton
}

export function disposeTimeGateway(): void {
    singleton?.dispose()
    singleton = null
}
