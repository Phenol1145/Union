/**
 * LibreOffice 外部编辑热重载（B 轨，vscode FileSystemWatcher 封装）
 *
 * `unidoc.openInLibreOffice` 拉起桌面端后，对目标文件建立目录级 watcher
 * （LibreOffice 以 temp+rename 落盘，文件级 glob 对 rename 不可靠，
 * 故监听目录 `*` 并按 fsPath 精确过滤），事件经 400ms 去抖后回调重载。
 * 同一路径重复启动幂等（先停旧 watcher）。
 */
import * as vscode from 'vscode'
import * as path from 'path'
import { createDebouncedCallback } from './libreOfficeLaunch'

interface WatchEntry {
    watcher: vscode.FileSystemWatcher
    disposables: vscode.Disposable[]
}

const entries = new Map<string, WatchEntry>()

export function watchOfficeFileForExternalEdits(fsPath: string, onChange: (fsPath: string) => void): void {
    unwatchOfficeFile(fsPath)

    const dirUri = vscode.Uri.file(path.dirname(fsPath))
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(dirUri, '*'))

    const debounced = createDebouncedCallback<[string]>((changed: string) => {
        if (changed === fsPath) onChange(fsPath)
    }, 400)

    const disposables = [
        watcher,
        watcher.onDidChange((uri) => debounced.schedule(uri.fsPath)),
        watcher.onDidCreate((uri) => debounced.schedule(uri.fsPath))
    ]
    entries.set(fsPath, { watcher, disposables })
}

export function unwatchOfficeFile(fsPath: string): void {
    const entry = entries.get(fsPath)
    if (!entry) return
    for (const d of entry.disposables) d.dispose()
    entries.delete(fsPath)
}

export function isWatchingOfficeFile(fsPath: string): boolean {
    return entries.has(fsPath)
}
