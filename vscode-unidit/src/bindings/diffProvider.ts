import * as vscode from 'vscode'
import type { UniditBindingRecord } from '@uni/gateway-client'
import { checkStale, extract, exportSidecar, sync } from '../gateway'
import type { UniditBindingManager } from './manager'

export const UNIDIT_DIFF_SCHEME = 'unidit-diff'

export class UniditDiffProvider
    implements vscode.TextDocumentContentProvider, vscode.Disposable
{
    private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>()
    public readonly onDidChange = this.changeEmitter.event
    private readonly cache = new Map<string, string>()

    constructor(private readonly manager: UniditBindingManager) {}

    public buildUri(binding: UniditBindingRecord, side: 'snapshot' | 'live'): vscode.Uri {
        const ext = binding.dstSyntax || '.md'
        return vscode.Uri.parse(
            `${UNIDIT_DIFF_SCHEME}:/${encodeURIComponent(binding.id)}/${side}${ext}`,
        )
    }

    public provideTextDocumentContent(uri: vscode.Uri): string {
        return this.cache.get(uri.toString()) ?? ''
    }

    public async prepareDiff(binding: UniditBindingRecord): Promise<{
        leftUri: vscode.Uri
        rightUri: vscode.Uri
        title: string
    }> {
        let snapshotText = this.manager.getStaleEntry(binding.id)?.snapshotRenderedText
        let liveText = this.manager.getStaleEntry(binding.id)?.nextRenderedText

        try {
            const stale = await checkStale({ bindingId: binding.id })
            const entry = stale.entries.find(e => e.binding.id === binding.id)
            if (entry) {
                if (entry.snapshotRenderedText !== undefined) {
                    snapshotText = entry.snapshotRenderedText
                }
                if (entry.nextRenderedText !== undefined) {
                    liveText = entry.nextRenderedText
                }
            }
        } catch {
            // Best effort; fallback below
        }

        if (snapshotText === undefined) {
            try {
                const sidecar = await exportSidecar({
                    dstRelPath: binding.dstRelPath,
                    includeDetached: true,
                })
                const snap = sidecar.snapshots.find(s => s.bindingId === binding.id)
                if (snap) snapshotText = snap.renderedText
            } catch {
                // Ignore if unavailable
            }
        }

        if (liveText === undefined) {
            try {
                const dry = await sync({ bindingId: binding.id, dryRun: true })
                const item = dry.items.find(i => i.bindingId === binding.id)
                if (item?.nextText) liveText = item.nextText
            } catch {
                try {
                    const ext = await extract({
                        pointerId: binding.srcPointerId,
                        targetSyntax: binding.dstSyntax,
                        projection: binding.projection,
                        params: binding.projectionParams,
                    })
                    liveText = ext.projected?.fragment ?? ext.primitive.text
                } catch {
                    // Keep empty if unreachable
                }
            }
        }

        const leftUri = this.buildUri(binding, 'snapshot')
        const rightUri = this.buildUri(binding, 'live')

        this.cache.set(leftUri.toString(), snapshotText ?? '(snapshot unavailable)')
        this.cache.set(rightUri.toString(), liveText ?? snapshotText ?? '(live projection unavailable)')

        this.changeEmitter.fire(leftUri)
        this.changeEmitter.fire(rightUri)

        const targetLabel = binding.dstRelPath || binding.id
        return {
            leftUri,
            rightUri,
            title: `UniDit Diff: ${targetLabel} (Snapshot vs Live Upstream)`,
        }
    }

    public dispose(): void {
        this.cache.clear()
        this.changeEmitter.dispose()
    }
}
