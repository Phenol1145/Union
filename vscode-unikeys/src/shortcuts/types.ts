/**
 * Unikeys Shortcuts 类型定义与预设
 */

export interface ShortcutItem {
    id?: string
    key: string
    command: string
    when?: string
    args?: unknown
    label?: string
    category?: string
    _unikeys?: boolean
}

export interface CommandInfo {
    id: string
    title: string
    category?: string
    keybinding?: string
}

export interface StudioActionDef {
    id: string
    title: string
    description: string
    defaultKey: string
}

export const DEFAULT_STUDIO_KEYMAP: Record<string, string> = {
    'studio.moveDown': 'j',
    'studio.moveUp': 'k',
    'studio.search': '/',
    'studio.recordKey': 'r',
    'studio.editAlias': 'a',
    'studio.editWhen': 'w',
    'studio.deleteRule': 'd',
    'studio.saveAndApply': 's',
}

export const STUDIO_ACTIONS: StudioActionDef[] = [
    { id: 'studio.moveDown', title: '向下移动选中行', description: '向下切换高亮选中的快捷键规则行', defaultKey: 'j' },
    { id: 'studio.moveUp', title: '向上移动选中行', description: '向上切换高亮选中的快捷键规则行', defaultKey: 'k' },
    { id: 'studio.search', title: '快速对焦搜索框', description: '一键将光标聚焦到命令检索输入框', defaultKey: '/' },
    { id: 'studio.recordKey', title: '录制快捷键', description: '为当前选中的规则行打开按键录制窗口', defaultKey: 'r' },
    { id: 'studio.editAlias', title: '编辑命令别名', description: '为当前选中的命令设置/修改中文短别名', defaultKey: 'a' },
    { id: 'studio.editWhen', title: '编辑 When 条件', description: '快速将光标对焦到当前行的生效条件输入框', defaultKey: 'w' },
    { id: 'studio.deleteRule', title: '删除规则', description: '从当前方案中移除所选快捷键规则', defaultKey: 'd' },
    { id: 'studio.saveAndApply', title: '保存并应用', description: '保存当前方案并立即同步至 VSCode keybindings.json', defaultKey: 's' },
]

export interface ShortcutProfile {
    version: number
    name: string
    title: string
    description?: string
    aliases?: Record<string, string> // 自定义别名映射: commandId -> alias
    studioKeymap?: Record<string, string> // 自举键位映射: actionId -> key
    keybindings: ShortcutItem[]
}

export interface ShortcutsStore {
    version: number
    activeProfile?: string
    profiles: Record<string, ShortcutProfile>
}

export const BUILTIN_PRESETS: Record<string, ShortcutProfile> = {
    'unimap-chords': {
        version: 1,
        name: 'unimap-chords',
        title: 'UniMap 导图导航与操作 (Chord 组合键)',
        description: '基于 Alt+U 引导的两段式 Chord 快捷键，专为思维导图设计，不与系统输入冲突',
        keybindings: [
            {
                key: 'alt+u n',
                command: 'unimap.newMap',
                when: 'unimap.editorActive',
                label: '新建思维导图',
                category: 'UniMap',
            },
            {
                key: 'alt+u o',
                command: 'unimap.open',
                label: '打开思维导图看板',
                category: 'UniMap',
            },
            {
                key: 'alt+u f',
                command: 'unimap.format',
                when: 'unimap.editorActive',
                label: '整理导图布局',
                category: 'UniMap',
            },
            {
                key: 'alt+u h',
                command: 'unikeys.mindmapNavLeft',
                when: 'unimap.editorActive && !editorTextFocus',
                label: '导图节点：向左(父节点)导航',
                category: 'UniMap Navigation',
            },
            {
                key: 'alt+u l',
                command: 'unikeys.mindmapNavRight',
                when: 'unimap.editorActive && !editorTextFocus',
                label: '导图节点：向右(子节点)导航',
                category: 'UniMap Navigation',
            },
            {
                key: 'alt+u k',
                command: 'unikeys.mindmapNavUp',
                when: 'unimap.editorActive && !editorTextFocus',
                label: '导图节点：向上(上同级)导航',
                category: 'UniMap Navigation',
            },
            {
                key: 'alt+u j',
                command: 'unikeys.mindmapNavDown',
                when: 'unimap.editorActive && !editorTextFocus',
                label: '导图节点：向下(下同级)导航',
                category: 'UniMap Navigation',
            },
            {
                key: 'alt+u tab',
                command: 'unikeys.mindmapAddChild',
                when: 'unimap.editorActive && !editorTextFocus',
                label: '导图节点：插入子节点',
                category: 'UniMap Edit',
            },
            {
                key: 'alt+u enter',
                command: 'unikeys.mindmapAddSibling',
                when: 'unimap.editorActive && !editorTextFocus',
                label: '导图节点：插入同级节点',
                category: 'UniMap Edit',
            },
        ],
    },
    'vim-navigation': {
        version: 1,
        name: 'vim-navigation',
        title: 'Vim 风格无修饰组合键',
        description: '类 Vim 经典两段序列键（g d / g i / g r），快速代码跳转与导航',
        keybindings: [
            {
                key: 'g d',
                command: 'editor.action.revealDefinition',
                when: 'editorTextFocus',
                label: '转到定义 (Go to Definition)',
                category: 'Navigation',
            },
            {
                key: 'g i',
                command: 'editor.action.goToImplementation',
                when: 'editorTextFocus',
                label: '转到实现 (Go to Implementation)',
                category: 'Navigation',
            },
            {
                key: 'g r',
                command: 'editor.action.referenceSearch',
                when: 'editorTextFocus',
                label: '查找所有引用 (Find References)',
                category: 'Navigation',
            },
            {
                key: 'ctrl+h',
                command: 'workbench.action.navigateBack',
                label: '历史导航后退',
                category: 'Navigation',
            },
            {
                key: 'ctrl+l',
                command: 'workbench.action.navigateForward',
                label: '历史导航前进',
                category: 'Navigation',
            },
        ],
    },
    'minimalist': {
        version: 1,
        name: 'minimalist',
        title: '极简轻量核心方案',
        description: '仅保留核心高频命令的单键与 Chord 绑定',
        keybindings: [
            {
                key: 'alt+u m',
                command: 'unimap.open',
                label: '打开 UniMap',
                category: 'UniMap',
            },
            {
                key: 'alt+u s',
                command: 'workbench.action.files.save',
                label: '保存文件',
                category: 'File',
            },
        ],
    },
}
