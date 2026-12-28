import { recompileType } from './typeRecompile'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { TypeDrafts, type TypeDraft } from './typeDrafts'
import type { EditorInstance } from './sharedTypeEditorState'
import type { UmtConfigFile } from './volFs'

interface Catalog {
    config: UmtConfigFile
    workspace: string
    filePath: string
    revisions: Record<string, string>
    pending: string[]
    diagnostics: Record<string, string>
    instances?: EditorInstance[]
}
interface Reply extends Catalog {
    status: 'saved' | 'pending' | 'conflict'
    message?: string
    requestId: string
    generation: number
    typeId: string
    revision: string
}
export interface Selection {
    typeId?: string
    workspace?: string
    endpoint?: string
    create?: boolean
    role?: string
    addSlot?: boolean
}
export interface SharedEditorDeps {
    call(method: string, params: Record<string, unknown>): Promise<unknown>
    storage: { scheme: string; fsPath: string }
    endpoint(): string
    openSource(): Promise<void>
    changed(): Promise<unknown>
}

const components = [
    { id: 'builtin.record', label: '记录', targets: ['*'], reason: '按字段顺序显示所有内容' },
    { id: 'builtin.report', label: '报告', targets: ['*'], reason: '适合组合文字、数值与内容块' },
    { id: 'builtin.quiz', label: '问答卡', targets: ['*'], reason: '将提示和答案分开显示' },
    { id: 'builtin.table', label: '表格', targets: ['table'], reason: '保留表格行列与顺序' },
    { id: 'builtin.code', label: '代码', targets: ['code'], reason: '保留语言、缩进和换行' },
].map(item => ({ ...item, version: '1' }))

export async function fetchCatalog(deps: SharedEditorDeps, selection: Selection = {}) {
    const result = await deps.call('get', {}) as Catalog
    if (!result?.workspace || !Array.isArray(result.config?.types) || !result.revisions || !Array.isArray(result.pending)) {
        throw new Error('无法读取共享类型目录。')
    }
    if ((selection.workspace && result.workspace !== selection.workspace) ||
        (selection.endpoint && deps.endpoint() !== selection.endpoint)) throw new Error('UniMap 和 UniDit 当前连接的工作区不同。')
    return result
}

/** Keep the base of a dirty entry pinned even when siblings refresh. Never trust a webview revision. */
export class SharedTypeSession {
    private readonly store: TypeDrafts
    private readonly drafts: Map<string, TypeDraft>
    private readonly recovering: Set<string>
    private readonly busy = new Map<string, { saving: number; retrying: boolean }>()
    private readonly versions = new Map<string, number>()
    readonly endpoint: string
    private active?: string
    private sequence = 0
    private disposed = false

    constructor(private deps: SharedEditorDeps, private catalog: Catalog,
        private selection: Selection, private post: (message: unknown) => void) {
        this.endpoint = deps.endpoint()
        this.store = new TypeDrafts(deps.storage, this.endpoint, catalog.workspace)
        this.drafts = this.store.load()
        this.recovering = new Set(this.drafts.keys())
        this.active = selection.typeId ?? catalog.config.types[0]?.id ?? this.recovering.values().next().value
    }

    get workspace() { return this.catalog.workspace }
    get hasPendingEdits() { return this.drafts.size > 0 || this.busy.size > 0 }
    dispose() { this.disposed = true }
    private publish(data: object) { if (!this.disposed) this.post(data) }

    private data() {
        return { entries: this.catalog.config.types, components, instances: this.catalog.instances ?? [],
            pending: this.catalog.pending, revisions: this.catalog.revisions,
            versions: Object.fromEntries(this.versions) }
    }

    private target() {
        return { typeId: this.active, create: this.selection.create, role: this.selection.role, addSlot: this.selection.addSlot }
    }

    get epoch() { return this.sequence }

    select(selection: Selection, data: Catalog, epoch?: number) {
        if (epoch === this.sequence && !this.busy.size && !isDeepStrictEqual(data, this.catalog)) {
            ++this.sequence
            this.catalog = data
            this.publish({ type: 'catalog', ...this.data() })
        }
        this.selection = selection
        if (selection.typeId) this.active = selection.typeId
        this.publish({ type: 'select', ...this.target() })
    }

    async refresh() {
        const sequence = ++this.sequence
        const data = await fetchCatalog(this.deps, { workspace: this.workspace, endpoint: this.endpoint })
        if (sequence !== this.sequence || this.disposed || this.busy.size) return
        this.catalog = data
        this.publish({ type: 'catalog', ...this.data() })
    }

    private status(typeId: string, message: string, version?: number) {
        this.publish({ type: 'status', typeId, message, version, state: 'error' })
    }

    private remember(draft: TypeDraft) {
        // A failed disk write must still block reload and supersede any older in-flight save.
        this.drafts.set(draft.typeId, draft)
        this.versions.set(draft.typeId, draft.version)
        this.store.put(draft)
    }

    async handle(raw: unknown) {
        if (this.disposed || !raw || typeof raw !== 'object') return
        const { type, typeId, entry, version } = raw as TypeDraft & { type: string }
        if (type === 'ready') {
            for (const id of this.drafts.keys()) {
                if (!this.busy.has(id)) this.recovering.add(id)
            }
            this.publish({ type: 'init', ...this.target(), ...this.data(),
                drafts: [...this.drafts.values()].map(({ typeId, version, entry, revision }) => ({
                    typeId, version, entry, revision, ...this.busy.get(typeId),
                })) })
            this.selection = {}
            const diagnostics = this.catalog.diagnostics
            const warning = this.active && (diagnostics?.[this.active] ?? diagnostics?.['*'])
            if (warning && this.active && !this.busy.has(this.active)) this.status(this.active, warning)
            return
        }
        if (type === 'open-source') {
            try {
                await fetchCatalog(this.deps, { workspace: this.workspace, endpoint: this.endpoint })
                await this.deps.openSource()
            } catch (error) { if (this.active) this.status(this.active, String(error)) }
            return
        }
        if (!typeId || typeof typeId !== 'string') return
        if (type === 'select') { this.active = typeId; this.selection = {}; return }
        const saved = this.drafts.get(typeId)
        // Last keystrokes can arrive just after focus changes. Never forward a background save.
        if (type !== 'draft' && typeId !== this.active) return
        try {
            if (type === 'recover') { this.recovering.delete(typeId); return }
            if (type === 'discard' && !this.busy.has(typeId)) {
                this.store.remove(typeId)
                this.drafts.delete(typeId)
                this.recovering.delete(typeId)
                return
            }
            if (this.recovering.has(typeId)) return
            if (type === 'draft' || type === 'save') {
                if (entry?.id !== typeId || !Array.isArray(entry.slots) || !Number.isSafeInteger(version) ||
                    version < 1 || version < (this.versions.get(typeId) ?? 0)) return
                if (saved?.version === version && !isDeepStrictEqual(entry, saved.entry)) return
                if (!saved && this.versions.get(typeId) === version) return
                // A first keystroke may cross an incoming catalog refresh. Pin the visible base,
                // then require a match with the host before allowing any RPC.
                const displayed = (raw as TypeDraft).revision
                const revision = saved?.revision ?? (typeof displayed === 'string' ? displayed : this.base(typeId))
                this.remember({ typeId, version, entry, revision, pendingVersion: saved?.pendingVersion })
                if (type === 'draft') return
            } else if (type !== 'retry') return
            if (this.busy.has(typeId)) return
            await this.commit(typeId, type, type === 'save' ? (raw as { compile?: unknown }).compile : undefined)
        } catch (error) {
            this.status(typeId, error instanceof Error ? error.message : String(error), version)
        }
    }

    private base(typeId: string) {
        return Object.hasOwn(this.catalog.revisions, typeId) ? this.catalog.revisions[typeId] : 'new'
    }

    private async commit(typeId: string, method: 'save' | 'retry', compile?: unknown) {
        const draft = this.drafts.get(typeId)
        const retry = method === 'retry'
        if (this.endpoint !== this.deps.endpoint()) throw new Error('网关已切换，请重新打开类型编辑器。')
        const pending = this.catalog.pending.includes(typeId)
        const base = this.base(typeId)
        if (draft && draft.revision !== base) {
            this.publish({ type: 'status', typeId, version: draft.version, state: 'conflict',
                revision: base, pending, remote: this.catalog.config.types.find(t => t.id === typeId),
                message: '类型已由其他窗口更新，请核对后再编辑。本机草稿已保留。' })
            return
        }
        if (retry !== pending) throw new Error(pending ? '请先修复文件投影。' : '请重新载入文件状态。')
        const requestId = randomUUID()
        const generation = retry ? draft?.pendingVersion ?? 0 : draft!.version
        const revision = base
        this.busy.set(typeId, { saving: generation, retrying: retry })
        ++this.sequence
        try {
            let compileMessage: string | undefined
            if (compile !== undefined && !retry && draft) {
                const snapshot = this.catalog
                compileMessage = await recompileType({
                    entries: snapshot.config.types, instances: snapshot.instances ?? [],
                    workspace: JSON.stringify([this.endpoint, this.workspace]), storageDir: this.deps.storage.fsPath,
                    pending: snapshot.pending, diagnostics: snapshot.diagnostics ?? {},
                }, draft.entry, compile)
                const current = await fetchCatalog(this.deps, { workspace: this.workspace, endpoint: this.endpoint })
                if (this.disposed || this.active !== typeId || this.drafts.get(typeId) !== draft ||
                    this.catalog !== snapshot || !isDeepStrictEqual(current.revisions, snapshot.revisions) ||
                    !isDeepStrictEqual(current.pending, snapshot.pending) ||
                    !isDeepStrictEqual(current.diagnostics, snapshot.diagnostics) ||
                    !isDeepStrictEqual(current.instances, snapshot.instances)) {
                    throw new Error('编译期间类型、实例授权或当前草稿已变化。已保留草稿，请刷新后再编译。')
                }
            }
            const reply = await this.deps.call(method, {
                workspace: this.workspace, typeId, requestId, generation, revision,
                ...(!retry && { type: draft!.entry }),
            }) as Reply
            if (this.disposed) return
            if (reply?.workspace !== this.workspace || this.endpoint !== this.deps.endpoint() ||
                reply.typeId !== typeId || reply.requestId !== requestId || reply.generation !== generation ||
                !reply.revision || !Array.isArray(reply.config?.types) || !reply.revisions || !Array.isArray(reply.pending) ||
                !['saved', 'pending', 'conflict'].includes(reply.status)) {
                throw new Error('保存回执与请求不匹配，草稿已保留。')
            }
            const remote = reply.config.types.find(t => t.id === typeId)
            if (reply.status !== 'conflict' && (!remote || reply.revisions[typeId] !== reply.revision ||
                    reply.pending.includes(typeId) !== (reply.status === 'pending') ||
                    (retry && reply.revision !== revision))) {
                throw new Error('保存状态不一致，草稿已保留。')
            }
            // A pre-merge gateway may acknowledge a save while dropping or retaining a value constraint.
            if (remote && reply.status !== 'conflict' && draft && draft.version === generation) {
                const constraints = (slots: TypeDraft['entry']['slots']) =>
                    new Map(slots.filter(s => s.valueType !== undefined).map(s => [s.role, s.valueType]))
                if (!isDeepStrictEqual(constraints(remote.slots), constraints(draft.entry.slots))) {
                    throw new Error('回执中的字段类型与提交不一致，请核对网关版本和已保存内容。草稿已保留。')
                }
            }
            // Merge only the responding type. An earlier response for another ID may still be in flight.
            const list = this.catalog.config.types
            const entries = list.filter(t => t.id !== typeId)
            if (remote) entries.splice(list.some(e => e.id === typeId) ? list.findIndex(e => e.id === typeId) : entries.length, 0, remote)
            const remaining = this.catalog.pending.filter(id => id !== typeId)
            if (reply.pending.includes(typeId)) remaining.push(typeId)
            this.catalog = { ...this.catalog, config: { ...this.catalog.config, types: entries },
                revisions: { ...this.catalog.revisions, [typeId]: reply.revision }, pending: remaining }
            if (reply.status === 'conflict') {
                this.publish({ type: 'status', typeId, version: generation, state: 'conflict', remote,
                    revision: reply.revision, pending: reply.pending.includes(typeId),
                    message: reply.message ?? '已有其他更改，已保留本机输入。' })
                return
            }
            const current = this.drafts.get(typeId)
            if (current) {
                if (current.version === generation && reply.status === 'saved') {
                    this.store.remove(typeId)
                    this.drafts.delete(typeId)
                } else if (!retry || current.pendingVersion !== undefined) {
                    this.remember({ ...current, revision: reply.revision,
                        pendingVersion: reply.status === 'pending' ? generation : undefined })
                }
            }
            if (reply.status === 'pending') {
                this.publish({ type: 'status', typeId, version: generation, state: 'pending', revision: reply.revision,
                    message: reply.message ?? '语义已保存，文件待修复。' })
            } else this.publish({ type: 'saved', typeId, version: generation, entry: remote, revision: reply.revision,
                ...(compileMessage && { compileMessage }) })
            if (retry && !draft) this.publish({ type: 'catalog', ...this.data() })
            void Promise.resolve(this.deps.changed()).catch(() => this.status(typeId, '保存完成，目录刷新失败。'))
        } finally {
            this.busy.delete(typeId)
            ++this.sequence
        }
    }
}
