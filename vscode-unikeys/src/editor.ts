import * as fs from 'fs'
import * as path from 'path'
import * as vscode from 'vscode'
import { enumerateCommands, type CommandInfo } from './commands'
import { BUILTIN_PRESETS, DEFAULT_STUDIO_KEYMAP, STUDIO_ACTIONS, type ShortcutProfile, type ShortcutItem } from './shortcuts/types'
import {
    applyProfileToVSCode,
    cleanUnikeysFromVSCode,
    deleteProfileFromStore,
    loadProfile,
    loadShortcutsStore,
    resolveProjectShortcutsPath,
    resolveUserKeybindingsPath,
    restoreBackup,
    saveProfile,
    saveProfileToStore,
} from './shortcuts/storage'
import { normalizeKeybinding, validateChord } from './shortcuts/normalizer'

/**
 * VSCode Command 浏览器与 Shortcuts 可视化配置 Studio
 *
 * 协议（host ⇄ editor）：
 * - host → editor:
 *     { type: 'init', presets, customProfiles, activeProfile, commands, userKeybindingsPath, hasBackup }
 *     { type: 'applied', success, appliedCount, backupPath, error }
 *     { type: 'saved', success, path, customProfiles }
 *     { type: 'deleted', success, customProfiles, activeProfile }
 *     { type: 'restored', success }
 *     { type: 'imported', success, profile }
 * - editor → host:
 *     { type: 'ready' }
 *     { type: 'saveProfile', profile: ShortcutProfile }
 *     { type: 'deleteProfile', profileName: string }
 *     { type: 'applyToVSCode', profile: ShortcutProfile }
 *     { type: 'restoreBackup' }
 *     { type: 'cleanFromVSCode' }
 *     { type: 'exportProfile', profile: ShortcutProfile }
 *     { type: 'importProfile' }
 */

export class KeymapEditorPanel {
    private static panel: vscode.WebviewPanel | null = null

    static open(context: vscode.ExtensionContext): void {
        if (KeymapEditorPanel.panel) {
            KeymapEditorPanel.panel.reveal()
            return
        }

        const panel = vscode.window.createWebviewPanel(
            'unikeys.editor',
            'UniKeys: Shortcuts 配置工坊与命令浏览器',
            vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true },
        )
        KeymapEditorPanel.panel = panel

        try {
            const htmlPath = path.join(context.extensionUri.fsPath, 'media', 'editor.html')
            panel.webview.html = fs.readFileSync(htmlPath, 'utf8')
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            panel.webview.html = `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:2em;color:var(--vscode-errorForeground)">
              <h3>UniKeys 编辑器资源缺失</h3><p>${message}</p></body></html>`
            KeymapEditorPanel.panel = null
            return
        }

        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
        const userKeybindingsPath = resolveUserKeybindingsPath(context.globalStorageUri?.fsPath)

        const disposables: vscode.Disposable[] = [
            panel.webview.onDidReceiveMessage(async (msg: {
                type?: string
                profile?: ShortcutProfile
                profileName?: string
                target?: string
            }) => {
                if (msg?.type === 'ready') {
                    const commands = await enumerateCommands(context.globalStorageUri)
                    let customProfiles: Record<string, ShortcutProfile> = {}
                    let activeProfile: string | undefined = undefined

                    if (workspaceRoot) {
                        const projPath = resolveProjectShortcutsPath(workspaceRoot)
                        const store = loadShortcutsStore(projPath)
                        customProfiles = store.profiles
                        activeProfile = store.activeProfile
                    }
                    const hasBackup = fs.existsSync(`${userKeybindingsPath}.unikeys-bak`)

                    void panel.webview.postMessage({
                        type: 'init',
                        presets: BUILTIN_PRESETS,
                        customProfiles,
                        activeProfile,
                        commands,
                        workspaceRoot: workspaceRoot || null,
                        userKeybindingsPath,
                        hasBackup,
                        defaultStudioKeymap: DEFAULT_STUDIO_KEYMAP,
                        studioActions: STUDIO_ACTIONS,
                    })
                } else if (msg?.type === 'saveProfile' && msg.profile) {
                    if (workspaceRoot) {
                        const projPath = resolveProjectShortcutsPath(workspaceRoot)
                        const store = saveProfileToStore(projPath, msg.profile)
                        void panel.webview.postMessage({
                            type: 'saved',
                            success: true,
                            path: projPath,
                            customProfiles: store.profiles,
                        })
                        void vscode.window.showInformationMessage(`UniKeys: 方案 "${msg.profile.title || msg.profile.name}" 已保存至 ${projPath}`)
                    } else {
                        void vscode.window.showWarningMessage('当前未打开工作区，无法保存项目级 .unimap/shortcuts.json')
                    }
                } else if (msg?.type === 'deleteProfile' && msg.profileName) {
                    if (workspaceRoot) {
                        const projPath = resolveProjectShortcutsPath(workspaceRoot)
                        const store = deleteProfileFromStore(projPath, msg.profileName)
                        void panel.webview.postMessage({
                            type: 'deleted',
                            success: true,
                            customProfiles: store.profiles,
                            activeProfile: store.activeProfile,
                        })
                        void vscode.window.showInformationMessage(`UniKeys: 已删除方案 "${msg.profileName}"`)
                    }
                } else if (msg?.type === 'applyToVSCode' && msg.profile) {
                    const result = applyProfileToVSCode(msg.profile, userKeybindingsPath)
                    void panel.webview.postMessage({ type: 'applied', ...result })
                    if (result.success) {
                        void vscode.window.showInformationMessage(
                            `UniKeys: 已成功将方案 "${msg.profile.title || msg.profile.name}" (${result.appliedCount} 条规则) 应用至 VSCode 原生 keybindings.json！`,
                        )
                    } else {
                        void vscode.window.showErrorMessage(`UniKeys: 应用失败: ${result.error}`)
                    }
                } else if (msg?.type === 'restoreBackup') {
                    const restored = restoreBackup(userKeybindingsPath)
                    void panel.webview.postMessage({ type: 'restored', success: restored })
                    if (restored) {
                        void vscode.window.showInformationMessage('UniKeys: 已从备份成功还原 keybindings.json！')
                    } else {
                        void vscode.window.showWarningMessage('UniKeys: 未找到备份文件或还原失败')
                    }
                } else if (msg?.type === 'cleanFromVSCode') {
                    const cleaned = cleanUnikeysFromVSCode(userKeybindingsPath)
                    void panel.webview.postMessage({ type: 'cleaned', success: cleaned })
                    if (cleaned) {
                        void vscode.window.showInformationMessage('UniKeys: 已从 VSCode keybindings.json 清除全部 UniKeys 快捷键')
                    }
                } else if (msg?.type === 'exportProfile' && msg.profile) {
                    const uri = await vscode.window.showSaveDialog({
                        filters: { 'JSON Files': ['json'] },
                        defaultUri: vscode.Uri.file(`${msg.profile.name || 'shortcuts'}.json`),
                        saveLabel: '导出方案',
                    })
                    if (uri) {
                        fs.writeFileSync(uri.fsPath, JSON.stringify(msg.profile, null, 2), 'utf8')
                        void vscode.window.showInformationMessage(`UniKeys: 方案已导出至 ${uri.fsPath}`)
                    }
                } else if (msg?.type === 'importProfile') {
                    const uris = await vscode.window.showOpenDialog({
                        canSelectFiles: true,
                        canSelectFolders: false,
                        canSelectMany: false,
                        filters: { 'JSON Files': ['json'] },
                        openLabel: '导入方案',
                    })
                    if (uris && uris[0]) {
                        const imported = loadProfile(uris[0].fsPath)
                        if (imported) {
                            if (workspaceRoot) {
                                const projPath = resolveProjectShortcutsPath(workspaceRoot)
                                const store = saveProfileToStore(projPath, imported)
                                void panel.webview.postMessage({
                                    type: 'imported',
                                    success: true,
                                    profile: imported,
                                    customProfiles: store.profiles,
                                })
                            } else {
                                void panel.webview.postMessage({
                                    type: 'imported',
                                    success: true,
                                    profile: imported,
                                })
                            }
                            void vscode.window.showInformationMessage(`UniKeys: 成功导入方案 "${imported.title || imported.name}"`)
                        } else {
                            void vscode.window.showErrorMessage('UniKeys: 文件解析失败，不是有效的快捷键方案文件')
                        }
                    }
                }
            }),
            panel.onDidDispose(() => {
                KeymapEditorPanel.panel = null
                for (const d of disposables) d.dispose()
            }),
        ]
    }

    static toggle(context: vscode.ExtensionContext): void {
        if (KeymapEditorPanel.panel) {
            KeymapEditorPanel.panel.dispose()
            KeymapEditorPanel.panel = null
        } else {
            KeymapEditorPanel.open(context)
        }
    }
}

/** 切换并应用方案 */
export async function switchProfileCommand(): Promise<void> {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    const store = workspaceRoot
        ? loadShortcutsStore(resolveProjectShortcutsPath(workspaceRoot))
        : { version: 1, profiles: {} }

    const items: Array<{ label: string; description?: string; profile: ShortcutProfile }> = []
    for (const [key, p] of Object.entries(store.profiles)) {
        items.push({
            label: `$(folder) ${p.title || p.name}`,
            description: `${p.keybindings.length} 条规则 (自定义/项目)`,
            profile: p,
        })
    }
    for (const [key, p] of Object.entries(BUILTIN_PRESETS)) {
        items.push({
            label: `$(package) ${p.title || p.name}`,
            description: `${p.keybindings.length} 条规则 (内置预设)`,
            profile: p,
        })
    }

    const picked = await vscode.window.showQuickPick(items, {
        placeHolder: '选择要激活并应用至 VSCode keybindings.json 的方案',
    })
    if (!picked) return

    const res = applyProfileToVSCode(picked.profile)
    if (res.success) {
        if (workspaceRoot) {
            const projPath = resolveProjectShortcutsPath(workspaceRoot)
            saveProfileToStore(projPath, picked.profile)
        }
        void vscode.window.showInformationMessage(
            `UniKeys: 已激活并应用方案 "${picked.profile.title || picked.profile.name}" (${res.appliedCount} 条规则)`,
        )
    } else {
        void vscode.window.showErrorMessage(`UniKeys: 应用失败: ${res.error}`)
    }
}

/** 解除方案应用（恢复纯净原生键位状态） */
export function unapplyProfileCommand(): void {
    const ok = cleanUnikeysFromVSCode()
    if (ok) {
        void vscode.window.showInformationMessage('UniKeys: 已解除方案应用，恢复纯净 VSCode 原生键位状态')
    } else {
        void vscode.window.showErrorMessage('UniKeys: 解除方案应用失败')
    }
}

/** 快速创建新方案 */
export async function newProfileCommand(): Promise<void> {
    const name = await vscode.window.showInputBox({
        prompt: '请输入新方案标识 ID (英文/数字/连字符，如 my-workflow)',
        placeHolder: 'my-workflow',
        validateInput: val => (!val.trim() ? '方案名称不能为空' : undefined),
    })
    if (!name) return

    const title = await vscode.window.showInputBox({
        prompt: '请输入新方案展示标题',
        placeHolder: '我的专属快捷键工作流',
    })
    if (!title) return

    const newProf: ShortcutProfile = {
        version: 1,
        name: name.trim(),
        title: title.trim(),
        keybindings: [],
        aliases: {},
    }

    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    if (workspaceRoot) {
        const projPath = resolveProjectShortcutsPath(workspaceRoot)
        saveProfileToStore(projPath, newProf)
        void vscode.window.showInformationMessage(`UniKeys: 新方案 "${title}" 已创建并保存至 .unimap/shortcuts.json`)
    } else {
        void vscode.window.showInformationMessage(`UniKeys: 新方案 "${title}" 已创建`)
    }
}

/** 快速设置命令别名 */
export async function setCommandAliasCommand(): Promise<void> {
    const commands = await enumerateCommands()
    const picked = await vscode.window.showQuickPick(
        commands.map(c => ({
            label: c.title,
            description: c.keybinding ? `$(fold) ${c.keybinding}` : '',
            detail: c.id,
        })),
        { placeHolder: '选择要设置自定义短别名的命令' },
    )
    if (!picked?.detail) return

    const alias = await vscode.window.showInputBox({
        prompt: `为 "${picked.label}" (${picked.detail}) 设置中文/短别名`,
        placeHolder: '如：向右分屏 / 快速存盘',
    })
    if (alias === undefined) return

    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    if (workspaceRoot) {
        const projPath = resolveProjectShortcutsPath(workspaceRoot)
        const store = loadShortcutsStore(projPath)
        const activeName = store.activeProfile || Object.keys(store.profiles)[0] || 'custom'
        const profile = store.profiles[activeName] || {
            version: 1,
            name: activeName,
            title: activeName,
            keybindings: [],
            aliases: {},
        }
        if (!profile.aliases) profile.aliases = {}
        if (alias.trim()) {
            profile.aliases[picked.detail] = alias.trim()
        } else {
            delete profile.aliases[picked.detail]
        }
        saveProfileToStore(projPath, profile)
        void vscode.window.showInformationMessage(`UniKeys: 已为 ${picked.detail} 设置别名「${alias.trim()}」`)
    }
}

/** 快速绑定：QuickPick 选命令 → InputBox 输入 Chord（如 "alt+u n" / "g d"）→ 写入 keybindings.json */
export async function quickBind(): Promise<void> {
    const commands = await enumerateCommands()
    const picked = await vscode.window.showQuickPick(
        commands
            .filter(c => !c.id.startsWith('_'))
            .map(c => ({
                label: c.title,
                description: c.keybinding ? `$(fold) ${c.keybinding}` : '',
                detail: c.id,
            })),
        { placeHolder: '选择要绑定快捷键的命令', matchOnDetail: true, matchOnDescription: true },
    )
    if (!picked?.detail) return
    const commandId = picked.detail

    const rawKey = await vscode.window.showInputBox({
        prompt: `为 "${picked.label}" 输入快捷键（支持 Chord 组合键，如 alt+u n / g d / ctrl+k m）`,
        placeHolder: 'alt+u n',
        validateInput: value => {
            const trimmed = value.trim()
            if (!trimmed) return '快捷键不能为空'
            if (!validateChord(trimmed)) return '无效的快捷键或 Chord 格式（最多两段，如 alt+u n）'
            return undefined
        },
    })
    if (!rawKey) return

    const normalizedKey = normalizeKeybinding(rawKey)
    const item: ShortcutItem = {
        key: normalizedKey,
        command: commandId,
        label: picked.label,
        _unikeys: true,
    }

    // 默认应用至 VSCode keybindings.json
    const userKeybindingsPath = resolveUserKeybindingsPath()
    const quickProfile: ShortcutProfile = {
        version: 1,
        name: 'quick-bind',
        title: 'Quick Bind',
        keybindings: [item],
    }

    const res = applyProfileToVSCode(quickProfile, userKeybindingsPath)
    if (res.success) {
        void vscode.window.showInformationMessage(`UniKeys: 已成功绑定 "${normalizedKey}" → ${picked.label}`)
    } else {
        void vscode.window.showErrorMessage(`UniKeys: 绑定失败: ${res.error}`)
    }
}
