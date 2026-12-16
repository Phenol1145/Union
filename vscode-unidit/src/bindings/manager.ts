import type * as vscode from 'vscode'
import type {
    UniditBindingRecord,
    UniditClusterGroup,
    UniditShelfItem,
    UniditStaleEntry,
} from '@uni/gateway-client'
import {
    checkStale,
    listBindings,
    listClusters,
    listShelf,
    vaultGatewayInfo,
} from '../gateway'
import { resolveBindingRange, type BindingLineRange } from './rangeResolver'

export { resolveBindingRange, type BindingLineRange }

function getVscode(): typeof vscode | undefined {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('vscode') as typeof vscode
    } catch {
        return undefined
    }
}

export function normalizeRelPath(raw: string): string {
    return (raw ?? '')
        .replace(/\\/g, '/')
        .replace(/^\.\/+/, '')
        .replace(/^\/+/, '')
        .replace(/\/+$/, '')
}

interface SimpleEmitter<T> {
    event: (listener: (e: T) => unknown) => { dispose(): void }
    fire: (data: T) => void
    dispose: () => void
}

function createSimpleEmitter<T>(): SimpleEmitter<T> {
    const vs = getVscode()
    if (vs) {
        const emitter = new vs.EventEmitter<T>()
        return {
            event: listener => emitter.event(listener),
            fire: data => emitter.fire(data),
            dispose: () => emitter.dispose(),
        }
    }
    const listeners = new Set<(e: T) => unknown>()
    return {
        event: listener => {
            listeners.add(listener)
            return {
                dispose: () => {
                    listeners.delete(listener)
                },
            }
        },
        fire: data => {
            for (const fn of Array.from(listeners)) {
                fn(data)
            }
        },
        dispose: () => {
            listeners.clear()
        },
    }
}

export interface UniditBindingManagerDeps {
    listBindings?: typeof listBindings
    checkStale?: typeof checkStale
    listClusters?: typeof listClusters
    listShelf?: typeof listShelf
    vaultInfo?: typeof vaultGatewayInfo
}

/**
 * Pure in-memory reactive view model for Unidit bindings, Unimap clusters & sidecar shelf,
 * backed exclusively by UniEngine Gateway `unidit.*` RPCs (zero local file DB).
 */
export class UniditBindingManager {
    private bindings: UniditBindingRecord[] = []
    private bindingsByPath = new Map<string, UniditBindingRecord[]>()
    private staleById = new Map<string, UniditStaleEntry>()
    private clusters: UniditClusterGroup[] = []
    private pinnedShelfItems: UniditShelfItem[] = []
    private currentShelfItems: UniditShelfItem[] = []
    private vaultRoot = ''
    private workspaceRoot = ''
    private online = false
    private lastError: string | null = null
    private refreshing: Promise<void> | null = null

    private readonly changeEmitter = createSimpleEmitter<void>()
    public readonly onDidChangeBindings = this.changeEmitter.event

    constructor(private readonly deps: UniditBindingManagerDeps = {}) {}

    public isOnline(): boolean {
        return this.online
    }

    public getLastError(): string | null {
        return this.lastError
    }

    public getVaultRoot(): string {
        return this.vaultRoot
    }

    public getWorkspaceRoot(): string {
        return this.workspaceRoot
    }

    public getAllBindings(): UniditBindingRecord[] {
        return [...this.bindings]
    }

    public getBinding(bindingId: string): UniditBindingRecord | undefined {
        return this.bindings.find(b => b.id === bindingId)
    }

    public getStaleEntry(bindingId: string): UniditStaleEntry | undefined {
        return this.staleById.get(bindingId)
    }

    public getClusters(): UniditClusterGroup[] {
        return [...this.clusters]
    }

    public getPinnedShelfItems(): UniditShelfItem[] {
        return [...this.pinnedShelfItems]
    }

    public getCurrentShelfItems(): UniditShelfItem[] {
        return [...this.currentShelfItems]
    }

    /** Convert a file system path (or URI) to a Vault/workspace relative path when possible */
    public toRelPath(fsPathOrRel: string): string {
        const norm = (fsPathOrRel ?? '').replace(/\\/g, '/')
        if (!norm) return ''

        const candidates = [this.vaultRoot, this.workspaceRoot]
            .map(r => r.replace(/\\/g, '/').replace(/\/+$/, ''))
            .filter(Boolean)

        const vs = getVscode()
        if (vs) {
            for (const folder of vs.workspace.workspaceFolders ?? []) {
                candidates.push(folder.uri.fsPath.replace(/\\/g, '/').replace(/\/+$/, ''))
            }
        }

        for (const root of candidates) {
            if (norm === root) return ''
            if (norm.startsWith(`${root}/`)) {
                return normalizeRelPath(norm.slice(root.length + 1))
            }
        }

        return normalizeRelPath(norm)
    }

    /** Resolve absolute fsPath for a `dstRelPath` using known vaultRoot / workspaceRoot */
    public toAbsolutePath(relPath: string): string | null {
        const clean = normalizeRelPath(relPath)
        if (!clean) return null
        const roots = [this.vaultRoot, this.workspaceRoot].filter(Boolean)
        const vs = getVscode()
        if (vs) {
            for (const folder of vs.workspace.workspaceFolders ?? []) {
                roots.push(folder.uri.fsPath)
            }
        }
        const root = roots[0]
        if (!root) return null
        const cleanRoot = root.replace(/\\/g, '/').replace(/\/+$/, '')
        return `${cleanRoot}/${clean}`
    }

    /** Return all active bindings targeting the given document fsPath or relative path */
    public getBindingsForFile(fsPathOrRel: string): UniditBindingRecord[] {
        const normInput = (fsPathOrRel ?? '').replace(/\\/g, '/')
        if (!normInput) return []

        const rel = this.toRelPath(normInput)
        const direct = this.bindingsByPath.get(rel)
        if (direct && direct.length > 0) {
            return [...direct]
        }

        const matched: UniditBindingRecord[] = []
        for (const [dstRel, list] of this.bindingsByPath.entries()) {
            if (!dstRel) continue
            if (normInput === dstRel || normInput.endsWith(`/${dstRel}`)) {
                matched.push(...list)
            }
        }
        return matched
    }

    public async refreshAll(): Promise<void> {
        if (this.refreshing) {
            return this.refreshing
        }
        this.refreshing = this.doRefreshAll().finally(() => {
            this.refreshing = null
        })
        return this.refreshing
    }

    private async doRefreshAll(): Promise<void> {
        const callList = this.deps.listBindings ?? listBindings
        const callCheck = this.deps.checkStale ?? checkStale
        const callClusters = this.deps.listClusters ?? listClusters
        const callListShelf = this.deps.listShelf ?? listShelf
        const callVaultInfo = this.deps.vaultInfo ?? vaultGatewayInfo

        try {
            const [vaultInfoRes, bindingsRes, staleRes, clustersRes, shelfRes] =
                await Promise.allSettled([
                    callVaultInfo(),
                    callList({ includeDetached: false }),
                    callCheck({}),
                    callClusters(),
                    callListShelf({ tier: 'all' }),
                ])

            if (vaultInfoRes.status === 'fulfilled' && vaultInfoRes.value) {
                this.vaultRoot = vaultInfoRes.value.root ?? ''
                this.workspaceRoot = vaultInfoRes.value.workspaceRoot ?? ''
            }

            if (
                bindingsRes.status === 'rejected' &&
                staleRes.status === 'rejected' &&
                shelfRes.status === 'rejected'
            ) {
                this.online = false
                this.lastError =
                    bindingsRes.reason instanceof Error
                        ? bindingsRes.reason.message
                        : String(bindingsRes.reason)
                this.changeEmitter.fire()
                return
            }

            this.online = true
            this.lastError = null

            const nextStaleMap = new Map<string, UniditStaleEntry>()
            if (staleRes.status === 'fulfilled' && staleRes.value) {
                for (const entry of staleRes.value.entries) {
                    nextStaleMap.set(entry.binding.id, entry)
                }
            }
            this.staleById = nextStaleMap

            const rawBindings =
                bindingsRes.status === 'fulfilled' && Array.isArray(bindingsRes.value)
                    ? bindingsRes.value
                    : Array.from(nextStaleMap.values()).map(e => e.binding)

            const merged: UniditBindingRecord[] = rawBindings
                .filter(b => b.status !== 'detached')
                .map(b => {
                    const entry = nextStaleMap.get(b.id)
                    return entry ? entry.binding : b
                })

            this.bindings = merged
            const byPath = new Map<string, UniditBindingRecord[]>()
            for (const b of merged) {
                const key = normalizeRelPath(b.dstRelPath ?? '')
                const arr = byPath.get(key)
                if (arr) arr.push(b)
                else byPath.set(key, [b])
            }
            this.bindingsByPath = byPath

            if (clustersRes.status === 'fulfilled' && Array.isArray(clustersRes.value)) {
                this.clusters = clustersRes.value
            }

            if (shelfRes.status === 'fulfilled' && Array.isArray(shelfRes.value)) {
                this.pinnedShelfItems = shelfRes.value.filter(item => item.tier === 'pinned')
                this.currentShelfItems = shelfRes.value.filter(item => item.tier === 'current')
            }
        } catch (err) {
            this.online = false
            this.lastError = err instanceof Error ? err.message : String(err)
        }

        this.changeEmitter.fire()
    }

    public dispose(): void {
        this.changeEmitter.dispose()
    }
}
