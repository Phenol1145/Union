import * as path from 'path'
import * as vscode from 'vscode'
import { chemGateway } from './gateway'
import { renderViewerHtml } from './viewerHtml'
import type {
    ChemBoundary,
    ChemDisplayAtom,
    ChemFileFormat,
    ChemLatticePlaneSpec,
    ChemStructure,
    ViewerStatePayload,
} from './types'

export const WORKBENCH_VIEW_TYPE = 'unichem.workbench'
const WORKBENCH_PAGE_ID = 'unichem.workbench'

export const DEFAULT_BOUNDARY: ChemBoundary = {
    xMin: -0.05,
    xMax: 1.05,
    yMin: -0.05,
    yMax: 1.05,
    zMin: -0.05,
    zMax: 1.05,
}

export const DEFAULT_BOND_FACTOR = 1.15

export interface IncomingViewerMessage {
    type: string
    structure?: ChemStructure
    boundary?: ChemBoundary
    bondFactor?: number
    planes?: ChemLatticePlaneSpec[]
    atomIndices?: number[]
    displayAtoms?: ChemDisplayAtom[]
    usePbc?: boolean
    na?: number
    nb?: number
    nc?: number
    format?: ChemFileFormat
}

export function inferFormatFromFileName(fileName: string): ChemFileFormat {
    const base = path.basename(fileName).toLowerCase()
    if (base === 'poscar' || base === 'contcar' || base.endsWith('.vasp')) return 'poscar'
    if (base.endsWith('.xyz')) return 'xyz'
    return 'cif'
}

/**
 * Shared export helper used by both webview button and command palette.
 */
export async function exportStructureToFile(
    structure: ChemStructure,
    format: ChemFileFormat,
    suggestedBaseName?: string,
): Promise<void> {
    const gw = chemGateway()
    const emitted = await gw.emit({ structure, format })
    const ext = emitted.suggestedExt || (format === 'poscar' ? '.vasp' : `.${format}`)
    const cleanExt = ext.startsWith('.') ? ext : `.${ext}`
    const base = (suggestedBaseName || structure.formula || structure.name || 'structure')
        .replace(/[^A-Za-z0-9._-]/g, '_')
    const defaultFileName = format === 'poscar' && !base.endsWith('.vasp')
        ? `${base}${cleanExt}`
        : `${base.replace(/\.[^.]+$/, '')}${cleanExt}`

    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri
    const defaultUri = workspaceRoot
        ? vscode.Uri.joinPath(workspaceRoot, defaultFileName)
        : undefined

    const saveUri = await vscode.window.showSaveDialog({
        defaultUri,
        saveLabel: `导出为 ${format.toUpperCase()}`,
        filters:
            format === 'cif'
                ? { 'CIF Files': ['cif'] }
                : format === 'poscar'
                  ? { 'VASP POSCAR': ['vasp', 'POSCAR'] }
                  : { 'XYZ Files': ['xyz'] },
    })
    if (!saveUri) return

    await vscode.workspace.fs.writeFile(saveUri, Buffer.from(emitted.content, 'utf8'))
    void vscode.window.showInformationMessage(`UniChem：已导出结构至 ${path.basename(saveUri.fsPath)}`)
}

/**
 * Shared RPC message dispatcher for both standalone WebviewPanel and CustomTextEditorProvider.
 */
export async function handleViewerWebviewMessage(
    msg: IncomingViewerMessage,
    getState: () => ViewerStatePayload,
    setState: (next: ViewerStatePayload) => void,
    webview: vscode.Webview,
    onSaveToDocument?: (structure: ChemStructure) => Promise<void>,
): Promise<void> {
    if (!msg || typeof msg.type !== 'string') return
    const gw = chemGateway()
    const current = getState()

    try {
        switch (msg.type) {
            case 'ready': {
                void webview.postMessage({ type: 'state', state: getState() })
                return
            }
            case 'analyze': {
                const structure = msg.structure ?? current.structure
                if (!structure) return
                const boundary = msg.boundary ?? current.boundary
                const bondFactor = Number.isFinite(msg.bondFactor) ? Number(msg.bondFactor) : current.bondFactor
                const planes = Array.isArray(msg.planes) ? msg.planes : current.planes
                const res = await gw.analyze({
                    structure,
                    boundary,
                    bondFactor,
                    planes,
                    xrdWavelength: 1.5406,
                    xrdTwoThetaMax: 80,
                })
                const next: ViewerStatePayload = {
                    ...current,
                    structure,
                    analysis: res.analysis,
                    boundary,
                    bondFactor,
                    planes,
                    error: null,
                }
                setState(next)
                void webview.postMessage({ type: 'state', state: next })
                return
            }
            case 'measure': {
                const structure = current.structure
                if (!structure || !Array.isArray(msg.atomIndices) || msg.atomIndices.length === 0) return
                const res = await gw.measure({
                    structure,
                    atomIndices: msg.atomIndices,
                    displayAtoms: msg.displayAtoms ?? current.analysis?.displayAtoms,
                    usePbc: msg.usePbc !== false,
                })
                if (res?.measurement) {
                    void webview.postMessage({ type: 'measurement', measurement: res.measurement })
                }
                return
            }
            case 'supercell': {
                const structure = msg.structure ?? current.structure
                if (!structure) return
                const na = Math.max(1, Math.min(5, Math.round(msg.na ?? 1)))
                const nb = Math.max(1, Math.min(5, Math.round(msg.nb ?? 1)))
                const nc = Math.max(1, Math.min(5, Math.round(msg.nc ?? 1)))
                const boundary = msg.boundary ?? current.boundary
                const bondFactor = Number.isFinite(msg.bondFactor) ? Number(msg.bondFactor) : current.bondFactor
                const res = await gw.transformSupercell({
                    structure,
                    na,
                    nb,
                    nc,
                    boundary,
                    bondFactor,
                })
                const next: ViewerStatePayload = {
                    ...current,
                    structure: res.structure,
                    analysis: res.analysis,
                    boundary,
                    bondFactor,
                    error: null,
                }
                setState(next)
                void webview.postMessage({ type: 'state', state: next })
                return
            }
            case 'exportStructure': {
                const structure = msg.structure ?? current.structure
                if (!structure) return
                const format: ChemFileFormat =
                    msg.format === 'poscar' || msg.format === 'xyz' ? msg.format : 'cif'
                await exportStructureToFile(structure, format, current.fileName || current.sourceId)
                return
            }
            case 'saveFile': {
                const structure = msg.structure ?? current.structure
                if (!structure || !onSaveToDocument) return
                await onSaveToDocument(structure)
                return
            }
            default:
                return
        }
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        void webview.postMessage({ type: 'error', message })
    }
}

export class UniChemWorkbenchPanel implements vscode.Disposable {
    private panel: vscode.WebviewPanel | null = null
    private state: ViewerStatePayload = {
        title: 'UniChem 3D 晶体工作台',
        sourceKind: 'untitled',
        canSave: false,
        structure: null,
        analysis: null,
        boundary: { ...DEFAULT_BOUNDARY },
        bondFactor: DEFAULT_BOND_FACTOR,
        planes: [],
        error: null,
    }

    public getCurrentStructure(): ChemStructure | null {
        return this.state.structure
    }

    public getCurrentFileName(): string | undefined {
        return this.state.fileName || this.state.sourceId
    }

    public async openSample(sampleId = 'srtio3'): Promise<void> {
        const gw = chemGateway()
        let nextState: ViewerStatePayload
        try {
            const res = await gw.samplesGet({ id: sampleId })
            const title = `UniChem: ${res.structure?.name || res.structure?.formula || sampleId}`
            nextState = {
                title,
                sourceKind: 'sample',
                sourceId: sampleId,
                canSave: false,
                structure: res.structure,
                analysis: res.analysis,
                boundary: { ...DEFAULT_BOUNDARY },
                bondFactor: DEFAULT_BOND_FACTOR,
                planes: [],
                error: null,
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            nextState = {
                ...this.state,
                title: `UniChem: ${sampleId}`,
                sourceKind: 'sample',
                sourceId: sampleId,
                canSave: false,
                error: `加载示例晶体失败：${message}`,
            }
        }

        this.state = nextState
        this.ensurePanel()
    }

    public async openLocalFile(uri: vscode.Uri): Promise<void> {
        const bytes = await vscode.workspace.fs.readFile(uri)
        const content = Buffer.from(bytes).toString('utf8')
        const fileName = path.basename(uri.fsPath)
        const format = inferFormatFromFileName(fileName)
        const gw = chemGateway()

        let nextState: ViewerStatePayload
        try {
            const res = await gw.parse({
                fileName,
                content,
                format,
                boundary: { ...DEFAULT_BOUNDARY },
                bondFactor: DEFAULT_BOND_FACTOR,
                planes: [],
            })
            nextState = {
                title: `UniChem: ${fileName}`,
                sourceKind: 'file',
                filePath: uri.fsPath,
                fileName,
                canSave: true,
                structure: res.structure,
                analysis: res.analysis,
                boundary: { ...DEFAULT_BOUNDARY },
                bondFactor: DEFAULT_BOND_FACTOR,
                planes: [],
                error: null,
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            nextState = {
                ...this.state,
                title: `UniChem: ${fileName}`,
                sourceKind: 'file',
                filePath: uri.fsPath,
                fileName,
                canSave: false,
                error: `解析晶体文件失败：${message}`,
            }
        }

        this.state = nextState
        this.ensurePanel()
    }

    private ensurePanel(): void {
        if (this.panel) {
            this.panel.title = this.state.title
            this.panel.reveal(this.panel.viewColumn ?? vscode.ViewColumn.One)
            void this.panel.webview.postMessage({ type: 'state', state: this.state })
            this.registerPage()
            return
        }

        const panel = vscode.window.createWebviewPanel(
            WORKBENCH_VIEW_TYPE,
            this.state.title,
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
            },
        )
        this.panel = panel

        // CRITICAL: Attach message listener BEFORE setting webview.html
        panel.webview.onDidReceiveMessage((msg: IncomingViewerMessage) => {
            void handleViewerWebviewMessage(
                msg,
                () => this.state,
                (next) => {
                    this.state = next
                },
                panel.webview,
                this.state.filePath ? (structure) => this.saveToFilePath(structure) : undefined,
            )
        })

        panel.onDidDispose(() => {
            if (this.panel === panel) {
                this.panel = null
            }
            this.unregisterPage()
        })

        panel.webview.html = renderViewerHtml(this.state)
        this.registerPage()
    }

    private async saveToFilePath(structure: ChemStructure): Promise<void> {
        if (!this.state.filePath) return
        const format = inferFormatFromFileName(this.state.filePath)
        const emitted = await chemGateway().emit({ structure, format })
        await vscode.workspace.fs.writeFile(
            vscode.Uri.file(this.state.filePath),
            Buffer.from(emitted.content, 'utf8'),
        )
        void vscode.window.showInformationMessage(
            `UniChem：已写回 ${path.basename(this.state.filePath)}`,
        )
    }

    private registerPage(): void {
        void chemGateway().registerPage({
            id: WORKBENCH_PAGE_ID,
            plugin: 'unichem',
            viewType: WORKBENCH_VIEW_TYPE,
            command: 'unichem.openWorkbench',
            args: [this.state.sourceId || 'srtio3'],
            title: this.state.title,
        })
    }

    private unregisterPage(): void {
        void chemGateway().unregisterPage(WORKBENCH_PAGE_ID)
    }

    public dispose(): void {
        if (this.panel) {
            const p = this.panel
            this.panel = null
            p.dispose()
        }
        this.unregisterPage()
    }
}
