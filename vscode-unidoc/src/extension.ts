import * as vscode from 'vscode'
import * as path from 'path'
import * as fs from 'fs'
import { UnidocEditorProvider } from './editor/unidocEditor'
import { OfficeViewerProvider } from './editor/officeViewer'
import { OutlineViewProvider } from './views/outlineView'
import { ResourcesViewProvider } from './views/resourcesView'
import { OfficeWorkspaceViewProvider } from './views/officeWorkspaceView'
import { OfficeToolbarViewProvider } from './views/officeToolbarView'
import { OfficeThumbnailViewProvider } from './views/officeThumbnailView'
import { OfficeSessionHub } from './editor/officeSessionHub'
import { isUnidocNativeFile } from './views/officeWorkspaceModel'
import { VaultManager } from './core/vaultWatcher'
import { disposeGatewayClient, resetGatewayClient } from './office/datasetBridge'
import { serializeDocument } from './core/document'
import { createEmptyDocx, createEmptyXlsx, createEmptyPptx, createEmptyCsv } from './office/officeTemplates'
import { checkOfficeBackendStatus, convertWithLibreOfficeCommand, openInLibreOfficeCommand } from './office/officeCommands'

/** 工作台视图刷新钩子（activate 时注入，文件创建后联动 officeWorkspace 视图） */
let notifyOfficeWorkspaceFileChanged: () => void = () => {}

/**
 * 解析新文件的目标目录：右键目录 → 该目录；右键文件 → 父目录；命令面板 → 活跃文件目录 / 工作区 / Vault 根目录
 */
function resolveTargetDir(uri?: vscode.Uri): string {
    if (uri && uri.scheme === 'file') {
        try {
            const stat = fs.statSync(uri.fsPath)
            return stat.isDirectory() ? uri.fsPath : path.dirname(uri.fsPath)
        } catch {
            return path.dirname(uri.fsPath)
        }
    }

    const activeFilePath = vscode.window.activeTextEditor?.document.uri.fsPath
    if (activeFilePath) {
        return path.dirname(activeFilePath)
    }

    const wsFolder = vscode.workspace.workspaceFolders?.[0]
    if (wsFolder) {
        return wsFolder.uri.fsPath
    }

    return VaultManager.getInstance().resolveVaultRoot()
}

/**
 * 若用户输入未带后缀则自动补齐；若带其它后缀则替换为目标后缀（newSheet 例外：允许 .csv）
 */
function normalizeFileName(input: string, defaultExt: string, allowedExts: string[] = []): string {
    const trimmed = input.trim()
    if (!trimmed) return ''
    const lower = trimmed.toLowerCase()
    for (const ext of allowedExts) {
        if (lower.endsWith('.' + ext)) return trimmed
    }
    if (lower.endsWith('.' + defaultExt)) return trimmed
    const base = trimmed.replace(/\.[^./\\]+$/, '')
    return `${base || '未命名'}.${defaultExt}`
}

async function confirmOverwriteIfExists(targetPath: string): Promise<boolean> {
    if (!fs.existsSync(targetPath)) return true
    const choice = await vscode.window.showWarningMessage(
        `文件已存在：${path.basename(targetPath)}，是否覆盖？`,
        { modal: true },
        '覆盖'
    )
    return choice === '覆盖'
}

interface OfficeNewFileOptions {
    commandLabel: string
    defaultFileName: string
    allowedExtensions: string[]
    makeContent: (fileName: string) => { data: Buffer | string; encoding: 'binary' | 'utf8' }
}

async function createOfficeFile(uri: vscode.Uri | undefined, options: OfficeNewFileOptions): Promise<void> {
    const targetDir = resolveTargetDir(uri)

    const inputName = await vscode.window.showInputBox({
        prompt: `请输入新${options.commandLabel}文件名（自动补齐后缀）`,
        value: options.defaultFileName
    })
    if (!inputName || !inputName.trim()) return

    const fileName = normalizeFileName(
        inputName,
        options.defaultFileName.slice(options.defaultFileName.lastIndexOf('.') + 1),
        options.allowedExtensions
    )
    const targetPath = path.join(targetDir, fileName)

    if (!(await confirmOverwriteIfExists(targetPath))) return

    const { data, encoding } = options.makeContent(fileName)
    await fs.promises.mkdir(path.dirname(targetPath), { recursive: true })
    await fs.promises.writeFile(targetPath, data, encoding)
    notifyOfficeWorkspaceFileChanged()

    const fileUri = vscode.Uri.file(targetPath)
    await vscode.commands.executeCommand('vscode.openWith', fileUri, OfficeViewerProvider.viewType)
    vscode.window.showInformationMessage(`已创建${options.commandLabel}：${fileName}`)
}

export function activate(context: vscode.ExtensionContext) {
    console.log('UniDoc Office Suite Hub extension activated.')

    // 1. 注册自定义文档编辑器与 Office 多格式查看中枢
    context.subscriptions.push(
        UnidocEditorProvider.register(context),
        OfficeViewerProvider.register(context)
    )

    // 2. 注册侧边栏大纲与资源导航视图 + Office 工作台视图
    const outlineProvider = new OutlineViewProvider(context)
    vscode.window.registerTreeDataProvider('unidoc.outline', outlineProvider)

    const resourcesProvider = new ResourcesViewProvider(context)
    vscode.window.registerTreeDataProvider('unidoc.resources', resourcesProvider)
    context.subscriptions.push(resourcesProvider)

    const officeWorkspaceProvider = new OfficeWorkspaceViewProvider()
    notifyOfficeWorkspaceFileChanged = () => officeWorkspaceProvider.refresh()
    vscode.window.registerTreeDataProvider(OfficeWorkspaceViewProvider.viewId, officeWorkspaceProvider)
    context.subscriptions.push(officeWorkspaceProvider)

    // 2.5 注册侧边栏控制面板与底部单行缩略图导航条
    const toolbarViewProvider = new OfficeToolbarViewProvider()
    const thumbnailViewProvider = new OfficeThumbnailViewProvider()
    context.subscriptions.push(
        toolbarViewProvider,
        thumbnailViewProvider,
        vscode.window.registerWebviewViewProvider(OfficeToolbarViewProvider.viewId, toolbarViewProvider, {
            webviewOptions: { retainContextWhenHidden: true }
        }),
        vscode.window.registerWebviewViewProvider(OfficeThumbnailViewProvider.viewId, thumbnailViewProvider, {
            webviewOptions: { retainContextWhenHidden: true }
        })
    )

    // 3. 注册命令列表
    context.subscriptions.push(
        vscode.commands.registerCommand('unidoc.newDocument', async (uri?: vscode.Uri) => {
            const targetDir = resolveTargetDir(uri)
            const docName = await vscode.window.showInputBox({
                prompt: '请输入新长文文档名称',
                value: '新研究长文'
            })
            if (!docName) return

            const cleanName = docName.replace(/[^A-Za-z0-9_\-\u4e00-\u9fa5]/g, '_')
            const targetPath = path.join(targetDir, `${cleanName || '未命名'}.udoc`)

            if (!(await confirmOverwriteIfExists(targetPath))) return

            const initialDoc = {
                version: 1,
                id: 'doc_' + Date.now(),
                title: docName,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                blocks: [
                    {
                        id: 'blk_title',
                        type: 'heading',
                        content: docName,
                        meta: { level: 1 }
                    },
                    {
                        id: 'blk_intro',
                        type: 'paragraph',
                        content: '本文基于 Uni- 统一数据拓扑哲学构建，可将多维表格、知识图谱、代码切片与学术文献作为活块嵌入正文，保持双向响应式联动。'
                    },
                    {
                        id: 'blk_live_demo',
                        type: 'live-table',
                        content: '',
                        meta: { caption: '核心指标多维表格' },
                        live: {
                            protocolUri: 'unidataset://tables/system_metrics',
                            category: 'tables',
                            targetId: 'system_metrics',
                            bidirectional: true,
                            lastSyncMs: Date.now()
                        }
                    }
                ]
            }

            await fs.promises.mkdir(path.dirname(targetPath), { recursive: true })
            await fs.promises.writeFile(targetPath, JSON.stringify(initialDoc, null, 2), 'utf8')
            notifyOfficeWorkspaceFileChanged()

            const fileUri = vscode.Uri.file(targetPath)
            await vscode.commands.executeCommand('vscode.openWith', fileUri, UnidocEditorProvider.viewType)
            vscode.window.showInformationMessage(`已创建 UniDoc 结构化长文文档：${path.basename(targetPath)}`)
        }),

        vscode.commands.registerCommand('unidoc.newWord', async (uri?: vscode.Uri) => {
            await createOfficeFile(uri, {
                commandLabel: 'Word 文档',
                defaultFileName: '新建文档.docx',
                allowedExtensions: ['docx'],
                makeContent: (fileName) => ({
                    data: createEmptyDocx(path.basename(fileName, path.extname(fileName)) || '新建文档'),
                    encoding: 'binary'
                })
            })
        }),

        vscode.commands.registerCommand('unidoc.newSheet', async (uri?: vscode.Uri) => {
            await createOfficeFile(uri, {
                commandLabel: '电子表格',
                defaultFileName: '新建表格.xlsx',
                allowedExtensions: ['xlsx', 'csv'],
                makeContent: (fileName) =>
                    fileName.toLowerCase().endsWith('.csv')
                        ? { data: createEmptyCsv(), encoding: 'utf8' }
                        : {
                              data: createEmptyXlsx(path.basename(fileName, path.extname(fileName)) || 'Sheet1'),
                              encoding: 'binary'
                          }
            })
        }),

        vscode.commands.registerCommand('unidoc.newPresentation', async (uri?: vscode.Uri) => {
            await createOfficeFile(uri, {
                commandLabel: '演示文稿',
                defaultFileName: '新建演示文稿.pptx',
                allowedExtensions: ['pptx'],
                makeContent: (fileName) => ({
                    data: createEmptyPptx(path.basename(fileName, path.extname(fileName)) || '新建演示文稿'),
                    encoding: 'binary'
                })
            })
        }),

        vscode.commands.registerCommand('unidoc.open', async () => {
            const files = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectMany: false,
                filters: {
                    'UniDoc Documents': ['udoc', 'unidoc', 'md']
                }
            })
            if (files && files[0]) {
                await vscode.commands.executeCommand('vscode.openWith', files[0], UnidocEditorProvider.viewType)
            }
        }),

        vscode.commands.registerCommand('unidoc.insertLiveBlock', () =>
            UnidocEditorProvider.insertLiveBlockIntoActiveEditor()
        ),

        vscode.commands.registerCommand('unidoc.refreshResources', () => {
            resourcesProvider.refresh()
            outlineProvider.refresh()
        }),

        vscode.commands.registerCommand('unidoc.exportMarkdown', async () => {
            const activeDoc = UnidocEditorProvider.getCurrentActiveDoc()
            if (!activeDoc) {
                vscode.window.showWarningMessage('当前未处于活跃的 UniDoc 编辑器中。')
                return
            }

            const mdContent = serializeDocument(activeDoc, 'markdown')
            const vaultRoot = VaultManager.getInstance().resolveVaultRoot()
            const targetUri = await vscode.window.showSaveDialog({
                defaultUri: vscode.Uri.file(path.join(vaultRoot, `${activeDoc.title || 'Export'}.md`)),
                filters: { 'Markdown Document': ['md'] }
            })

            if (targetUri) {
                await fs.promises.writeFile(targetUri.fsPath, mdContent, 'utf8')
                vscode.window.showInformationMessage(`文档已导出为 Markdown：${path.basename(targetUri.fsPath)}`)
            }
        }),

        vscode.commands.registerCommand('unidoc.openResourceFile', async (filePath?: string, protocolUri?: string) => {
            if (filePath && fs.existsSync(filePath)) {
                const doc = await vscode.workspace.openTextDocument(filePath)
                await vscode.window.showTextDocument(doc)
                return
            }
            if (protocolUri) {
                const vm = VaultManager.getInstance()
                const snap = await vm.readDatasetSnapshot(vm.resolveVaultRoot(), protocolUri)
                if (snap !== null) {
                    const doc = await vscode.workspace.openTextDocument({
                        content: JSON.stringify(snap, null, 2),
                        language: 'json'
                    })
                    await vscode.window.showTextDocument(doc, { preview: true })
                    return
                }
            }
            vscode.window.showInformationMessage('该资源尚未在当前 Vault 或 UniDataEngine KernelDatasetStore 中找到。')
        }),

        vscode.commands.registerCommand('unidoc.switchVault', async () => {
            const folders = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: '选择为 UniDoc Vault 目录'
            })
            if (folders && folders[0]) {
                await vscode.workspace.getConfiguration('unidoc').update(
                    'vaultPath',
                    folders[0].fsPath,
                    vscode.ConfigurationTarget.Global
                )
                vscode.window.showInformationMessage(`UniDoc Vault 目录已切换至：${folders[0].fsPath}`)
                resourcesProvider.refresh()
            }
        }),

        vscode.commands.registerCommand('unidoc.refreshOfficeWorkspace', () => officeWorkspaceProvider.refreshWithBackend()),

        vscode.commands.registerCommand('unidoc.openOfficeFile', async (filePath?: string) => {
            if (!filePath || typeof filePath !== 'string') return
            const fileUri = vscode.Uri.file(filePath)
            const viewType = isUnidocNativeFile(filePath)
                ? UnidocEditorProvider.viewType
                : OfficeViewerProvider.viewType
            await vscode.commands.executeCommand('vscode.openWith', fileUri, viewType)
        }),

        vscode.commands.registerCommand('unidoc.convertWithLibreOffice', (target?: unknown) =>
            convertWithLibreOfficeCommand(target)
        ),

        vscode.commands.registerCommand('unidoc.checkOfficeBackend', () => checkOfficeBackendStatus()),

        vscode.commands.registerCommand('unidoc.openInLibreOffice', (target?: unknown) => openInLibreOfficeCommand(target)),

        vscode.commands.registerCommand('unidoc.openBottomThumbnails', () =>
            vscode.commands.executeCommand('unidoc.bottomThumbnails.focus')
        ),

        vscode.commands.registerCommand('unidoc.prevThumbnail', () =>
            OfficeSessionHub.getInstance().stepActiveThumbnail(-1)
        ),

        vscode.commands.registerCommand('unidoc.nextThumbnail', () =>
            OfficeSessionHub.getInstance().stepActiveThumbnail(1)
        ),

        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('unidoc.serverUrl') || e.affectsConfiguration('unimap.serverUrl')) {
                resetGatewayClient()
                resourcesProvider.refresh()
            }
        })
    )

    // 4. 状态栏微标
    const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
    statusBarItem.text = '$(file-code) UniOffice'
    statusBarItem.tooltip = 'UniOffice 办公中枢（LibreOffice 双向编辑）已就绪'
    statusBarItem.command = 'unidoc.newWord'
    statusBarItem.show()
    context.subscriptions.push(statusBarItem)
}

export function deactivate() {
    OfficeSessionHub.getInstance().dispose()
    VaultManager.disposeIfInitialized()
    disposeGatewayClient()
}
