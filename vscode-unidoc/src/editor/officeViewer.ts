import * as vscode from 'vscode'
import * as path from 'path'
import * as crypto from 'node:crypto'
import { parseOfficeBuffer } from '../office/officeDispatcher'
import { OfficeDocumentModel } from '../office/types'
import { VaultManager } from '../core/vaultWatcher'
import {
    SAVE_SUCCESS_MESSAGE,
    atomicWriteFile,
    buildFullDocumentHtml,
    buildPresentationPayload,
    buildSpreadsheetPayload,
    canEditInPage,
    normalizeEditedSheets,
    normalizeEditedSlides,
    resolveSaveStrategy,
    tempHtmlFileNameFor
} from '../office/officeEditing'
import { launchInLibreOffice, resolveSofficePath } from '../office/libreOfficeLaunch'
import { isWatchingOfficeFile, unwatchOfficeFile, watchOfficeFileForExternalEdits } from '../office/officeHotReload'
import {
    indexDocumentPointersViaGateway,
    inspectOfficeFile,
    libreOfficeBackendMode,
    officeConvert,
    parseDocumentViaGateway,
    sofficePathFromConfig
} from '../office/datasetBridge'
import {
    ActiveCellInfo,
    OfficeActiveSessionState,
    OfficeToolbarCommand,
    ThumbnailEntry,
    buildDocumentLayout,
    buildDocumentThumbnails,
    buildPresentationThumbnails,
    buildSpreadsheetThumbnails,
    clampThumbnailIndex
} from '../views/thumbnailModel'
import { OfficeSessionController, OfficeSessionHub } from './officeSessionHub'

interface ViewerSession {
    reloadFromDisk: (notify: boolean) => Promise<void>
}

function colToAddressLetter(col: number): string {
    let n = Math.max(0, Math.trunc(col))
    let label = ''
    while (n >= 0) {
        label = String.fromCharCode(65 + (n % 26)) + label
        n = Math.floor(n / 26) - 1
    }
    return label
}

function buildThumbnailsForModel(model: OfficeDocumentModel): ThumbnailEntry[] {
    if (model.type === 'spreadsheet') return buildSpreadsheetThumbnails(model)
    if (model.type === 'presentation') return buildPresentationThumbnails(model)
    return buildDocumentThumbnails(model)
}

function initialActiveCellForModel(model: OfficeDocumentModel): ActiveCellInfo | undefined {
    if (model.type !== 'spreadsheet') return undefined
    const sheet = model.sheets[0]
    const value = sheet?.rows?.[0]?.[0] ?? ''
    return {
        sheetIndex: 0,
        sheetName: sheet?.name || 'Sheet1',
        row: 0,
        col: 0,
        address: 'A1',
        value
    }
}

/**
 * UniOffice 办公查看与编辑中枢（unidoc.officeViewer）
 *
 * 双轨编辑与无干扰视图：
 * - 主编辑器仅保留干净的文档/表格/幻灯片画布与高保真预览覆盖层；
 * - 全部操作按钮、格式工具、模式切换与公式栏托管至 Sidebar（unidoc.toolbar）；
 * - 页面/工作表/幻灯片缩略导航托管至 BottomPanel（unidoc.bottomThumbnails）；
 * - A 轨支持 docx/odt/xlsx/ods/csv/pptx/odp 页面内直接编辑与原子写回；
 * - B 轨拉起 LibreOffice GUI 编辑并通过 FileSystemWatcher 热重载。
 */
export class OfficeViewerProvider implements vscode.CustomEditorProvider {
    public static readonly viewType = 'unidoc.officeViewer'

    /** 已打开查看器会话注册表（命令侧热重载寻址） */
    private static readonly sessions = new Map<string, ViewerSession>()

    constructor(private readonly context: vscode.ExtensionContext) {}

    /**
     * 页面内编辑直接写盘（原子替换），不经 VSCode 脏文档模型；
     * 以下 backup/save 钩子为 CustomEditorProvider 接口所需，实际不会被触发。
     */
    public readonly onDidChangeCustomDocument: vscode.Event<vscode.CustomDocumentEditEvent> = () => ({ dispose: () => {} })

    public async saveCustomDocument(): Promise<void> {}

    public async saveCustomDocumentAs(): Promise<void> {}

    public async revertCustomDocument(): Promise<void> {}

    public async backupCustomDocument(): Promise<vscode.CustomDocumentBackup> {
        return { id: 'unidoc-office-viewer', delete: () => {} }
    }

    public static register(context: vscode.ExtensionContext): vscode.Disposable {
        const provider = new OfficeViewerProvider(context)
        return vscode.window.registerCustomEditorProvider(OfficeViewerProvider.viewType, provider, {
            webviewOptions: {
                retainContextWhenHidden: true
            },
            supportsMultipleEditorsPerDocument: false
        })
    }

    /** LibreOffice 桌面端保存后热重载已打开的查看器（无会话则忽略） */
    public static notifyExternalEdit(fsPath: string): void {
        OfficeViewerProvider.sessions.get(fsPath)?.reloadFromDisk(true)
    }

    public async openCustomDocument(
        uri: vscode.Uri,
        _openContext: vscode.CustomDocumentOpenContext,
        _token: vscode.CancellationToken
    ): Promise<vscode.CustomDocument> {
        return {
            uri,
            dispose: () => {}
        }
    }

    public async resolveCustomEditor(
        document: vscode.CustomDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken
    ): Promise<void> {
        webviewPanel.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.file(path.join(this.context.extensionPath, 'media')),
                vscode.Uri.file(path.join(this.context.extensionPath, 'out'))
            ]
        }

        const fsPath = document.uri.fsPath
        const fileName = path.basename(fsPath)
        const vaultRoot = VaultManager.getInstance().resolveVaultRoot(document.uri)
        const editable = canEditInPage(fileName)
        const relFromVault = path.relative(vaultRoot, fsPath)
        const gatewayDocPath =
            relFromVault && !relFromVault.startsWith('..') && !path.isAbsolute(relFromVault)
                ? relFromVault.split(path.sep).join('/')
                : fsPath

        let fileBuffer: Buffer
        try {
            const rawBytes = await vscode.workspace.fs.readFile(document.uri)
            fileBuffer = Buffer.from(rawBytes)
        } catch (err) {
            vscode.window.showErrorMessage(`无法读取 Office 文件 [${fileName}]: ${err}`)
            return
        }

        let model: OfficeDocumentModel
        let backend: 'libreoffice' | 'local' = 'local'
        try {
            const outcome = await inspectOfficeFile(fileName, fileBuffer)
            model = outcome.model
            backend = outcome.backend
            if (outcome.backend === 'libreoffice') {
                void indexDocumentPointersViaGateway({
                    filePath: gatewayDocPath,
                    fileName,
                    buffer: fileBuffer
                })
            } else if (libreOfficeBackendMode() !== 'off') {
                const parsedOutcome = await parseDocumentViaGateway({
                    filePath: gatewayDocPath,
                    fileName,
                    buffer: fileBuffer,
                    indexToPointers: true
                })
                if (parsedOutcome.source === 'gateway') {
                    model = parsedOutcome.model
                } else if (outcome.error) {
                    vscode.window.showWarningMessage(
                        `LibreOffice 后端不可用，已回落轻量本地解析：${outcome.error instanceof Error ? errMsg(outcome.error) : String(outcome.error)}`
                    )
                }
            } else if (outcome.error) {
                vscode.window.showWarningMessage(
                    `LibreOffice 后端不可用，已回落轻量本地解析：${outcome.error instanceof Error ? errMsg(outcome.error) : String(outcome.error)}`
                )
            }
        } catch (err) {
            const fallback = await parseDocumentViaGateway({
                filePath: gatewayDocPath,
                fileName,
                buffer: fileBuffer
            })
            model = fallback.model ?? parseOfficeBuffer(fileBuffer, fileName)
            backend = 'local'
            vscode.window.showErrorMessage(
                `LibreOffice 后端检视失败（always 模式不自动回落）：${errMsg(err)}`
            )
        }

        const sessionId = `office_${crypto.randomUUID()}`
        const hub = OfficeSessionHub.getInstance()

        let sessionState: OfficeActiveSessionState = {
            sessionId,
            filePath: fsPath,
            fileName,
            kind: model.type,
            format: model.format,
            backend,
            editable,
            editMode: editable,
            dirty: false,
            thumbnails: buildThumbnailsForModel(model),
            activeThumbnailIndex: 0,
            activeCell: initialActiveCellForModel(model),
            sheetCount: model.type === 'spreadsheet' ? model.sheets.length : undefined,
            isCsv: model.type === 'spreadsheet' ? model.format === 'csv' : undefined,
            slideTitle: model.type === 'presentation' ? model.slides[0]?.title : undefined
        }

        const docLayout = model.type === 'document' ? buildDocumentLayout(model) : undefined

        let suppressWatchUntil = 0
        const post = (message: unknown) => void webviewPanel.webview.postMessage(message)

        const syncSessionFromModel = (patch: Partial<OfficeActiveSessionState>) => {
            sessionState = {
                ...sessionState,
                ...patch
            }
            sessionState.activeThumbnailIndex = clampThumbnailIndex(
                sessionState.activeThumbnailIndex,
                sessionState.thumbnails.length
            )
            hub.updateSessionState(sessionId, sessionState)
        }

        const reloadFromDisk = async (notify: boolean): Promise<void> => {
            try {
                const rawBytes = await vscode.workspace.fs.readFile(document.uri)
                const fresh = Buffer.from(rawBytes)
                const outcome = await inspectOfficeFile(fileName, fresh)
                model = outcome.model
                backend = outcome.backend
                fileBuffer = fresh
                const nextThumbs = buildThumbnailsForModel(model)
                const nextLayout = model.type === 'document' ? buildDocumentLayout(model) : undefined
                const nextIdx = clampThumbnailIndex(sessionState.activeThumbnailIndex, nextThumbs.length)
                syncSessionFromModel({
                    kind: model.type,
                    format: model.format,
                    backend,
                    dirty: false,
                    thumbnails: nextThumbs,
                    activeThumbnailIndex: nextIdx,
                    sheetCount: model.type === 'spreadsheet' ? model.sheets.length : undefined,
                    isCsv: model.type === 'spreadsheet' ? model.format === 'csv' : undefined,
                    slideTitle: model.type === 'presentation' ? model.slides[nextIdx]?.title : undefined
                })
                post({
                    type: 'DOCUMENT_RELOADED',
                    model,
                    backend: outcome.backend,
                    docLayout: nextLayout
                })
                if (notify) {
                    vscode.window.showInformationMessage(`UniOffice：检测到 LibreOffice 桌面端保存，已热重载 ${fileName}。`)
                }
            } catch (err) {
                vscode.window.showWarningMessage(
                    `UniOffice：热重载失败（${fileName}）：${errMsg(err)}`
                )
            }
        }

        /** A 轨保存：页面内编辑内容 → 策略化转换 → 原子写回 → 通知与刷新 */
        const saveEdits = async (payload: {
            title?: string
            contentHtml?: string
            text?: string
            sheets?: unknown
            slides?: unknown
        }): Promise<void> => {
            const strategy = resolveSaveStrategy(fileName)
            if (strategy.kind === 'unsupported') {
                vscode.window.showWarningMessage(`UniOffice：${strategy.reason}`)
                post({ type: 'SAVE_RESULT', ok: false })
                return
            }
            try {
                let bytes: Buffer
                if (strategy.kind === 'html-convert') {
                    const html = buildFullDocumentHtml(payload.title ?? fileName, payload.contentHtml ?? '')
                    const result = await officeConvert(tempHtmlFileNameFor(fileName), Buffer.from(html, 'utf8'), strategy.targetFormat)
                    if (!result || result.ok === false) {
                        throw new Error('office.convert 返回异常结果')
                    }
                    bytes = Buffer.from(result.dataBase64, 'base64')
                } else if (strategy.kind === 'native-xlsx-convert') {
                    const normalized = normalizeEditedSheets(payload.sheets)
                    if (!normalized) throw new Error('编辑数据缺失（sheets）')
                    const xlsxPayload = buildSpreadsheetPayload(fileName, normalized.sheets)
                    if (!xlsxPayload || xlsxPayload.encoding !== 'binary') throw new Error('编辑数据序列化失败')
                    const result = await officeConvert('unioffice-edit.xlsx', xlsxPayload.data as Buffer, strategy.targetFormat)
                    if (!result || result.ok === false) {
                        throw new Error('office.convert 返回异常结果')
                    }
                    bytes = Buffer.from(result.dataBase64, 'base64')
                } else if (strategy.kind === 'native-xlsx') {
                    const normalized = normalizeEditedSheets(payload.sheets)
                    if (!normalized) throw new Error('编辑数据缺失（sheets）')
                    const payloadBytes = buildSpreadsheetPayload(fileName, normalized.sheets)
                    if (!payloadBytes || payloadBytes.encoding !== 'binary') throw new Error('编辑数据序列化失败')
                    bytes = payloadBytes.data as Buffer
                } else if (strategy.kind === 'native-pptx') {
                    const normalized = normalizeEditedSlides({ slides: payload.slides })
                    if (!normalized) throw new Error('编辑数据缺失（slides）')
                    const pptxPayload = buildPresentationPayload(fileName, normalized.slides, payload.title)
                    if (!pptxPayload) throw new Error('演示文稿序列化失败')
                    bytes = pptxPayload.data
                } else if (strategy.kind === 'native-pptx-convert') {
                    const normalized = normalizeEditedSlides({ slides: payload.slides })
                    if (!normalized) throw new Error('编辑数据缺失（slides）')
                    const pptxPayload = buildPresentationPayload(fileName, normalized.slides, payload.title)
                    if (!pptxPayload) throw new Error('演示文稿序列化失败')
                    const result = await officeConvert('unioffice-edit.pptx', pptxPayload.data, strategy.targetFormat)
                    if (!result || result.ok === false) {
                        throw new Error('office.convert 返回异常结果')
                    }
                    bytes = Buffer.from(result.dataBase64, 'base64')
                } else {
                    const normalized = normalizeEditedSheets(payload.sheets)
                    if (!normalized) throw new Error('编辑数据缺失（sheets）')
                    const csvPayload = buildSpreadsheetPayload(fileName, normalized.sheets)
                    if (!csvPayload) throw new Error('编辑数据序列化失败')
                    bytes = csvPayload.encoding === 'binary'
                        ? (csvPayload.data as Buffer)
                        : Buffer.from(csvPayload.data as string, 'utf8')
                }

                suppressWatchUntil = Date.now() + 2000
                await atomicWriteFile(fsPath, bytes)
                vscode.window.showInformationMessage(SAVE_SUCCESS_MESSAGE)
                post({ type: 'SAVE_RESULT', ok: true, message: SAVE_SUCCESS_MESSAGE })
                syncSessionFromModel({ dirty: false })
                await reloadFromDisk(false)
            } catch (err) {
                const msg = `UniOffice：保存写回失败（${fileName}）：${errMsg(err)}`
                vscode.window.showErrorMessage(msg)
                post({ type: 'SAVE_RESULT', ok: false, message: msg })
            }
        }

        /** B 轨：拉起 LibreOffice 桌面端 + 热重载 watcher */
        const openInLibreOffice = async (): Promise<void> => {
            const sofficePath = resolveSofficePath(sofficePathFromConfig())
            if (!sofficePath) {
                vscode.window.showErrorMessage(
                    'UniOffice：未找到 LibreOffice（soffice）。请安装 LibreOffice，或在设置 unidoc.sofficePath 中指定可执行文件路径。'
                )
                post({ type: 'LIBREOFFICE_OPENED', ok: false })
                return
            }
            try {
                launchInLibreOffice(fsPath, { sofficePath })
                if (!isWatchingOfficeFile(fsPath)) {
                    watchOfficeFileForExternalEdits(fsPath, () => {
                        if (Date.now() < suppressWatchUntil) return
                        void reloadFromDisk(true)
                    })
                }
                vscode.window.showInformationMessage(`UniOffice：已在 LibreOffice 桌面端打开 ${fileName}，桌面保存后将自动热重载。`)
                post({ type: 'LIBREOFFICE_OPENED', ok: true })
            } catch (err) {
                vscode.window.showErrorMessage(`UniOffice：拉起 LibreOffice 失败：${errMsg(err)}`)
                post({ type: 'LIBREOFFICE_OPENED', ok: false })
            }
        }

        const controller: OfficeSessionController = {
            sessionId,
            getState: () => sessionState,
            executeCommand: async (cmd: OfficeToolbarCommand) => {
                switch (cmd.command) {
                    case 'openInLibreOffice': {
                        await openInLibreOffice()
                        break
                    }
                    case 'convertWithLibreOffice': {
                        const { convertWithLibreOfficeFlow } = await import('../office/officeCommands')
                        await convertWithLibreOfficeFlow(fsPath, fileName, fileBuffer)
                        break
                    }
                    case 'openBottomThumbnails': {
                        await vscode.commands.executeCommand('unidoc.openBottomThumbnails')
                        break
                    }
                    case 'renameSheet': {
                        let name = typeof cmd.payload?.name === 'string' ? cmd.payload.name.trim() : ''
                        if (!name) {
                            const currentName =
                                sessionState.activeCell?.sheetName ||
                                (model.type === 'spreadsheet'
                                    ? model.sheets[sessionState.activeThumbnailIndex]?.name
                                    : undefined) ||
                                'Sheet1'
                            const input = await vscode.window.showInputBox({
                                prompt: '请输入工作表新名称',
                                value: currentName
                            })
                            if (!input || !input.trim()) return
                            name = input.trim()
                        }
                        post({ type: 'HOST_COMMAND', command: 'renameSheet', payload: { name } })
                        break
                    }
                    default: {
                        post({ type: 'HOST_COMMAND', command: cmd.command, payload: cmd.payload })
                        break
                    }
                }
            },
            jumpToThumbnail: (index: number) => {
                const target = clampThumbnailIndex(index, sessionState.thumbnails.length)
                syncSessionFromModel({ activeThumbnailIndex: target })
                post({ type: 'JUMP_TO_THUMBNAIL', index: target })
            }
        }

        OfficeViewerProvider.sessions.set(fsPath, { reloadFromDisk })
        hub.registerSession(controller)

        const viewStateSub = webviewPanel.onDidChangeViewState((e) => {
            if (e.webviewPanel.active) {
                hub.setActiveSession(sessionId)
            }
        })

        webviewPanel.onDidDispose(() => {
            viewStateSub.dispose()
            OfficeViewerProvider.sessions.delete(fsPath)
            unwatchOfficeFile(fsPath)
            hub.unregisterSession(sessionId)
        })

        webviewPanel.webview.onDidReceiveMessage(async (message: Record<string, unknown>) => {
            switch (message.type) {
                case 'SAVE_DOCUMENT': {
                    await saveEdits(message as {
                        title?: string
                        contentHtml?: string
                        text?: string
                        sheets?: unknown
                        slides?: unknown
                    })
                    break
                }
                case 'OPEN_IN_LIBREOFFICE': {
                    await openInLibreOffice()
                    break
                }
                case 'EXPORT_TO_DATASET': {
                    const sheetIndex = typeof message.sheetIndex === 'number' ? message.sheetIndex : 0
                    const datasetId = typeof message.datasetId === 'string' ? message.datasetId : undefined
                    const sheetsInput = Array.isArray(message.sheets)
                        ? normalizeEditedSheets({ sheets: message.sheets })?.sheets
                        : undefined
                    const sourceSheets = sheetsInput ?? (model.type === 'spreadsheet' ? model.sheets : [])
                    if (sourceSheets[sheetIndex]) {
                        const targetId = datasetId || `${path.basename(fileName, path.extname(fileName))}_${sheetIndex + 1}`
                        const { buildSheetDatasetPayload } = await import('../office/officeDispatcher')
                        const { saveSheetToRemoteDataset } = await import('../office/datasetBridge')
                        const { id, payload } = buildSheetDatasetPayload(targetId, sourceSheets[sheetIndex])
                        const savedId = await saveSheetToRemoteDataset(id, payload)
                        vscode.window.showInformationMessage(`工作表已转入远端 tables 数据集：${savedId}`)
                        vscode.commands.executeCommand('unidoc.refreshResources')
                    }
                    break
                }
                case 'EXCERPT_TO_LITERATURE': {
                    const text = typeof message.text === 'string' ? message.text : ''
                    if (text.trim()) {
                        const { buildLiteratureExcerptPayload } = await import('../office/officeDispatcher')
                        const { excerptToRemoteLiterature } = await import('../office/datasetBridge')
                        const savedId = await excerptToRemoteLiterature(buildLiteratureExcerptPayload(fileName, text.trim()))
                        vscode.window.showInformationMessage(`文段已摘录至远端 literature 数据集：${savedId}`)
                        vscode.commands.executeCommand('unidoc.refreshResources')
                    }
                    break
                }
                case 'REQUEST_LIBREOFFICE_PREVIEW': {
                    try {
                        const { officeRenderPreview } = await import('../office/datasetBridge')
                        const preview = await officeRenderPreview(fileName, fileBuffer, 'html')
                        void webviewPanel.webview.postMessage({
                            type: 'LIBREOFFICE_PREVIEW',
                            html: preview.html ?? ''
                        })
                    } catch (err) {
                        void webviewPanel.webview.postMessage({
                            type: 'LIBREOFFICE_PREVIEW_ERROR',
                            message: `高保真预览失败（需 UniEngine Server + LibreOffice）：${errMsg(err)}`
                        })
                    }
                    break
                }
                case 'CONVERT_WITH_LIBREOFFICE': {
                    const { convertWithLibreOfficeFlow } = await import('../office/officeCommands')
                    await convertWithLibreOfficeFlow(fsPath, fileName, fileBuffer)
                    break
                }
                case 'ACTIVE_CELL_CHANGED': {
                    const cell = message.activeCell as ActiveCellInfo | undefined
                    if (cell && typeof cell.row === 'number' && typeof cell.col === 'number') {
                        const address = cell.address || `${colToAddressLetter(cell.col)}${cell.row + 1}`
                        syncSessionFromModel({
                            activeCell: { ...cell, address }
                        })
                    }
                    break
                }
                case 'SESSION_STATE_SYNC': {
                    const patch = (message.patch ?? {}) as Partial<OfficeActiveSessionState>
                    syncSessionFromModel(patch)
                    break
                }
                case 'NAV_STEP': {
                    const delta = message.delta === -1 ? -1 : 1
                    await hub.stepActiveThumbnail(delta)
                    break
                }
                case 'NOTIFY': {
                    if (typeof message.text === 'string' && message.text) {
                        vscode.window.showInformationMessage(message.text)
                    }
                    break
                }
            }
        })
        webviewPanel.webview.html = this.getHtmlForWebview(model, backend, editable, docLayout)
    }

    private getHtmlForWebview(
        model: OfficeDocumentModel,
        backend: 'libreoffice' | 'local',
        editable: boolean,
        docLayout?: ReturnType<typeof buildDocumentLayout>
    ): string {
        const safeModelJson = JSON.stringify(model).replace(/</g, '\\u003c')
        const safeLayoutJson = JSON.stringify(docLayout ?? null).replace(/</g, '\\u003c')
        const nonce = crypto.randomBytes(16).toString('base64').replace(/[^A-Za-z0-9]/g, '')

        return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src 'self'; img-src data: https:; frame-src data: blob: 'self';">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>UniOffice Viewer</title>
    <style>
        :root {
            --bg-canvas: var(--vscode-editor-background);
            --fg-text: var(--vscode-editor-foreground);
            --fg-muted: var(--vscode-descriptionForeground);
            --card-bg: var(--vscode-editorWidget-background, var(--vscode-editor-background));
            --border-color: var(--vscode-widget-border, rgba(128, 128, 128, 0.25));
            --hover-bg: var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.12));
            --subtle-bg: var(--vscode-textCodeBlock-background, rgba(128, 128, 128, 0.1));
            --accent: var(--vscode-focusBorder);
            --accent-purple: var(--vscode-focusBorder);
            --accent-rose: var(--vscode-focusBorder);
            --accent-cyan: var(--vscode-descriptionForeground);
            --accent-green: var(--vscode-focusBorder);
        }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            background-color: var(--bg-canvas);
            color: var(--fg-text);
            line-height: 1.6;
            height: 100vh;
            display: flex;
            flex-direction: column;
            overflow: hidden;
        }
        #mainContainer {
            flex: 1;
            overflow: hidden;
            display: flex;
            position: relative;
        }

        /* 高保真预览覆盖层（LibreOffice HTML） */
        #loPreviewOverlay {
            display: none;
            position: absolute;
            inset: 0;
            z-index: 100;
            background: var(--bg-canvas);
            flex-direction: column;
        }
        #loPreviewOverlay.open { display: flex; }
        .lo-preview-toolbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 8px 16px;
            border-bottom: 1px solid var(--border-color);
            background: var(--vscode-editorWidget-background, var(--bg-canvas));
            font-size: 12px;
            color: var(--fg-muted);
        }
        .btn-close {
            background: var(--hover-bg);
            border: 1px solid var(--border-color);
            color: var(--fg-text);
            padding: 4px 10px;
            border-radius: 5px;
            cursor: pointer;
            font-size: 12px;
        }
        #loPreviewFrame {
            flex: 1;
            border: 0;
            background: #fff;
            width: 100%;
        }
        .lo-preview-loading {
            flex: 1;
            display: flex;
            align-items: center;
            justify-content: center;
            color: var(--fg-muted);
            font-size: 13px;
        }

        /* 底部右下角自动淡出状态提示 */
        #floatingToast {
            position: fixed;
            right: 18px;
            bottom: 18px;
            z-index: 120;
            padding: 7px 14px;
            border-radius: 999px;
            background: var(--vscode-editorWidget-background, var(--bg-canvas));
            border: 1px solid var(--border-color);
            color: var(--fg-text);
            font-size: 12px;
            font-weight: 500;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
            opacity: 0;
            transform: translateY(8px);
            pointer-events: none;
            transition: opacity 0.2s ease, transform 0.2s ease;
        }
        #floatingToast.show {
            opacity: 1;
            transform: translateY(0);
        }
        #floatingToast.error {
            border-color: var(--vscode-inputValidation-errorBorder, var(--border-color));
            color: var(--vscode-errorForeground);
        }

        /* 电子表格视图 */
        .spreadsheet-container {
            display: flex;
            flex-direction: column;
            flex: 1;
            overflow: hidden;
        }
        .sheet-action-toolbar {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 4px;
            padding: 6px 12px;
            background: var(--vscode-editorWidget-background, var(--bg-canvas));
            border-bottom: 1px solid var(--border-color);
            flex-shrink: 0;
        }
        .sheet-tb-btn {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            height: 26px;
            padding: 0 8px;
            border: 1px solid var(--border-color);
            border-radius: 4px;
            background: transparent;
            color: var(--fg-text);
            font-size: 12px;
            font-family: inherit;
            cursor: pointer;
            white-space: nowrap;
        }
        .sheet-tb-btn:hover:not(:disabled) {
            background: var(--hover-bg);
            border-color: var(--accent);
        }
        .sheet-tb-btn:disabled {
            opacity: 0.42;
            cursor: default;
        }
        .sheet-tb-btn svg {
            width: 14px;
            height: 14px;
            flex-shrink: 0;
        }
        .sheet-tb-btn.primary {
            background: var(--vscode-button-background, var(--accent));
            color: var(--vscode-button-foreground, var(--fg-text));
            border-color: transparent;
            font-weight: 500;
        }
        .sheet-tb-btn.primary:hover:not(:disabled) {
            background: var(--vscode-button-hoverBackground, var(--vscode-button-background, var(--accent)));
            border-color: transparent;
        }
        .sheet-tb-sep {
            width: 1px;
            height: 16px;
            background: var(--border-color);
            margin: 0 4px;
            flex-shrink: 0;
        }
        .sheet-tb-spacer {
            flex: 1;
            min-width: 8px;
        }
        #sheetFormulaBar {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 4px 12px;
            background: var(--subtle-bg);
            border-bottom: 1px solid var(--border-color);
            flex-shrink: 0;
        }
        .sheet-cell-ref {
            min-width: 54px;
            height: 24px;
            line-height: 22px;
            text-align: center;
            padding: 0 6px;
            border: 1px solid var(--border-color);
            border-radius: 4px;
            background: var(--vscode-input-background, var(--bg-canvas));
            color: var(--fg-text);
            font-size: 12px;
            font-weight: 600;
            font-family: var(--vscode-editor-font-family, monospace);
        }
        .sheet-fx-badge {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 22px;
            height: 22px;
            color: var(--fg-muted);
            font-size: 12px;
            font-style: italic;
            font-weight: 600;
            user-select: none;
        }
        #sheetFormulaInput {
            flex: 1;
            height: 24px;
            padding: 0 8px;
            border: 1px solid var(--vscode-input-border, var(--border-color));
            border-radius: 4px;
            background: var(--vscode-input-background, var(--bg-canvas));
            color: var(--vscode-input-foreground, var(--fg-text));
            font-size: 12px;
            font-family: var(--vscode-editor-font-family, monospace);
            outline: none;
        }
        #sheetFormulaInput:focus {
            border-color: var(--accent);
        }
        #sheetFormulaInput:disabled {
            opacity: 0.6;
        }
        .grid-scroll-box {
            flex: 1;
            overflow: auto;
            padding: 10px 14px;
            outline: none;
        }
        .excel-table {
            border-collapse: collapse;
            font-size: 13px;
            user-select: none;
        }
        .excel-table th, .excel-table td {
            border: 1px solid var(--border-color);
            padding: 0;
            min-width: 92px;
            height: 28px;
            white-space: nowrap;
            position: relative;
        }
        .excel-table th {
            background: var(--vscode-editorGroupHeader-tabsBackground, var(--bg-canvas));
            color: var(--fg-muted);
            font-weight: 600;
            padding: 4px 10px;
            position: sticky;
            top: 0;
            z-index: 10;
            text-align: center;
        }
        .excel-table th:first-child {
            min-width: 44px;
            left: 0;
            z-index: 11;
        }
        .excel-table td.row-num {
            background: var(--vscode-editorGroupHeader-tabsBackground, var(--bg-canvas));
            color: var(--fg-muted);
            text-align: center;
            min-width: 44px;
            padding: 4px 8px;
            font-weight: 600;
            position: sticky;
            left: 0;
            z-index: 9;
        }
        .excel-table td.cell-data {
            padding: 4px 10px;
            cursor: cell;
            max-width: 280px;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .excel-table td.cell-formula::after {
            content: "";
            position: absolute;
            top: 2px;
            right: 2px;
            width: 0;
            height: 0;
            border-style: solid;
            border-width: 0 5px 5px 0;
            border-color: transparent var(--vscode-textLink-foreground, var(--accent)) transparent transparent;
            pointer-events: none;
        }
        .excel-table td.cell-error {
            color: var(--vscode-errorForeground);
            font-weight: 600;
        }
        .excel-table td.cell-selected {
            outline: 2px solid var(--accent-purple);
            outline-offset: -2px;
            background: var(--hover-bg);
        }
        .excel-table td.cell-editing {
            padding: 0;
            outline: 2px solid var(--accent-green);
            outline-offset: -2px;
            background: var(--subtle-bg);
        }
        .cell-inline-input {
            width: 100%;
            height: 100%;
            min-height: 26px;
            border: none;
            outline: none;
            background: transparent;
            color: var(--fg-text);
            font-size: 13px;
            font-family: inherit;
            padding: 4px 10px;
        }
        .sheet-tabs-bar {
            display: flex;
            align-items: center;
            gap: 4px;
            padding: 4px 12px;
            height: 30px;
            background: var(--subtle-bg);
            border-top: 1px solid var(--border-color);
            overflow-x: auto;
            flex-shrink: 0;
        }
        .sheet-tab {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 2px 10px;
            font-size: 11px;
            border-radius: 4px;
            cursor: pointer;
            border: 1px solid transparent;
            color: var(--fg-muted);
            white-space: nowrap;
        }
        .sheet-tab:hover {
            background: var(--hover-bg);
            color: var(--fg-text);
        }
        .sheet-tab.active {
            background: var(--card-bg);
            border-color: var(--border-color);
            color: var(--fg-text);
            font-weight: 600;
            border-bottom: 2px solid var(--accent-green);
        }
        .sheet-tab-close {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 14px;
            height: 14px;
            border: none;
            border-radius: 3px;
            background: transparent;
            color: var(--fg-muted);
            font-size: 12px;
            line-height: 1;
            cursor: pointer;
            opacity: 0;
            padding: 0;
        }
        .sheet-tab:hover .sheet-tab-close,
        .sheet-tab.active .sheet-tab-close {
            opacity: 0.75;
        }
        .sheet-tab-close:hover {
            opacity: 1;
            background: var(--hover-bg);
            color: var(--vscode-errorForeground, var(--fg-text));
        }
        .sheet-tab-rename-input {
            width: 96px;
            height: 18px;
            border: 1px solid var(--accent);
            border-radius: 3px;
            background: var(--vscode-input-background, var(--bg-canvas));
            color: var(--vscode-input-foreground, var(--fg-text));
            font-size: 11px;
            padding: 0 4px;
            outline: none;
        }
        .sheet-tab-add {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 22px;
            height: 22px;
            border: 1px solid var(--border-color);
            border-radius: 4px;
            background: transparent;
            color: var(--fg-muted);
            font-size: 14px;
            line-height: 1;
            cursor: pointer;
            flex-shrink: 0;
        }
        .sheet-tab-add:hover {
            background: var(--hover-bg);
            color: var(--fg-text);
            border-color: var(--accent);
        }

        /* 文档视图 */
        .document-container {
            flex: 1;
            overflow-y: auto;
            padding: 36px 52px;
            max-width: 860px;
            margin: 0 auto;
            width: 100%;
        }
        .doc-title {
            margin-bottom: 24px;
            font-size: 26px;
            font-weight: 700;
            outline: none;
        }
        .doc-body {
            outline: none;
            min-height: 420px;
        }
        .doc-body p {
            margin-bottom: 14px;
            font-size: 15px;
            color: var(--fg-text);
            line-height: 1.75;
        }
        .doc-body h1, .doc-body h2, .doc-body h3, .doc-heading {
            color: var(--fg-text);
            font-weight: 700;
            margin: 22px 0 10px;
        }
        .doc-body h1 { font-size: 22px; }
        .doc-body h2 { font-size: 18px; }
        .doc-body h3 { font-size: 16px; }
        .doc-body ul, .doc-body ol {
            margin: 10px 0 14px 24px;
        }
        .doc-body blockquote {
            border-left: 3px solid var(--accent-purple);
            padding: 6px 14px;
            margin: 12px 0;
            color: var(--fg-text);
            background: var(--hover-bg);
        }
        .doc-body pre, .doc-body code {
            font-family: var(--vscode-editor-font-family, monospace);
            background: var(--subtle-bg);
            border-radius: 4px;
            padding: 2px 5px;
        }
        .doc-body pre {
            padding: 10px 14px;
            margin: 12px 0;
            overflow-x: auto;
        }
        .doc-body table {
            border-collapse: collapse;
            margin: 12px 0;
        }
        .doc-body table td {
            border: 1px solid var(--border-color);
            padding: 6px 10px;
            min-width: 72px;
        }
        .document-container.editing .doc-body:focus,
        .document-container.editing h1.doc-title:focus {
            outline: 1px dashed var(--accent);
            outline-offset: 8px;
            border-radius: 4px;
        }

        /* 幻灯片演示视图（无侧边缩略条，居中画布） */
        .presentation-container {
            display: flex;
            flex: 1;
            overflow: hidden;
        }
        .slide-stage {
            flex: 1;
            overflow-y: auto;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            padding: 28px;
        }
        .slide-card {
            width: 100%;
            max-width: 820px;
            min-height: 460px;
            background: var(--card-bg);
            border: 1px solid var(--border-color);
            border-radius: 12px;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
            padding: 36px 42px;
            display: flex;
            flex-direction: column;
            gap: 18px;
        }
        .slide-title {
            font-size: 24px;
            font-weight: 700;
            color: var(--fg-text);
            border-bottom: 2px solid var(--accent-rose);
            padding-bottom: 10px;
        }
        .slide-title-input {
            width: 100%;
            background: transparent;
            border: none;
            border-bottom: 2px solid var(--accent-rose);
            color: var(--fg-text);
            font-size: 24px;
            font-weight: 700;
            padding: 4px 0 10px;
            outline: none;
        }
        .slide-title-input:focus {
            border-bottom-color: var(--accent-green);
        }
        .slide-bullets {
            list-style: none;
            display: flex;
            flex-direction: column;
            gap: 10px;
            flex: 1;
        }
        .slide-bullets li {
            font-size: 16px;
            color: var(--fg-text);
            display: flex;
            align-items: center;
            gap: 10px;
        }
        .slide-bullets li::before {
            content: "•";
            color: var(--accent-cyan);
            font-size: 20px;
            line-height: 1;
            flex-shrink: 0;
        }
        .slide-bullet-input {
            flex: 1;
            background: var(--subtle-bg);
            border: 1px solid var(--border-color);
            border-radius: 5px;
            color: var(--fg-text);
            font-size: 15px;
            padding: 6px 10px;
            outline: none;
        }
        .slide-bullet-input:focus {
            border-color: var(--accent-green);
        }
        .slide-bullet-del {
            background: transparent;
            border: 1px solid var(--border-color);
            color: var(--fg-text);
            border-radius: 4px;
            padding: 4px 8px;
            font-size: 11px;
            cursor: pointer;
            flex-shrink: 0;
        }
        .slide-bullet-del:hover {
            background: var(--hover-bg);
        }
        .slide-add-bullet-btn {
            align-self: flex-start;
            background: var(--hover-bg);
            border: 1px solid var(--border-color);
            color: var(--fg-text);
            border-radius: 5px;
            padding: 5px 12px;
            font-size: 12px;
            cursor: pointer;
        }
        .slide-add-bullet-btn:hover {
            border-color: var(--accent-green);
        }
        .slide-notes {
            background: var(--subtle-bg);
            padding: 10px 14px;
            border-radius: 6px;
            font-size: 12px;
            color: var(--fg-muted);
        }
        .slide-notes-input {
            width: 100%;
            min-height: 62px;
            resize: vertical;
            background: var(--subtle-bg);
            border: 1px solid var(--border-color);
            border-radius: 6px;
            padding: 8px 12px;
            color: var(--fg-text);
            font-size: 12px;
            font-family: inherit;
            outline: none;
        }
        .slide-notes-input:focus {
            border-color: var(--accent-green);
        }
    </style>
</head>
<body>
    <main id="mainContainer"></main>

    <div id="loPreviewOverlay">
        <div class="lo-preview-toolbar">
            <span title="LibreOffice HTML 渲染（沙箱 iframe）">高保真预览</span>
            <button class="btn-close" id="loPreviewClose" title="关闭预览">关闭</button>
        </div>
        <div class="lo-preview-loading" id="loPreviewLoading" title="UniEngine LibreOffice 后端渲染">正在渲染...</div>
        <iframe id="loPreviewFrame" sandbox="" style="display:none;"></iframe>
    </div>

    <div id="floatingToast"></div>

    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        let model = ${safeModelJson};
        let docLayout = ${safeLayoutJson};
        let backend = ${JSON.stringify(backend)};
        const editable = ${JSON.stringify(editable)};
        let editMode = editable;
        let dirty = false;

        let activeThumbIdx = 0;
        let activeSheetIdx = 0;
        let activeSlideIdx = 0;
        let savedSelectionRange = null;

        const MIN_ROWS = 20;
        const MIN_COLS = 10;
        let selectedRow = 0;
        let selectedCol = 0;
        let extraGridRows = 0;
        let extraGridCols = 0;
        let editingCell = null;
        let refreshGridFn = null;
        let refreshSlideFn = null;

        const container = document.getElementById('mainContainer');
        const overlay = document.getElementById('loPreviewOverlay');
        const previewFrame = document.getElementById('loPreviewFrame');
        const previewLoading = document.getElementById('loPreviewLoading');
        const toastEl = document.getElementById('floatingToast');
        let previewLoaded = false;
        let toastTimer = null;

        function showToast(text, isError) {
            if (!toastEl) return;
            toastEl.textContent = text;
            toastEl.className = 'show' + (isError ? ' error' : '');
            if (toastTimer) clearTimeout(toastTimer);
            toastTimer = setTimeout(() => {
                toastEl.className = '';
            }, 2600);
        }

        function syncSession(patch) {
            vscode.postMessage({ type: 'SESSION_STATE_SYNC', patch });
        }

        function markDirty() {
            if (!dirty) {
                dirty = true;
                syncSession({ dirty: true });
            }
        }

        function colToLetter(c) {
            let n = Math.max(0, c);
            let label = '';
            while (n >= 0) {
                label = String.fromCharCode(65 + (n % 26)) + label;
                n = Math.floor(n / 26) - 1;
            }
            return label;
        }

        function truncateText(text, maxChars) {
            const clean = String(text || '').replace(/\\s+/g, ' ').trim();
            if (!clean) return '';
            return clean.length > maxChars ? clean.slice(0, maxChars - 1) + '...' : clean;
        }

        function buildThumbnailsLocal() {
            if (model.type === 'spreadsheet') {
                return (model.sheets || []).map((sheet, idx) => {
                    const rows = sheet.rows || [];
                    const maxCol = rows.reduce((m, r) => Math.max(m, r.length), 0);
                    const firstNonEmpty = rows.find((r) => r.some((c) => String(c || '').trim() !== ''));
                    const preview = firstNonEmpty
                        ? truncateText(firstNonEmpty.map((c) => String(c || '').trim()).filter(Boolean).join(' | '), 76)
                        : '(空工作表)';
                    return {
                        index: idx,
                        kind: 'sheet',
                        badge: '表' + (idx + 1),
                        title: sheet.name || ('Sheet' + (idx + 1)),
                        preview,
                        meta: rows.length + '行×' + maxCol + '列'
                    };
                });
            }
            if (model.type === 'presentation') {
                return (model.slides || []).map((slide, idx) => {
                    const bullets = slide.bullets || [];
                    const joined = bullets.map((b) => String(b || '').trim()).filter(Boolean).slice(0, 2).join(' · ');
                    const preview = joined ? truncateText(joined, 76) : (slide.notes ? truncateText(slide.notes, 76) : '(无要点)');
                    return {
                        index: idx,
                        kind: 'slide',
                        badge: 'S' + (idx + 1),
                        title: (slide.title && slide.title.trim()) || ('幻灯片 ' + (idx + 1)),
                        preview,
                        meta: bullets.length + '要点'
                    };
                });
            }
            return (docLayout && docLayout.thumbnails) ? docLayout.thumbnails : [];
        }

        function setEditMode(on) {
            if (!editable) on = false;
            editMode = on;
            if (!on) {
                commitInlineCell(true);
            }
            if (model.type === 'presentation') {
                renderAll();
            } else if (model.type === 'spreadsheet') {
                if (refreshGridFn) refreshGridFn();
                if (updateToolbarStateFn) updateToolbarStateFn();
            } else {
                applyEditMode();
            }
            syncSession({ editMode });
        }

        function applyEditMode() {
            const docContainer = container.querySelector('.document-container');
            if (docContainer) {
                docContainer.classList.toggle('editing', editMode);
                const body = docContainer.querySelector('.doc-body');
                const title = docContainer.querySelector('h1.doc-title');
                if (body) body.setAttribute('contenteditable', editMode ? 'true' : 'false');
                if (title) title.setAttribute('contenteditable', editMode ? 'true' : 'false');
            }
        }

        function triggerSave() {
            if (!editable) {
                vscode.postMessage({ type: 'NOTIFY', text: '当前文件不支持页面内编辑保存，请在 LibreOffice 桌面端编辑。' });
                return;
            }
            commitInlineCell(true);
            if (model.type === 'document') {
                const body = document.querySelector('.doc-body');
                const title = document.querySelector('h1.doc-title');
                vscode.postMessage({
                    type: 'SAVE_DOCUMENT',
                    title: title ? title.innerText.trim() : (model.title || model.fileName),
                    contentHtml: body ? body.innerHTML : '',
                    text: body ? body.innerText : ''
                });
            } else if (model.type === 'spreadsheet') {
                vscode.postMessage({
                    type: 'SAVE_DOCUMENT',
                    sheets: model.sheets
                });
            } else if (model.type === 'presentation') {
                vscode.postMessage({
                    type: 'SAVE_DOCUMENT',
                    title: model.title || model.fileName,
                    slides: model.slides
                });
            }
        }

        // ---------- 文档选区记忆与格式命令 ----------

        function saveSelectionIfInsideDoc() {
            const body = container.querySelector('.doc-body');
            if (!body) return;
            const sel = window.getSelection();
            if (!sel || sel.rangeCount === 0) return;
            const range = sel.getRangeAt(0);
            if (body.contains(range.commonAncestorContainer)) {
                savedSelectionRange = range.cloneRange();
            }
        }

        function restoreSelectionInDoc() {
            const body = container.querySelector('.doc-body');
            if (!body) return false;
            body.focus();
            if (savedSelectionRange) {
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(savedSelectionRange);
            }
            return true;
        }

        function execDocFormatCommand(action) {
            if (!editMode || model.type !== 'document') return;
            restoreSelectionInDoc();
            switch (action) {
                case 'bold':
                case 'italic':
                case 'underline':
                case 'strikeThrough':
                case 'insertUnorderedList':
                case 'insertOrderedList':
                case 'insertHorizontalRule':
                case 'insertParagraph':
                case 'undo':
                case 'redo':
                case 'removeFormat':
                    document.execCommand(action);
                    break;
                case 'h1':
                case 'h2':
                case 'h3':
                case 'p':
                case 'blockquote':
                    document.execCommand('formatBlock', false, action);
                    break;
                case 'code': {
                    const sel = window.getSelection();
                    const text = sel ? sel.toString() : '';
                    if (text && !text.includes('\\n')) {
                        const span = document.createElement('code');
                        span.textContent = text;
                        document.execCommand('insertHTML', false, span.outerHTML);
                    } else {
                        document.execCommand('formatBlock', false, 'pre');
                    }
                    break;
                }
                case 'insertTable': {
                    const html = '<table><tbody><tr><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr><tr><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr><tr><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr></tbody></table><p><br></p>';
                    document.execCommand('insertHTML', false, html);
                    break;
                }
            }
            saveSelectionIfInsideDoc();
            markDirty();
        }

        // ---------- 高保真预览 ----------

        document.getElementById('loPreviewClose').onclick = toggleLibreOfficePreview;
        function toggleLibreOfficePreview() {
            const opening = !overlay.classList.contains('open');
            overlay.classList.toggle('open', opening);
            if (opening && !previewLoaded) {
                vscode.postMessage({ type: 'REQUEST_LIBREOFFICE_PREVIEW' });
            }
        }

        // ---------- 渲染分发 ----------

        function renderAll() {
            container.innerHTML = '';
            editingCell = null;
            refreshGridFn = null;
            refreshSlideFn = null;
            if (model.type === 'spreadsheet') {
                renderSpreadsheet(model);
            } else if (model.type === 'presentation') {
                renderPresentation(model);
            } else {
                renderDocument(model);
            }
            applyEditMode();
        }

        // ---------- 电子表格公式引擎（与 src/office/formulaEngine.ts 同构，CSP 安全，零 eval） ----------

        const MAX_UNDO_SNAPSHOTS = 50;
        let undoStack = [];
        let redoStack = [];
        let formulaBarRefEl = null;
        let formulaBarInputEl = null;
        let updateToolbarStateFn = null;

        const FORMULA_ERR_SET = new Set(['#CYCLE!', '#DIV/0!', '#VALUE!', '#REF!', '#ERR!']);

        function isFormulaErrorStr(v) {
            return typeof v === 'string' && FORMULA_ERR_SET.has(v);
        }

        function colLettersToIdx(letters) {
            const clean = String(letters || '').trim().toUpperCase();
            if (!/^[A-Z]+$/.test(clean)) return -1;
            let idx = 0;
            for (let i = 0; i < clean.length; i++) {
                idx = idx * 26 + (clean.charCodeAt(i) - 64);
            }
            return idx - 1;
        }

        function parseCellRefStr(ref) {
            const m = /^\\$?([A-Za-z]{1,3})\\$?([1-9]\\d*)$/.exec(String(ref || '').trim());
            if (!m) return null;
            const col = colLettersToIdx(m[1]);
            const row = parseInt(m[2], 10) - 1;
            if (col < 0 || row < 0 || !Number.isSafeInteger(row)) return null;
            return { row, col };
        }

        function expandCellRange(rangeExpr) {
            const parts = String(rangeExpr || '').split(':');
            if (parts.length !== 2) return null;
            const s = parseCellRefStr(parts[0]);
            const e = parseCellRefStr(parts[1]);
            if (!s || !e) return null;
            const rMin = Math.min(s.row, e.row);
            const rMax = Math.max(s.row, e.row);
            const cMin = Math.min(s.col, e.col);
            const cMax = Math.max(s.col, e.col);
            if ((rMax - rMin + 1) * (cMax - cMin + 1) > 100000) return null;
            const out = [];
            for (let r = rMin; r <= rMax; r++) {
                for (let c = cMin; c <= cMax; c++) {
                    out.push({ row: r, col: c });
                }
            }
            return out;
        }

        function isStrictNumStr(text) {
            return /^[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?$/.test(String(text || '').trim());
        }

        function feError(code) {
            const err = new Error(code);
            err.feCode = code;
            return err;
        }

        function tokenizeFormula(expr) {
            const tokens = [];
            let i = 0;
            const len = expr.length;
            while (i < len) {
                const ch = expr[i];
                if (ch === ' ' || ch === '\\t' || ch === '\\r' || ch === '\\n') { i++; continue; }
                if (ch === '"') {
                    let str = '';
                    i++;
                    let closed = false;
                    while (i < len) {
                        if (expr[i] === '"') {
                            if (expr[i + 1] === '"') { str += '"'; i += 2; }
                            else { i++; closed = true; break; }
                        } else { str += expr[i++]; }
                    }
                    if (!closed) throw feError('#ERR!');
                    tokens.push({ kind: 'string', value: str });
                    continue;
                }
                if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && expr[i + 1] >= '0' && expr[i + 1] <= '9')) {
                    let num = '';
                    let hasDot = false;
                    while (i < len) {
                        const c = expr[i];
                        if (c >= '0' && c <= '9') { num += c; i++; }
                        else if (c === '.' && !hasDot) { hasDot = true; num += c; i++; }
                        else break;
                    }
                    tokens.push({ kind: 'number', value: num });
                    continue;
                }
                if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_' || ch === '$') {
                    let ident = '';
                    while (i < len) {
                        const c = expr[i];
                        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '_' || c === '$') {
                            ident += c; i++;
                        } else break;
                    }
                    tokens.push({ kind: 'ident', value: ident });
                    continue;
                }
                const two = expr.slice(i, i + 2);
                if (two === '<=' || two === '>=' || two === '<>' || two === '!=') {
                    tokens.push({ kind: 'op', value: two });
                    i += 2;
                    continue;
                }
                if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '=' || ch === '<' || ch === '>') {
                    tokens.push({ kind: 'op', value: ch }); i++; continue;
                }
                if (ch === '(') { tokens.push({ kind: 'lparen', value: ch }); i++; continue; }
                if (ch === ')') { tokens.push({ kind: 'rparen', value: ch }); i++; continue; }
                if (ch === ',' || ch === ';') { tokens.push({ kind: 'comma', value: ch }); i++; continue; }
                if (ch === ':') { tokens.push({ kind: 'colon', value: ch }); i++; continue; }
                throw feError('#ERR!');
            }
            tokens.push({ kind: 'eof', value: '' });
            return tokens;
        }

        function feToNum(val) {
            if (typeof val === 'number') {
                if (!Number.isFinite(val)) throw feError('#VALUE!');
                return val;
            }
            if (typeof val === 'boolean') return val ? 1 : 0;
            const t = String(val || '').trim();
            if (t === '') return 0;
            if (isFormulaErrorStr(t)) throw feError(t);
            if (!isStrictNumStr(t)) throw feError('#VALUE!');
            const n = Number(t);
            if (!Number.isFinite(n)) throw feError('#VALUE!');
            return n;
        }

        function feToBool(val) {
            if (typeof val === 'boolean') return val;
            if (typeof val === 'number') return val !== 0;
            const u = String(val || '').trim().toUpperCase();
            if (u === '' || u === 'FALSE' || u === '0') return false;
            if (u === 'TRUE') return true;
            if (isStrictNumStr(u)) return Number(u) !== 0;
            return true;
        }

        function feFormat(val) {
            if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
            if (typeof val === 'number') {
                if (!Number.isFinite(val)) return '#ERR!';
                if (Object.is(val, -0)) return '0';
                return String(Number(val.toPrecision(12)));
            }
            return String(val ?? '');
        }

        function feCompare(a, b, op) {
            const aNum = typeof a === 'number' ? a : (typeof a === 'string' && isStrictNumStr(a) ? Number(a) : null);
            const bNum = typeof b === 'number' ? b : (typeof b === 'string' && isStrictNumStr(b) ? Number(b) : null);
            if (aNum !== null && bNum !== null) {
                if (op === '=') return aNum === bNum;
                if (op === '<>' || op === '!=') return aNum !== bNum;
                if (op === '<') return aNum < bNum;
                if (op === '<=') return aNum <= bNum;
                if (op === '>') return aNum > bNum;
                if (op === '>=') return aNum >= bNum;
            }
            const aS = String(a).toLowerCase();
            const bS = String(b).toLowerCase();
            if (op === '=') return aS === bS;
            if (op === '<>' || op === '!=') return aS !== bS;
            if (op === '<') return aS < bS;
            if (op === '<=') return aS <= bS;
            if (op === '>') return aS > bS;
            if (op === '>=') return aS >= bS;
            return false;
        }

        function feCollectNums(args) {
            const nums = [];
            for (const arg of args) {
                if (arg.kind === 'range') {
                    for (const v of arg.values) {
                        if (typeof v === 'number' && Number.isFinite(v)) nums.push(v);
                    }
                } else {
                    const v = arg.value;
                    if (typeof v === 'number' && Number.isFinite(v)) nums.push(v);
                    else if (typeof v === 'boolean') nums.push(v ? 1 : 0);
                    else if (typeof v === 'string' && v.trim() !== '') {
                        if (!isStrictNumStr(v)) throw feError('#VALUE!');
                        nums.push(Number(v.trim()));
                    }
                }
            }
            return nums;
        }

        function feInvokeFn(name, args) {
            if (name === 'SUM') return feCollectNums(args).reduce((a, b) => a + b, 0);
            if (name === 'AVERAGE' || name === 'AVG') {
                const nums = feCollectNums(args);
                if (nums.length === 0) throw feError('#DIV/0!');
                return nums.reduce((a, b) => a + b, 0) / nums.length;
            }
            if (name === 'COUNT') return feCollectNums(args).length;
            if (name === 'MIN') {
                const nums = feCollectNums(args);
                return nums.length === 0 ? 0 : Math.min(...nums);
            }
            if (name === 'MAX') {
                const nums = feCollectNums(args);
                return nums.length === 0 ? 0 : Math.max(...nums);
            }
            if (name === 'ROUND') {
                if (args.length < 1 || args.length > 2 || args[0].kind !== 'scalar') throw feError('#VALUE!');
                const val = feToNum(args[0].value);
                const digits = args.length === 2 && args[1].kind === 'scalar' ? Math.trunc(feToNum(args[1].value)) : 0;
                const factor = Math.pow(10, digits);
                return (!Number.isFinite(factor) || factor === 0) ? 0 : Math.round(val * factor) / factor;
            }
            if (name === 'ABS') {
                if (args.length !== 1 || args[0].kind !== 'scalar') throw feError('#VALUE!');
                return Math.abs(feToNum(args[0].value));
            }
            if (name === 'CONCAT') {
                let out = '';
                for (const arg of args) {
                    if (arg.kind === 'range') {
                        for (const v of arg.values) out += feFormat(v);
                    } else {
                        out += feFormat(arg.value);
                    }
                }
                return out;
            }
            throw feError('#VALUE!');
        }

        function feReadCell(ctx, row, col) {
            if (row < 0 || col < 0) throw feError('#REF!');
            const key = row + ',' + col;
            if (ctx.cache.has(key)) {
                const cached = ctx.cache.get(key);
                if (isFormulaErrorStr(cached)) throw feError(cached);
                return cached;
            }
            if (ctx.visiting.has(key)) throw feError('#CYCLE!');
            const raw = (ctx.rows[row] && ctx.rows[row][col]) ?? '';
            if (typeof raw !== 'string') return '';
            if (!raw.startsWith('=')) {
                if (raw === '') return '';
                if (isFormulaErrorStr(raw)) throw feError(raw);
                if (isStrictNumStr(raw)) return Number(raw.trim());
                const u = raw.trim().toUpperCase();
                if (u === 'TRUE') return true;
                if (u === 'FALSE') return false;
                return raw;
            }
            ctx.visiting.add(key);
            try {
                const res = feEvalExpr(raw.slice(1), ctx);
                ctx.cache.set(key, res);
                return res;
            } catch (err) {
                const code = (err && err.feCode) || '#ERR!';
                ctx.cache.set(key, code);
                throw feError(code);
            } finally {
                ctx.visiting.delete(key);
            }
        }

        function feEvalExpr(expr, ctx) {
            const trimmed = String(expr || '').trim();
            if (!trimmed) return '';
            const tokens = tokenizeFormula(trimmed);
            let pos = 0;
            const peek = (off) => tokens[pos + (off || 0)] || { kind: 'eof', value: '' };
            const consume = () => tokens[pos++] || { kind: 'eof', value: '' };

            function skipArg() {
                let depth = 0;
                while (peek(0).kind !== 'eof') {
                    const k = peek(0).kind;
                    if (k === 'lparen') { depth++; consume(); }
                    else if (k === 'rparen') { if (depth === 0) return; depth--; consume(); }
                    else if (k === 'comma' && depth === 0) return;
                    else consume();
                }
            }

            function parseComparison() {
                let left = parseAdditive();
                while (peek(0).kind === 'op' && ['=', '<>', '!=', '<', '<=', '>', '>='].includes(peek(0).value)) {
                    const op = consume().value;
                    const right = parseAdditive();
                    left = feCompare(left, right, op);
                }
                return left;
            }

            function parseAdditive() {
                let left = parseMultiplicative();
                while (peek(0).kind === 'op' && (peek(0).value === '+' || peek(0).value === '-')) {
                    const op = consume().value;
                    const right = parseMultiplicative();
                    const a = feToNum(left);
                    const b = feToNum(right);
                    left = op === '+' ? a + b : a - b;
                }
                return left;
            }

            function parseMultiplicative() {
                let left = parseUnary();
                while (peek(0).kind === 'op' && (peek(0).value === '*' || peek(0).value === '/')) {
                    const op = consume().value;
                    const right = parseUnary();
                    const a = feToNum(left);
                    const b = feToNum(right);
                    if (op === '/') {
                        if (b === 0) throw feError('#DIV/0!');
                        left = a / b;
                    } else {
                        left = a * b;
                    }
                }
                return left;
            }

            function parseUnary() {
                if (peek(0).kind === 'op' && (peek(0).value === '+' || peek(0).value === '-')) {
                    const op = consume().value;
                    const val = feToNum(parseUnary());
                    return op === '-' ? -val : val;
                }
                return parsePrimary();
            }

            function parseFnCall() {
                const fnName = consume().value.toUpperCase();
                consume(); // '('
                if (fnName === 'IF') {
                    if (peek(0).kind === 'rparen') throw feError('#VALUE!');
                    const cond = feToBool(parseComparison());
                    let thenVal = true;
                    let elseVal = false;
                    if (peek(0).kind === 'comma') {
                        consume();
                        if (cond) thenVal = parseComparison();
                        else skipArg();
                    } else throw feError('#VALUE!');
                    if (peek(0).kind === 'comma') {
                        consume();
                        if (!cond) elseVal = parseComparison();
                        else skipArg();
                    }
                    if (peek(0).kind !== 'rparen') throw feError('#ERR!');
                    consume();
                    return cond ? thenVal : elseVal;
                }
                const args = [];
                if (peek(0).kind !== 'rparen') {
                    while (true) {
                        if (peek(0).kind === 'ident' && peek(1).kind === 'colon' && peek(2).kind === 'ident' &&
                            (peek(3).kind === 'comma' || peek(3).kind === 'rparen')) {
                            const sRef = consume().value;
                            consume();
                            const eRef = consume().value;
                            const coords = expandCellRange(sRef + ':' + eRef);
                            if (!coords) throw feError('#REF!');
                            args.push({ kind: 'range', values: coords.map((co) => feReadCell(ctx, co.row, co.col)) });
                        } else {
                            args.push({ kind: 'scalar', value: parseComparison() });
                        }
                        if (peek(0).kind === 'comma') { consume(); continue; }
                        break;
                    }
                }
                if (peek(0).kind !== 'rparen') throw feError('#ERR!');
                consume();
                return feInvokeFn(fnName, args);
            }

            function parsePrimary() {
                const tok = peek(0);
                if (tok.kind === 'number') { consume(); return Number(tok.value); }
                if (tok.kind === 'string') { consume(); return tok.value; }
                if (tok.kind === 'lparen') {
                    consume();
                    const v = parseComparison();
                    if (peek(0).kind !== 'rparen') throw feError('#ERR!');
                    consume();
                    return v;
                }
                if (tok.kind === 'ident') {
                    if (peek(1).kind === 'lparen') return parseFnCall();
                    consume();
                    const u = tok.value.toUpperCase();
                    if (u === 'TRUE') return true;
                    if (u === 'FALSE') return false;
                    const coord = parseCellRefStr(tok.value);
                    if (!coord) throw feError('#REF!');
                    return feReadCell(ctx, coord.row, coord.col);
                }
                throw feError('#ERR!');
            }

            const result = parseComparison();
            if (peek(0).kind !== 'eof') throw feError('#ERR!');
            return result;
        }

        function evaluateSheetRows(rows) {
            const ctx = { rows, visiting: new Set(), cache: new Map() };
            return rows.map((row, rIdx) =>
                row.map((cell, cIdx) => {
                    if (typeof cell !== 'string' || !cell.startsWith('=')) {
                        return cell === undefined || cell === null ? '' : String(cell);
                    }
                    try {
                        return feFormat(feReadCell(ctx, rIdx, cIdx));
                    } catch (err) {
                        return (err && err.feCode) || '#ERR!';
                    }
                })
            );
        }

        function parseClipboardTsvText(text) {
            if (!text) return [];
            const normalized = text.replace(/\\r\\n/g, '\\n').replace(/\\r/g, '\\n');
            const trimmed = normalized.endsWith('\\n') ? normalized.slice(0, -1) : normalized;
            if (trimmed === '') return [];
            const delim = trimmed.includes('\\t') ? '\\t' : (trimmed.includes(',') ? ',' : '\\t');
            const rows = [];
            let curRow = [];
            let curCell = '';
            let inQuotes = false;
            for (let i = 0; i < trimmed.length; i++) {
                const ch = trimmed[i];
                if (inQuotes) {
                    if (ch === '"') {
                        if (trimmed[i + 1] === '"') { curCell += '"'; i++; }
                        else inQuotes = false;
                    } else curCell += ch;
                } else if (ch === '"' && curCell === '') {
                    inQuotes = true;
                } else if (ch === delim) {
                    curRow.push(curCell); curCell = '';
                } else if (ch === '\\n') {
                    curRow.push(curCell); rows.push(curRow); curRow = []; curCell = '';
                } else {
                    curCell += ch;
                }
            }
            curRow.push(curCell);
            rows.push(curRow);
            return rows;
        }

        function sortRowsByColumn(rows, colIdx, direction, keepHeader) {
            if (rows.length <= 1 || colIdx < 0) return rows.map((r) => [...r]);
            const evaluated = evaluateSheetRows(rows);
            const startIdx = keepHeader ? 1 : 0;
            const header = keepHeader ? [[...rows[0]]] : [];
            const indexed = rows.slice(startIdx).map((row, i) => ({
                row: [...row],
                evalVal: String((evaluated[startIdx + i] && evaluated[startIdx + i][colIdx]) || '').trim()
            }));
            const dir = direction === 'desc' ? -1 : 1;
            indexed.sort((a, b) => {
                const aEmpty = a.evalVal === '';
                const bEmpty = b.evalVal === '';
                if (aEmpty && bEmpty) return 0;
                if (aEmpty) return 1;
                if (bEmpty) return -1;
                const aNum = isStrictNumStr(a.evalVal) ? Number(a.evalVal) : null;
                const bNum = isStrictNumStr(b.evalVal) ? Number(b.evalVal) : null;
                if (aNum !== null && bNum !== null) return (aNum - bNum) * dir;
                return a.evalVal.localeCompare(b.evalVal, undefined, { numeric: true, sensitivity: 'base' }) * dir;
            });
            return [...header, ...indexed.map((it) => it.row)];
        }

        // ---------- 撤销 / 重做栈（最多 50 份快照） ----------

        function cloneSheetsState() {
            return {
                sheets: (model.sheets || []).map((s) => ({
                    name: s.name,
                    rows: (s.rows || []).map((r) => [...r])
                })),
                activeSheetIdx,
                selectedRow,
                selectedCol
            };
        }

        function pushUndoSnapshot() {
            if (model.type !== 'spreadsheet') return;
            undoStack.push(cloneSheetsState());
            if (undoStack.length > MAX_UNDO_SNAPSHOTS) {
                undoStack.shift();
            }
            redoStack = [];
            if (updateToolbarStateFn) updateToolbarStateFn();
        }

        function restoreSheetsSnapshot(snap) {
            if (!snap || model.type !== 'spreadsheet') return;
            model.sheets = snap.sheets.map((s) => ({
                name: s.name,
                rows: s.rows.map((r) => [...r])
            }));
            activeSheetIdx = Math.max(0, Math.min(model.sheets.length - 1, snap.activeSheetIdx));
            activeThumbIdx = activeSheetIdx;
            selectedRow = snap.selectedRow;
            selectedCol = snap.selectedCol;
            markDirty();
            if (refreshGridFn) refreshGridFn();
            syncSession({
                activeThumbnailIndex: activeSheetIdx,
                sheetCount: model.sheets.length,
                thumbnails: buildThumbnailsLocal()
            });
            if (updateToolbarStateFn) updateToolbarStateFn();
        }

        function performUndo() {
            if (model.type !== 'spreadsheet' || !editMode || undoStack.length === 0) return;
            commitInlineCell(true);
            redoStack.push(cloneSheetsState());
            const prev = undoStack.pop();
            restoreSheetsSnapshot(prev);
        }

        function performRedo() {
            if (model.type !== 'spreadsheet' || !editMode || redoStack.length === 0) return;
            commitInlineCell(true);
            undoStack.push(cloneSheetsState());
            const next = redoStack.pop();
            restoreSheetsSnapshot(next);
        }

        // ---------- 单色 16x16 SVG 图标构建器 ----------

        function createToolbarSvg(pathsHtml) {
            const ns = 'http://www.w3.org/2000/svg';
            const svg = document.createElementNS(ns, 'svg');
            svg.setAttribute('viewBox', '0 0 16 16');
            svg.setAttribute('fill', 'none');
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '1.5');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
            svg.setAttribute('aria-hidden', 'true');
            svg.innerHTML = pathsHtml;
            return svg;
        }

        const SHEET_ICONS = {
            addRow: '<rect x="2" y="2.5" width="12" height="4" rx="1"/><path d="M8 9.5v4M6 11.5h4"/>',
            delRow: '<rect x="2" y="2.5" width="12" height="4" rx="1"/><path d="M5.5 11.5h5"/>',
            addCol: '<rect x="2.5" y="2" width="4" height="12" rx="1"/><path d="M11.5 6v4M9.5 8h4"/>',
            delCol: '<rect x="2.5" y="2" width="4" height="12" rx="1"/><path d="M9.5 8h4"/>',
            sortAsc: '<path d="M5 3v10M5 3L2.5 5.5M5 3l2.5 2.5M9.5 5h4M9.5 8.5h3M9.5 12h2"/>',
            sortDesc: '<path d="M5 3v10M5 13l-2.5-2.5M5 13l2.5-2.5M9.5 4h2M9.5 7.5h3M9.5 11h4"/>',
            undo: '<path d="M4.5 6H10a3.5 3.5 0 1 1 0 7H7.5M4.5 6L7 3.5M4.5 6L7 8.5"/>',
            redo: '<path d="M11.5 6H6a3.5 3.5 0 1 0 0 7h2.5M11.5 6L9 3.5M11.5 6L9 8.5"/>',
            save: '<path d="M3 2.5h8l2.5 2.5v8.5h-10.5z"/><path d="M5.5 2.5v3.5h4.5V2.5M5.5 13.5v-4h5v4"/>',
            external: '<path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M12 9.5v3.5a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1H7"/>'
        };

        // ---------- 电子表格（公式栏 + 实时求值 + 单点选中 + 双击/F2/键入行内编辑） ----------

        function syncFormulaBar() {
            if (model.type !== 'spreadsheet') return;
            const sheet = model.sheets[activeSheetIdx] || { rows: [] };
            const rawVal = (sheet.rows[selectedRow] && sheet.rows[selectedRow][selectedCol]) || '';
            if (formulaBarRefEl) {
                formulaBarRefEl.textContent = colToLetter(selectedCol) + (selectedRow + 1);
            }
            if (formulaBarInputEl && document.activeElement !== formulaBarInputEl) {
                formulaBarInputEl.value = rawVal;
            }
        }

        function emitActiveCell() {
            if (model.type !== 'spreadsheet') return;
            syncFormulaBar();
            const sheet = model.sheets[activeSheetIdx] || { name: 'Sheet1', rows: [] };
            const value = (sheet.rows[selectedRow] && sheet.rows[selectedRow][selectedCol]) || '';
            vscode.postMessage({
                type: 'ACTIVE_CELL_CHANGED',
                activeCell: {
                    sheetIndex: activeSheetIdx,
                    sheetName: sheet.name || ('Sheet' + (activeSheetIdx + 1)),
                    row: selectedRow,
                    col: selectedCol,
                    address: colToLetter(selectedCol) + (selectedRow + 1),
                    value
                }
            });
        }

        function refreshEvaluatedDisplay() {
            if (model.type !== 'spreadsheet') return;
            const sheet = model.sheets[activeSheetIdx] || { rows: [] };
            const evaluated = evaluateSheetRows(sheet.rows);
            const cells = container.querySelectorAll('td.cell-data');
            cells.forEach((td) => {
                if (td.classList.contains('cell-editing')) return;
                const r = parseInt(td.getAttribute('data-r') || '0', 10);
                const c = parseInt(td.getAttribute('data-c') || '0', 10);
                const rawVal = (sheet.rows[r] && sheet.rows[r][c]) || '';
                const isFormula = typeof rawVal === 'string' && rawVal.startsWith('=');
                const displayVal = isFormula ? ((evaluated[r] && evaluated[r][c]) ?? '') : rawVal;
                td.textContent = displayVal;
                td.classList.toggle('cell-formula', isFormula);
                td.classList.toggle('cell-error', isFormulaErrorStr(displayVal));
                if (isFormula) {
                    td.setAttribute('title', '公式: ' + rawVal);
                } else {
                    td.removeAttribute('title');
                }
            });
        }

        function setCellValueInModel(r, c, value, recordUndo) {
            if (model.type !== 'spreadsheet') return;
            const sheet = model.sheets[activeSheetIdx];
            if (!sheet) return;
            const current = (sheet.rows[r] && sheet.rows[r][c]) || '';
            if (current === value) return;
            if (recordUndo !== false) {
                pushUndoSnapshot();
            }
            while (sheet.rows.length <= r) sheet.rows.push([]);
            const row = sheet.rows[r];
            while (row.length <= c) row.push('');
            row[c] = value;
            markDirty();
            syncSession({ thumbnails: buildThumbnailsLocal() });
        }

        function commitInlineCell(shouldSave) {
            if (!editingCell) return;
            const { td, r, c, input, original } = editingCell;
            const nextVal = shouldSave ? input.value : original;
            editingCell = null;
            td.classList.remove('cell-editing');
            if (shouldSave && nextVal !== original) {
                setCellValueInModel(r, c, nextVal, true);
            }
            refreshEvaluatedDisplay();
            if (shouldSave) {
                emitActiveCell();
            }
        }

        function beginInlineCellEdit(r, c, initialChar) {
            if (!editMode || model.type !== 'spreadsheet') return;
            commitInlineCell(true);
            const td = container.querySelector('td.cell-data[data-r="' + r + '"][data-c="' + c + '"]');
            if (!td) return;
            const sheet = model.sheets[activeSheetIdx] || { rows: [] };
            const original = (sheet.rows[r] && sheet.rows[r][c]) || '';
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'cell-inline-input';
            input.value = initialChar !== undefined ? initialChar : original;
            td.classList.add('cell-editing');
            td.textContent = '';
            td.appendChild(input);
            editingCell = { td, r, c, input, original };
            input.focus();
            if (initialChar !== undefined) {
                input.setSelectionRange(input.value.length, input.value.length);
            } else {
                input.select();
            }

            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    commitInlineCell(true);
                    selectGridCell(r + 1, c);
                    const box = container.querySelector('.grid-scroll-box');
                    if (box) box.focus();
                } else if (e.key === 'Tab') {
                    e.preventDefault();
                    e.stopPropagation();
                    commitInlineCell(true);
                    const nextCol = e.shiftKey ? Math.max(0, c - 1) : c + 1;
                    selectGridCell(r, nextCol);
                    const box = container.querySelector('.grid-scroll-box');
                    if (box) box.focus();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    commitInlineCell(false);
                    const box = container.querySelector('.grid-scroll-box');
                    if (box) box.focus();
                }
            });
            input.addEventListener('blur', () => {
                if (editingCell && editingCell.input === input) {
                    commitInlineCell(true);
                }
            });
        }

        function selectGridCell(r, c) {
            const sheet = model.sheets[activeSheetIdx] || { rows: [] };
            const maxDataCols = sheet.rows.reduce((m, row) => Math.max(m, row.length), 0);
            const totalRows = Math.max(MIN_ROWS, sheet.rows.length + extraGridRows);
            const totalCols = Math.max(MIN_COLS, maxDataCols + extraGridCols);
            selectedRow = Math.max(0, Math.min(totalRows - 1, r));
            selectedCol = Math.max(0, Math.min(totalCols - 1, c));
            container.querySelectorAll('td.cell-selected').forEach((el) => el.classList.remove('cell-selected'));
            const target = container.querySelector('td.cell-data[data-r="' + selectedRow + '"][data-c="' + selectedCol + '"]');
            if (target) {
                target.classList.add('cell-selected');
                target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
            emitActiveCell();
        }

        function renderSpreadsheet(m) {
            if (!Array.isArray(m.sheets) || m.sheets.length === 0) {
                m.sheets = [{ name: 'Sheet1', rows: [] }];
            }
            activeSheetIdx = Math.max(0, Math.min(m.sheets.length - 1, activeSheetIdx));
            activeThumbIdx = activeSheetIdx;

            const wrap = document.createElement('div');
            wrap.className = 'spreadsheet-container';

            // 1. 顶部单色 SVG 表格操作工具栏
            const toolbar = document.createElement('div');
            toolbar.className = 'sheet-action-toolbar';

            const editButtons = [];
            let undoBtn = null;
            let redoBtn = null;

            function makeTbButton(iconKey, label, title, onClick, opts) {
                opts = opts || {};
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'sheet-tb-btn' + (opts.primary ? ' primary' : '');
                btn.title = title;
                btn.appendChild(createToolbarSvg(SHEET_ICONS[iconKey]));
                const span = document.createElement('span');
                span.textContent = label;
                btn.appendChild(span);
                btn.addEventListener('click', onClick);
                if (opts.requiresEdit !== false) {
                    editButtons.push(btn);
                }
                toolbar.appendChild(btn);
                return btn;
            }

            function addSep() {
                const sep = document.createElement('span');
                sep.className = 'sheet-tb-sep';
                toolbar.appendChild(sep);
            }

            makeTbButton('addRow', '+ 行', '在当前选中行下方插入空白行', () => handleHostCommand('addRow', {}));
            makeTbButton('delRow', '- 行', '删除当前选中行', () => handleHostCommand('deleteRow', {}));
            makeTbButton('addCol', '+ 列', '在当前选中列右侧插入空白列', () => handleHostCommand('addCol', {}));
            makeTbButton('delCol', '- 列', '删除当前选中列', () => handleHostCommand('deleteCol', {}));
            addSep();
            makeTbButton('sortAsc', '升序', '按当前选中列升序排序（保留第 1 行表头）', () => handleHostCommand('sortCol', { direction: 'asc' }));
            makeTbButton('sortDesc', '降序', '按当前选中列降序排序（保留第 1 行表头）', () => handleHostCommand('sortCol', { direction: 'desc' }));
            addSep();
            undoBtn = makeTbButton('undo', '撤销', '撤销上一步操作（Cmd/Ctrl+Z）', () => performUndo());
            redoBtn = makeTbButton('redo', '重做', '重做已撤销的操作（Cmd/Ctrl+Shift+Z）', () => performRedo());
            addSep();
            makeTbButton('save', '保存', '保存并写回磁盘（Cmd/Ctrl+S）', () => triggerSave());

            const spacer = document.createElement('span');
            spacer.className = 'sheet-tb-spacer';
            toolbar.appendChild(spacer);

            makeTbButton(
                'external',
                '在 LibreOffice 中编辑',
                '在本地 LibreOffice Calc 桌面端打开完整编辑（保存后自动热重载）',
                () => {
                    vscode.postMessage({ type: 'OPEN_IN_LIBREOFFICE' });
                },
                { primary: true, requiresEdit: false }
            );

            // 2. 公式栏 (#sheetFormulaBar)
            const formulaBar = document.createElement('div');
            formulaBar.id = 'sheetFormulaBar';

            const cellRefEl = document.createElement('span');
            cellRefEl.id = 'sheetCellRef';
            cellRefEl.className = 'sheet-cell-ref';
            cellRefEl.textContent = colToLetter(selectedCol) + (selectedRow + 1);

            const fxBadge = document.createElement('span');
            fxBadge.className = 'sheet-fx-badge';
            fxBadge.textContent = 'fx';
            fxBadge.title = '支持 SUM / AVERAGE / COUNT / MIN / MAX / IF / ROUND / ABS / CONCAT 与四则运算';

            const formulaInput = document.createElement('input');
            formulaInput.id = 'sheetFormulaInput';
            formulaInput.type = 'text';
            formulaInput.placeholder = '输入数值、文本或公式（例如 =SUM(A1:A5)），按 Enter 应用';
            formulaInput.disabled = !editMode;

            formulaBarRefEl = cellRefEl;
            formulaBarInputEl = formulaInput;

            formulaInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!editMode) return;
                    setCellValueInModel(selectedRow, selectedCol, formulaInput.value, true);
                    refreshEvaluatedDisplay();
                    emitActiveCell();
                    scrollBox.focus();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    const sheet = m.sheets[activeSheetIdx] || { rows: [] };
                    formulaInput.value = (sheet.rows[selectedRow] && sheet.rows[selectedRow][selectedCol]) || '';
                    scrollBox.focus();
                }
            });

            formulaBar.appendChild(cellRefEl);
            formulaBar.appendChild(fxBadge);
            formulaBar.appendChild(formulaInput);

            function updateToolbarState() {
                editButtons.forEach((btn) => {
                    if (btn === undoBtn) {
                        btn.disabled = !editMode || undoStack.length === 0;
                    } else if (btn === redoBtn) {
                        btn.disabled = !editMode || redoStack.length === 0;
                    } else {
                        btn.disabled = !editMode;
                    }
                });
                formulaInput.disabled = !editMode;
            }
            updateToolbarStateFn = updateToolbarState;

            const scrollBox = document.createElement('div');
            scrollBox.className = 'grid-scroll-box';
            scrollBox.tabIndex = 0;

            const tabsBar = document.createElement('div');
            tabsBar.className = 'sheet-tabs-bar';

            function beginRenameSheetTab(tabEl, idx) {
                if (!editMode || m.format === 'csv') return;
                const sheet = m.sheets[idx];
                if (!sheet) return;
                const originalName = sheet.name || ('Sheet' + (idx + 1));
                const input = document.createElement('input');
                input.type = 'text';
                input.className = 'sheet-tab-rename-input';
                input.value = originalName;
                tabEl.textContent = '';
                tabEl.appendChild(input);
                input.focus();
                input.select();

                let settled = false;
                const finish = (commit) => {
                    if (settled) return;
                    settled = true;
                    const trimmed = input.value.trim().slice(0, 31);
                    if (commit && trimmed && trimmed !== originalName) {
                        pushUndoSnapshot();
                        sheet.name = trimmed;
                        markDirty();
                        syncSession({ thumbnails: buildThumbnailsLocal() });
                    }
                    updateGrid();
                };
                input.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        finish(true);
                    } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        finish(false);
                    }
                });
                input.addEventListener('blur', () => finish(true));
            }

            function updateGrid() {
                editingCell = null;
                tabsBar.innerHTML = '';
                m.sheets.forEach((sheet, idx) => {
                    const tab = document.createElement('div');
                    tab.className = 'sheet-tab' + (idx === activeSheetIdx ? ' active' : '');
                    const labelSpan = document.createElement('span');
                    labelSpan.textContent = sheet.name || ('Sheet' + (idx + 1));
                    tab.appendChild(labelSpan);

                    tab.addEventListener('click', () => {
                        if (idx === activeSheetIdx) return;
                        commitInlineCell(true);
                        activeSheetIdx = idx;
                        activeThumbIdx = idx;
                        selectedRow = 0;
                        selectedCol = 0;
                        updateGrid();
                        syncSession({
                            activeThumbnailIndex: idx,
                            sheetCount: m.sheets.length,
                            thumbnails: buildThumbnailsLocal()
                        });
                    });

                    if (editMode && m.format !== 'csv') {
                        tab.title = '双击重命名工作表';
                        tab.addEventListener('dblclick', (e) => {
                            e.stopPropagation();
                            activeSheetIdx = idx;
                            beginRenameSheetTab(tab, idx);
                        });
                        if (m.sheets.length > 1) {
                            const closeBtn = document.createElement('button');
                            closeBtn.type = 'button';
                            closeBtn.className = 'sheet-tab-close';
                            closeBtn.title = '删除工作表';
                            closeBtn.textContent = '×';
                            closeBtn.addEventListener('click', (e) => {
                                e.stopPropagation();
                                activeSheetIdx = idx;
                                handleHostCommand('deleteSheet', {});
                            });
                            tab.appendChild(closeBtn);
                        }
                    }

                    tabsBar.appendChild(tab);
                });

                if (editMode && m.format !== 'csv') {
                    const addTabBtn = document.createElement('button');
                    addTabBtn.type = 'button';
                    addTabBtn.className = 'sheet-tab-add';
                    addTabBtn.title = '新增工作表';
                    addTabBtn.textContent = '+';
                    addTabBtn.addEventListener('click', () => handleHostCommand('addSheet', {}));
                    tabsBar.appendChild(addTabBtn);
                }

                scrollBox.innerHTML = '';
                const currentSheet = m.sheets[activeSheetIdx] || { name: 'Sheet1', rows: [] };
                const evaluatedRows = evaluateSheetRows(currentSheet.rows);
                const maxDataCols = currentSheet.rows.reduce((max, r) => Math.max(max, r.length), 0);
                const rowCount = Math.max(MIN_ROWS, currentSheet.rows.length + extraGridRows);
                const colCount = Math.max(MIN_COLS, maxDataCols + extraGridCols);

                const table = document.createElement('table');
                table.className = 'excel-table';

                const thead = document.createElement('thead');
                const headerTr = document.createElement('tr');
                const cornerTh = document.createElement('th');
                cornerTh.innerText = '#';
                headerTr.appendChild(cornerTh);

                for (let c = 0; c < colCount; c++) {
                    const th = document.createElement('th');
                    th.innerText = colToLetter(c);
                    headerTr.appendChild(th);
                }
                thead.appendChild(headerTr);
                table.appendChild(thead);

                const tbody = document.createElement('tbody');
                for (let rIdx = 0; rIdx < rowCount; rIdx++) {
                    const row = currentSheet.rows[rIdx] || [];
                    const evalRow = evaluatedRows[rIdx] || [];
                    const tr = document.createElement('tr');
                    const numTd = document.createElement('td');
                    numTd.className = 'row-num';
                    numTd.innerText = String(rIdx + 1);
                    tr.appendChild(numTd);

                    for (let cIdx = 0; cIdx < colCount; cIdx++) {
                        const td = document.createElement('td');
                        td.className = 'cell-data';
                        if (rIdx === selectedRow && cIdx === selectedCol) {
                            td.classList.add('cell-selected');
                        }
                        const rawVal = row[cIdx] ?? '';
                        const isFormula = typeof rawVal === 'string' && rawVal.startsWith('=');
                        const displayVal = isFormula ? (evalRow[cIdx] ?? '') : rawVal;
                        td.textContent = displayVal;
                        if (isFormula) {
                            td.classList.add('cell-formula');
                            td.setAttribute('title', '公式: ' + rawVal);
                        }
                        if (isFormulaErrorStr(displayVal)) {
                            td.classList.add('cell-error');
                        }
                        td.setAttribute('data-r', String(rIdx));
                        td.setAttribute('data-c', String(cIdx));
                        td.addEventListener('click', () => {
                            if (editingCell && editingCell.r === rIdx && editingCell.c === cIdx) return;
                            commitInlineCell(true);
                            selectGridCell(rIdx, cIdx);
                            scrollBox.focus();
                        });
                        td.addEventListener('dblclick', () => {
                            selectGridCell(rIdx, cIdx);
                            beginInlineCellEdit(rIdx, cIdx);
                        });
                        tr.appendChild(td);
                    }
                    tbody.appendChild(tr);
                }
                table.appendChild(tbody);
                scrollBox.appendChild(table);
                updateToolbarState();
                emitActiveCell();
            }

            // 多单元格剪贴板粘贴（Excel / LibreOffice / 网页表格 TSV/CSV）
            scrollBox.addEventListener('paste', (e) => {
                if (!editMode || editingCell) return;
                const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
                if (!text) return;
                const matrix = parseClipboardTsvText(text);
                if (matrix.length === 0) return;
                e.preventDefault();
                const sheet = m.sheets[activeSheetIdx];
                if (!sheet) return;
                pushUndoSnapshot();
                let maxCols = 0;
                for (let dr = 0; dr < matrix.length; dr++) {
                    const tr = selectedRow + dr;
                    while (sheet.rows.length <= tr) sheet.rows.push([]);
                    const srcRow = matrix[dr];
                    maxCols = Math.max(maxCols, srcRow.length);
                    for (let dc = 0; dc < srcRow.length; dc++) {
                        const tc = selectedCol + dc;
                        while (sheet.rows[tr].length <= tc) sheet.rows[tr].push('');
                        sheet.rows[tr][tc] = srcRow[dc];
                    }
                }
                markDirty();
                updateGrid();
                syncSession({ thumbnails: buildThumbnailsLocal() });
                showToast('已粘贴 ' + matrix.length + '×' + maxCols + ' 区域', false);
            });

            scrollBox.addEventListener('keydown', (e) => {
                if (editingCell) return;
                if (e.altKey && (e.key === '[' || e.key === '【' || e.code === 'BracketLeft' || e.key === ']' || e.key === '】' || e.code === 'BracketRight')) {
                    return;
                }
                const isBracket = e.key === '[' || e.key === ']' || e.key === '【' || e.key === '】' ||
                    (!e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight'));
                if (isBracket) return;

                if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    selectGridCell(selectedRow - 1, selectedCol);
                } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    selectGridCell(selectedRow + 1, selectedCol);
                } else if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    selectGridCell(selectedRow, selectedCol - 1);
                } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    selectGridCell(selectedRow, selectedCol + 1);
                } else if (e.key === 'F2' || e.key === 'Enter') {
                    if (editMode) {
                        e.preventDefault();
                        beginInlineCellEdit(selectedRow, selectedCol);
                    }
                } else if (e.key === 'Backspace' || e.key === 'Delete') {
                    if (editMode) {
                        e.preventDefault();
                        setCellValueInModel(selectedRow, selectedCol, '', true);
                        refreshEvaluatedDisplay();
                        emitActiveCell();
                    }
                } else if (editMode && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    e.preventDefault();
                    beginInlineCellEdit(selectedRow, selectedCol, e.key);
                }
            });

            refreshGridFn = updateGrid;
            updateGrid();
            wrap.appendChild(toolbar);
            wrap.appendChild(formulaBar);
            wrap.appendChild(scrollBox);
            wrap.appendChild(tabsBar);
            container.appendChild(wrap);
        }

        // ---------- 文档 ----------

        function renderDocument(m) {
            const wrap = document.createElement('div');
            wrap.className = 'document-container';

            const titleH = document.createElement('h1');
            titleH.className = 'doc-title';
            titleH.innerText = m.title || m.fileName;
            titleH.addEventListener('input', markDirty);
            wrap.appendChild(titleH);

            const bodyDiv = document.createElement('div');
            bodyDiv.className = 'doc-body';

            const items = docLayout && Array.isArray(docLayout.items) ? docLayout.items : null;
            if (items && items.length > 0) {
                items.forEach((item) => {
                    if (item.type === 'heading') {
                        const lvl = Math.min(6, Math.max(1, item.level || 2));
                        const hEl = document.createElement('h' + lvl);
                        hEl.className = 'doc-heading';
                        hEl.setAttribute('data-thumb-index', String(item.thumbIndex));
                        hEl.innerText = item.text;
                        bodyDiv.appendChild(hEl);
                    } else {
                        const pEl = document.createElement('p');
                        pEl.setAttribute('data-thumb-index', String(item.thumbIndex));
                        pEl.innerText = item.text;
                        bodyDiv.appendChild(pEl);
                    }
                });
            } else {
                const paras = Array.isArray(m.paragraphs) ? m.paragraphs : [];
                paras.forEach((p, idx) => {
                    const pEl = document.createElement('p');
                    pEl.setAttribute('data-thumb-index', String(Math.floor(idx / 6)));
                    pEl.innerText = p;
                    bodyDiv.appendChild(pEl);
                });
            }

            bodyDiv.addEventListener('input', markDirty);
            bodyDiv.addEventListener('mouseup', saveSelectionIfInsideDoc);
            bodyDiv.addEventListener('keyup', saveSelectionIfInsideDoc);

            let scrollRaf = null;
            wrap.addEventListener('scroll', () => {
                if (scrollRaf) return;
                scrollRaf = requestAnimationFrame(() => {
                    scrollRaf = null;
                    const blocks = bodyDiv.querySelectorAll('[data-thumb-index]');
                    if (!blocks.length) return;
                    const topEdge = wrap.getBoundingClientRect().top + 48;
                    let bestIdx = 0;
                    for (const el of blocks) {
                        const rect = el.getBoundingClientRect();
                        if (rect.top <= topEdge) {
                            bestIdx = parseInt(el.getAttribute('data-thumb-index') || '0', 10);
                        } else {
                            break;
                        }
                    }
                    if (bestIdx !== activeThumbIdx) {
                        activeThumbIdx = bestIdx;
                        syncSession({ activeThumbnailIndex: bestIdx });
                    }
                });
            });

            wrap.appendChild(bodyDiv);
            container.appendChild(wrap);
        }

        document.addEventListener('selectionchange', () => {
            if (model.type === 'document') {
                saveSelectionIfInsideDoc();
            }
        });

        // ---------- 幻灯片（无侧边导航栏，居中可编辑画布） ----------

        function renderPresentation(m) {
            if (!Array.isArray(m.slides) || m.slides.length === 0) {
                m.slides = [{ index: 1, title: '新建幻灯片', bullets: [] }];
            }
            activeSlideIdx = Math.max(0, Math.min(m.slides.length - 1, activeSlideIdx));
            activeThumbIdx = activeSlideIdx;

            const wrap = document.createElement('div');
            wrap.className = 'presentation-container';

            const stage = document.createElement('div');
            stage.className = 'slide-stage';

            function syncSlideHub() {
                const current = m.slides[activeSlideIdx];
                syncSession({
                    activeThumbnailIndex: activeSlideIdx,
                    slideTitle: current ? current.title : '',
                    thumbnails: buildThumbnailsLocal()
                });
            }

            function updateSlide() {
                activeSlideIdx = Math.max(0, Math.min(m.slides.length - 1, activeSlideIdx));
                activeThumbIdx = activeSlideIdx;
                stage.innerHTML = '';
                const slide = m.slides[activeSlideIdx] || { index: 1, title: '无标题', bullets: [] };
                if (!Array.isArray(slide.bullets)) slide.bullets = [];

                const card = document.createElement('div');
                card.className = 'slide-card';

                if (editMode) {
                    const titleInput = document.createElement('input');
                    titleInput.type = 'text';
                    titleInput.className = 'slide-title-input';
                    titleInput.value = slide.title || '';
                    titleInput.placeholder = '输入幻灯片标题...';
                    titleInput.addEventListener('input', (e) => {
                        slide.title = e.target.value;
                        markDirty();
                        syncSlideHub();
                    });
                    card.appendChild(titleInput);

                    const ul = document.createElement('ul');
                    ul.className = 'slide-bullets';
                    slide.bullets.forEach((b, bIdx) => {
                        const li = document.createElement('li');
                        const inp = document.createElement('input');
                        inp.type = 'text';
                        inp.className = 'slide-bullet-input';
                        inp.value = b;
                        inp.placeholder = '输入要点内容...';
                        inp.addEventListener('input', (e) => {
                            slide.bullets[bIdx] = e.target.value;
                            markDirty();
                            syncSlideHub();
                        });
                        const delBtn = document.createElement('button');
                        delBtn.className = 'slide-bullet-del';
                        delBtn.textContent = '删除';
                        delBtn.onclick = () => {
                            slide.bullets.splice(bIdx, 1);
                            markDirty();
                            updateSlide();
                            syncSlideHub();
                        };
                        li.appendChild(inp);
                        li.appendChild(delBtn);
                        ul.appendChild(li);
                    });
                    card.appendChild(ul);

                    const addBulletBtn = document.createElement('button');
                    addBulletBtn.className = 'slide-add-bullet-btn';
                    addBulletBtn.textContent = '+ 添加要点';
                    addBulletBtn.onclick = () => {
                        slide.bullets.push('新要点');
                        markDirty();
                        updateSlide();
                        syncSlideHub();
                    };
                    card.appendChild(addBulletBtn);

                    const notesInput = document.createElement('textarea');
                    notesInput.className = 'slide-notes-input';
                    notesInput.value = slide.notes || '';
                    notesInput.placeholder = '输入演说者备注...';
                    notesInput.addEventListener('input', (e) => {
                        slide.notes = e.target.value;
                        markDirty();
                        syncSlideHub();
                    });
                    card.appendChild(notesInput);
                } else {
                    const titleDiv = document.createElement('div');
                    titleDiv.className = 'slide-title';
                    titleDiv.innerText = slide.title || ('幻灯片 ' + (activeSlideIdx + 1));
                    card.appendChild(titleDiv);

                    const ul = document.createElement('ul');
                    ul.className = 'slide-bullets';
                    slide.bullets.forEach((b) => {
                        const li = document.createElement('li');
                        li.innerText = b;
                        ul.appendChild(li);
                    });
                    card.appendChild(ul);

                    if (slide.notes) {
                        const noteDiv = document.createElement('div');
                        noteDiv.className = 'slide-notes';
                        noteDiv.innerText = '演说者备注: ' + slide.notes;
                        card.appendChild(noteDiv);
                    }
                }

                stage.appendChild(card);
            }

            refreshSlideFn = updateSlide;
            updateSlide();
            wrap.appendChild(stage);
            container.appendChild(wrap);
        }

        // ---------- 快捷键：[ / ] 与 【 / 】 翻页、Escape 退出输入态、Cmd/Ctrl+S 保存 ----------

        function isTextEditingElement(el) {
            if (!el) return false;
            const tag = el.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
            if (el.isContentEditable) return true;
            return false;
        }

        window.addEventListener('keydown', (e) => {
            if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'S')) {
                e.preventDefault();
                triggerSave();
                return;
            }

            if (model.type === 'spreadsheet' && editMode && !editingCell && !isTextEditingElement(document.activeElement)) {
                if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z')) {
                    e.preventDefault();
                    if (e.shiftKey) {
                        performRedo();
                    } else {
                        performUndo();
                    }
                    return;
                }
                if ((e.metaKey || e.ctrlKey) && (e.key === 'y' || e.key === 'Y')) {
                    e.preventDefault();
                    performRedo();
                    return;
                }
            }

            const prevBracket = e.key === '[' || e.key === '【' || (e.code === 'BracketLeft' && !e.shiftKey);
            const nextBracket = e.key === ']' || e.key === '】' || (e.code === 'BracketRight' && !e.shiftKey);

            if (e.altKey && (prevBracket || nextBracket)) {
                e.preventDefault();
                vscode.postMessage({ type: 'NAV_STEP', delta: prevBracket ? -1 : 1 });
                return;
            }

            if (e.key === 'Escape' && !editingCell && isTextEditingElement(document.activeElement)) {
                document.activeElement.blur();
                return;
            }

            if (!editingCell && !isTextEditingElement(document.activeElement) && !e.ctrlKey && !e.metaKey && !e.altKey) {
                if (prevBracket) {
                    e.preventDefault();
                    vscode.postMessage({ type: 'NAV_STEP', delta: -1 });
                } else if (nextBracket) {
                    e.preventDefault();
                    vscode.postMessage({ type: 'NAV_STEP', delta: 1 });
                } else if (model.type === 'presentation') {
                    if (e.key === 'PageDown') {
                        e.preventDefault();
                        vscode.postMessage({ type: 'NAV_STEP', delta: 1 });
                    } else if (e.key === 'PageUp') {
                        e.preventDefault();
                        vscode.postMessage({ type: 'NAV_STEP', delta: -1 });
                    }
                }
            }
        });

        // ---------- Sidebar 命令与缩略跳转处理 ----------

        function handleHostCommand(command, payload) {
            payload = payload || {};
            switch (command) {
                case 'save':
                    triggerSave();
                    break;
                case 'setEditMode':
                    setEditMode(Boolean(payload.editMode));
                    break;
                case 'toggleLoPreview':
                    toggleLibreOfficePreview();
                    break;
                case 'formatDoc':
                    execDocFormatCommand(payload.action);
                    break;
                case 'excerptSelection': {
                    const sel = window.getSelection();
                    const text = (sel && sel.toString().trim()) || (savedSelectionRange ? savedSelectionRange.toString().trim() : '');
                    if (!text) {
                        showToast('请先在正文中划选文字再摘录', true);
                        return;
                    }
                    vscode.postMessage({ type: 'EXCERPT_TO_LITERATURE', text });
                    showToast('已发送摘录请求');
                    break;
                }
                case 'setCellValue': {
                    if (model.type !== 'spreadsheet' || !editMode) return;
                    const r = typeof payload.row === 'number' ? payload.row : selectedRow;
                    const c = typeof payload.col === 'number' ? payload.col : selectedCol;
                    const val = payload.value !== undefined && payload.value !== null ? String(payload.value) : '';
                    setCellValueInModel(r, c, val, true);
                    refreshEvaluatedDisplay();
                    if (r === selectedRow && c === selectedCol) emitActiveCell();
                    break;
                }
                case 'addRow': {
                    if (model.type !== 'spreadsheet' || !editMode) return;
                    commitInlineCell(true);
                    const sheet = model.sheets[activeSheetIdx];
                    if (!sheet) return;
                    pushUndoSnapshot();
                    if (selectedRow < sheet.rows.length) {
                        const width = sheet.rows.reduce((m, row) => Math.max(m, row.length), 0);
                        sheet.rows.splice(selectedRow + 1, 0, new Array(width).fill(''));
                    } else {
                        extraGridRows += 1;
                    }
                    markDirty();
                    if (refreshGridFn) refreshGridFn();
                    syncSession({ thumbnails: buildThumbnailsLocal() });
                    break;
                }
                case 'deleteRow': {
                    if (model.type !== 'spreadsheet' || !editMode) return;
                    commitInlineCell(true);
                    const sheet = model.sheets[activeSheetIdx];
                    if (!sheet) return;
                    if (selectedRow < sheet.rows.length) {
                        pushUndoSnapshot();
                        sheet.rows.splice(selectedRow, 1);
                        selectedRow = Math.max(0, Math.min(selectedRow, Math.max(0, sheet.rows.length - 1)));
                        markDirty();
                        if (refreshGridFn) refreshGridFn();
                        syncSession({ thumbnails: buildThumbnailsLocal() });
                    }
                    break;
                }
                case 'addCol': {
                    if (model.type !== 'spreadsheet' || !editMode) return;
                    commitInlineCell(true);
                    const sheet = model.sheets[activeSheetIdx];
                    if (!sheet) return;
                    pushUndoSnapshot();
                    const insertAt = selectedCol + 1;
                    if (sheet.rows.length > 0) {
                        sheet.rows.forEach((row) => {
                            while (row.length < insertAt) row.push('');
                            row.splice(insertAt, 0, '');
                        });
                    } else {
                        extraGridCols += 1;
                    }
                    markDirty();
                    if (refreshGridFn) refreshGridFn();
                    syncSession({ thumbnails: buildThumbnailsLocal() });
                    break;
                }
                case 'deleteCol': {
                    if (model.type !== 'spreadsheet' || !editMode) return;
                    commitInlineCell(true);
                    const sheet = model.sheets[activeSheetIdx];
                    if (!sheet) return;
                    const hasCol = sheet.rows.some((row) => selectedCol < row.length);
                    if (hasCol) {
                        pushUndoSnapshot();
                        sheet.rows.forEach((row) => {
                            if (selectedCol < row.length) {
                                row.splice(selectedCol, 1);
                            }
                        });
                        markDirty();
                        if (refreshGridFn) refreshGridFn();
                        syncSession({ thumbnails: buildThumbnailsLocal() });
                    }
                    break;
                }
                case 'sortCol': {
                    if (model.type !== 'spreadsheet' || !editMode) return;
                    commitInlineCell(true);
                    const sheet = model.sheets[activeSheetIdx];
                    if (!sheet || sheet.rows.length <= 1) return;
                    const direction = payload.direction === 'desc' ? 'desc' : 'asc';
                    const keepHeader = payload.keepHeader !== false;
                    pushUndoSnapshot();
                    sheet.rows = sortRowsByColumn(sheet.rows, selectedCol, direction, keepHeader);
                    markDirty();
                    if (refreshGridFn) refreshGridFn();
                    syncSession({ thumbnails: buildThumbnailsLocal() });
                    showToast('已按 ' + colToLetter(selectedCol) + ' 列' + (direction === 'desc' ? '降序' : '升序') + '排序', false);
                    break;
                }
                case 'addSheet': {
                    if (model.type !== 'spreadsheet' || !editMode || model.format === 'csv') return;
                    commitInlineCell(true);
                    pushUndoSnapshot();
                    const newName = (payload.name && String(payload.name).trim()) || ('Sheet' + (model.sheets.length + 1));
                    model.sheets.push({ name: newName, rows: [['列1', '列2', '列3']] });
                    activeSheetIdx = model.sheets.length - 1;
                    activeThumbIdx = activeSheetIdx;
                    selectedRow = 0;
                    selectedCol = 0;
                    markDirty();
                    if (refreshGridFn) refreshGridFn();
                    syncSession({
                        activeThumbnailIndex: activeSheetIdx,
                        sheetCount: model.sheets.length,
                        thumbnails: buildThumbnailsLocal()
                    });
                    break;
                }
                case 'renameSheet': {
                    if (model.type !== 'spreadsheet' || !editMode || model.format === 'csv') return;
                    const sheet = model.sheets[activeSheetIdx];
                    if (!sheet || !payload.name) return;
                    const nextName = String(payload.name).trim().slice(0, 31) || sheet.name;
                    if (nextName === sheet.name) return;
                    pushUndoSnapshot();
                    sheet.name = nextName;
                    markDirty();
                    if (refreshGridFn) refreshGridFn();
                    syncSession({ thumbnails: buildThumbnailsLocal() });
                    break;
                }
                case 'deleteSheet': {
                    if (model.type !== 'spreadsheet' || !editMode) return;
                    if (model.format === 'csv' || model.sheets.length <= 1) {
                        showToast('至少保留一个工作表（CSV 仅支持单表）', true);
                        return;
                    }
                    commitInlineCell(true);
                    pushUndoSnapshot();
                    model.sheets.splice(activeSheetIdx, 1);
                    activeSheetIdx = Math.max(0, Math.min(activeSheetIdx, model.sheets.length - 1));
                    activeThumbIdx = activeSheetIdx;
                    selectedRow = 0;
                    selectedCol = 0;
                    markDirty();
                    if (refreshGridFn) refreshGridFn();
                    syncSession({
                        activeThumbnailIndex: activeSheetIdx,
                        sheetCount: model.sheets.length,
                        thumbnails: buildThumbnailsLocal()
                    });
                    break;
                }
                case 'exportSheetToDataset': {
                    if (model.type !== 'spreadsheet') return;
                    commitInlineCell(true);
                    vscode.postMessage({
                        type: 'EXPORT_TO_DATASET',
                        sheetIndex: activeSheetIdx,
                        sheets: model.sheets
                    });
                    break;
                }
                case 'addSlide': {
                    if (model.type !== 'presentation' || !editMode) return;
                    const insertAt = activeSlideIdx + 1;
                    model.slides.splice(insertAt, 0, {
                        index: insertAt + 1,
                        title: '新幻灯片 ' + (model.slides.length + 1),
                        bullets: ['要点 1']
                    });
                    model.slides.forEach((s, idx) => { s.index = idx + 1; });
                    activeSlideIdx = insertAt;
                    markDirty();
                    if (refreshSlideFn) refreshSlideFn();
                    syncSession({
                        activeThumbnailIndex: activeSlideIdx,
                        slideTitle: model.slides[activeSlideIdx]?.title,
                        thumbnails: buildThumbnailsLocal()
                    });
                    break;
                }
                case 'duplicateSlide': {
                    if (model.type !== 'presentation' || !editMode) return;
                    const src = model.slides[activeSlideIdx];
                    if (!src) return;
                    const copy = {
                        index: activeSlideIdx + 2,
                        title: (src.title || '幻灯片') + ' (副本)',
                        bullets: [...(src.bullets || [])],
                        notes: src.notes
                    };
                    model.slides.splice(activeSlideIdx + 1, 0, copy);
                    model.slides.forEach((s, idx) => { s.index = idx + 1; });
                    activeSlideIdx = activeSlideIdx + 1;
                    markDirty();
                    if (refreshSlideFn) refreshSlideFn();
                    syncSession({
                        activeThumbnailIndex: activeSlideIdx,
                        slideTitle: copy.title,
                        thumbnails: buildThumbnailsLocal()
                    });
                    break;
                }
                case 'deleteSlide': {
                    if (model.type !== 'presentation' || !editMode) return;
                    if (model.slides.length <= 1) {
                        showToast('至少保留一页幻灯片', true);
                        return;
                    }
                    model.slides.splice(activeSlideIdx, 1);
                    model.slides.forEach((s, idx) => { s.index = idx + 1; });
                    activeSlideIdx = Math.max(0, Math.min(activeSlideIdx, model.slides.length - 1));
                    markDirty();
                    if (refreshSlideFn) refreshSlideFn();
                    syncSession({
                        activeThumbnailIndex: activeSlideIdx,
                        slideTitle: model.slides[activeSlideIdx]?.title,
                        thumbnails: buildThumbnailsLocal()
                    });
                    break;
                }
                case 'moveSlideUp': {
                    if (model.type !== 'presentation' || !editMode || activeSlideIdx <= 0) return;
                    const tmp = model.slides[activeSlideIdx - 1];
                    model.slides[activeSlideIdx - 1] = model.slides[activeSlideIdx];
                    model.slides[activeSlideIdx] = tmp;
                    model.slides.forEach((s, idx) => { s.index = idx + 1; });
                    activeSlideIdx -= 1;
                    markDirty();
                    if (refreshSlideFn) refreshSlideFn();
                    syncSession({
                        activeThumbnailIndex: activeSlideIdx,
                        slideTitle: model.slides[activeSlideIdx]?.title,
                        thumbnails: buildThumbnailsLocal()
                    });
                    break;
                }
                case 'moveSlideDown': {
                    if (model.type !== 'presentation' || !editMode || activeSlideIdx >= model.slides.length - 1) return;
                    const tmp = model.slides[activeSlideIdx + 1];
                    model.slides[activeSlideIdx + 1] = model.slides[activeSlideIdx];
                    model.slides[activeSlideIdx] = tmp;
                    model.slides.forEach((s, idx) => { s.index = idx + 1; });
                    activeSlideIdx += 1;
                    markDirty();
                    if (refreshSlideFn) refreshSlideFn();
                    syncSession({
                        activeThumbnailIndex: activeSlideIdx,
                        slideTitle: model.slides[activeSlideIdx]?.title,
                        thumbnails: buildThumbnailsLocal()
                    });
                    break;
                }
                case 'addBullet': {
                    if (model.type !== 'presentation' || !editMode) return;
                    const slide = model.slides[activeSlideIdx];
                    if (!slide) return;
                    if (!Array.isArray(slide.bullets)) slide.bullets = [];
                    slide.bullets.push('新要点');
                    markDirty();
                    if (refreshSlideFn) refreshSlideFn();
                    syncSession({ thumbnails: buildThumbnailsLocal() });
                    break;
                }
                case 'deleteLastBullet': {
                    if (model.type !== 'presentation' || !editMode) return;
                    const slide = model.slides[activeSlideIdx];
                    if (!slide || !Array.isArray(slide.bullets) || slide.bullets.length === 0) return;
                    slide.bullets.pop();
                    markDirty();
                    if (refreshSlideFn) refreshSlideFn();
                    syncSession({ thumbnails: buildThumbnailsLocal() });
                    break;
                }
            }
        }

        function jumpToThumbnail(idx) {
            activeThumbIdx = Math.max(0, idx);
            if (model.type === 'spreadsheet') {
                commitInlineCell(true);
                activeSheetIdx = Math.max(0, Math.min((model.sheets || []).length - 1, activeThumbIdx));
                selectedRow = 0;
                selectedCol = 0;
                if (refreshGridFn) refreshGridFn();
                syncSession({ activeThumbnailIndex: activeSheetIdx });
            } else if (model.type === 'presentation') {
                activeSlideIdx = Math.max(0, Math.min((model.slides || []).length - 1, activeThumbIdx));
                if (refreshSlideFn) refreshSlideFn();
                syncSession({
                    activeThumbnailIndex: activeSlideIdx,
                    slideTitle: model.slides[activeSlideIdx]?.title
                });
            } else {
                const target = container.querySelector('.doc-body [data-thumb-index="' + activeThumbIdx + '"]');
                if (target) {
                    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
                syncSession({ activeThumbnailIndex: activeThumbIdx });
            }
        }

        // ---------- 宿主消息 ----------

        window.addEventListener('message', (ev) => {
            const msg = ev.data;
            if (!msg) return;
            if (msg.type === 'LIBREOFFICE_PREVIEW' && typeof msg.html === 'string') {
                previewLoaded = true;
                previewLoading.style.display = 'none';
                previewFrame.style.display = 'block';
                previewFrame.srcdoc = msg.html;
            } else if (msg.type === 'LIBREOFFICE_PREVIEW_ERROR') {
                previewLoading.innerText = '[ERR] ' + (msg.message || '预览失败');
            } else if (msg.type === 'DOCUMENT_RELOADED' && msg.model) {
                model = msg.model;
                docLayout = msg.docLayout || null;
                backend = msg.backend || backend;
                previewLoaded = false;
                dirty = false;
                undoStack = [];
                redoStack = [];
                renderAll();
            } else if (msg.type === 'SAVE_RESULT') {
                if (msg.ok) {
                    dirty = false;
                    showToast(msg.message || '已保存并写回', false);
                } else {
                    showToast(msg.message || '保存失败', true);
                }
            } else if (msg.type === 'HOST_COMMAND') {
                handleHostCommand(msg.command, msg.payload);
            } else if (msg.type === 'JUMP_TO_THUMBNAIL' && typeof msg.index === 'number') {
                jumpToThumbnail(msg.index);
            }
        });

        renderAll();
    </script>
</body>
</html>`
    }
}

function errMsg(err: unknown): string {
    return err instanceof Error ? err.message : String(err)
}
