import type * as vscode from 'vscode'
import type {
    UniditBindingPolicy,
    UniditBindingRecord,
    UniditBindingStatus,
} from '@uni/gateway-client'
import type { UniditBindingManager } from './manager'
import { resolveBindingRange } from './rangeResolver'

function getVscode(): typeof vscode | undefined {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('vscode') as typeof vscode
    } catch {
        return undefined
    }
}

export interface CodeLensDescriptor {
    bindingId: string
    startLine: number
    endLine: number
    status: UniditBindingStatus
    policy: UniditBindingPolicy
    title: string
    command: string
    arguments: unknown[]
}

/**
 * Pure helper (unit-testable without `vscode` runtime) that builds CodeLens
 * descriptors for all active bindings matching ranges in `docText`.
 */
export function buildCodeLensDescriptors(
    bindings: readonly UniditBindingRecord[],
    docText: string,
): CodeLensDescriptor[] {
    const out: CodeLensDescriptor[] = []

    for (const binding of bindings) {
        if (binding.status === 'detached') continue
        const range = resolveBindingRange(docText, binding)
        if (!range) continue

        const push = (title: string, command: string, args: unknown[] = [binding.id]): void => {
            out.push({
                bindingId: binding.id,
                startLine: range.startLine,
                endLine: range.endLine,
                status: binding.status,
                policy: binding.policy,
                title,
                command,
                arguments: args,
            })
        }

        if (binding.status === 'pinned' || binding.policy === 'pinned') {
            push('UniDit: Pinned | Diff', 'unidit.diffBinding')
            push('Switch to Manual', 'unidit.pinBinding', [binding.id, 'one-way-manual'])
            continue
        }

        if (binding.status === 'stale' || binding.status === 'conflict') {
            const headline =
                binding.status === 'conflict'
                    ? 'UniDit: Conflict (both modified) | Sync'
                    : 'UniDit: Stale (upstream changed) | Sync'
            push(headline, 'unidit.syncBinding')
            if (binding.policy === 'two-way-lens') {
                push('Push Back', 'unidit.pushBackBinding')
            }
            push('Diff', 'unidit.diffBinding')
            push('Pin', 'unidit.pinBinding')
            push('Detach', 'unidit.detachBinding')
            continue
        }

        if (binding.policy === 'two-way-lens') {
            push('UniDit: Two-way Lens | Sync', 'unidit.syncBinding')
            push('Push Back', 'unidit.pushBackBinding')
            push('Diff', 'unidit.diffBinding')
            push('Pin', 'unidit.pinBinding')
            push('Detach', 'unidit.detachBinding')
            continue
        }

        push(`UniDit: Bound (${binding.policy}) | Check`, 'unidit.checkStale')
        push('Diff', 'unidit.diffBinding')
        push('Pin', 'unidit.pinBinding')
        push('Detach', 'unidit.detachBinding')
    }

    return out
}

export class UniditCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
    private readonly changeEmitter: vscode.EventEmitter<void>
    public readonly onDidChangeCodeLenses: vscode.Event<void>
    private readonly sub: vscode.Disposable

    constructor(private readonly manager: UniditBindingManager) {
        const vs = getVscode()
        if (!vs) {
            throw new Error('UniditCodeLensProvider requires VSCode runtime')
        }
        this.changeEmitter = new vs.EventEmitter<void>()
        this.onDidChangeCodeLenses = this.changeEmitter.event
        this.sub = this.manager.onDidChangeBindings(() => {
            this.changeEmitter.fire()
        })
    }

    public refresh(): void {
        this.changeEmitter.fire()
    }

    public provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
        const vs = getVscode()
        if (!vs) return []
        const bindings = this.manager.getBindingsForFile(document.uri.fsPath)
        if (bindings.length === 0) return []

        const descriptors = buildCodeLensDescriptors(bindings, document.getText())
        return descriptors.map(d => {
            const range = new vs.Range(d.startLine, 0, d.startLine, 0)
            return new vs.CodeLens(range, {
                title: d.title,
                command: d.command,
                arguments: d.arguments,
            })
        })
    }

    public dispose(): void {
        this.sub.dispose()
        this.changeEmitter.dispose()
    }
}
