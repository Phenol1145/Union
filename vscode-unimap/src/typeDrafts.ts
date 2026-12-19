import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { UnionTypeSchema } from './volFs'

export interface TypeDraft {
    typeId: string
    version: number
    entry: UnionTypeSchema
    revision: string
    pendingVersion?: number
}

const digest = (key: string) => createHash('sha256').update(key).digest('hex')

/** One local recovery file per workspace and stable type ID. Never use a type ID as a path. */
export class TypeDrafts {
    private readonly dir: string
    private readonly seen = new Map<string, string>()

    constructor(storage: { scheme: string; fsPath: string }, endpoint: string, workspace: string) {
        if (!storage || !['file', 'vscode-userdata'].includes(storage.scheme) || !path.isAbsolute(storage.fsPath)) {
            throw new Error('当前宿主没有可用的本机草稿目录。')
        }
        const scope = digest(JSON.stringify([endpoint, workspace]))
        this.dir = path.join(storage.fsPath, 'type-drafts-v1', scope)
    }

    load(): Map<string, TypeDraft> {
        const drafts = new Map<string, TypeDraft>()
        if (!fs.existsSync(this.dir)) return drafts
        for (const name of fs.readdirSync(this.dir)) {
            if (!/^[0-9a-f]{64}\.json$/.test(name)) continue
            const file = path.join(this.dir, name)
            if (!fs.lstatSync(file).isFile()) throw new Error('草稿目录包含无效文件。')
            const bytes = fs.readFileSync(file, 'utf8')
            const draft: TypeDraft = JSON.parse(bytes)
            if (!draft?.typeId || this.file(draft.typeId) !== file || draft.entry?.id !== draft.typeId ||
                !Array.isArray(draft.entry.slots) || !Number.isSafeInteger(draft.version) ||
                draft.version < 1 || typeof draft.revision !== 'string') throw new Error('本机草稿已损坏，原件已保留。')
            this.seen.set(draft.typeId, digest(bytes))
            drafts.set(draft.typeId, draft)
        }
        return drafts
    }

    private file(id: string) { return path.join(this.dir, digest(id) + '.json') }

    /** Another window may have saved or recovered this type while this panel was hidden. */
    private check(id: string): string {
        const file = this.file(id)
        const stat = fs.lstatSync(file, { throwIfNoEntry: false })
        if ((stat && !stat.isFile()) || this.seen.get(id) !== (stat && digest(fs.readFileSync(file, 'utf8')))) {
            throw new Error('另一个窗口修改了本机草稿，请保留当前输入并重新核对。')
        }
        return file
    }

    /** Publish a non-empty directory in one rename. A crashed host leaves its PID and nonce. */
    private exclusive(id: string, action: (file: string) => void): void {
        fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
        const lock = this.file(id) + '.lock'
        const owner = process.pid + '-' + randomUUID()
        let held = lock + '.' + owner
        fs.mkdirSync(held, { mode: 0o700 })
        fs.writeFileSync(path.join(held, owner), '', { flag: 'wx', mode: 0o600 })
        try {
            try { fs.renameSync(held, lock) }
            catch (error) {
                if (!fs.lstatSync(lock, { throwIfNoEntry: false })?.isDirectory()) throw error
                const markers = fs.readdirSync(lock)
                const pid = markers.length === 1 && /^([1-9]\d*)-[\w-]+$/.exec(markers[0])
                if (!pid || !ownerExited(Number(pid[1]))) {
                    throw new Error('另一个窗口正在更新草稿，请稍后重试。')
                }
                // Only the marker we inspected may be removed. A new owner has a distinct nonce.
                fs.unlinkSync(path.join(lock, markers[0]))
                try { fs.rmdirSync(lock) } catch { /* a new writer may already own this directory */ }
                fs.renameSync(held, lock)
            }
            held = lock
            action(this.check(id))
        } finally {
            fs.unlinkSync(path.join(held, owner))
            try { fs.rmdirSync(held) } catch { /* never remove a new owner's files */ }
        }
    }

    put(draft: TypeDraft): void {
        this.exclusive(draft.typeId, file => {
            const tmp = file + '.' + randomUUID()
            const bytes = JSON.stringify(draft)
            fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 })
            try {
                fs.renameSync(tmp, file)
                this.seen.set(draft.typeId, digest(bytes))
            } finally {
                if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
            }
        })
    }

    remove(id: string): void {
        this.exclusive(id, file => {
            if (this.seen.has(id)) fs.unlinkSync(file)
            this.seen.delete(id)
        })
    }
}

// Signal 0 checks process existence without delivering a signal. Permission errors are inconclusive.
function ownerExited(pid: number): boolean {
    try { process.kill(pid, 0); return false }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' }
}
