import { LocalDraft } from './localDraft'
import type { UmFile } from '@uni/unimap-engine/codec'

type Document = UmFile['document']

function valid(doc: unknown): doc is Document {
    if (!doc || typeof doc !== 'object') return false
    const value = doc as Partial<Document> & { root?: { children?: unknown[] } }
    return typeof value.id === 'string' && (Array.isArray(value.root?.children) ||
        value.type === 'flowchart' || value.type === 'diagram')
}

// updatedAt is assigned at the start of a write, after the draft was captured.
function key(doc: Document): string {
    return JSON.stringify({ ...doc, updatedAt: 0 })
}

/** Keep recovery separate from the file. A stale write must not remove a newer draft. */
export class CanvasRecovery {
    private storage: LocalDraft
    private latest?: string

    constructor(private readonly forPath: (file: string) => LocalDraft, file: string) {
        this.storage = forPath(file)
    }

    load(): Document | undefined {
        const doc = this.storage.read()
        if (doc === undefined) return
        if (!valid(doc)) throw new Error('Invalid draft document')
        this.latest = key(doc)
        return doc
    }

    update(doc: unknown): void {
        if (doc === null) {
            if (this.latest !== undefined) this.storage.clear()
            this.latest = undefined
            return
        }
        if (!valid(doc)) throw new Error('Invalid draft document')
        const next = key(doc)
        if (next === this.latest) return
        this.storage.write(doc)
        this.latest = next
    }

    saved(doc: unknown): void {
        if (this.latest && valid(doc) && this.latest === key(doc)) this.update(null)
    }

    rename(file: string): void {
        const next = this.forPath(file)
        if (this.latest && !this.storage.moveTo(next)) throw new Error('Draft could not be moved')
        this.storage = next
    }
}
