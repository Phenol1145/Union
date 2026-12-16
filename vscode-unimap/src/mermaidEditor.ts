import * as path from 'path'
import * as vscode from 'vscode'
import { renderMermaidEditorHtml, type MermaidTemplateOption } from './mermaidHtml'
import {
    createWebviewEditSync,
    noteWebviewEdit,
    shouldPushTextToWebview,
    resetWebviewEditSync,
    type WebviewEditSync,
} from './mermaidSync'
import { MERMAID_STUDIO_SPECS } from '@uni/unimap-engine/sdk'

/**
 * `.mmd` / `.mermaid` Mermaid 实时文本编辑器（CustomTextEditor，仿官方 mermaid.live 双栏布局）
 *
 * - 左栏源码 ↔ 右栏实时预览全部在 webview 内完成（media/mermaid/mermaid.min.js 离线渲染）
 * - 源码变更（防抖 edit 消息）经 WorkspaceEdit 回写 TextDocument，
 *   回声防护采用 knownWebviewTexts 集合 + 编辑序列号双重校验（mermaidSync.ts）：
 *   webview 自身发出的编辑绝不回推 setText，彻底杜绝吞字与光标跳跃；
 *   外部 / undo / redo 变更经 onDidChangeTextDocument 推送 setText 回填源码栏
 * - 保存走 TextDocument.save()（unimap-vault: FileSystemProvider → gateway vault.writeText）
 * - 严格专用于 `.mmd` / `.mermaid`，仅支持切至原生纯文本编辑器，不混入 `.um` 图形画布
 */

interface MmdEditorMessage {
    __mmdEditor?: boolean
    type?: 'edit' | 'save' | 'exportSvg' | 'openAsPlainText' | 'ready'
    text?: string
    svg?: string
    seq?: number
}

/** 引擎 23 种图型规格 → webview 模板载荷 */
function studioTemplates(): MermaidTemplateOption[] {
    return MERMAID_STUDIO_SPECS.map(spec => ({
        kind: spec.kind,
        displayName: spec.displayName,
        family: spec.family,
        familyLabel: spec.familyLabel,
        starterDsl: spec.starterDsl,
    }))
}

interface OpenMermaidInstance {
    document: vscode.TextDocument
    webview: vscode.Webview
    editSync: WebviewEditSync
}

export class MermaidEditorProvider implements vscode.CustomTextEditorProvider {
    private readonly openInstances = new Map<string, Set<OpenMermaidInstance>>()

    constructor(private readonly extensionUri: vscode.Uri) {}

    /**
     * 宿主内同客户端（如图形画布 unimap.editor）保存同一文件后调用：
     * 清空回声集合（避免画布回退到历史文本时被误吞），并在未脏时推送最新文本到双栏编辑器。
     */
    public notifyExternalHostSave(uri: vscode.Uri, freshText?: string): void {
        const set = this.openInstances.get(uri.toString())
        if (!set || set.size === 0) return
        for (const inst of set) {
            if (!inst.document.isDirty) {
                resetWebviewEditSync(inst.editSync)
                if (typeof freshText === 'string') {
                    void inst.webview.postMessage({ __mmdEditor: true, type: 'setText', text: freshText })
                }
            }
        }
    }

    public resolveCustomTextEditor(
        document: vscode.TextDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken,
    ): void {
        const fileName = path.basename(document.uri.path || document.uri.fsPath || 'diagram.mmd')
        const webview = webviewPanel.webview
        const mediaRoot = vscode.Uri.joinPath(this.extensionUri, 'media')

        webview.options = {
            enableScripts: true,
            localResourceRoots: [mediaRoot],
        }

        webview.html = renderMermaidEditorHtml({
            title: fileName,
            fileName,
            initialText: document.getText(),
            cspSource: webview.cspSource,
            mermaidScriptSrc: webview
                .asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'mermaid', 'mermaid.min.js'))
                .toString(),
            nonce: MermaidEditorProvider.nonce(),
            templates: studioTemplates(),
        })

        /** 回声防护状态机（echo guard：webview 自身编辑触发的 onDidChangeTextDocument 不回推） */
        const editSync = createWebviewEditSync()
        const uriKey = document.uri.toString()
        const instance: OpenMermaidInstance = { document, webview, editSync }
        let bucket = this.openInstances.get(uriKey)
        if (!bucket) {
            bucket = new Set()
            this.openInstances.set(uriKey, bucket)
        }
        bucket.add(instance)

        let disposed = false
        let editChain: Promise<void> = Promise.resolve()
        const disposables: vscode.Disposable[] = []

        const applyWebviewText = (text: string, seq?: number): Promise<void> => {
            editChain = editChain.then(async () => {
                if (disposed) return
                if (typeof seq === 'number' && !noteWebviewEdit(editSync, text, seq)) return
                if (text === document.getText()) return
                noteWebviewEdit(editSync, text)
                const fullRange = new vscode.Range(
                    document.positionAt(0),
                    document.positionAt(document.getText().length),
                )
                const edit = new vscode.WorkspaceEdit()
                edit.replace(document.uri, fullRange, text)
                await vscode.workspace.applyEdit(edit)
            })
            return editChain
        }

        const flushEdit = async (msg?: MmdEditorMessage): Promise<void> => {
            if (msg && typeof msg.text === 'string') {
                await applyWebviewText(msg.text, msg.seq)
                return
            }
            await editChain
        }

        disposables.push(
            webview.onDidReceiveMessage(async (msg: MmdEditorMessage | undefined) => {
                if (!msg || msg.__mmdEditor !== true) return
                if (msg.type === 'edit') {
                    await applyWebviewText(String(msg.text ?? ''), msg.seq)
                    return
                }
                try {
                    await this.handleMessage(document, webviewPanel, msg, () => flushEdit(msg))
                } catch (err) {
                    const message = err instanceof Error ? err.message : String(err)
                    void vscode.window.showErrorMessage(`Mermaid 编辑器：${message}`)
                }
            }),
        )

        disposables.push(
            vscode.workspace.onDidChangeTextDocument(event => {
                if (disposed) return
                if (event.document.uri.toString() !== document.uri.toString()) return
                const next = event.document.getText()
                if (!shouldPushTextToWebview(editSync, next)) return
                void webview.postMessage({ __mmdEditor: true, type: 'setText', text: next })
            }),
        )

        disposables.push(
            webviewPanel.onDidDispose(() => {
                disposed = true
                const set = this.openInstances.get(uriKey)
                if (set) {
                    set.delete(instance)
                    if (set.size === 0) this.openInstances.delete(uriKey)
                }
                resetWebviewEditSync(editSync)
                for (const d of disposables) d.dispose()
            }),
        )
    }

    private async handleMessage(
        document: vscode.TextDocument,
        _webviewPanel: vscode.WebviewPanel,
        msg: MmdEditorMessage,
        flushEdit: () => Promise<void>,
    ): Promise<void> {
        switch (msg.type) {
            case 'save': {
                await flushEdit()
                await document.save()
                break
            }
            case 'exportSvg': {
                const svg = String(msg.svg ?? '')
                if (!svg) return
                const base = path.basename(document.uri.path || document.uri.fsPath || 'diagram.mmd')
                const defaultName = `${base.replace(/\.(mmd|mermaid)$/i, '')}.svg`
                const target = await vscode.window.showSaveDialog({
                    defaultUri: vscode.Uri.file(defaultName),
                    filters: { 'SVG 矢量图': ['svg'] },
                })
                if (!target) return
                await vscode.workspace.fs.writeFile(target, Buffer.from(svg, 'utf8'))
                void vscode.window.showInformationMessage(`已导出 SVG：${path.basename(target.fsPath)}`)
                break
            }
            case 'openAsPlainText': {
                // 切至 VSCode 原生纯文本编辑器（Mermaid 语法高亮）
                await flushEdit()
                await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default')
                const opened = vscode.window.activeTextEditor
                if (opened && opened.document.uri.toString() === document.uri.toString()) {
                    if (opened.document.languageId !== 'mermaid') {
                        try {
                            await vscode.languages.setTextDocumentLanguage(opened.document, 'mermaid')
                        } catch {
                            // 容错：语言设置失败时保持纯文本展示
                        }
                    }
                }
                break
            }
            case 'ready':
            default:
                break
        }
    }

    private static nonce(): string {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
        let text = ''
        for (let i = 0; i < 32; i++) {
            text += chars.charAt(Math.floor(Math.random() * chars.length))
        }
        return text
    }
}

/** 注册 Mermaid 实时文本编辑器（customEditors viewType: unimap.mermaidEditor，统一文本编辑前端） */
export function registerMermaidEditorProvider(
    context: vscode.ExtensionContext,
    provider: MermaidEditorProvider = new MermaidEditorProvider(context.extensionUri),
): vscode.Disposable {
    return vscode.window.registerCustomEditorProvider(
        'unimap.mermaidEditor',
        provider,
        { webviewOptions: { retainContextWhenHidden: true } },
    )
}
