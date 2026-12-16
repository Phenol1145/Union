import type { CommandInfo } from './types'

/**
 * 命令列表筛选器
 * @param commands 待筛选命令列表
 * @param query 搜索关键词（支持匹配标题、ID、已有快捷键及自定义别名）
 * @param category 分类标签（可选，如 'unimap' / 'workbench' / 'editor' 等）
 * @param aliases 自定义别名映射字典（commandId -> alias）
 */
export function filterCommands(
    commands: CommandInfo[],
    query: string,
    category?: string,
    aliases?: Record<string, string>,
): CommandInfo[] {
    const q = (query || '').trim().toLowerCase()
    const cat = (category || '').trim().toLowerCase()

    return commands.filter(cmd => {
        // 分类过滤
        if (cat && cat !== 'all') {
            const cmdCat = (cmd.category || '').toLowerCase()
            const cmdId = cmd.id.toLowerCase()

            if (cat === 'unimap') {
                if (!cmdCat.includes('unimap') && !cmdId.startsWith('unimap.') && !cmdId.startsWith('unikeys.')) {
                    return false
                }
            } else if (cat === 'workbench') {
                if (!cmdCat.includes('workbench') && !cmdId.startsWith('workbench.')) {
                    return false
                }
            } else if (cat === 'editor') {
                if (!cmdCat.includes('editor') && !cmdId.startsWith('editor.')) {
                    return false
                }
            } else if (cat === 'extensions') {
                if (cmdId.startsWith('workbench.') || cmdId.startsWith('editor.') || cmdId.startsWith('unimap.') || cmdId.startsWith('unikeys.')) {
                    return false
                }
            } else {
                if (!cmdCat.includes(cat) && !cmdId.includes(cat)) {
                    return false
                }
            }
        }

        // 搜索关键词过滤（支持标题、ID、快捷键及自定义别名）
        if (q) {
            const matchTitle = cmd.title?.toLowerCase().includes(q)
            const matchId = cmd.id?.toLowerCase().includes(q)
            const matchKey = cmd.keybinding?.toLowerCase().includes(q)
            const matchCat = cmd.category?.toLowerCase().includes(q)
            const alias = aliases?.[cmd.id]
            const matchAlias = alias?.toLowerCase().includes(q)
            if (!matchTitle && !matchId && !matchKey && !matchCat && !matchAlias) {
                return false
            }
        }

        return true
    })
}
