import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { dirname, join } from 'node:path'

interface RecordOnDisk {
    version: string
    value: unknown
}

function load(file: string): RecordOnDisk | undefined {
    let text: string
    try {
        text = fs.readFileSync(file, 'utf8')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            // Windows reports a file blocking the directory as ENOENT, where Unix reports ENOTDIR.
            const parent = fs.lstatSync(dirname(file), { throwIfNoEntry: false })
            if (parent && !parent.isDirectory()) throw new Error('恢复草稿目录无效')
            return undefined
        }
        throw error
    }
    const data = JSON.parse(text)
    if (!data || typeof data.version !== 'string' || !data.version || !Object.hasOwn(data, 'value')) {
        throw new Error('恢复草稿格式无效')
    }
    return data
}

/** Link a complete snapshot into a free path without replacing another window's file. */
function linkIfFree(source: string, target: string): boolean {
    try {
        fs.linkSync(source, target)
        return true
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
        throw error
    }
}

/** Local crash recovery only. This class never opens or saves the original document. */
export class LocalDraft {
    private readonly dir: string
    private readonly file: string
    private version?: string

    constructor(storageDir: string, identity: string) {
        this.dir = join(storageDir, 'recovery-v1')
        this.file = join(this.dir, createHash('sha256').update(identity).digest('hex') + '.json')
    }

    read(): unknown | undefined {
        const record = load(this.file)
        this.version = record?.version
        return record?.value
    }

    private prepare(): void {
        fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
        const stat = fs.lstatSync(this.dir)
        if (!stat.isDirectory()) throw new Error('恢复草稿目录无效')
        if (process.platform !== 'win32' && (stat.mode & 0o077)) fs.chmodSync(this.dir, 0o700)
    }

    write(value: unknown): void {
        this.publish(value, true)
    }

    private publish(value: unknown, replace: boolean): boolean {
        const json = JSON.stringify(value)
        if (json === undefined) throw new Error('恢复草稿内容无法序列化')
        // An identical edit in a second window is still a different revision.
        const version = randomUUID()
        this.prepare()
        const tmp = join(this.dir, version + '.tmp')
        const fd = fs.openSync(tmp, 'wx', 0o600)
        let renamed = false
        try {
            try {
                fs.writeFileSync(fd, `{"version":"${version}","value":${json}}`)
            } finally {
                fs.closeSync(fd)
            }
            if (replace) {
                fs.renameSync(tmp, this.file)
                renamed = true
            } else if (!linkIfFree(tmp, this.file)) {
                return false
            }
            this.version = version
            return true
        } finally {
            if (!renamed) fs.rmSync(tmp, { force: true })
        }
    }

    clear(): void {
        if (!this.version || load(this.file)?.version !== this.version) return
        // Never unlink the shared path after a check. A competing writer may have
        // replaced it in between. Retire only the specific revision we observed.
        const retired = join(this.dir, randomUUID() + '.retiring')
        try {
            fs.renameSync(this.file, retired)
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
            throw error
        }
        let matches = false
        try {
            matches = load(retired)?.version === this.version
        } finally {
            if (!matches) linkIfFree(retired, this.file)
            fs.unlinkSync(retired)
        }
        this.version = undefined
    }

    moveTo(next: LocalDraft): boolean {
        if (!this.version) return false
        // Publish the snapshot we read, not a live path a concurrent writer can replace.
        const record = load(this.file)
        if (record?.version !== this.version || !next.publish(record.value, false)) return false
        this.clear()
        return true
    }
}
