import type { AnyDocument, CodeSlice, Dataset, GraphDataset, LiteratureExcerpt } from '@/types'
import { inspectLegacyUmOrOlook, type LegacyFileInspection, type UmSourceFormat } from './umFile'
import {
    canonicalContentDigest,
    defaultBrowserStorage,
    sha256Hex,
    type StorageLike,
} from './workbenchSession'

/**
 * Union Workbench 离线迁移、预备份回退与跨窗口修订冲突/草稿保留内核
 *
 * 覆盖 #126 / #111：
 * 1. `.olook` / `.um` / IndexedDB 显式迁移计划、用户取消、双层去重、中断重试与可验证回退；
 * 2. 跨窗口修订冲突检测（禁止静默覆盖他窗或远端已提交版本），失败立即保留草稿；
 * 3. 切换端口/离线期间保留本地可读副本，不静默遗失资料。
 */

export type MigrationItemKind = 'document' | 'dataset' | 'graph' | 'codeSlice' | 'literature'
export type MigrationConflictPolicy = 'keep-both' | 'skip' | 'overwrite-newer'
export type MigrationPlanAction = 'import' | 'import-as-copy' | 'skip-duplicate' | 'skip-conflict' | 'error'

export interface LegacyFileInput {
    fileName: string
    rawContent: string
}

export interface IndexedDbDataSnapshot {
    documents: AnyDocument[]
    datasets: Dataset[]
    graphs: GraphDataset[]
    codeSlices: CodeSlice[]
    literature: LiteratureExcerpt[]
}

export interface MigrationPlanItem {
    itemKey: string
    kind: MigrationItemKind
    sourceType: 'olook' | 'um' | 'indexeddb'
    sourceFileName?: string
    sourceFormat?: UmSourceFormat
    originalId: string
    targetId: string
    name: string
    contentDigest: string
    targetFilename?: string
    action: MigrationPlanAction
    reason: string
    payload?: AnyDocument | Dataset | GraphDataset | CodeSlice | LiteratureExcerpt
    rawBackup?: string
    sourceDigest?: string
}

export interface MigrationPlan {
    planId: string
    createdAt: number
    targetInstanceKey: string
    conflictPolicy: MigrationConflictPolicy
    items: MigrationPlanItem[]
    summary: {
        total: number
        toImport: number
        toImportAsCopy: number
        skippedDuplicate: number
        skippedConflict: number
        errors: number
    }
}

export interface PreMigrationBackup {
    backupId: string
    planId: string
    createdAt: number
    targetInstanceKey: string
    rawFiles: Array<{ fileName: string; format: UmSourceFormat; raw: string; sha256: string }>
    indexedDbBefore: IndexedDbDataSnapshot
    targetBeforeIds: Record<MigrationItemKind, string[]>
    integritySha256: string
}

export type MigrationExecutionStatus = 'planned' | 'running' | 'cancelled' | 'interrupted' | 'completed' | 'rolled-back'

export interface MigrationItemProgress {
    itemKey: string
    status: 'pending' | 'committed' | 'skipped' | 'failed'
    targetId: string
    targetFilename?: string
    attempts: number
    error?: string
    updatedAt: number
}

export interface MigrationExecutionState {
    planId: string
    backupId: string
    status: MigrationExecutionStatus
    targetInstanceKey: string
    createdAt: number
    updatedAt: number
    itemStates: Record<string, MigrationItemProgress>
    committedCount: number
    skippedCount: number
    failedCount: number
    pendingCount: number
}

export interface MigrationTargetAdapter {
    instanceKey: string
    listDocuments(): Promise<AnyDocument[]>
    writeDocument(doc: AnyDocument): Promise<string>
    deleteDocument?(id: string): Promise<void>
    listCollection?(kind: Exclude<MigrationItemKind, 'document'>): Promise<Array<{ id: string; updatedAt?: number }>>
    writeCollectionItem?(kind: Exclude<MigrationItemKind, 'document'>, item: unknown): Promise<void>
    deleteCollectionItem?(kind: Exclude<MigrationItemKind, 'document'>, id: string): Promise<void>
}

export interface LocalBackupRestoreAdapter {
    snapshot(): Promise<IndexedDbDataSnapshot>
    restore(snapshot: IndexedDbDataSnapshot): Promise<void>
}

export class OfflineMigrationError extends Error {
    public readonly code: 'CANCELLED' | 'INTERRUPTED' | 'CORRUPT_BACKUP' | 'NOT_FOUND' | 'INVALID_INPUT'

    constructor(
        code: 'CANCELLED' | 'INTERRUPTED' | 'CORRUPT_BACKUP' | 'NOT_FOUND' | 'INVALID_INPUT',
        message: string,
    ) {
        super(message)
        this.name = 'OfflineMigrationError'
        this.code = code
    }
}

function cloneJson<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T
}

function emptyIndexedDbSnapshot(): IndexedDbDataSnapshot {
    return { documents: [], datasets: [], graphs: [], codeSlices: [], literature: [] }
}

function computeBackupDigest(payload: Omit<PreMigrationBackup, 'integritySha256'>): string {
    return sha256Hex(
        JSON.stringify({
            backupId: payload.backupId,
            planId: payload.planId,
            createdAt: payload.createdAt,
            targetInstanceKey: payload.targetInstanceKey,
            rawFiles: payload.rawFiles,
            indexedDbBefore: payload.indexedDbBefore,
            targetBeforeIds: payload.targetBeforeIds,
        }),
    )
}

function makeItemDigest(item: { updatedAt?: number } & Record<string, unknown>): string {
    return canonicalContentDigest({ ...item, updatedAt: 0 })
}

function deduplicateDocCopy(doc: AnyDocument, usedIds: Set<string>, digest: string): AnyDocument {
    const copy = cloneJson(doc)
    let candidateId = `${doc.id}__migrated_${digest.slice(0, 6)}`
    let suffix = 1
    while (usedIds.has(candidateId)) {
        candidateId = `${doc.id}__migrated_${digest.slice(0, 6)}_${suffix}`
        suffix += 1
    }
    copy.id = candidateId
    usedIds.add(candidateId)
    return copy
}

export class OfflineMigrationManager {
    private storage: StorageLike | null
    private memoryState = new Map<string, string>()

    constructor(storage?: StorageLike | null) {
        this.storage = storage !== undefined ? storage : defaultBrowserStorage()
    }

    private getRaw(key: string): string | null {
        if (this.storage) {
            try {
                const v = this.storage.getItem(key)
                if (v !== null) return v
            } catch {
                // fallback
            }
        }
        return this.memoryState.get(key) ?? null
    }

    private setRaw(key: string, value: string): void {
        this.memoryState.set(key, value)
        if (this.storage) {
            try {
                this.storage.setItem(key, value)
            } catch {
                // ignore quota errors
            }
        }
    }

    private planStorageKey(planId: string): string {
        return `union:workbench:migration:plan:${planId}`
    }

    private execStorageKey(planId: string): string {
        return `union:workbench:migration:exec:${planId}`
    }

    private backupStorageKey(backupId: string): string {
        return `union:workbench:migration:backup:${backupId}`
    }

    public loadExecutionState(planId: string): MigrationExecutionState | null {
        const raw = this.getRaw(this.execStorageKey(planId))
        if (!raw) return null
        try {
            return JSON.parse(raw) as MigrationExecutionState
        } catch {
            return null
        }
    }

    public loadPlan(planId: string): MigrationPlan | null {
        const raw = this.getRaw(this.planStorageKey(planId))
        if (!raw) return null
        try {
            return JSON.parse(raw) as MigrationPlan
        } catch {
            return null
        }
    }

    public loadBackup(backupId: string): PreMigrationBackup | null {
        const raw = this.getRaw(this.backupStorageKey(backupId))
        if (!raw) return null
        try {
            return JSON.parse(raw) as PreMigrationBackup
        } catch {
            return null
        }
    }

    /**
     * 显式构建迁移计划（只读探测、内容/ID 双重去重，不写入目标）
     */
    public async planMigration(options: {
        target: MigrationTargetAdapter
        files?: LegacyFileInput[]
        indexedDb?: Partial<IndexedDbDataSnapshot>
        conflictPolicy?: MigrationConflictPolicy
    }): Promise<MigrationPlan> {
        const conflictPolicy = options.conflictPolicy ?? 'keep-both'
        const planId = `mig_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
        const existingDocs = await options.target.listDocuments()
        const targetDocById = new Map<string, { digest: string; updatedAt: number }>()
        const usedDocIds = new Set<string>()
        for (const doc of existingDocs) {
            usedDocIds.add(doc.id)
            targetDocById.set(doc.id, {
                digest: makeItemDigest(doc as unknown as Record<string, unknown>),
                updatedAt: doc.updatedAt ?? 0,
            })
        }
        const batchSeenDocDigests = new Map<string, string>()
        const items: MigrationPlanItem[] = []

        // 1. Inspect explicit .olook / .um files
        for (let idx = 0; idx < (options.files ?? []).length; idx++) {
            const file = options.files![idx]
            const itemKey = `file:${idx}:${file.fileName}`
            let inspected: LegacyFileInspection
            try {
                inspected = inspectLegacyUmOrOlook(file.fileName, file.rawContent)
            } catch (err) {
                items.push({
                    itemKey,
                    kind: 'document',
                    sourceType: /\.olook$/i.test(file.fileName) ? 'olook' : 'um',
                    sourceFileName: file.fileName,
                    originalId: `invalid:${file.fileName}`,
                    targetId: `invalid:${file.fileName}`,
                    name: file.fileName,
                    contentDigest: sha256Hex(file.rawContent || ''),
                    action: 'error',
                    reason: err instanceof Error ? err.message : String(err),
                })
                continue
            }

            const doc = inspected.document
            const digest = inspected.canonicalDocDigest
            const sourceType = inspected.isLegacyOlook ? 'olook' : 'um'
            const existing = targetDocById.get(doc.id)
            const seenInBatch = batchSeenDocDigests.get(doc.id)

            if (seenInBatch === digest || existing?.digest === digest) {
                items.push({
                    itemKey,
                    kind: 'document',
                    sourceType,
                    sourceFileName: file.fileName,
                    sourceFormat: inspected.sourceFormat,
                    originalId: doc.id,
                    targetId: doc.id,
                    name: doc.name,
                    contentDigest: digest,
                    targetFilename: inspected.targetUmFilename,
                    action: 'skip-duplicate',
                    reason: 'identical-content-already-present',
                    rawBackup: inspected.rawBackup,
                    sourceDigest: inspected.sourceDigest,
                })
                continue
            }

            if (existing || seenInBatch !== undefined) {
                if (conflictPolicy === 'skip') {
                    items.push({
                        itemKey,
                        kind: 'document',
                        sourceType,
                        sourceFileName: file.fileName,
                        sourceFormat: inspected.sourceFormat,
                        originalId: doc.id,
                        targetId: doc.id,
                        name: doc.name,
                        contentDigest: digest,
                        targetFilename: inspected.targetUmFilename,
                        action: 'skip-conflict',
                        reason: 'id-conflict-policy-skip',
                        rawBackup: inspected.rawBackup,
                        sourceDigest: inspected.sourceDigest,
                    })
                } else if (conflictPolicy === 'overwrite-newer' && existing && (doc.updatedAt ?? 0) <= existing.updatedAt) {
                    items.push({
                        itemKey,
                        kind: 'document',
                        sourceType,
                        sourceFileName: file.fileName,
                        sourceFormat: inspected.sourceFormat,
                        originalId: doc.id,
                        targetId: doc.id,
                        name: doc.name,
                        contentDigest: digest,
                        targetFilename: inspected.targetUmFilename,
                        action: 'skip-conflict',
                        reason: 'target-is-newer-or-equal',
                        rawBackup: inspected.rawBackup,
                        sourceDigest: inspected.sourceDigest,
                    })
                } else if (conflictPolicy === 'overwrite-newer') {
                    batchSeenDocDigests.set(doc.id, digest)
                    items.push({
                        itemKey,
                        kind: 'document',
                        sourceType,
                        sourceFileName: file.fileName,
                        sourceFormat: inspected.sourceFormat,
                        originalId: doc.id,
                        targetId: doc.id,
                        name: doc.name,
                        contentDigest: digest,
                        targetFilename: inspected.targetUmFilename,
                        action: 'import',
                        reason: 'overwrite-newer-source',
                        payload: doc,
                        rawBackup: inspected.rawBackup,
                        sourceDigest: inspected.sourceDigest,
                    })
                } else {
                    const copyDoc = deduplicateDocCopy(doc, usedDocIds, digest)
                    batchSeenDocDigests.set(copyDoc.id, digest)
                    items.push({
                        itemKey,
                        kind: 'document',
                        sourceType,
                        sourceFileName: file.fileName,
                        sourceFormat: inspected.sourceFormat,
                        originalId: doc.id,
                        targetId: copyDoc.id,
                        name: copyDoc.name,
                        contentDigest: digest,
                        targetFilename: inspected.targetUmFilename,
                        action: 'import-as-copy',
                        reason: 'id-conflict-preserved-both',
                        payload: copyDoc,
                        rawBackup: inspected.rawBackup,
                        sourceDigest: inspected.sourceDigest,
                    })
                }
                continue
            }

            usedDocIds.add(doc.id)
            batchSeenDocDigests.set(doc.id, digest)
            items.push({
                itemKey,
                kind: 'document',
                sourceType,
                sourceFileName: file.fileName,
                sourceFormat: inspected.sourceFormat,
                originalId: doc.id,
                targetId: doc.id,
                name: doc.name,
                contentDigest: digest,
                targetFilename: inspected.targetUmFilename,
                action: 'import',
                reason: 'new-document',
                payload: doc,
                rawBackup: inspected.rawBackup,
                sourceDigest: inspected.sourceDigest,
            })
        }

        // 2. Inspect IndexedDB documents
        for (const doc of options.indexedDb?.documents ?? []) {
            const digest = makeItemDigest(doc as unknown as Record<string, unknown>)
            const itemKey = `idb:document:${doc.id}:${digest.slice(0, 8)}`
            const existing = targetDocById.get(doc.id)
            const seenInBatch = batchSeenDocDigests.get(doc.id)

            if (seenInBatch === digest || existing?.digest === digest) {
                items.push({
                    itemKey,
                    kind: 'document',
                    sourceType: 'indexeddb',
                    originalId: doc.id,
                    targetId: doc.id,
                    name: doc.name,
                    contentDigest: digest,
                    action: 'skip-duplicate',
                    reason: 'identical-content-already-present',
                })
                continue
            }
            if (existing || seenInBatch !== undefined) {
                if (conflictPolicy === 'keep-both') {
                    const copyDoc = deduplicateDocCopy(doc, usedDocIds, digest)
                    batchSeenDocDigests.set(copyDoc.id, digest)
                    items.push({
                        itemKey,
                        kind: 'document',
                        sourceType: 'indexeddb',
                        originalId: doc.id,
                        targetId: copyDoc.id,
                        name: copyDoc.name,
                        contentDigest: digest,
                        action: 'import-as-copy',
                        reason: 'id-conflict-preserved-both',
                        payload: copyDoc,
                    })
                } else {
                    items.push({
                        itemKey,
                        kind: 'document',
                        sourceType: 'indexeddb',
                        originalId: doc.id,
                        targetId: doc.id,
                        name: doc.name,
                        contentDigest: digest,
                        action: 'skip-conflict',
                        reason: 'id-conflict-policy-skip',
                    })
                }
                continue
            }

            usedDocIds.add(doc.id)
            batchSeenDocDigests.set(doc.id, digest)
            items.push({
                itemKey,
                kind: 'document',
                sourceType: 'indexeddb',
                originalId: doc.id,
                targetId: doc.id,
                name: doc.name,
                contentDigest: digest,
                action: 'import',
                reason: 'new-indexeddb-document',
                payload: cloneJson(doc),
            })
        }

        // 3. Inspect IndexedDB datasets / graphs / codeSlices / literature
        const collectionKinds: Array<{
            kind: Exclude<MigrationItemKind, 'document'>
            rows: Array<{ id: string; name: string; updatedAt?: number } & Record<string, unknown>>
        }> = [
            { kind: 'dataset', rows: (options.indexedDb?.datasets ?? []) as unknown as Array<{ id: string; name: string; updatedAt?: number } & Record<string, unknown>> },
            { kind: 'graph', rows: (options.indexedDb?.graphs ?? []) as unknown as Array<{ id: string; name: string; updatedAt?: number } & Record<string, unknown>> },
            { kind: 'codeSlice', rows: (options.indexedDb?.codeSlices ?? []) as unknown as Array<{ id: string; name: string; updatedAt?: number } & Record<string, unknown>> },
            { kind: 'literature', rows: (options.indexedDb?.literature ?? []) as unknown as Array<{ id: string; name: string; updatedAt?: number } & Record<string, unknown>> },
        ]

        for (const col of collectionKinds) {
            if (col.rows.length === 0) continue
            const existingList = options.target.listCollection
                ? await options.target.listCollection(col.kind)
                : []
            const existingMap = new Map(existingList.map(r => [r.id, makeItemDigest(r as Record<string, unknown>)]))
            const seenBatch = new Map<string, string>()

            for (const row of col.rows) {
                const digest = makeItemDigest(row)
                const itemKey = `idb:${col.kind}:${row.id}:${digest.slice(0, 8)}`
                if (seenBatch.get(row.id) === digest || existingMap.get(row.id) === digest) {
                    items.push({
                        itemKey,
                        kind: col.kind,
                        sourceType: 'indexeddb',
                        originalId: row.id,
                        targetId: row.id,
                        name: row.name,
                        contentDigest: digest,
                        action: 'skip-duplicate',
                        reason: 'identical-content-already-present',
                    })
                    continue
                }
                if (existingMap.has(row.id) || seenBatch.has(row.id)) {
                    if (conflictPolicy === 'keep-both') {
                        const copy = cloneJson(row)
                        copy.id = `${row.id}__migrated_${digest.slice(0, 6)}`
                        seenBatch.set(copy.id, digest)
                        items.push({
                            itemKey,
                            kind: col.kind,
                            sourceType: 'indexeddb',
                            originalId: row.id,
                            targetId: copy.id,
                            name: copy.name,
                            contentDigest: digest,
                            action: 'import-as-copy',
                            reason: 'id-conflict-preserved-both',
                            payload: copy as unknown as Dataset,
                        })
                    } else {
                        items.push({
                            itemKey,
                            kind: col.kind,
                            sourceType: 'indexeddb',
                            originalId: row.id,
                            targetId: row.id,
                            name: row.name,
                            contentDigest: digest,
                            action: 'skip-conflict',
                            reason: 'id-conflict-policy-skip',
                        })
                    }
                    continue
                }
                seenBatch.set(row.id, digest)
                items.push({
                    itemKey,
                    kind: col.kind,
                    sourceType: 'indexeddb',
                    originalId: row.id,
                    targetId: row.id,
                    name: row.name,
                    contentDigest: digest,
                    action: 'import',
                    reason: `new-indexeddb-${col.kind}`,
                    payload: cloneJson(row) as unknown as Dataset,
                })
            }
        }

        const plan: MigrationPlan = {
            planId,
            createdAt: Date.now(),
            targetInstanceKey: options.target.instanceKey,
            conflictPolicy,
            items,
            summary: {
                total: items.length,
                toImport: items.filter(i => i.action === 'import').length,
                toImportAsCopy: items.filter(i => i.action === 'import-as-copy').length,
                skippedDuplicate: items.filter(i => i.action === 'skip-duplicate').length,
                skippedConflict: items.filter(i => i.action === 'skip-conflict').length,
                errors: items.filter(i => i.action === 'error').length,
            },
        }
        this.setRaw(this.planStorageKey(planId), JSON.stringify(plan))
        return plan
    }

    /**
     * 创建迁移前不可变备份（含原始 .olook/.um 原文、IndexedDB 快照与目标端现有 ID 清单）
     */
    public async createPreMigrationBackup(
        plan: MigrationPlan,
        target: MigrationTargetAdapter,
        indexedDbBefore?: IndexedDbDataSnapshot,
    ): Promise<PreMigrationBackup> {
        const backupId = `bak_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
        const docsBefore = await target.listDocuments()
        const targetBeforeIds: Record<MigrationItemKind, string[]> = {
            document: docsBefore.map(d => d.id),
            dataset: target.listCollection ? (await target.listCollection('dataset')).map(x => x.id) : [],
            graph: target.listCollection ? (await target.listCollection('graph')).map(x => x.id) : [],
            codeSlice: target.listCollection ? (await target.listCollection('codeSlice')).map(x => x.id) : [],
            literature: target.listCollection ? (await target.listCollection('literature')).map(x => x.id) : [],
        }

        const rawFiles = plan.items
            .filter(i => i.rawBackup !== undefined && i.sourceFileName && i.sourceFormat)
            .map(i => ({
                fileName: i.sourceFileName!,
                format: i.sourceFormat!,
                raw: i.rawBackup!,
                sha256: i.sourceDigest ?? sha256Hex(i.rawBackup!),
            }))

        const basePayload: Omit<PreMigrationBackup, 'integritySha256'> = {
            backupId,
            planId: plan.planId,
            createdAt: Date.now(),
            targetInstanceKey: target.instanceKey,
            rawFiles,
            indexedDbBefore: cloneJson(indexedDbBefore ?? emptyIndexedDbSnapshot()),
            targetBeforeIds,
        }
        const backup: PreMigrationBackup = {
            ...basePayload,
            integritySha256: computeBackupDigest(basePayload),
        }
        this.setRaw(this.backupStorageKey(backupId), JSON.stringify(backup))
        return backup
    }

    private summarizeExec(state: MigrationExecutionState): MigrationExecutionState {
        const values = Object.values(state.itemStates)
        state.committedCount = values.filter(v => v.status === 'committed').length
        state.skippedCount = values.filter(v => v.status === 'skipped').length
        state.failedCount = values.filter(v => v.status === 'failed').length
        state.pendingCount = values.filter(v => v.status === 'pending').length
        state.updatedAt = Date.now()
        this.setRaw(this.execStorageKey(state.planId), JSON.stringify(state))
        return state
    }

    /**
     * 显式执行（或中断后恢复/重试）迁移计划：
     * - 用户在确认前取消（confirmed === false 或 signal.aborted）：0 写入，原样保留全部旧资料；
     * - 执行前必先落盘 PreMigrationBackup；
     * - 已提交条目幂等跳过，中断重试只补传未完成条目。
     */
    public async executeMigration(options: {
        plan: MigrationPlan
        target: MigrationTargetAdapter
        indexedDbBefore?: IndexedDbDataSnapshot
        confirmed?: boolean
        signal?: AbortSignal
    }): Promise<MigrationExecutionState> {
        const { plan, target } = options
        let exec = this.loadExecutionState(plan.planId)

        if (options.confirmed === false || options.signal?.aborted) {
            if (!exec) {
                const backup = await this.createPreMigrationBackup(plan, target, options.indexedDbBefore)
                const itemStates: Record<string, MigrationItemProgress> = {}
                for (const item of plan.items) {
                    itemStates[item.itemKey] = {
                        itemKey: item.itemKey,
                        status: item.action === 'skip-duplicate' || item.action === 'skip-conflict' ? 'skipped' : 'pending',
                        targetId: item.targetId,
                        attempts: 0,
                        updatedAt: Date.now(),
                    }
                }
                exec = {
                    planId: plan.planId,
                    backupId: backup.backupId,
                    status: 'cancelled',
                    targetInstanceKey: target.instanceKey,
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                    itemStates,
                    committedCount: 0,
                    skippedCount: 0,
                    failedCount: 0,
                    pendingCount: 0,
                }
            } else {
                exec.status = 'cancelled'
            }
            return this.summarizeExec(exec)
        }

        if (!exec) {
            const backup = await this.createPreMigrationBackup(plan, target, options.indexedDbBefore)
            const itemStates: Record<string, MigrationItemProgress> = {}
            for (const item of plan.items) {
                const skipped = item.action === 'skip-duplicate' || item.action === 'skip-conflict'
                itemStates[item.itemKey] = {
                    itemKey: item.itemKey,
                    status: skipped ? 'skipped' : item.action === 'error' ? 'failed' : 'pending',
                    targetId: item.targetId,
                    attempts: 0,
                    ...(item.action === 'error' ? { error: item.reason } : {}),
                    updatedAt: Date.now(),
                }
            }
            exec = {
                planId: plan.planId,
                backupId: backup.backupId,
                status: 'running',
                targetInstanceKey: target.instanceKey,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                itemStates,
                committedCount: 0,
                skippedCount: 0,
                failedCount: 0,
                pendingCount: 0,
            }
            this.summarizeExec(exec)
        } else {
            exec.status = 'running'
        }

        for (const item of plan.items) {
            if (options.signal?.aborted) {
                exec.status = 'cancelled'
                return this.summarizeExec(exec)
            }
            const progress = exec.itemStates[item.itemKey]
            if (!progress || progress.status === 'committed' || progress.status === 'skipped') {
                continue
            }
            if (item.action === 'error' || !item.payload) {
                progress.status = 'failed'
                progress.error = item.reason
                progress.updatedAt = Date.now()
                continue
            }

            progress.attempts += 1
            try {
                if (item.kind === 'document') {
                    const targetFilename = await target.writeDocument(item.payload as AnyDocument)
                    progress.targetFilename = targetFilename
                } else if (target.writeCollectionItem) {
                    await target.writeCollectionItem(item.kind, item.payload)
                }
                progress.status = 'committed'
                progress.error = undefined
                progress.updatedAt = Date.now()
                this.summarizeExec(exec)
            } catch (err) {
                progress.status = 'failed'
                progress.error = err instanceof Error ? err.message : String(err)
                progress.updatedAt = Date.now()
                exec.status = 'interrupted'
                return this.summarizeExec(exec)
            }
        }

        const hasFailed = Object.values(exec.itemStates).some(s => s.status === 'failed')
        exec.status = hasFailed ? 'interrupted' : 'completed'
        return this.summarizeExec(exec)
    }

    /**
     * 取消已计划或执行中的迁移任务
     */
    public cancelMigration(planId: string): MigrationExecutionState | null {
        const exec = this.loadExecutionState(planId)
        if (!exec) return null
        exec.status = 'cancelled'
        return this.summarizeExec(exec)
    }

    /**
     * 中断后重试/续传（跳过已提交项，仅补传失败/待办项）
     */
    public async retryMigration(options: {
        planId: string
        target: MigrationTargetAdapter
        signal?: AbortSignal
    }): Promise<MigrationExecutionState> {
        const plan = this.loadPlan(options.planId)
        if (!plan) {
            throw new OfflineMigrationError('NOT_FOUND', `未找到迁移计划: ${options.planId}`)
        }
        return this.executeMigration({
            plan,
            target: options.target,
            confirmed: true,
            signal: options.signal,
        })
    }

    /**
     * 从预迁移备份校验 SHA-256 并回退（清理本次迁移新增条目，恢复本地旧快照）
     */
    public async rollbackMigration(options: {
        backupId: string
        target?: MigrationTargetAdapter
        localRestore?: LocalBackupRestoreAdapter
    }): Promise<{
        backupId: string
        planId: string
        removedTargetIds: string[]
        restoredLocalCount: number
    }> {
        const backup = this.loadBackup(options.backupId)
        if (!backup) {
            throw new OfflineMigrationError('NOT_FOUND', `未找到预迁移备份: ${options.backupId}`)
        }
        const expectedDigest = computeBackupDigest({
            backupId: backup.backupId,
            planId: backup.planId,
            createdAt: backup.createdAt,
            targetInstanceKey: backup.targetInstanceKey,
            rawFiles: backup.rawFiles,
            indexedDbBefore: backup.indexedDbBefore,
            targetBeforeIds: backup.targetBeforeIds,
        })
        if (expectedDigest !== backup.integritySha256) {
            throw new OfflineMigrationError('CORRUPT_BACKUP', `备份校验失败（SHA-256 不匹配）: ${options.backupId}`)
        }

        const exec = this.loadExecutionState(backup.planId)
        const plan = this.loadPlan(backup.planId)
        const removedTargetIds: string[] = []

        if (options.target && exec && plan) {
            for (const item of plan.items) {
                const st = exec.itemStates[item.itemKey]
                if (st?.status !== 'committed') continue
                const existedBefore = backup.targetBeforeIds[item.kind]?.includes(item.targetId)
                if (existedBefore) continue
                if (item.kind === 'document' && options.target.deleteDocument) {
                    await options.target.deleteDocument(item.targetId)
                    removedTargetIds.push(item.targetId)
                } else if (item.kind !== 'document' && options.target.deleteCollectionItem) {
                    await options.target.deleteCollectionItem(item.kind, item.targetId)
                    removedTargetIds.push(item.targetId)
                }
            }
        }

        let restoredLocalCount = 0
        if (options.localRestore) {
            await options.localRestore.restore(cloneJson(backup.indexedDbBefore))
            restoredLocalCount =
                backup.indexedDbBefore.documents.length +
                backup.indexedDbBefore.datasets.length +
                backup.indexedDbBefore.graphs.length +
                backup.indexedDbBefore.codeSlices.length +
                backup.indexedDbBefore.literature.length
        }

        if (exec) {
            exec.status = 'rolled-back'
            this.summarizeExec(exec)
        }

        return {
            backupId: backup.backupId,
            planId: backup.planId,
            removedTargetIds,
            restoredLocalCount,
        }
    }
}

// ---------- 跨窗口修订冲突检测与草稿保留 ----------

export interface RevisionLedgerEntry {
    docId: string
    instanceKey: string
    workspaceId: string
    revision: number
    contentHash: string
    updatedByWindowId: string
    updatedAt: number
}

export interface ConflictDraftRecord {
    draftId: string
    docId: string
    instanceKey: string
    workspaceId: string
    windowId: string
    baseRevision: number
    currentRevision: number
    draftDocument: AnyDocument
    draftHash: string
    savedAt: number
    status: 'conflict' | 'unsaved'
    reason: string
}

export class RevisionConflictError extends Error {
    public readonly code = 'REVISION_CONFLICT'
    public readonly docId: string
    public readonly baseRevision: number
    public readonly currentRevision: number
    public readonly draftId: string
    public readonly preservedDraft: ConflictDraftRecord

    constructor(
        message: string,
        details: {
            docId: string
            baseRevision: number
            currentRevision: number
            preservedDraft: ConflictDraftRecord
        },
    ) {
        super(message)
        this.name = 'RevisionConflictError'
        this.docId = details.docId
        this.baseRevision = details.baseRevision
        this.currentRevision = details.currentRevision
        this.draftId = details.preservedDraft.draftId
        this.preservedDraft = details.preservedDraft
    }
}

export interface RevisionCoordinatorScope {
    instanceKey?: string
    workspaceId?: string
}

export class CrossWindowRevisionCoordinator {
    public readonly windowId: string
    private storage: StorageLike | null
    private memoryKv = new Map<string, string>()
    private loadedRevisions = new Map<string, { revision: number; contentHash: string }>()
    private channel: BroadcastChannel | null = null
    private listeners = new Set<(entry: RevisionLedgerEntry) => void>()

    constructor(options: { storage?: StorageLike | null; windowId?: string; enableBroadcast?: boolean } = {}) {
        this.storage = options.storage !== undefined ? options.storage : defaultBrowserStorage()
        this.windowId = options.windowId ?? `win_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
        if (options.enableBroadcast !== false && typeof BroadcastChannel === 'function') {
            try {
                this.channel = new BroadcastChannel('union:workbench:doc-revisions')
                this.channel.onmessage = (ev: MessageEvent) => {
                    const entry = ev.data as RevisionLedgerEntry | undefined
                    if (entry && typeof entry.docId === 'string') {
                        for (const fn of this.listeners) {
                            try {
                                fn(entry)
                            } catch {
                                // ignore listener errors
                            }
                        }
                    }
                }
            } catch {
                this.channel = null
            }
        }
    }

    private scopeKey(docId: string, scope?: RevisionCoordinatorScope): {
        instanceKey: string
        workspaceId: string
        composite: string
    } {
        const instanceKey = scope?.instanceKey || 'local-offline'
        const workspaceId = scope?.workspaceId || 'ws-local-default'
        const digest = sha256Hex(JSON.stringify([instanceKey, workspaceId, docId])).slice(0, 24)
        return { instanceKey, workspaceId, composite: digest }
    }

    private ledgerKey(docId: string, scope?: RevisionCoordinatorScope): string {
        return `union:workbench:rev:${this.scopeKey(docId, scope).composite}`
    }

    private draftKey(docId: string, scope?: RevisionCoordinatorScope): string {
        return `union:workbench:draft:${this.scopeKey(docId, scope).composite}`
    }

    private draftIndexKey(scope?: RevisionCoordinatorScope): string {
        const instanceKey = scope?.instanceKey || 'local-offline'
        const workspaceId = scope?.workspaceId || 'ws-local-default'
        return `union:workbench:draft-index:${sha256Hex(JSON.stringify([instanceKey, workspaceId])).slice(0, 16)}`
    }

    private getRaw(key: string): string | null {
        if (this.storage) {
            try {
                const v = this.storage.getItem(key)
                if (v !== null) return v
            } catch {
                // ignore
            }
        }
        return this.memoryKv.get(key) ?? null
    }

    private setRaw(key: string, value: string): void {
        this.memoryKv.set(key, value)
        if (this.storage) {
            try {
                this.storage.setItem(key, value)
            } catch {
                // ignore
            }
        }
    }

    private removeRaw(key: string): void {
        this.memoryKv.delete(key)
        if (this.storage) {
            try {
                this.storage.removeItem?.(key)
            } catch {
                // ignore
            }
        }
    }

    public getSharedRevision(docId: string, scope?: RevisionCoordinatorScope): RevisionLedgerEntry | null {
        const raw = this.getRaw(this.ledgerKey(docId, scope))
        if (!raw) return null
        try {
            return JSON.parse(raw) as RevisionLedgerEntry
        } catch {
            return null
        }
    }

    public getLocalLoadedRevision(docId: string, scope?: RevisionCoordinatorScope): { revision: number; contentHash: string } | null {
        const { composite } = this.scopeKey(docId, scope)
        return this.loadedRevisions.get(composite) ?? null
    }

    /**
     * 打开或读取文档时登记本窗口已知基线修订号与内容摘要
     */
    public recordLoad(doc: AnyDocument, scope?: RevisionCoordinatorScope): RevisionLedgerEntry {
        const { instanceKey, workspaceId, composite } = this.scopeKey(doc.id, scope)
        const contentHash = canonicalContentDigest({ ...doc, updatedAt: 0 })
        let entry = this.getSharedRevision(doc.id, scope)
        if (!entry) {
            entry = {
                docId: doc.id,
                instanceKey,
                workspaceId,
                revision: 1,
                contentHash,
                updatedByWindowId: this.windowId,
                updatedAt: Date.now(),
            }
            this.setRaw(this.ledgerKey(doc.id, scope), JSON.stringify(entry))
        }
        this.loadedRevisions.set(composite, { revision: entry.revision, contentHash: entry.contentHash })
        return entry
    }

    public preserveDraft(
        doc: AnyDocument,
        options: {
            baseRevision: number
            currentRevision: number
            status?: 'conflict' | 'unsaved'
            reason?: string
            scope?: RevisionCoordinatorScope
        },
    ): ConflictDraftRecord {
        const { instanceKey, workspaceId } = this.scopeKey(doc.id, options.scope)
        const draftRecord: ConflictDraftRecord = {
            draftId: `draft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
            docId: doc.id,
            instanceKey,
            workspaceId,
            windowId: this.windowId,
            baseRevision: options.baseRevision,
            currentRevision: options.currentRevision,
            draftDocument: cloneJson(doc),
            draftHash: canonicalContentDigest({ ...doc, updatedAt: 0 }),
            savedAt: Date.now(),
            status: options.status ?? 'conflict',
            reason: options.reason ?? '跨窗口修订冲突，已保留本地草稿',
        }
        this.setRaw(this.draftKey(doc.id, options.scope), JSON.stringify(draftRecord))
        const idxKey = this.draftIndexKey(options.scope)
        const existingIdx = (() => {
            try {
                const raw = this.getRaw(idxKey)
                return raw ? (JSON.parse(raw) as string[]) : []
            } catch {
                return []
            }
        })()
        if (!existingIdx.includes(doc.id)) {
            existingIdx.push(doc.id)
            this.setRaw(idxKey, JSON.stringify(existingIdx))
        }
        return draftRecord
    }

    public getPreservedDraft(docId: string, scope?: RevisionCoordinatorScope): ConflictDraftRecord | null {
        const raw = this.getRaw(this.draftKey(docId, scope))
        if (!raw) return null
        try {
            return JSON.parse(raw) as ConflictDraftRecord
        } catch {
            return null
        }
    }

    public listPreservedDrafts(scope?: RevisionCoordinatorScope): ConflictDraftRecord[] {
        const idxKey = this.draftIndexKey(scope)
        let ids: string[] = []
        try {
            const raw = this.getRaw(idxKey)
            ids = raw ? (JSON.parse(raw) as string[]) : []
        } catch {
            ids = []
        }
        const out: ConflictDraftRecord[] = []
        for (const id of ids) {
            const rec = this.getPreservedDraft(id, scope)
            if (rec) out.push(rec)
        }
        return out
    }

    public discardDraft(docId: string, scope?: RevisionCoordinatorScope): void {
        this.removeRaw(this.draftKey(docId, scope))
        const idxKey = this.draftIndexKey(scope)
        try {
            const raw = this.getRaw(idxKey)
            if (raw) {
                const next = (JSON.parse(raw) as string[]).filter(id => id !== docId)
                this.setRaw(idxKey, JSON.stringify(next))
            }
        } catch {
            // ignore
        }
    }

    /**
     * 在保存前核对跨窗口/远端修订版本：
     * - 若共享修订号自本窗口加载后已被其它窗口/宿主推进（或远端内容已变），拒绝静默覆盖并保留本地草稿；
     * - 显式传入 `overwriteRevision === currentRevision` 时允许覆盖并推进修订号；
     * - 写入成功后再清理草稿，失败时草稿绝对保留。
     */
    public async saveWithConflictCheck<R>(
        doc: AnyDocument,
        writeFn: (doc: AnyDocument) => Promise<R>,
        options: {
            overwriteRevision?: number
            scope?: RevisionCoordinatorScope
            readRemoteDoc?: (id: string) => Promise<AnyDocument | undefined>
        } = {},
    ): Promise<{ result: R; revision: number }> {
        const { instanceKey, workspaceId, composite } = this.scopeKey(doc.id, options.scope)
        const nextHash = canonicalContentDigest({ ...doc, updatedAt: 0 })
        const shared = this.getSharedRevision(doc.id, options.scope)
        const localBase = this.loadedRevisions.get(composite)

        let remoteHash: string | null = null
        if (options.readRemoteDoc) {
            try {
                const remote = await options.readRemoteDoc(doc.id)
                if (remote) {
                    remoteHash = canonicalContentDigest({ ...remote, updatedAt: 0 })
                }
            } catch {
                remoteHash = null
            }
        }

        const currentRev = shared?.revision ?? (remoteHash ? 1 : 0)
        const baseRev = localBase?.revision ?? 0

        if (options.overwriteRevision !== undefined) {
            if (currentRev > 0 && options.overwriteRevision !== currentRev) {
                const preserved = this.preserveDraft(doc, {
                    baseRevision: options.overwriteRevision,
                    currentRevision: currentRev,
                    reason: `覆盖确认版本 (${options.overwriteRevision}) 已过期，当前最新版本为 ${currentRev}`,
                    scope: options.scope,
                })
                throw new RevisionConflictError(
                    `文档 ${doc.name} 已被其他窗口更新（期望修订 ${options.overwriteRevision}，当前 ${currentRev}），已保留本地草稿`,
                    { docId: doc.id, baseRevision: options.overwriteRevision, currentRevision: currentRev, preservedDraft: preserved },
                )
            }
        } else {
            const sharedAdvanced = Boolean(
                shared &&
                    localBase &&
                    shared.revision > localBase.revision &&
                    shared.contentHash !== nextHash,
            )
            const blindOverwriteExisting = Boolean(
                !localBase &&
                    ((shared && shared.contentHash !== nextHash) || (remoteHash && remoteHash !== nextHash)),
            )
            const remoteDiverged = Boolean(
                remoteHash &&
                    localBase &&
                    remoteHash !== localBase.contentHash &&
                    remoteHash !== nextHash,
            )

            if (sharedAdvanced || blindOverwriteExisting || remoteDiverged) {
                const preserved = this.preserveDraft(doc, {
                    baseRevision: baseRev,
                    currentRevision: currentRev,
                    reason: '检测到跨窗口或外部编辑冲突，已阻止静默覆盖并保留草稿',
                    scope: options.scope,
                })
                throw new RevisionConflictError(
                    `文档 ${doc.name} 存在跨窗口修订冲突（基线 ${baseRev} vs 最新 ${currentRev}），已保留草稿`,
                    { docId: doc.id, baseRevision: baseRev, currentRevision: currentRev, preservedDraft: preserved },
                )
            }
        }

        let result: R
        try {
            result = await writeFn(doc)
        } catch (err) {
            this.preserveDraft(doc, {
                baseRevision: baseRev,
                currentRevision: currentRev,
                status: 'unsaved',
                reason: `保存失败，已保留本地草稿: ${err instanceof Error ? err.message : String(err)}`,
                scope: options.scope,
            })
            throw err
        }

        const nextRev = currentRev + 1
        const nextEntry: RevisionLedgerEntry = {
            docId: doc.id,
            instanceKey,
            workspaceId,
            revision: nextRev,
            contentHash: nextHash,
            updatedByWindowId: this.windowId,
            updatedAt: Date.now(),
        }
        this.setRaw(this.ledgerKey(doc.id, options.scope), JSON.stringify(nextEntry))
        this.loadedRevisions.set(composite, { revision: nextRev, contentHash: nextHash })
        this.discardDraft(doc.id, options.scope)

        try {
            this.channel?.postMessage(nextEntry)
        } catch {
            // ignore
        }

        return { result, revision: nextRev }
    }

    public onRevisionBroadcast(listener: (entry: RevisionLedgerEntry) => void): () => void {
        this.listeners.add(listener)
        return () => {
            this.listeners.delete(listener)
        }
    }

    public forgetDoc(docId: string, scope?: RevisionCoordinatorScope): void {
        const { composite } = this.scopeKey(docId, scope)
        this.loadedRevisions.delete(composite)
        this.removeRaw(this.ledgerKey(docId, scope))
        this.discardDraft(docId, scope)
    }

    public resetForTest(): void {
        this.loadedRevisions.clear()
        this.memoryKv.clear()
    }

    public dispose(): void {
        this.listeners.clear()
        try {
            this.channel?.close()
        } catch {
            // ignore
        }
        this.channel = null
    }
}

// ---------- 离线可读缓存（切换端口 / 离线降级不丢失先前资料） ----------

export interface OfflineCachedEntry {
    doc: AnyDocument
    instanceKey: string
    workspaceId: string
    cachedAt: number
}

export class OfflineDocumentMirror {
    private storage: StorageLike | null
    private memoryEntries = new Map<string, OfflineCachedEntry>()

    constructor(storage?: StorageLike | null) {
        this.storage = storage !== undefined ? storage : defaultBrowserStorage()
    }

    private indexKey(): string {
        return 'union:workbench:offline-mirror:index:v1'
    }

    private entryKey(instanceKey: string, docId: string, workspaceId?: string): string {
        // The original unscoped keys are read through the v1 index only.
        const digest = sha256Hex(JSON.stringify(workspaceId ? [instanceKey, docId, workspaceId] : [instanceKey, docId])).slice(0, 20)
        return `union:workbench:offline-mirror:doc:${digest}`
    }

    public cacheDocument(doc: AnyDocument, instanceKey: string, workspaceId = 'ws-local-default'): void {
        const entry: OfflineCachedEntry = {
            doc: cloneJson(doc),
            instanceKey,
            workspaceId,
            cachedAt: Date.now(),
        }
        const eKey = this.entryKey(instanceKey, doc.id, workspaceId)
        this.memoryEntries.set(eKey, entry)
        if (!this.storage) return
        try {
            this.storage.setItem(eKey, JSON.stringify(entry))
            const rawIdx = this.storage.getItem(this.indexKey())
            const idx: Array<{ instanceKey: string; docId: string; workspaceId?: string }> = rawIdx ? JSON.parse(rawIdx) : []
            if (!idx.some(item => item.instanceKey === instanceKey && item.docId === doc.id && item.workspaceId === workspaceId)) {
                idx.push({ instanceKey, docId: doc.id, workspaceId })
                this.storage.setItem(this.indexKey(), JSON.stringify(idx))
            }
        } catch {
            // ignore
        }
    }

    public listCachedDocuments(instanceKeyFilter?: string, workspaceId?: string): OfflineCachedEntry[] {
        const byKey = new Map<string, OfflineCachedEntry>(this.memoryEntries)
        if (this.storage) {
            try {
                const rawIdx = this.storage.getItem(this.indexKey())
                const idx: Array<{ instanceKey: string; docId: string; workspaceId?: string }> = rawIdx ? JSON.parse(rawIdx) : []
                for (const item of idx) {
                    const eKey = this.entryKey(item.instanceKey, item.docId, item.workspaceId)
                    if (!item.workspaceId || item.workspaceId === workspaceId || workspaceId === undefined) {
                        const raw = this.storage.getItem(eKey)
                        if (raw) {
                            const entry = JSON.parse(raw) as OfflineCachedEntry
                            if (entry.workspaceId && entry.instanceKey === item.instanceKey && entry.doc.id === item.docId) {
                                byKey.set(eKey, entry)
                            }
                        } else {
                            byKey.delete(eKey)
                        }
                    }
                }
            } catch {
                // ignore
            }
        }
        const all = Array.from(byKey.values())
        return all.filter(e => (!instanceKeyFilter || e.instanceKey === instanceKeyFilter)
            && (workspaceId === undefined || e.workspaceId === workspaceId))
            .sort((a, b) => b.cachedAt - a.cachedAt)
    }

    public getCachedDocument(docId: string, instanceKeyFilter?: string, workspaceId?: string): AnyDocument | undefined {
        const entries = this.listCachedDocuments(instanceKeyFilter, workspaceId)
            .filter(e => e.doc.id === docId)
            .sort((a, b) => b.cachedAt - a.cachedAt)
        return entries[0] ? cloneJson(entries[0].doc) : undefined
    }

    public removeCachedDocument(docId: string, instanceKey?: string, workspaceId?: string): void {
        for (const entry of this.listCachedDocuments(instanceKey, workspaceId)) {
            if (entry.doc.id !== docId) continue
            const key = this.entryKey(entry.instanceKey, docId, entry.workspaceId)
            this.memoryEntries.delete(key)
            this.storage?.removeItem?.(key)
            const legacy = this.entryKey(entry.instanceKey, docId)
            const raw = this.storage?.getItem(legacy)
            if (raw && (JSON.parse(raw) as OfflineCachedEntry).workspaceId === entry.workspaceId) {
                this.storage?.removeItem?.(legacy)
            }
        }
    }

    public resetForTest(): void {
        this.memoryEntries.clear()
    }
}
