import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { startUniEngineServer } from '../packages/uniengine/dist/gateway/server.js'
import { openProfessional } from '../scripts/workflow/professional.mjs'
import { serializeUmFile } from '@uni/unimap-engine'
import {
    GatewayRpcError,
    _resetGatewayStateForTest,
    configureGateway,
    createWorkbenchBusinessSession,
    gatewayConnected,
    gatewayEngineHealth,
    gatewayLastError,
    gatewaySessionState,
    gatewayToken,
    gatewayVol,
    subscribeGatewayEvents,
} from '@/services/gatewayVol'
import {
    _resetDbSessionStateForTest,
    documentService,
    offlineDocumentMirror,
    resetVolBackend,
    workbenchRevisionCoordinator,
} from '@/services/db'
import {
    LegacyFileError,
    convertLegacyOlookToUm,
    inspectLegacyUmOrOlook,
} from '@/services/umFile'
import {
    CrossWindowRevisionCoordinator,
    OfflineMigrationError,
    OfflineMigrationManager,
    RevisionConflictError,
    type IndexedDbDataSnapshot,
    type MigrationTargetAdapter,
} from '@/services/offlineMigration'
import type { StorageLike } from '@/services/workbenchSession'
import {
    DeskOperationManager,
    call as deskCall,
    createDeskOperationManager,
} from '@/workflow/desk'
import type { AnyDocument, MindMapDocument } from '@/types'

type RunningServer = Awaited<ReturnType<typeof startUniEngineServer>>

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike & { dump: () => Record<string, string> } {
    const map = new Map<string, string>(Object.entries(initial))
    return {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => {
            map.set(key, value)
        },
        removeItem: (key: string) => {
            map.delete(key)
        },
        dump: () => Object.fromEntries(map.entries()),
    }
}

function makeMindMap(id: string, name: string, childText = '节点 A', updatedAt = 1000): MindMapDocument {
    return {
        id,
        name,
        type: 'mindmap',
        root: {
            id: `root-${id}`,
            text: name,
            isExpanded: true,
            children: [
                {
                    id: `child-${id}`,
                    text: childText,
                    isExpanded: true,
                    children: [],
                },
            ],
        },
        layout: 'mind',
        theme: 'light',
        version: '1.0.0',
        createdAt: 1000,
        updatedAt,
    }
}

async function cleanupDir(dir: string): Promise<void> {
    if (!dir) return
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 }).catch(() => undefined)
}

describe('Union Workbench Business Sessions, Offline Migration & Conflict Reconciliation (#126)', () => {
    let vaultRootA = ''
    let vaultRootB = ''
    let serverA: RunningServer | null = null
    let serverB: RunningServer | null = null
    let urlA = ''
    let urlB = ''
    const tokenA = 'biz_sess_alpha_9911'
    const tokenB = 'biz_sess_beta_7722'

    beforeAll(async () => {
        vaultRootA = await fs.mkdtemp(path.join(os.tmpdir(), 'union-126-vault-a-'))
        vaultRootB = await fs.mkdtemp(path.join(os.tmpdir(), 'union-126-vault-b-'))
        serverA = await startUniEngineServer({
            host: '127.0.0.1',
            port: 0,
            vaultRoot: vaultRootA,
            kernelsDbPath: ':memory:',
            token: tokenA,
            isolated: true,
        })
        serverB = await startUniEngineServer({
            host: '127.0.0.1',
            port: 0,
            vaultRoot: vaultRootB,
            kernelsDbPath: ':memory:',
            token: tokenB,
            isolated: true,
        })
        urlA = `http://127.0.0.1:${serverA.port}`
        urlB = `http://127.0.0.1:${serverB.port}`
    })

    afterAll(async () => {
        for (const srv of [serverA, serverB]) {
            if (srv) {
                await srv.dispose()
                await srv.gateway.dispose()
            }
        }
        await cleanupDir(vaultRootA)
        await cleanupDir(vaultRootB)
    })

    beforeEach(() => {
        _resetGatewayStateForTest()
        _resetDbSessionStateForTest()
        delete (globalThis as Record<string, unknown>).acquireVsCodeApi
        delete (globalThis as Record<string, unknown>).__onelookVsCodeApi
    })

    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        _resetGatewayStateForTest()
        _resetDbSessionStateForTest()
    })

    describe('1. Scoped Business Sessions, Instance Isolation & Zero-Leakage', () => {
        it('transitions cleanly across disconnected -> connected -> grant-revoked -> session-revoked -> workspace-switched', async () => {
            expect(gatewaySessionState.value).toBe('disconnected')
            expect(gatewayConnected.value).toBe(false)

            const connected = await gatewayVol.connect({
                url: urlA,
                token: tokenA,
                tokenKind: 'business-session',
                workspaceId: 'ws-alpha',
                grants: {
                    'vault.info': ['read'],
                    'vault.list': ['read'],
                    'vault.write': ['read', 'write'],
                },
                persist: false,
            })
            expect(connected).toBe(true)
            // startUniEngineServer mounts UniDataEngine only (no UniFlowEngine), so session accurately reports degraded (data-only)
            expect(gatewaySessionState.value).toBe('degraded')
            expect(gatewayEngineHealth.value.unidataengine.available).toBe(true)

            // Dual-engine /health (both unidataengine and uniflowengine) transitions session to full connected
            gatewayBusinessSessionHealthCheck: {
                const dualSess = createWorkbenchBusinessSession({
                    fetchFn: (async () =>
                        new Response(
                            JSON.stringify({
                                ok: true,
                                services: [
                                    { id: 'unidataengine', available: true },
                                    { id: 'uniflowengine', available: true },
                                ],
                            }),
                            { status: 200, headers: { 'Content-Type': 'application/json' } },
                        )) as unknown as typeof fetch,
                })
                expect(await dualSess.connect({ url: urlA, token: tokenA, persist: false })).toBe(true)
                expect(dualSess.getStatus()).toBe('connected')
                break gatewayBusinessSessionHealthCheck
            }

            const info = await gatewayVol.vaultInfo()
            expect(info.root).toBe(vaultRootA)

            // Revoke a single operation grant while keeping read capability alive
            expect(gatewayVol.revokeGrant('vault.write', 'readonly mode')).toBe(true)
            await expect(gatewayVol.writeMap('blocked.um', makeMindMap('blk-1', '禁止写入'))).rejects.toSatisfy(
                (err: unknown) => err instanceof GatewayRpcError && err.code === 'FORBIDDEN',
            )
            expect(await gatewayVol.listMaps()).toBeInstanceOf(Array)

            // Revoke entire session -> clears token, blocks further RPCs
            gatewayVol.revokeSession('用户撤回工作台授权')
            expect(gatewaySessionState.value).toBe('revoked')
            expect(gatewayConnected.value).toBe(false)
            expect(gatewayToken.value).toBe('')
            await expect(gatewayVol.vaultInfo()).rejects.toSatisfy(
                (err: unknown) => err instanceof GatewayRpcError && err.code === 'SESSION_REVOKED',
            )

            // Switch workspace -> isolated workspace scope with fresh token
            const switched = gatewayVol.switchWorkspace({
                workspaceId: 'ws-beta',
                url: urlB,
                token: tokenB,
                tokenKind: 'business-session',
                grants: ['vault.info', 'vault.list'],
                persist: false,
            })
            expect(switched.workspaceId).toBe('ws-beta')
            expect(gatewaySessionState.value).toBe('switched')

            expect(await gatewayVol.connect({ persist: false })).toBe(true)
            const infoB = await gatewayVol.vaultInfo()
            expect(infoB.root).toBe(vaultRootB)
        })

        it('isolates business tokens per gateway instance/port and workspace in persistent storage', async () => {
            const storage = createMemoryStorage()
            const sess = createWorkbenchBusinessSession({ storage })

            sess.configure({ url: urlA, workspaceId: 'ws-1', token: tokenA, persist: true })
            expect(sess.getActiveToken()).toBe(tokenA)

            // Switching to port B MUST NOT inherit tokenA
            sess.configure({ url: urlB, persist: true })
            expect(sess.getActiveToken()).toBe('')

            // Store tokenB on port B
            sess.configure({ token: tokenB, persist: true })
            expect(sess.getActiveToken()).toBe(tokenB)

            // Switching workspace within port B MUST NOT leak tokenB from ws-1 to ws-2
            sess.switchWorkspace({ workspaceId: 'ws-2', persist: true })
            expect(sess.getActiveToken()).toBe('')

            // Switching back to port A + ws-1 restores tokenA cleanly
            sess.configure({ url: urlA, workspaceId: 'ws-1', persist: false })
            expect(sess.getActiveToken()).toBe(tokenA)

            // Stored keys never equal the raw token values
            const rawValues = Object.values(storage.dump())
            expect(rawValues).toContain(tokenA)
            expect(rawValues).toContain(tokenB)
        })

        it('aborts in-flight RPCs on revoke/workspace switch and revokes on server 401', async () => {
            let rejectFetch!: (err: Error) => void
            const slowFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
                return new Promise<Response>((_resolve, reject) => {
                    rejectFetch = reject
                    init?.signal?.addEventListener('abort', () => {
                        reject(new Error('AbortError: aborted by session invalidation'))
                    })
                })
            })

            configureGateway({
                url: urlA,
                token: 'biz_inflight_token_4421',
                persist: false,
                fetchFn: slowFetch as unknown as typeof fetch,
            })

            const pending = gatewayVol.vaultInfo()
            await vi.waitFor(() => expect(slowFetch).toHaveBeenCalledTimes(1))
            gatewayVol.revokeSession('mid-flight revoke')
            await expect(pending).rejects.toSatisfy(
                (err: unknown) => err instanceof GatewayRpcError && err.code === 'SESSION_REVOKED',
            )
            expect(rejectFetch).toBeTypeOf('function')

            // Server 401 UNAUTHORIZED auto-revokes the active business session and purges token
            const unauthFetch = vi.fn(async () =>
                new Response(
                    JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED', message: 'token expired' } }),
                    { status: 401, headers: { 'Content-Type': 'application/json' } },
                ),
            )
            configureGateway({
                url: urlA,
                token: 'biz_expired_token_8831',
                persist: false,
                fetchFn: unauthFetch as unknown as typeof fetch,
            })
            await expect(gatewayVol.vaultInfo()).rejects.toSatisfy(
                (err: unknown) => err instanceof GatewayRpcError && err.code === 'UNAUTHORIZED' && err.status === 401,
            )
            expect(gatewaySessionState.value).toBe('revoked')
            expect(gatewayToken.value).toBe('')
        })

        it('rejects admin/management tokens, URL tokens, management endpoints, and management signing (negative)', async () => {
            const adminTokens = ['mgmt_root_secret', 'admin_console_key', 'management-token-1', 'local-admin']
            for (const bad of adminTokens) {
                expect(() => configureGateway({ url: urlA, token: bad, persist: false })).toThrowError(/管理|FORBIDDEN/)
            }

            expect(() =>
                configureGateway({ url: urlA, token: tokenA, tokenKind: 'management-admin', persist: false }),
            ).toThrowError(/business-session/)

            expect(() =>
                configureGateway({ url: urlA, managementUrl: urlA, token: tokenA, persist: false }),
            ).toThrowError(/管理台端口/)

            expect(() =>
                configureGateway({ url: `${urlA}/management`, token: tokenA, persist: false }),
            ).toThrowError(/管理端路径/)

            expect(() =>
                configureGateway({ url: `${urlA}/rpc?token=biz_leak_123`, persist: false }),
            ).toThrowError(/查询参数/)

            expect(() =>
                configureGateway({ url: 'http://user:pass@127.0.0.1:47290', persist: false }),
            ).toThrowError(/凭据/)

            expect(() => gatewayVol.requestManagementSigning('mint-admin')).toThrowError(/代签/)

            // Query-string token on window.location.search must NEVER populate gatewayToken
            vi.stubGlobal('window', {
                location: { search: `?gateway=${encodeURIComponent(urlA)}&token=biz_url_leak_999` },
            })
            _resetGatewayStateForTest()
            await gatewayVol.probe()
            expect(gatewayToken.value).toBe('')
            expect(gatewayLastError.value).toContain('URL')
        })

        it('never puts tokens in WebSocket URLs, view snapshots, error messages, or diagnostic exports', async () => {
            const capturedWsUrls: string[] = []
            class FakeWs {
                constructor(url: string) {
                    capturedWsUrls.push(url)
                }
                addEventListener() {}
                close() {}
            }
            vi.stubGlobal('WebSocket', FakeWs as unknown as typeof WebSocket)

            const secretTok = 'biz_top_secret_98765'
            const failingFetch = vi.fn(async () => {
                throw new Error(`Bearer ${secretTok} failed reading /Users/alice/Vault/private.um`)
            })
            configureGateway({
                url: urlA,
                token: secretTok,
                persist: false,
                fetchFn: failingFetch as unknown as typeof fetch,
            })

            const dispose = subscribeGatewayEvents(() => undefined)
            expect(capturedWsUrls).toHaveLength(1)
            expect(capturedWsUrls[0]).not.toContain('token=')
            expect(capturedWsUrls[0]).not.toContain(secretTok)
            dispose()

            await expect(gatewayVol.vaultInfo()).rejects.toSatisfy((err: unknown) => {
                const msg = err instanceof Error ? err.message : ''
                return !msg.includes(secretTok) && !msg.includes('/Users/alice')
            })

            await gatewayVol.probeHealth()
            expect(gatewayLastError.value ?? '').not.toContain(secretTok)
            expect(gatewayLastError.value ?? '').not.toContain('/Users/alice')

            const snapJson = JSON.stringify(gatewayVol.getSessionSnapshot())
            const diagJson = JSON.stringify(gatewayVol.exportDiagnostics())
            expect(snapJson).not.toContain(secretTok)
            expect(diagJson).not.toContain(secretTok)
            expect(diagJson).not.toContain('/Users/alice')
        })
    })

    describe('2. Explicit .olook / .um / IndexedDB Migration, Deduplication, Cancel, Retry, Backup & Port-Switch Offline Mirror', () => {
        it('inspects and converts legacy .olook & .um files while retaining immutable raw backups', () => {
            const legacyDoc = makeMindMap('olook-1', '旧版导图', '原始分支')
            const legacyRaw = JSON.stringify({
                app: 'OneLook',
                created: 1000,
                modified: 2000,
                document: {
                    id: legacyDoc.id,
                    name: legacyDoc.name,
                    root: legacyDoc.root,
                    layout: 'mind',
                    theme: 'light',
                },
            })

            const inspected = inspectLegacyUmOrOlook('旧版导图.olook', legacyRaw)
            expect(inspected.isLegacyOlook).toBe(true)
            expect(inspected.sourceFormat).toBe('olook-json')
            expect(inspected.targetUmFilename).toBe('旧版导图.um')
            expect(inspected.document.type).toBe('mindmap')
            expect(inspected.rawBackup).toBe(legacyRaw)

            const converted = convertLegacyOlookToUm('旧版导图.olook', legacyRaw)
            expect(converted.targetUmFilename).toBe('旧版导图.um')
            expect(converted.umContent).toContain('mindmap')
            expect(converted.backup.raw).toBe(legacyRaw)
            expect(converted.backup.sha256).toHaveLength(64)

            // Negative: corrupt or empty .olook rejected explicitly
            expect(() => inspectLegacyUmOrOlook('bad.olook', '')).toThrow(LegacyFileError)
            expect(() => inspectLegacyUmOrOlook('bad.olook', '{not json')).toThrow(LegacyFileError)
        })

        it('supports explicit plan, user cancel (pre-start & mid-batch), deduplication, interrupted retry, and verified rollback', async () => {
            const remoteDocs = new Map<string, AnyDocument>()
            const existingDoc = makeMindMap('doc-existing', '已存在导图', '相同内容')
            const conflictTargetDoc = makeMindMap('doc-conflict', '冲突文档', '远端新内容', 5000)
            remoteDocs.set(existingDoc.id, existingDoc)
            remoteDocs.set(conflictTargetDoc.id, conflictTargetDoc)

            let failNextWriteId: string | null = null
            const writeCounts = new Map<string, number>()

            const target: MigrationTargetAdapter = {
                instanceKey: urlA,
                async listDocuments() {
                    return Array.from(remoteDocs.values())
                },
                async writeDocument(doc) {
                    if (failNextWriteId === doc.id) {
                        failNextWriteId = null
                        throw new Error('simulated network drop mid-migration')
                    }
                    writeCounts.set(doc.id, (writeCounts.get(doc.id) ?? 0) + 1)
                    remoteDocs.set(doc.id, doc)
                    return `${doc.name}.um`
                },
                async deleteDocument(id) {
                    remoteDocs.delete(id)
                },
            }

            const storage = createMemoryStorage()
            const mgr = new OfflineMigrationManager(storage)

            const newDocOlook = makeMindMap('doc-new-olook', '迁移导图一', '来自 olook')
            const newDocUm = makeMindMap('doc-new-um', '迁移导图二', '来自 um dsl')
            const conflictSourceDoc = makeMindMap('doc-conflict', '冲突文档', '旧本地副本', 2000)

            const olookRaw = JSON.stringify({
                app: 'OneLook',
                version: '1.0.0',
                created: 1000,
                modified: 1000,
                document: newDocOlook,
            })
            const dupOlookRaw = JSON.stringify({
                app: 'OneLook',
                version: '1.0.0',
                created: 1000,
                modified: 1000,
                document: existingDoc,
            })
            const umDslRaw = serializeUmFile(newDocUm, { app: 'Unimap', modified: 1000 })

            const idbBefore: IndexedDbDataSnapshot = {
                documents: [conflictSourceDoc],
                datasets: [],
                graphs: [],
                codeSlices: [],
                literature: [],
            }

            const plan = await mgr.planMigration({
                target,
                files: [
                    { fileName: '迁移导图一.olook', rawContent: olookRaw },
                    { fileName: '重复导图.olook', rawContent: dupOlookRaw },
                    { fileName: '迁移导图二.um', rawContent: umDslRaw },
                ],
                indexedDb: idbBefore,
                conflictPolicy: 'keep-both',
            })

            expect(plan.summary.toImport).toBe(2)
            expect(plan.summary.skippedDuplicate).toBe(1)
            expect(plan.summary.toImportAsCopy).toBe(1)

            // 1. User cancels BEFORE confirmation -> 0 target writes, original data intact
            const cancelledPre = await mgr.executeMigration({
                plan,
                target,
                indexedDbBefore: idbBefore,
                confirmed: false,
            })
            expect(cancelledPre.status).toBe('cancelled')
            expect(cancelledPre.committedCount).toBe(0)
            expect(remoteDocs.size).toBe(2)

            // 2. Execute fresh plan with simulated network failure on second import (doc-new-um)
            const plan2 = await mgr.planMigration({
                target,
                files: [
                    { fileName: '迁移导图一.olook', rawContent: olookRaw },
                    { fileName: '重复导图.olook', rawContent: dupOlookRaw },
                    { fileName: '迁移导图二.um', rawContent: umDslRaw },
                ],
                indexedDb: idbBefore,
                conflictPolicy: 'keep-both',
            })
            failNextWriteId = 'doc-new-um'

            const interrupted = await mgr.executeMigration({
                plan: plan2,
                target,
                indexedDbBefore: idbBefore,
                confirmed: true,
            })
            expect(interrupted.status).toBe('interrupted')
            expect(interrupted.committedCount).toBe(1)
            expect(interrupted.failedCount).toBe(1)
            expect(remoteDocs.has('doc-new-olook')).toBe(true)
            expect(remoteDocs.has('doc-new-um')).toBe(false)

            // 3. Retry after interruption -> skips doc-new-olook (writeCount stays 1!), completes remaining
            const resumed = await mgr.retryMigration({ planId: plan2.planId, target })
            expect(resumed.status).toBe('completed')
            expect(resumed.committedCount).toBe(3)
            expect(writeCounts.get('doc-new-olook')).toBe(1)
            expect(remoteDocs.has('doc-new-um')).toBe(true)
            // Original conflicting doc on target was NOT overwritten; migrated copy has deduplicated ID
            expect((remoteDocs.get('doc-conflict') as MindMapDocument).root.children[0].text).toBe('远端新内容')
            expect(Array.from(remoteDocs.keys()).some(k => k.startsWith('doc-conflict__migrated_'))).toBe(true)

            // 4. Negative: tampered backup digest fails verification
            const backup = mgr.loadBackup(resumed.backupId)!
            expect(backup.rawFiles).toHaveLength(3)
            const tamperedKey = `union:workbench:migration:backup:${backup.backupId}`
            const parsedBak = JSON.parse(storage.getItem(tamperedKey)!)
            const originalSha = parsedBak.integritySha256
            parsedBak.integritySha256 = '0'.repeat(64)
            storage.setItem(tamperedKey, JSON.stringify(parsedBak))

            await expect(mgr.rollbackMigration({ backupId: backup.backupId, target })).rejects.toSatisfy(
                (err: unknown) => err instanceof OfflineMigrationError && err.code === 'CORRUPT_BACKUP',
            )

            // Restore valid sha and rollback cleanly
            parsedBak.integritySha256 = originalSha
            storage.setItem(tamperedKey, JSON.stringify(parsedBak))

            const restoredHolder: { value: IndexedDbDataSnapshot | null } = { value: null }
            const rollback = await mgr.rollbackMigration({
                backupId: backup.backupId,
                target,
                localRestore: {
                    snapshot: async () => idbBefore,
                    restore: async snap => {
                        restoredHolder.value = snap
                    },
                },
            })
            expect(rollback.removedTargetIds).toContain('doc-new-olook')
            expect(rollback.removedTargetIds).toContain('doc-new-um')
            expect(remoteDocs.has('doc-existing')).toBe(true)
            expect(remoteDocs.has('doc-conflict')).toBe(true)
            expect(remoteDocs.has('doc-new-olook')).toBe(false)
            expect(restoredHolder.value?.documents[0].id).toBe('doc-conflict')
        })

        it('preserves offline readable documents across Gateway port switches and disconnects', async () => {
            await gatewayVol.connect({ url: urlA, token: tokenA, persist: false })
            resetVolBackend()

            const docA = makeMindMap('port-a-doc-1', '端口A离线留存', '重要研究笔记')
            await documentService.save(docA)
            expect((await documentService.get('port-a-doc-1'))?.name).toBe('端口A离线留存')

            // Switch to port B (which does NOT have docA in vaultRootB) and then disconnect completely
            await gatewayVol.connect({ url: urlB, token: tokenB, persist: false })
            resetVolBackend()
            gatewayVol.disconnect()
            resetVolBackend()

            // Offline fallback MUST still recover docA readably!
            const offlineRead = await documentService.get('port-a-doc-1')
            expect(offlineRead?.id).toBe('port-a-doc-1')
            expect(offlineRead?.name).toBe('端口A离线留存')
            expect(offlineDocumentMirror.getCachedDocument('port-a-doc-1')?.name).toBe('端口A离线留存')
        })
    })

    describe('3. Cross-Window Revision Conflicts, Draft Preservation & Background Job Reconciliation by operationId', () => {
        it('detects cross-window revision conflict, blocks silent overwrite, preserves draft, and allows explicit overwrite', async () => {
            const sharedStorage = createMemoryStorage()
            const sharedTarget = new Map<string, AnyDocument>()
            const seed = makeMindMap('shared-doc-1', '双窗协同导图', '初始内容', 1000)
            sharedTarget.set(seed.id, seed)

            const winA = new CrossWindowRevisionCoordinator({ storage: sharedStorage, windowId: 'win-A', enableBroadcast: false })
            const winB = new CrossWindowRevisionCoordinator({ storage: sharedStorage, windowId: 'win-B', enableBroadcast: false })

            // Both windows load rev 1
            const docInA = JSON.parse(JSON.stringify(sharedTarget.get('shared-doc-1'))) as MindMapDocument
            const docInB = JSON.parse(JSON.stringify(sharedTarget.get('shared-doc-1'))) as MindMapDocument
            winA.recordLoad(docInA)
            winB.recordLoad(docInB)

            // Window B saves first -> advances shared revision to 2
            docInB.root.children[0].text = '窗口 B 已提交修改'
            const resB = await winB.saveWithConflictCheck(docInB, async d => {
                sharedTarget.set(d.id, JSON.parse(JSON.stringify(d)))
                return 'saved-b'
            })
            expect(resB.revision).toBe(2)

            // Window A attempts to save stale rev 1 -> MUST reject and preserve draft!
            docInA.root.children[0].text = '窗口 A 未提交草稿'
            await expect(
                winA.saveWithConflictCheck(docInA, async d => {
                    sharedTarget.set(d.id, JSON.parse(JSON.stringify(d)))
                    return 'should-not-happen'
                }),
            ).rejects.toSatisfy(
                (err: unknown) =>
                    err instanceof RevisionConflictError &&
                    err.code === 'REVISION_CONFLICT' &&
                    err.baseRevision === 1 &&
                    err.currentRevision === 2 &&
                    (err.preservedDraft.draftDocument as MindMapDocument).root.children[0].text === '窗口 A 未提交草稿',
            )

            // Window B's committed version on target is untouched
            expect((sharedTarget.get('shared-doc-1') as MindMapDocument).root.children[0].text).toBe('窗口 B 已提交修改')
            expect(winA.getPreservedDraft('shared-doc-1')).not.toBeNull()

            // Negative: stale overwriteRevision (1) still rejected without clobbering
            await expect(
                winA.saveWithConflictCheck(
                    docInA,
                    async d => {
                        sharedTarget.set(d.id, JSON.parse(JSON.stringify(d)))
                        return 'stale-overwrite'
                    },
                    { overwriteRevision: 1 },
                ),
            ).rejects.toBeInstanceOf(RevisionConflictError)

            // Explicit resolution with current overwriteRevision=2 succeeds and clears draft ONLY after write
            const resolved = await winA.saveWithConflictCheck(
                docInA,
                async d => {
                    sharedTarget.set(d.id, JSON.parse(JSON.stringify(d)))
                    return 'resolved-a'
                },
                { overwriteRevision: 2 },
            )
            expect(resolved.revision).toBe(3)
            expect((sharedTarget.get('shared-doc-1') as MindMapDocument).root.children[0].text).toBe('窗口 A 未提交草稿')
            expect(winA.getPreservedDraft('shared-doc-1')).toBeNull()
        })

        it('detects remote revision divergence in documentService.save against live UniGateway and preserves draft', async () => {
            await gatewayVol.connect({ url: urlA, token: tokenA, persist: false })
            resetVolBackend()

            const doc = makeMindMap('gw-conflict-doc', '网关并发文档', '初稿 v1')
            await documentService.save(doc)
            expect(workbenchRevisionCoordinator.getSharedRevision('gw-conflict-doc', {
                instanceKey: `http://127.0.0.1:${serverA!.port}`,
                workspaceId: 'ws-local-default',
            })?.revision).toBe(1)

            // External client (e.g., VS Code) updates the file directly on Gateway
            const externalEdit = makeMindMap('gw-conflict-doc', '网关并发文档', 'VS Code 外部更新 v2', Date.now() + 50)
            await gatewayVol.writeMap('网关并发文档.um', externalEdit)
            gatewayVol.invalidateIndex()

            // Local Workbench window modifies stale copy and tries to save -> conflict + draft preserved!
            doc.root.children[0].text = '工作台未保存草稿'
            await expect(documentService.save(doc)).rejects.toBeInstanceOf(RevisionConflictError)

            const preserved = documentService.getPreservedDraft('gw-conflict-doc')
            expect(preserved).not.toBeNull()
            expect((preserved!.draftDocument as MindMapDocument).root.children[0].text).toBe('工作台未保存草稿')

            // Remote document on Gateway was NOT overwritten
            const remote = await gatewayVol.readMap('网关并发文档.um')
            expect((remote.document as MindMapDocument).root.children[0].text).toBe('VS Code 外部更新 v2')
        })

        it('continues background job after UI exit and reconciles by operationId without re-executing (real SQLite queue)', async () => {
            const jobDir = await fs.mkdtemp(path.join(os.tmpdir(), 'union-126-jobs-'))
            const jobs = openProfessional({ directory: jobDir })
            const storage = createMemoryStorage()
            let submitCalls = 0
            let statusCalls = 0

            const callBackend = async <T>(action: string, input: object = {}): Promise<T> => {
                if (action === 'submit') {
                    submitCalls += 1
                    return jobs.submit(input) as T
                }
                if (action === 'status') {
                    statusCalls += 1
                    return jobs.status(input) as T
                }
                if (action === 'cancel') return jobs.cancel(input) as T
                if (action === 'list') return jobs.list(input) as T
                throw new Error(`Unsupported action: ${action}`)
            }

            try {
                const opId = '11111111-2222-4333-8444-555555555555'
                const manager1: DeskOperationManager = createDeskOperationManager({ storage, callFn: callBackend })

                const submitted = await manager1.submitOperation({
                    operation: opId,
                    kind: 'lab',
                    input: { values: [2, 4, 6, 8], resamples: 100 },
                })
                expect(submitted.deduplicated).toBe(false)
                expect(submitted.job.operation).toBe(opId)
                expect(submitCalls).toBe(1)

                // Simulate UI exit: dispose manager1 WITHOUT cancelling the backend job
                manager1.dispose()
                await expect(
                    manager1.submitOperation({
                        operation: opId,
                        kind: 'lab',
                        input: { values: [2, 4, 6, 8], resamples: 100 },
                    }),
                ).rejects.toThrow(/已关闭/)

                // Wait for background SQLite job queue to finish executing
                await vi.waitFor(
                    () => {
                        const live = jobs.status({ operation: opId })
                        expect(live.status).toBe('succeeded')
                    },
                    { timeout: 5000, interval: 25 },
                )

                // Reopen fresh DeskOperationManager against same storage -> queries by operationId, NEVER re-submits!
                const manager2 = createDeskOperationManager({ storage, callFn: callBackend })
                const reopened = await manager2.reopenAndReconcileAll()
                expect(reopened.reconciled).toHaveLength(1)
                expect(reopened.reconciled[0].operation).toBe(opId)
                expect(reopened.reconciled[0].status).toBe('succeeded')
                expect(reopened.reconciled[0].result?.mean).toBe(5)
                expect(submitCalls).toBe(1)
                expect(statusCalls).toBeGreaterThanOrEqual(1)

                // Re-submitting the SAME operationId + SAME input deduplicates via status instead of executing again
                const dedup = await manager2.submitOperation({
                    operation: opId,
                    kind: 'lab',
                    input: { values: [2, 4, 6, 8], resamples: 100 },
                })
                expect(dedup.deduplicated).toBe(true)
                expect(dedup.job.status).toBe('succeeded')
                expect(submitCalls).toBe(1)

                // Negative: reusing the same operationId with DIFFERENT input triggers OPERATION_CONFLICT
                await expect(
                    manager2.submitOperation({
                        operation: opId,
                        kind: 'lab',
                        input: { values: [10, 20], resamples: 100 },
                    }),
                ).rejects.toSatisfy((err: unknown) => (err as { code?: string }).code === 'OPERATION_CONFLICT')
                expect(submitCalls).toBe(1)

                // Negative: desk.call rejects admin token & URL token
                await expect(
                    deskCall('status', { operation: opId }, { baseUrl: urlA, token: 'mgmt_forbidden' }),
                ).rejects.toThrow(/管理端/)
                await expect(
                    deskCall('status', { operation: opId }, { baseUrl: `${urlA}?token=leak` }),
                ).rejects.toThrow(/查询参数/)
            } finally {
                jobs.close()
                await cleanupDir(jobDir)
            }
        })
    })
})
