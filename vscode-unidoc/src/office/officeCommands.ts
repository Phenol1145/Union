/**
 * LibreOffice 后端命令流（unidoc.checkOfficeBackend / unidoc.convertWithLibreOffice）
 *
 * 独立于 officeViewer，也可从命令面板直接调用；
 * officeViewer Webview 的「导出转换」按钮复用同一转换流。
 */
import * as vscode from 'vscode'
import * as path from 'path'
import * as fs from 'fs'
import type { OfficeTargetFormat } from '@uni/gateway-client'
import { officeConvert, officeHealth, sofficePathFromConfig } from './datasetBridge'
import { pickConvertTargetFormats } from './backendRouting'
import { launchInLibreOffice, resolveSofficePath } from './libreOfficeLaunch'
import { isWatchingOfficeFile, watchOfficeFileForExternalEdits } from './officeHotReload'
import { OfficeViewerProvider } from '../editor/officeViewer'
import { CONVERTIBLE_OFFICE_EXTENSIONS, extractConversionSourceFsPath } from '../views/officeWorkspaceModel'

const OFFICE_OPEN_DIALOG_FILTERS = {
    'Office 文档': ['doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'csv', 'ppt', 'pptx', 'odp']
}

function isConvertibleOfficeFileName(fileName: string): boolean {
    const ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
    return CONVERTIBLE_OFFICE_EXTENSIONS.has(ext)
}

/** 活跃文本编辑器当前打开的 Office 文件（csv 等文本型场景） */
function activeConvertibleEditorPath(): string | undefined {
    const uri = vscode.window.activeTextEditor?.document.uri
    if (!uri || uri.scheme !== 'file') return undefined
    return isConvertibleOfficeFileName(path.basename(uri.fsPath)) ? uri.fsPath : undefined
}

/** unidoc.checkOfficeBackend：探活 UniEngine Server + LibreOffice 后端并汇报 */
export async function checkOfficeBackendStatus(): Promise<void> {
    try {
        const health = await officeHealth()
        if (health.available) {
            vscode.window.showInformationMessage(
                `LibreOffice 后端可用：v${health.version ?? '?'} @ ${health.binaryPath}` +
                    `${health.unoAvailable ? '（内嵌 Python UNO 可用）' : ''}；支持输出 ${health.supportedOutputFormats.join('/')}`
            )
        } else {
            vscode.window.showWarningMessage(
                'UniEngine Server 可达，但未找到 LibreOffice（soffice）。可安装 LibreOffice 或设置 unidoc.sofficePath；当前将以轻量本地解析打开 Office 文件。'
            )
        }
    } catch (err) {
        vscode.window.showWarningMessage(
            `无法连接 UniEngine Server 检查 LibreOffice 后端：${err instanceof Error ? err.message : String(err)}。Office 文件将以轻量本地解析打开。`
        )
    }
}

/** 转换并落盘：QuickPick 目标格式 → showSaveDialog → office.convert → 写文件 → 打开 */
export async function convertWithLibreOfficeFlow(sourceFsPath: string, fileName: string, buffer: Buffer): Promise<void> {
    const targets = pickConvertTargetFormats(fileName)
    const picked = await vscode.window.showQuickPick(
        targets.map((format) => ({ label: format.toUpperCase(), description: `转换为 .${format}`, format })),
        { placeHolder: `使用 LibreOffice 转换 ${fileName} 的目标格式` }
    )
    if (!picked) return
    await convertAndSave(sourceFsPath, fileName, buffer, picked.format)
}

async function convertAndSave(sourceFsPath: string, fileName: string, buffer: Buffer, target: OfficeTargetFormat): Promise<void> {
    const baseName = path.basename(fileName, path.extname(fileName))
    const defaultUri = vscode.Uri.file(path.join(path.dirname(sourceFsPath), `${baseName}.${target}`))

    let targetUri: vscode.Uri | undefined = defaultUri
    try {
        targetUri = await vscode.window.showSaveDialog({
            defaultUri,
            filters: { [`${target.toUpperCase()} 文件`]: [target] }
        })
    } catch {
        targetUri = undefined
    }
    if (!targetUri) return

    try {
        const result = await officeConvert(fileName, buffer, target)
        await fs.promises.writeFile(targetUri.fsPath, Buffer.from(result.dataBase64, 'base64'))
        const open = await vscode.window.showInformationMessage(
            `已转换并保存：${path.basename(targetUri.fsPath)}${result.cached ? '（命中服务端缓存）' : ''}`,
            '打开文件'
        )
        if (open === '打开文件') {
            await vscode.env.openExternal(targetUri)
        }
    } catch (err) {
        vscode.window.showErrorMessage(
            `LibreOffice 转换失败（${target}）：${err instanceof Error ? err.message : String(err)}`
        )
    }
}

/**
 * 命令面板 / 侧边栏入口：
 * 侧边栏 OfficeWorkspaceItem（右键「格式转换」）或 vscode.Uri 直接定位该文件；
 * 否则回落活跃编辑器中的 Office 文件，最后回落文件选择器。
 */
export async function convertWithLibreOfficeCommand(target?: unknown): Promise<void> {
    const directPath = extractConversionSourceFsPath(target) ?? activeConvertibleEditorPath()

    if (directPath) {
        try {
            const buffer = await fs.promises.readFile(directPath)
            await convertWithLibreOfficeFlow(directPath, path.basename(directPath), buffer)
        } catch (err) {
            vscode.window.showErrorMessage(
                `无法读取待转换文件 ${directPath}：${err instanceof Error ? err.message : String(err)}`
            )
        }
        return
    }

    const files = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectMany: false,
        filters: OFFICE_OPEN_DIALOG_FILTERS
    })
    if (!files || files[0] === undefined) return
    const fsPath = files[0].fsPath
    const buffer = await fs.promises.readFile(fsPath)
    await convertWithLibreOfficeFlow(fsPath, path.basename(fsPath), buffer)
}

/**
 * unidoc.openInLibreOffice：拉起系统 LibreOffice GUI 打开文件编辑（B 轨）。
 * 同时挂 FileSystemWatcher：桌面端保存后 VSCode 内自动热重载（查看器已打开时）。
 * 入口：编辑器标题栏 / 资源管理器右键 / officeWorkspace 侧边栏项右键 / 命令面板。
 */
export async function openInLibreOfficeCommand(target?: unknown): Promise<void> {
    let fsPath = extractConversionSourceFsPath(target) ?? activeConvertibleEditorPath()

    if (!fsPath) {
        const files = await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectMany: false,
            filters: OFFICE_OPEN_DIALOG_FILTERS
        })
        if (!files || files[0] === undefined) return
        fsPath = files[0].fsPath
    }

    const sofficePath = resolveSofficePath(sofficePathFromConfig())
    if (!sofficePath) {
        vscode.window.showErrorMessage(
            'UniOffice：未找到 LibreOffice（soffice）。请安装 LibreOffice，或在设置 unidoc.sofficePath 中指定可执行文件路径。'
        )
        return
    }

    try {
        launchInLibreOffice(fsPath, { sofficePath })
    } catch (err) {
        vscode.window.showErrorMessage(
            `UniOffice：拉起 LibreOffice 失败：${err instanceof Error ? err.message : String(err)}`
        )
        return
    }

    if (!isWatchingOfficeFile(fsPath)) {
        watchOfficeFileForExternalEdits(fsPath, (changed) => OfficeViewerProvider.notifyExternalEdit(changed))
    }
    vscode.window.showInformationMessage(
        `UniOffice：已在 LibreOffice 桌面端打开 ${path.basename(fsPath)}，桌面保存后 VSCode 将自动热重载。`
    )
}
