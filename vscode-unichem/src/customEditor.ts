import * as path from 'path'
import * as vscode from 'vscode'
import { chemGateway } from './gateway'
import { renderViewerHtml } from './viewerHtml'
import {
    DEFAULT_BOND_FACTOR,
    DEFAULT_BOUNDARY,
    handleViewerWebviewMessage,
    inferFormatFromFileName,
    type IncomingViewerMessage,
} from './viewerPanel'
import type { ChemStructure, ViewerStatePayload } from './types'

export const STRUCTURE_EDITOR_VIEW_TYPE = 'unichem.structureEditor'

export class UniChemCustomEditorProvider implements vscode.CustomTextEditorProvider {
    private activeStructure: ChemStructure | null = null
    private activeFileName: string | undefined

    public getActiveStructure(): { structure: ChemStructure; fileName?: string } | null {
        if (!this.activeStructure) return null
        return { structure: this.activeStructure, fileName: this.activeFileName }
    }

    public async resolveCustomTextEditor(
        document: vscode.TextDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken,
    ): Promise<void> {
        webviewPanel.webview.options = {
            enableScripts: true,
        }

        const fileName = path.basename(document.uri.fsPath || document.fileName)
        const format = inferFormatFromFileName(fileName)

        let state: ViewerStatePayload = {
            title: fileName,
            sourceKind: 'file',
            filePath: document.uri.fsPath,
            fileName,
            canSave: true,
            structure: null,
            analysis: null,
            boundary: { ...DEFAULT_BOUNDARY },
            bondFactor: DEFAULT_BOND_FACTOR,
            planes: [],
            error: null,
        }

        let suppressDocChange = false

        const parseDocument = async (): Promise<void> => {
            try {
                const res = await chemGateway().parse({
                    fileName,
                    content: document.getText(),
                    format,
                    boundary: state.boundary,
                    bondFactor: state.bondFactor,
                    planes: state.planes,
                })
                state = {
                    ...state,
                    structure: res.structure,
                    analysis: res.analysis,
                    error: null,
                }
                if (webviewPanel.active) {
                    this.activeStructure = res.structure
                    this.activeFileName = fileName
                }
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err)
                state = {
                    ...state,
                    error: `解析 ${fileName} 失败：${message}`,
                }
            }
        }

        const saveToDocument = async (structure: ChemStructure): Promise<void> => {
            const emitted = await chemGateway().emit({ structure, format })
            const fullRange = new vscode.Range(
                document.positionAt(0),
                document.positionAt(document.getText().length),
            )
            const edit = new vscode.WorkspaceEdit()
            edit.replace(document.uri, fullRange, emitted.content)
            suppressDocChange = true
            try {
                await vscode.workspace.applyEdit(edit)
                await document.save()
                void vscode.window.showInformationMessage(`UniChem：已保存写回 ${fileName}`)
            } finally {
                suppressDocChange = false
            }
        }

        // CRITICAL: Attach message listener BEFORE setting webview.html
        const msgDisp = webviewPanel.webview.onDidReceiveMessage((msg: IncomingViewerMessage) => {
            void handleViewerWebviewMessage(
                msg,
                () => state,
                (next) => {
                    state = next
                    if (webviewPanel.active && next.structure) {
                        this.activeStructure = next.structure
                        this.activeFileName = fileName
                    }
                },
                webviewPanel.webview,
                saveToDocument,
            )
        })

        const viewStateDisp = webviewPanel.onDidChangeViewState(() => {
            if (webviewPanel.active && state.structure) {
                this.activeStructure = state.structure
                this.activeFileName = fileName
            }
        })

        const docChangeDisp = vscode.workspace.onDidChangeTextDocument((ev) => {
            if (suppressDocChange) return
            if (ev.document.uri.toString() !== document.uri.toString()) return
            void parseDocument().then(() => {
                void webviewPanel.webview.postMessage({ type: 'state', state })
            })
        })

        webviewPanel.onDidDispose(() => {
            msgDisp.dispose()
            viewStateDisp.dispose()
            docChangeDisp.dispose()
        })

        await parseDocument()
        webviewPanel.webview.html = renderViewerHtml(state)
    }
}
