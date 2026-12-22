import * as fs from 'fs'
import * as path from 'path'
import * as vscode from 'vscode'

/**
 * 命令与键位自动枚举：
 * - 全部命令：vscode.commands.getCommands()（含各扩展贡献）
 * - 命令标题/分类：vscode.extensions.all 的 packageJSON.contributes.commands
 * - 用户自定义键位：读取 <用户数据目录>/User/keybindings.json
 *   （VSCode 默认键位无公开 API，只展示用户自定义部分）
 */

import type { CommandInfo } from './shortcuts/types'
import { filterCommands } from './shortcuts/filter'

export { CommandInfo, filterCommands }

/** 内置高频命令的标题（无 API 可查，覆盖常用集合；未覆盖的显示 id） */
const BUILTIN_TITLES: Record<string, string> = {
    'workbench.action.showCommands': '命令面板',
    'workbench.action.quickOpen': '转到文件（快速打开）',
    'workbench.action.files.save': '保存',
    'workbench.action.files.saveAll': '全部保存',
    'workbench.action.closeActiveEditor': '关闭编辑器',
    'workbench.action.closeAllEditors': '关闭全部编辑器',
    'workbench.action.splitEditor': '拆分编辑器',
    'workbench.action.navigateBack': '后退',
    'workbench.action.navigateForward': '前进',
    'workbench.action.toggleSidebarVisibility': '切换侧边栏',
    'workbench.action.togglePanel': '切换面板',
    'workbench.action.toggleTerminal': '切换终端',
    'workbench.action.focusActiveEditorGroup': '聚焦编辑器',
    'workbench.view.explorer': '聚焦资源管理器',
    'workbench.view.search': '聚焦搜索',
    'workbench.view.scm': '聚焦源代码管理',
    'workbench.view.debug': '聚焦运行和调试',
    'workbench.view.extensions': '聚焦扩展',
    'editor.action.revealDefinition': '转到定义',
    'editor.action.revealDeclaration': '转到声明',
    'editor.action.goToImplementation': '转到实现',
    'editor.action.referenceSearch': '查找所有引用',
    'editor.action.rename': '重命名符号',
    'editor.action.formatDocument': '格式化文档',
    'editor.action.commentLine': '切换行注释',
    'editor.action.organizeImports': '整理 import',
    'actions.find': '查找',
    'workbench.action.gotoSymbol': '转到编辑器中的符号',
    'workbench.action.gotoLine': '转到行/列',
    'workbench.action.openSettings': '打开设置',
    'workbench.action.openGlobalKeybindings': '打开键盘快捷方式',
    'workbench.action.selectTheme': '颜色主题',
    'workbench.action.reloadWindow': '重新加载窗口',
    'workbench.action.newWindow': '新建窗口',
    'workbench.action.files.newUntitledFile': '新建文本文件',
    'editor.action.triggerSuggest': '触发建议',
    'editor.action.showHover': '显示悬停',
    'workbench.action.tasks.build': '运行生成任务',
    'workbench.action.debug.start': '启动调试',
    'workbench.action.terminal.new': '新建终端',
}

export async function enumerateCommands(globalStorageUri?: vscode.Uri): Promise<CommandInfo[]> {
    const ids = await vscode.commands.getCommands(true)
    const userKeys = readUserKeybindings(globalStorageUri)

    const titles = new Map<string, { title: string; category?: string }>()
    for (const ext of vscode.extensions.all) {
        const contributed = (ext.packageJSON as { contributes?: { commands?: Array<{ command: string; title: string; category?: string }> } })?.contributes?.commands
        if (!Array.isArray(contributed)) continue
        for (const cmd of contributed) {
            if (!titles.has(cmd.command)) titles.set(cmd.command, { title: cmd.title, category: cmd.category })
        }
    }

    return ids.map(id => {
        const meta = titles.get(id)
        const title = meta?.title || BUILTIN_TITLES[id] || id
        return { id, title, category: meta?.category, keybinding: userKeys.get(id) }
    })
}

/**
 * 读取用户 keybindings.json → 命令 → 首个键位。
 * 优先使用 UNI_KEYBINDINGS_PATH / UNI_STATE_DIR 或 globalStorageUri 推导的隔离 User/keybindings.json；
 * 一旦传入 globalStorageUri 或处于隔离环境变量中，绝不回退读取用户真实 HOME 目录键位。
 */
export function readUserKeybindings(
    globalStorageUri?: vscode.Uri | { fsPath: string },
    options?: { keybindingsPath?: string; isolatedOnly?: boolean },
): Map<string, string> {
    const map = new Map<string, string>()
    const candidates: string[] = []
    if (options?.keybindingsPath) {
        candidates.push(options.keybindingsPath)
    } else if (process.env.UNI_KEYBINDINGS_PATH?.trim()) {
        candidates.push(path.resolve(process.env.UNI_KEYBINDINGS_PATH.trim()))
    } else if (process.env.UNI_STATE_DIR?.trim()) {
        candidates.push(path.join(path.resolve(process.env.UNI_STATE_DIR.trim()), 'unikeys', 'keybindings.json'))
    } else if (globalStorageUri) {
        const userDir = path.dirname(path.dirname(globalStorageUri.fsPath))
        candidates.push(path.join(userDir, 'keybindings.json'))
    } else if (!options?.isolatedOnly) {
        candidates.push(
            path.join(process.env.HOME ?? '', 'Library', 'Application Support', 'Code', 'User', 'keybindings.json'),
            path.join(process.env.HOME ?? '', '.config', 'Code', 'User', 'keybindings.json'),
        )
    }
    for (const file of candidates) {
        try {
            const raw = fs.readFileSync(file, 'utf8')
            // keybindings.json 是 JSONC：粗剥离 /* */ 与 // 注释后解析
            const jsonc = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
            const parsed = JSON.parse(jsonc) as Array<{ command?: string; key?: string }>
            if (!Array.isArray(parsed)) continue
            for (const item of parsed) {
                if (item?.command && item?.key && !map.has(item.command)) map.set(item.command, item.key)
            }
            if (map.size > 0 || fs.existsSync(file)) break
        } catch { /* 逐个候选尝试 */ }
    }
    return map
}
