import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'
import type {
    UniditAnchorMode,
    UniditBindingPolicy,
    UniditBindingRecord,
    UniditExtractInput,
    UniditTargetSyntax,
} from '@uni/gateway-client'
import { UnidatasetCompletionProvider } from './completion/completionProvider'
import { VaultIndex } from './completion/vaultIndex'
import {
    bind,
    checkStale,
    clearShelf,
    gatewayClient,
    listTypes,
    deleteType,
    detach,
    disposeGatewayClient,
    exportClusterUdc,
    exportSidecar,
    extract,
    extractTypeFromArtifact,
    projectType,
    propagateUnimap,
    pinShelf,
    pushBack,
    removeShelf,
    resetBuiltinTypes,
    configureSharedGateway,
    stageShelf,
    subscribeUniditEvents,
    sync,
    updatePolicy,
    upsertType,
    type UniditProjectionTarget,
    type UniditShelfItem,
    type UnionTypeSchema,
    type UnionTypeUpsertInput,
} from './gateway'
import {
    applyTypeMetadataEdit,
    deriveTypeSlug,
    formatTypeDescription,
    formatTypeSourceRelPath,
    inferArtifactSourceFromPath,
    isBuiltInType,
    normalizeSlotMultiplicity,
    parseSlotSpecs,
    removeSlotFromList,
    renderTypeMarkdownTemplate,
    updateSlotInList,
    type UnionTypeMultiplicity,
} from './types/typeHelpers'
import {
    UniditTypesTreeProvider,
    type TypeSchemaTreeNode,
    type TypeSlotTreeNode,
} from './types/typesTreeView'
import { UniditInlineCompletionProvider } from './ghost/inlineCompletionProvider'
import {
    listAllMacros,
    normalizeMacroPrefix,
    removeCustomMacroKey,
    type MacroListItem,
} from './ghost/macroRegistry'
import {
    UniditBindingsTreeProvider,
    type BindingTreeNode,
    type ClusterTreeNode,
} from './bindings/bindingsTreeView'
import {
    buildExtractInputFromShelfItem,
    UniditPinnedShelfTreeProvider,
    type ShelfItemTreeNode,
} from './bindings/pinnedShelfView'
import { UniditCodeLensProvider } from './bindings/codeLensProvider'
import { UniditDecorationManager } from './bindings/decorations'
import { UNIDIT_DIFF_SCHEME, UniditDiffProvider } from './bindings/diffProvider'
import { UniditBindingManager } from './bindings/manager'
import { resolveBindingRange } from './bindings/rangeResolver'

function configureGateway(): void {
    const own = vscode.workspace.getConfiguration('unidit').get<string>('serverUrl') ?? ''
    const shared = vscode.workspace.getConfiguration('unimap')
    const token = shared.get<string>('serverToken')?.trim() || process.env.UNION_GATEWAY_TOKEN
    configureSharedGateway(own, shared.get<string>('serverUrl') ?? '', token)
}

function inferSyntaxFromPath(relPath: string): UniditTargetSyntax {
    const lower = relPath.trim().toLowerCase()
    if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return '.ts'
    if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
        return '.js'
    }
    if (lower.endsWith('.tex') || lower.endsWith('.latex')) return '.tex'
    if (lower.endsWith('.um') || lower.endsWith('.olook')) return '.um'
    if (lower.endsWith('.udoc')) return '.udoc'
    if (lower.endsWith('.txt')) return '.txt'
    return '.md'
}

function extractBindingIdFromArg(arg: unknown): string | undefined {
    if (typeof arg === 'string' && arg.trim()) return arg.trim()
    if (arg && typeof arg === 'object' && 'binding' in arg) {
        const b = (arg as BindingTreeNode).binding
        if (b && typeof b.id === 'string') return b.id
    }
    return undefined
}

async function pickBinding(
    manager: UniditBindingManager,
    arg: unknown,
    placeHolder: string,
    predicate?: (b: UniditBindingRecord) => boolean,
): Promise<UniditBindingRecord | undefined> {
    const directId = extractBindingIdFromArg(arg)
    if (directId) {
        return manager.getBinding(directId)
    }

    const candidates = manager
        .getAllBindings()
        .filter(b => (predicate ? predicate(b) : true))
    if (candidates.length === 0) {
        void vscode.window.showInformationMessage('UniDit: No matching active bindings found.')
        return undefined
    }

    const picked = await vscode.window.showQuickPick(
        candidates.map(b => ({
            label: b.dstRelPath || b.id,
            description: `${b.projection} | ${b.policy} | ${b.status}`,
            detail: `ID: ${b.id} | Source: ${b.srcPointerId}`,
            binding: b,
        })),
        { placeHolder },
    )
    return picked?.binding
}

function extractShelfItemFromArg(arg: unknown): UniditShelfItem | undefined {
    if (!arg || typeof arg !== 'object') return undefined
    if ('item' in arg) {
        const candidate = (arg as ShelfItemTreeNode).item
        if (candidate && typeof candidate.id === 'string') return candidate
    }
    if ('id' in arg && 'tier' in arg && 'label' in arg) {
        const candidate = arg as UniditShelfItem
        if (typeof candidate.id === 'string') return candidate
    }
    return undefined
}

async function pickShelfItem(
    manager: UniditBindingManager,
    arg: unknown,
    placeHolder: string,
    predicate?: (item: UniditShelfItem) => boolean,
): Promise<UniditShelfItem | undefined> {
    const direct = extractShelfItemFromArg(arg)
    if (direct) return direct

    const all = [...manager.getPinnedShelfItems(), ...manager.getCurrentShelfItems()]
    const candidates = predicate ? all.filter(predicate) : all
    if (candidates.length === 0) {
        void vscode.window.showInformationMessage('UniDit: No cached shelf items found.')
        return undefined
    }

    const picked = await vscode.window.showQuickPick(
        candidates.map(item => ({
            label: item.label || item.id,
            description: `${item.tier} | ${item.docName || item.kind || item.relPath || ''}`,
            detail: item.previewText ? item.previewText.slice(0, 140) : undefined,
            item,
        })),
        { placeHolder },
    )
    return picked?.item
}

function extractSlotBodyFromDocumentText(docText: string, binding: UniditBindingRecord): string | undefined {
    const range = resolveBindingRange(docText, binding)
    if (!range) return undefined
    const lines = docText.replace(/\r\n?/g, '\n').split('\n')
    if (binding.anchorSpec.kind === 'slot') {
        if (range.endLine <= range.startLine + 1) {
            return ''
        }
        return lines.slice(range.startLine + 1, range.endLine).join('\n')
    }
    return lines.slice(range.startLine, range.endLine + 1).join('\n')
}

async function openBindingTarget(
    manager: UniditBindingManager,
    binding: UniditBindingRecord,
): Promise<void> {
    if (!binding.dstRelPath) return
    const absPath = manager.toAbsolutePath(binding.dstRelPath)
    if (!absPath) return

    const uri = vscode.Uri.file(absPath)
    const doc = await vscode.workspace.openTextDocument(uri)
    const editor = await vscode.window.showTextDocument(doc)
    const range = resolveBindingRange(doc.getText(), binding)
    if (range) {
        const vsRange = new vscode.Range(range.startLine, 0, range.endLine, 0)
        editor.selection = new vscode.Selection(vsRange.start, vsRange.start)
        editor.revealRange(vsRange, vscode.TextEditorRevealType.InCenter)
    }
}

// Only delegate when both extensions can see the same versioned workspace.
async function sharedCatalog() {
    if (!vscode.extensions.getExtension('union.unimap')) return
    try {
        return await gatewayClient().call<{ workspace: string; config: { types: UnionTypeSchema[] } }>(
            'unidit.editor', 'get', {})
    } catch (error) {
        if ((error as { code?: string }).code === 'METHOD_NOT_FOUND') return
        throw error
    }
}

async function openSharedEditor(arg?: unknown, action: 'create' | 'edit' | 'addSlot' | 'editSlot' = 'edit') {
    const catalog = await sharedCatalog()
    if (!catalog) return false
    const node = arg as { id?: string; typeId?: string; type?: { id?: string }; slot?: { role?: string } } | undefined
    const typeId = typeof arg === 'string' ? arg : node?.type?.id ?? node?.typeId ?? node?.id
    await vscode.commands.executeCommand('unimap.editNodeTypes', {
        typeId, workspace: catalog.workspace, endpoint: gatewayClient().currentServerUrl,
        create: action === 'create', addSlot: action === 'addSlot', role: node?.slot?.role,
    })
    return true
}

function extractTypeSchemaFromArg(
    provider: UniditTypesTreeProvider,
    arg: unknown,
): UnionTypeSchema | undefined {
    if (typeof arg === 'string' && arg.trim()) {
        return provider.getTypeById(arg.trim())
    }
    if (!arg || typeof arg !== 'object') return undefined
    if ('kind' in arg && (arg as TypeSchemaTreeNode).kind === 'type') {
        const node = arg as TypeSchemaTreeNode
        return provider.getTypeById(node.type.id) ?? node.type
    }
    if ('id' in arg && 'name' in arg && 'slots' in arg) {
        const raw = arg as UnionTypeSchema
        return provider.getTypeById(raw.id) ?? raw
    }
    return undefined
}

async function pickTypeSchema(
    provider: UniditTypesTreeProvider,
    arg: unknown,
    placeHolder: string,
    predicate?: (type: UnionTypeSchema) => boolean,
): Promise<UnionTypeSchema | undefined> {
    const direct = extractTypeSchemaFromArg(provider, arg)
    if (direct) {
        return predicate && !predicate(direct) ? undefined : direct
    }

    if (provider.getTypes().length === 0 && !provider.isOnline()) {
        await provider.refresh()
    }

    const candidates = provider.getTypes().filter(t => (predicate ? predicate(t) : true))
    if (candidates.length === 0) {
        void vscode.window.showInformationMessage('未找到可用的类型定义')
        return undefined
    }

    const picked = await vscode.window.showQuickPick(
        candidates.map(t => ({
            label: t.name,
            description: formatTypeDescription(t),
            detail: t.description,
            type: t,
        })),
        { placeHolder },
    )
    return picked?.type
}

function toTypeUpsertInput(
    type: UnionTypeSchema,
    slots: UnionTypeSchema['slots'],
): UnionTypeUpsertInput {
    const next: UnionTypeUpsertInput = {
        id: type.id,
        name: type.name,
        slots,
    }
    if (type.description !== undefined) {
        next.description = type.description
    }
    if (type.ankiProjection !== undefined) {
        next.ankiProjection = type.ankiProjection
    }
    return next
}

function resolveWorkspaceBaseDir(manager: UniditBindingManager): string {
    return (
        manager.getWorkspaceRoot() ||
        manager.getVaultRoot() ||
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ||
        ''
    )
}

function resolveFilePath(rawPath: string, manager: UniditBindingManager): string {
    if (path.isAbsolute(rawPath)) {
        return rawPath
    }
    const base = resolveWorkspaceBaseDir(manager)
    return base ? path.join(base, rawPath) : rawPath
}

async function openFileInEditor(filePath: string, manager: UniditBindingManager): Promise<void> {
    const absPath = resolveFilePath(filePath, manager)
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(absPath))
    await vscode.window.showTextDocument(doc)
}

async function runTypeProjection(
    provider: UniditTypesTreeProvider,
    manager: UniditBindingManager,
    arg: unknown,
    target: UniditProjectionTarget,
): Promise<void> {
    const targetLabel = target === 'uat' ? 'UniAnki 模板 (.uat)' : 'UniMap 类型配置 (.umt)'
    const type = await pickTypeSchema(provider, arg, `选择要投影为 ${targetLabel} 的标准型`)
    if (!type) return

    try {
        const res = await projectType({
            typeId: type.id,
            target,
            writeToWorkspace: true,
        })
        const action = await vscode.window.showInformationMessage(
            `已投影「${type.name}」为 ${targetLabel}：${res.filePath}`,
            '打开文件',
        )
        if (action === '打开文件' && res.filePath) {
            await openFileInEditor(res.filePath, manager)
        }
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        void vscode.window.showErrorMessage(`投影为 ${targetLabel} 失败：${msg}`)
    }
}

export function activate(context: vscode.ExtensionContext): void {
    configureGateway()

    // 1. 初始化 Vault 知识实体索引中枢与跨制品绑定视图模型
    const vaultIndex = new VaultIndex()
    const bindingManager = new UniditBindingManager()

    void vaultIndex.refresh()
    void bindingManager.refreshAll()

    const docSelector: vscode.DocumentSelector = [
        { scheme: 'file' },
        { scheme: 'untitled' },
    ]

    // 2. 模块一：Vault 知识实体极速补全（CompletionItemProvider）
    const completionProvider = new UnidatasetCompletionProvider(vaultIndex)
    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider(
            docSelector,
            completionProvider,
            '[', '#', '@', ':',
        ),
    )

    // 3. 模块二：AI 伴随式幽灵输入与预判展开（InlineCompletionItemProvider）
    const inlineProvider = new UniditInlineCompletionProvider()
    const customMacros = vscode.workspace.getConfiguration('unidit').get<Record<string, string>>('macros')
    inlineProvider.updateConfig(customMacros)
    context.subscriptions.push(
        vscode.languages.registerInlineCompletionItemProvider(
            docSelector,
            inlineProvider,
        ),
    )

    // 4. 模块三：跨制品多态绑定（CodeLens / Decorations / TreeView / Diff / WS）
    const codeLensProvider = new UniditCodeLensProvider(bindingManager)
    const decorationManager = new UniditDecorationManager(bindingManager)
    const diffProvider = new UniditDiffProvider(bindingManager)
    const pinnedShelfTreeProvider = new UniditPinnedShelfTreeProvider(bindingManager)
    const bindingsTreeProvider = new UniditBindingsTreeProvider(bindingManager)
    const typesTreeProvider = new UniditTypesTreeProvider(async () => {
        const catalog = await sharedCatalog()
        return catalog ? { types: catalog.config.types } : listTypes()
    })

    const typesTree = vscode.window.createTreeView('unidit.types', {
        treeDataProvider: typesTreeProvider,
        showCollapseAll: true,
    })
    const pinnedShelfTree = vscode.window.createTreeView('unidit.pinnedShelf', {
        treeDataProvider: pinnedShelfTreeProvider,
        showCollapseAll: true,
    })
    const bindingsTree = vscode.window.createTreeView('unidit.bindings', {
        treeDataProvider: bindingsTreeProvider,
        showCollapseAll: true,
    })

    void typesTreeProvider.refresh()

    context.subscriptions.push(
        bindingManager,
        codeLensProvider,
        decorationManager,
        diffProvider,
        typesTreeProvider,
        typesTree,
        pinnedShelfTreeProvider,
        pinnedShelfTree,
        bindingsTreeProvider,
        bindingsTree,
        vscode.languages.registerCodeLensProvider({ scheme: 'file' }, codeLensProvider),
        vscode.workspace.registerTextDocumentContentProvider(UNIDIT_DIFF_SCHEME, diffProvider),
    )

    // Gateway WS 实时事件订阅（防抖刷新）
    let refreshTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleRefresh = (alsoRefreshVaultIndex = false, alsoRefreshTypes = false): void => {
        if (refreshTimer) clearTimeout(refreshTimer)
        refreshTimer = setTimeout(() => {
            refreshTimer = null
            void bindingManager.refreshAll()
            if (alsoRefreshVaultIndex) {
                void vaultIndex.refresh()
            }
            if (alsoRefreshTypes) {
                void typesTreeProvider.refresh()
            }
        }, 120)
    }

    const unsubscribeWs = subscribeUniditEvents(ev => {
        if (ev.type === 'vault-switched') {
            scheduleRefresh(true, true)
            return
        }
        if (ev.type === 'unidit.types.updated') {
            scheduleRefresh(false, true)
            return
        }
        scheduleRefresh(false, false)
    })
    context.subscriptions.push({
        dispose: () => {
            if (refreshTimer) {
                clearTimeout(refreshTimer)
                refreshTimer = null
            }
            unsubscribeWs()
        },
    })

    // 5. 侧边栏宏模板视图（合并内置宏与 unidit.macros 自定义宏）
    const macrosChangeEmitter = new vscode.EventEmitter<void>()
    const getConfiguredMacros = (): Record<string, string> =>
        vscode.workspace.getConfiguration('unidit').get<Record<string, string>>('macros') ?? {}
    const macrosTree = vscode.window.createTreeView('unidit.macros', {
        treeDataProvider: {
            onDidChangeTreeData: macrosChangeEmitter.event,
            getTreeItem(element: MacroListItem): vscode.TreeItem {
                const item = new vscode.TreeItem(element.name, vscode.TreeItemCollapsibleState.None)
                item.description = element.isCustom ? `${element.prefix} · 自定义` : element.prefix
                item.tooltip = `${element.description}\n\nTemplate:\n${element.template}`
                item.iconPath = new vscode.ThemeIcon(element.isCustom ? 'symbol-keyword' : 'symbol-snippet')
                item.contextValue = element.isCustom ? 'macro:custom' : 'macro:builtin'
                item.command = {
                    command: 'unidit.insertMacroTemplate',
                    title: 'Insert Macro',
                    arguments: [element.template],
                }
                return item
            },
            getChildren(): MacroListItem[] {
                return listAllMacros(getConfiguredMacros())
            },
        },
    })
    context.subscriptions.push(macrosChangeEmitter, macrosTree)

    // 6. 注册命令
    context.subscriptions.push(
        vscode.commands.registerCommand('unidit.insertMacroTemplate', async (template: string) => {
            const editor = vscode.window.activeTextEditor
            if (!editor) return
            await editor.edit(editBuilder => {
                editBuilder.insert(editor.selection.active, template)
            })
        }),
        vscode.commands.registerCommand('unidit.macros.add', async () => {
            const prefixRaw = await vscode.window.showInputBox({
                title: '添加自定义宏',
                prompt: '输入宏触发前缀（自动补齐 ;; 前缀）',
                placeHolder: '例如：;;note 或 note',
                validateInput: value => (value.trim() ? undefined : '宏前缀不能为空'),
            })
            if (!prefixRaw?.trim()) return
            const prefix = normalizeMacroPrefix(prefixRaw)

            const templateRaw = await vscode.window.showInputBox({
                title: `自定义宏 ${prefix}`,
                prompt: '输入宏展开模板内容（支持 \\n 表示换行）',
                placeHolder: '例如：> [!NOTE]\\n> ',
                validateInput: value => (value.length > 0 ? undefined : '模板内容不能为空'),
            })
            if (templateRaw === undefined || templateRaw.length === 0) return

            const template = templateRaw.replace(/\\n/g, '\n')
            const cfg = vscode.workspace.getConfiguration('unidit')
            const current = { ...(cfg.get<Record<string, string>>('macros') ?? {}) }
            current[prefix] = template
            await cfg.update('macros', current, vscode.ConfigurationTarget.Global)
            inlineProvider.updateConfig(current)
            macrosChangeEmitter.fire()
            void vscode.window.showInformationMessage(`UniDit: 已保存自定义宏 ${prefix}`)
        }),
        vscode.commands.registerCommand('unidit.macros.delete', async (arg?: unknown) => {
            const cfg = vscode.workspace.getConfiguration('unidit')
            const current = cfg.get<Record<string, string>>('macros') ?? {}
            const customItems = listAllMacros(current).filter(m => m.isCustom)

            let target: MacroListItem | undefined
            if (arg && typeof arg === 'object' && 'prefix' in arg && 'isCustom' in arg) {
                const candidate = arg as MacroListItem
                if (candidate.isCustom) {
                    target = candidate
                }
            } else if (typeof arg === 'string' && arg.trim()) {
                const normalized = normalizeMacroPrefix(arg)
                target = customItems.find(m => m.prefix === normalized || m.rawKey === arg.trim())
            } else {
                if (customItems.length === 0) {
                    void vscode.window.showInformationMessage('UniDit: 暂无可删除的自定义宏')
                    return
                }
                const picked = await vscode.window.showQuickPick(
                    customItems.map(m => ({
                        label: m.prefix,
                        description: m.name,
                        detail: m.template.slice(0, 120),
                        macro: m,
                    })),
                    { placeHolder: '选择要删除的自定义宏' },
                )
                target = picked?.macro
            }

            if (!target) return
            const confirm = await vscode.window.showWarningMessage(
                `确认删除自定义宏「${target.prefix}」？`,
                { modal: true },
                '删除',
            )
            if (confirm !== '删除') return

            const next = removeCustomMacroKey(current, target.rawKey ?? target.prefix)
            await cfg.update('macros', next, vscode.ConfigurationTarget.Global)
            inlineProvider.updateConfig(next)
            macrosChangeEmitter.fire()
            void vscode.window.showInformationMessage(`UniDit: 已删除自定义宏 ${target.prefix}`)
        }),
        vscode.commands.registerCommand('unidit.refreshVaultIndex', async () => {
            const count = await vaultIndex.refresh()
            void vscode.window.showInformationMessage(
                `UniDit: Vault entity index refreshed (${count} entities loaded).`,
            )
        }),
        vscode.commands.registerCommand('unidit.toggleGhostText', async () => {
            const cfg = vscode.workspace.getConfiguration('unidit')
            const current = cfg.get<boolean>('enableGhostText', true)
            await cfg.update('enableGhostText', !current, vscode.ConfigurationTarget.Global)
            void vscode.window.showInformationMessage(`UniDit: Ghost text ${!current ? 'enabled' : 'disabled'}.`)
        }),
        vscode.commands.registerCommand('unidit.insertMacro', async () => {
            const editor = vscode.window.activeTextEditor
            if (!editor) return

            const items = listAllMacros(getConfiguredMacros()).map(m => ({
                label: m.prefix,
                description: m.isCustom ? `${m.name} (自定义)` : m.name,
                detail: m.description,
                template: m.template,
            }))

            const picked = await vscode.window.showQuickPick(items, {
                placeHolder: 'Select a UniDit macro template to insert',
            })
            if (picked) {
                await editor.edit(editBuilder => {
                    editBuilder.insert(editor.selection.active, picked.template)
                })
            }
        }),
        vscode.commands.registerCommand('unidit.openBinding', async (arg?: unknown) => {
            const binding = await pickBinding(bindingManager, arg, 'Select binding target to open')
            if (!binding) return
            await openBindingTarget(bindingManager, binding)
        }),
        vscode.commands.registerCommand('unidit.refreshBindings', async () => {
            await bindingManager.refreshAll()
            const count = bindingManager.getAllBindings().length
            const clusterCount = bindingManager.getClusters().length
            if (!bindingManager.isOnline()) {
                void vscode.window.showWarningMessage(
                    `UniDit: Gateway offline (${bindingManager.getLastError() ?? 'unreachable'}).`,
                )
                return
            }
            void vscode.window.showInformationMessage(
                `UniDit: Refreshed ${count} binding(s) and ${clusterCount} UniMap cluster(s).`,
            )
        }),
        vscode.commands.registerCommand('unidit.extractAndBind', async () => {
            const editor = vscode.window.activeTextEditor
            const activeRelPath =
                editor && editor.document.uri.scheme === 'file'
                    ? bindingManager.toRelPath(editor.document.uri.fsPath)
                    : ''

            type SourceChoice = {
                label: string
                description: string
                mode: 'selection' | 'symbol' | 'heading' | 'pointer' | 'manual'
            }
            const sourceChoices: SourceChoice[] = []
            if (activeRelPath) {
                sourceChoices.push(
                    {
                        label: 'Extract from active file / selection',
                        description: activeRelPath,
                        mode: 'selection',
                    },
                    {
                        label: 'Extract AST symbol from active file',
                        description: activeRelPath,
                        mode: 'symbol',
                    },
                    {
                        label: 'Extract Markdown heading from active file',
                        description: activeRelPath,
                        mode: 'heading',
                    },
                )
            }
            sourceChoices.push(
                {
                    label: 'Pick existing Pointer / Vault entity',
                    description: `${vaultIndex.getAll().length} indexed entities`,
                    mode: 'pointer',
                },
                {
                    label: 'Enter Pointer ID, alias, or Vault path manually',
                    description: 'e.g. ptr:... or notes/spec.md',
                    mode: 'manual',
                },
            )

            const srcPick = await vscode.window.showQuickPick(sourceChoices, {
                placeHolder: 'Step 1/4: Choose source primitive to extract and bind',
            })
            if (!srcPick) return

            const extractParams: UniditExtractInput = {}
            if (srcPick.mode === 'selection' && editor) {
                extractParams.vaultRelPath = activeRelPath
                if (!editor.selection.isEmpty) {
                    extractParams.startLine = editor.selection.start.line + 1
                    extractParams.endLine = editor.selection.end.line + 1
                }
            } else if (srcPick.mode === 'symbol') {
                const sym = await vscode.window.showInputBox({
                    prompt: 'Enter TS/JS symbol name (e.g. myFunction or MyClass#method)',
                    placeHolder: 'symbolName',
                })
                if (!sym?.trim()) return
                extractParams.vaultRelPath = activeRelPath
                extractParams.symbol = sym.trim()
            } else if (srcPick.mode === 'heading') {
                const heading = await vscode.window.showInputBox({
                    prompt: 'Enter Markdown heading path (e.g. Architecture or Methods > Setup)',
                    placeHolder: 'Heading Title',
                })
                if (!heading?.trim()) return
                extractParams.vaultRelPath = activeRelPath
                extractParams.heading = heading.trim()
            } else if (srcPick.mode === 'pointer') {
                const entityPick = await vscode.window.showQuickPick(
                    vaultIndex.getAll().map(e => ({
                        label: e.title,
                        description: e.category,
                        detail: e.uri,
                        entity: e,
                    })),
                    { placeHolder: 'Select source entity / pointer' },
                )
                if (!entityPick) return
                if (entityPick.entity.uri.startsWith('ptr:')) {
                    extractParams.pointerId = entityPick.entity.uri
                } else {
                    extractParams.idOrAlias = entityPick.entity.uri
                }
            } else {
                const raw = await vscode.window.showInputBox({
                    prompt: 'Enter Pointer ID (ptr:...), alias URI, or Vault relative path',
                    placeHolder: 'ptr:... or docs/spec.md',
                })
                if (!raw?.trim()) return
                const clean = raw.trim()
                if (clean.startsWith('ptr:')) extractParams.pointerId = clean
                else if (clean.includes('://')) extractParams.idOrAlias = clean
                else extractParams.vaultRelPath = clean
            }

            const dstRelPath = await vscode.window.showInputBox({
                prompt: 'Step 2/4: Target file relative path (within Vault)',
                value: activeRelPath || 'notes/bound-output.md',
                placeHolder: 'docs/target.md',
            })
            if (!dstRelPath?.trim()) return

            const dstSyntax = inferSyntaxFromPath(dstRelPath.trim())

            let extractedLabel = extractParams.pointerId ?? extractParams.idOrAlias ?? extractParams.vaultRelPath ?? 'primitive'
            try {
                const preview = await extract({ ...extractParams, targetSyntax: dstSyntax })
                extractedLabel = preview.primitive.label || extractedLabel
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit extract failed: ${msg}`)
                return
            }

            const anchorPick = await vscode.window.showQuickPick<
                vscode.QuickPickItem & { mode: UniditAnchorMode }
            >(
                [
                    {
                        label: 'Track 2: Removable Slot Anchor (slot)',
                        description: 'Wraps fragment in clean <!-- unidit:slot --> / /* @unidit:slot */ markers',
                        mode: 'slot',
                    },
                    {
                        label: 'Track 1: Zero-Intrusion Semantic Anchor (semantic)',
                        description: 'Anchors by Markdown heading, AST symbol, or line range without markers',
                        mode: 'semantic',
                    },
                ],
                { placeHolder: `Step 3/4: Anchor mode for "${extractedLabel}" -> ${dstRelPath.trim()}` },
            )
            if (!anchorPick) return

            const policyPick = await vscode.window.showQuickPick<
                vscode.QuickPickItem & { policy: UniditBindingPolicy }
            >(
                [
                    {
                        label: 'two-way-lens',
                        description: 'Bidirectional lens: Sync downstream and Push Back local edits',
                        policy: 'two-way-lens',
                    },
                    {
                        label: 'one-way-manual',
                        description: 'Notify stale when upstream changes; sync on demand',
                        policy: 'one-way-manual',
                    },
                    {
                        label: 'one-way-auto',
                        description: 'Automatically re-sync target when upstream file saves',
                        policy: 'one-way-auto',
                    },
                    {
                        label: 'pinned',
                        description: 'Freeze current snapshot and skip automatic updates',
                        policy: 'pinned',
                    },
                ],
                { placeHolder: 'Step 4/4: Select synchronization policy' },
            )
            if (!policyPick) return

            try {
                const result = await bind({
                    srcPointerId: extractParams.pointerId,
                    srcIdOrAlias: extractParams.idOrAlias,
                    srcVaultRelPath: extractParams.vaultRelPath,
                    symbol: extractParams.symbol,
                    heading: extractParams.heading,
                    startLine: extractParams.startLine,
                    endLine: extractParams.endLine,
                    dstRelPath: dstRelPath.trim(),
                    dstSyntax,
                    anchorMode: anchorPick.mode,
                    policy: policyPick.policy,
                    applyToFile: true,
                })

                if (editor && activeRelPath === dstRelPath.trim() && editor.document.isDirty && result.insertedText) {
                    await editor.edit(eb => {
                        eb.insert(editor.selection.active, result.insertedText)
                    })
                }

                await bindingManager.refreshAll()
                void vscode.window.showInformationMessage(
                    `UniDit: Bound "${extractedLabel}" -> ${result.binding.dstRelPath} (${result.binding.policy}).`,
                )
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit bind failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.checkStale', async (arg?: unknown) => {
            const bindingId = extractBindingIdFromArg(arg)
            const editor = vscode.window.activeTextEditor
            const activeRel =
                !bindingId && editor?.document.uri.scheme === 'file'
                    ? bindingManager.toRelPath(editor.document.uri.fsPath)
                    : undefined

            try {
                const res = await checkStale(
                    bindingId
                        ? { bindingId }
                        : activeRel && bindingManager.getBindingsForFile(activeRel).length > 0
                          ? { dstRelPath: activeRel }
                          : {},
                )
                await bindingManager.refreshAll()
                void vscode.window.showInformationMessage(
                    `UniDit Check: ${res.checkedCount} checked | ${res.cleanCount} clean | ${res.staleCount} stale | ${res.conflictCount} conflict | ${res.pinnedCount} pinned.`,
                )
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit checkStale failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.syncBinding', async (arg?: unknown) => {
            const binding = await pickBinding(
                bindingManager,
                arg,
                'Select binding to sync from upstream',
            )
            if (!binding) return

            try {
                let res = await sync({ bindingId: binding.id })
                if (res.conflictCount > 0) {
                    const choice = await vscode.window.showWarningMessage(
                        `UniDit: Conflict detected on ${binding.dstRelPath || binding.id} (both upstream and target modified). Force overwrite target?`,
                        { modal: true },
                        'Force Overwrite',
                    )
                    if (choice === 'Force Overwrite') {
                        res = await sync({ bindingId: binding.id, force: true })
                    }
                }
                await bindingManager.refreshAll()
                void vscode.window.showInformationMessage(
                    `UniDit Sync: ${res.syncedCount} synced, ${res.skippedCount} skipped, ${res.conflictCount} conflict(s).`,
                )
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit sync failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.diffBinding', async (arg?: unknown) => {
            const binding = await pickBinding(
                bindingManager,
                arg,
                'Select binding to diff (Snapshot vs Live Upstream)',
            )
            if (!binding) return

            try {
                const { leftUri, rightUri, title } = await diffProvider.prepareDiff(binding)
                await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title)
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit diff failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.pushBackBinding', async (arg?: unknown) => {
            const binding = await pickBinding(
                bindingManager,
                arg,
                'Select two-way-lens binding to push back to source',
                b => b.policy === 'two-way-lens',
            )
            if (!binding) return

            let editedFragment: string | undefined
            const absTarget = binding.dstRelPath ? bindingManager.toAbsolutePath(binding.dstRelPath) : null
            const openDoc = vscode.workspace.textDocuments.find(d => {
                if (d.uri.scheme !== 'file') return false
                if (absTarget && d.uri.fsPath.replace(/\\/g, '/') === absTarget) return true
                return binding.dstRelPath ? bindingManager.toRelPath(d.uri.fsPath) === binding.dstRelPath : false
            })
            if (openDoc) {
                editedFragment = extractSlotBodyFromDocumentText(openDoc.getText(), binding)
            }

            try {
                const res = await pushBack({ bindingId: binding.id, editedFragment })
                await bindingManager.refreshAll()
                void vscode.window.showInformationMessage(
                    `UniDit Push Back: ${res.applied ? 'Applied' : 'No change'} -> ${res.srcRelPath}.`,
                )
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit pushBack failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.detachBinding', async (arg?: unknown) => {
            const binding = await pickBinding(
                bindingManager,
                arg,
                'Select binding to detach (strips slot markers)',
            )
            if (!binding) return

            try {
                const res = await detach({ bindingId: binding.id, stripSlotMarkers: true })
                await bindingManager.refreshAll()
                void vscode.window.showInformationMessage(
                    `UniDit Detach: Detached ${res.binding.id} (stripped ${res.strippedMarkersCount} marker(s)).`,
                )
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit detach failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand(
            'unidit.pinBinding',
            async (arg?: unknown, explicitPolicy?: UniditBindingPolicy) => {
                const binding = await pickBinding(
                    bindingManager,
                    arg,
                    'Select binding to pin / unpin',
                )
                if (!binding) return

                const targetPolicy: UniditBindingPolicy =
                    explicitPolicy ?? (binding.policy === 'pinned' ? 'one-way-manual' : 'pinned')

                try {
                    const updated = await updatePolicy({
                        bindingId: binding.id,
                        policy: targetPolicy,
                    })
                    await bindingManager.refreshAll()
                    void vscode.window.showInformationMessage(
                        `UniDit Policy: ${updated.id} -> ${updated.policy} (${updated.status}).`,
                    )
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err)
                    void vscode.window.showErrorMessage(`UniDit updatePolicy failed: ${msg}`)
                }
            },
        ),
        vscode.commands.registerCommand('unidit.exportSidecar', async () => {
            try {
                const payload = await exportSidecar({ includeDetached: false })
                const doc = await vscode.workspace.openTextDocument({
                    content: JSON.stringify(payload, null, 2),
                    language: 'json',
                })
                await vscode.window.showTextDocument(doc, { preview: true })
                void vscode.window.showInformationMessage(
                    `UniDit Export: ${payload.bindingCount} binding(s), ${payload.snapshotCount} snapshot(s).`,
                )
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit exportSidecar failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.propagateUnimap', async (arg?: unknown) => {
            let params: { file?: string; docId?: string; authorNodeId?: string } = {}
            if (arg && typeof arg === 'object' && 'cluster' in arg) {
                const cluster = (arg as ClusterTreeNode).cluster
                const author = cluster.members.find(m => !m.isRef) ?? cluster.members[0]
                if (author) {
                    params = {
                        file: author.relPath,
                        docId: author.docId,
                        authorNodeId: author.nodeId,
                    }
                }
            } else {
                const editor = vscode.window.activeTextEditor
                if (editor && editor.document.uri.scheme === 'file') {
                    const rel = bindingManager.toRelPath(editor.document.uri.fsPath)
                    if (/\.(um|olook)$/i.test(rel)) {
                        params = { file: rel }
                    }
                }
            }

            try {
                const res = await propagateUnimap(params)
                await bindingManager.refreshAll()
                void vscode.window.showInformationMessage(
                    `UniDit Propagate: ${res.clustersEvaluated} cluster(s) evaluated, ${res.updatedNodeCount} node(s) updated across ${res.updatedFiles.length} file(s).`,
                )
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit propagateUnimap failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.pinToLongTermCache', async () => {
            const editor = vscode.window.activeTextEditor
            const activeRelPath =
                editor && editor.document.uri.scheme === 'file'
                    ? bindingManager.toRelPath(editor.document.uri.fsPath)
                    : ''

            type PinChoice = vscode.QuickPickItem & {
                action: 'selection' | 'file' | 'current-item' | 'manual'
                item?: UniditShelfItem
            }
            const choices: PinChoice[] = []
            if (editor && activeRelPath) {
                if (!editor.selection.isEmpty) {
                    const sLine = editor.selection.start.line + 1
                    const eLine = editor.selection.end.line + 1
                    choices.push({
                        label: 'Stage and pin active editor selection',
                        description: `${activeRelPath}:L${sLine}-L${eLine}`,
                        action: 'selection',
                    })
                }
                choices.push({
                    label: 'Stage and pin active editor file',
                    description: activeRelPath,
                    action: 'file',
                })
            }

            for (const cur of bindingManager.getCurrentShelfItems()) {
                choices.push({
                    label: `Pin staged item: ${cur.label}`,
                    description: cur.docName || cur.kind || cur.relPath || '',
                    detail: cur.previewText ? cur.previewText.slice(0, 120) : undefined,
                    action: 'current-item',
                    item: cur,
                })
            }

            choices.push({
                label: 'Enter Pointer ID (ptr:...) or label manually',
                description: 'Stage and pin a custom pointer or note',
                action: 'manual',
            })

            const picked = await vscode.window.showQuickPick(choices, {
                placeHolder: 'Pin item into Long-Term Sidecar Cache',
            })
            if (!picked) return

            try {
                if (picked.action === 'current-item' && picked.item) {
                    const res = await pinShelf({ id: picked.item.id, pinned: true })
                    await bindingManager.refreshAll()
                    void vscode.window.showInformationMessage(
                        `UniDit Cache: Pinned "${res.item.label}".`,
                    )
                    return
                }

                if ((picked.action === 'selection' || picked.action === 'file') && editor && activeRelPath) {
                    const startLine =
                        picked.action === 'selection' ? editor.selection.start.line + 1 : undefined
                    const endLine =
                        picked.action === 'selection' ? editor.selection.end.line + 1 : undefined
                    const ext = await extract({
                        vaultRelPath: activeRelPath,
                        startLine,
                        endLine,
                    })
                    const prim = ext.primitive
                    const staged = await stageShelf({
                        tier: 'pinned',
                        kind: prim.srcKind,
                        label: prim.label,
                        pointerId: prim.pointerId,
                        docId: prim.docId ?? null,
                        nodeId: prim.nodeId ?? null,
                        relPath: prim.relPath ?? activeRelPath,
                        previewText: prim.text.slice(0, 500),
                        meta: startLine !== undefined ? { startLine, endLine } : {},
                    })
                    await bindingManager.refreshAll()
                    void vscode.window.showInformationMessage(
                        `UniDit Cache: Pinned "${staged.item.label}".`,
                    )
                    return
                }

                const raw = await vscode.window.showInputBox({
                    prompt: 'Enter Pointer ID (ptr:...), alias URI, or label',
                    placeHolder: 'ptr:... or Attribute',
                })
                const clean = raw?.trim()
                if (!clean) return

                if (clean.startsWith('ptr:') || clean.includes('://')) {
                    let kind = 'pointer.ref'
                    let label = clean
                    let pointerId: string | null = clean.startsWith('ptr:') ? clean : null
                    let relPath: string | null = null
                    let previewText = ''
                    try {
                        const ext = await extract(
                            clean.startsWith('ptr:') ? { pointerId: clean } : { idOrAlias: clean },
                        )
                        kind = ext.primitive.srcKind
                        label = ext.primitive.label || clean
                        pointerId = ext.primitive.pointerId
                        relPath = ext.primitive.relPath ?? null
                        previewText = ext.primitive.text.slice(0, 500)
                    } catch {
                        // Fall back to direct pointer reference staging
                    }
                    const staged = await stageShelf({
                        tier: 'pinned',
                        kind,
                        label,
                        pointerId,
                        relPath,
                        previewText,
                    })
                    await bindingManager.refreshAll()
                    void vscode.window.showInformationMessage(
                        `UniDit Cache: Pinned "${staged.item.label}".`,
                    )
                } else {
                    const staged = await stageShelf({
                        tier: 'pinned',
                        kind: 'note.pin',
                        label: clean,
                        previewText: clean,
                    })
                    await bindingManager.refreshAll()
                    void vscode.window.showInformationMessage(
                        `UniDit Cache: Pinned "${staged.item.label}".`,
                    )
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit pinToLongTermCache failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.bindShelfItem', async (arg?: unknown) => {
            const item = await pickShelfItem(
                bindingManager,
                arg,
                'Select cached item to bind into active editor',
            )
            if (!item) return

            const editor = vscode.window.activeTextEditor
            if (!editor || editor.document.uri.scheme !== 'file') {
                try {
                    await vscode.commands.executeCommand('unimap.stageToActiveShelf', item)
                } catch {
                    void vscode.window.showWarningMessage(
                        'UniDit: Open a file editor to bind, or ensure UniMap is active.',
                    )
                }
                return
            }

            const dstRelPath = bindingManager.toRelPath(editor.document.uri.fsPath)
            if (!dstRelPath) {
                void vscode.window.showErrorMessage(
                    'UniDit: Could not resolve relative Vault path for active editor.',
                )
                return
            }
            const dstSyntax = inferSyntaxFromPath(dstRelPath)
            const extractInput = buildExtractInputFromShelfItem(
                item,
                dstSyntax,
                bindingManager.getClusters(),
            )

            try {
                const extracted = await extract(extractInput)
                const prim = extracted.primitive
                const isUnimapOrMarkdown =
                    (dstSyntax === '.um' ||
                        dstSyntax === '.md' ||
                        prim.canonicalKind === 'unimap' ||
                        prim.canonicalKind === 'markdown') &&
                    extracted.projected?.reversible !== false
                const policy: UniditBindingPolicy = isUnimapOrMarkdown
                    ? 'two-way-lens'
                    : 'one-way-manual'

                const result = await bind({
                    srcPointerId: prim.pointerId,
                    srcVaultRelPath: prim.relPath ?? extractInput.vaultRelPath,
                    symbol: prim.symbol ?? extractInput.symbol,
                    heading: prim.headingPath ?? extractInput.heading,
                    nodeId: prim.nodeId ?? extractInput.nodeId,
                    startLine: prim.startLine ?? extractInput.startLine,
                    endLine: prim.endLine ?? extractInput.endLine,
                    dstRelPath,
                    dstSyntax,
                    anchorMode: 'slot',
                    policy,
                    applyToFile: false,
                })

                if (result.insertedText) {
                    const cursorLine = editor.selection.active.line
                    const lineText = editor.document.lineAt(cursorLine).text
                    const isLineBlank = lineText.trim().length === 0
                    const nextLineHasContent =
                        cursorLine + 1 < editor.document.lineCount &&
                        editor.document.lineAt(cursorLine + 1).text.trim().length > 0

                    await editor.edit(eb => {
                        if (isLineBlank) {
                            const suffix = nextLineHasContent ? '\n' : ''
                            const payload = `${result.insertedText}${suffix}`
                            if (lineText.length > 0) {
                                eb.replace(
                                    new vscode.Range(cursorLine, 0, cursorLine, lineText.length),
                                    payload,
                                )
                            } else {
                                eb.insert(new vscode.Position(cursorLine, 0), payload)
                            }
                        } else {
                            eb.insert(
                                new vscode.Position(cursorLine, lineText.length),
                                `\n${result.insertedText}\n`,
                            )
                        }
                    })
                    await editor.document.save()
                }

                await bindingManager.refreshAll()
                void vscode.window.showInformationMessage(
                    `UniDit: Bound "${prim.label || item.label}" -> ${result.binding.dstRelPath} (${result.binding.policy}).`,
                )
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit bindShelfItem failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.useShelfItemInUnimap', async (arg?: unknown) => {
            const item = await pickShelfItem(
                bindingManager,
                arg,
                'Select cached item to send to UniMap paste slot',
            )
            if (!item) return

            try {
                await vscode.commands.executeCommand('unimap.stageToActiveShelf', item)
                void vscode.window.showInformationMessage(
                    `UniDit: Sent "${item.label}" to UniMap paste slot.`,
                )
            } catch {
                void vscode.window.showWarningMessage(
                    'UniDit: UniMap paste slot command (unimap.stageToActiveShelf) is unavailable.',
                )
            }
        }),
        vscode.commands.registerCommand('unidit.pinShelfItem', async (arg?: unknown) => {
            const item = await pickShelfItem(
                bindingManager,
                arg,
                'Select cached item to pin or unpin',
            )
            if (!item) return

            try {
                const res = await pinShelf({ id: item.id, pinned: item.tier !== 'pinned' })
                await bindingManager.refreshAll()
                void vscode.window.showInformationMessage(
                    `UniDit Cache: "${res.item.label}" -> ${res.item.tier}.`,
                )
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit pinShelfItem failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.removeShelfItem', async (arg?: unknown) => {
            const item = await pickShelfItem(
                bindingManager,
                arg,
                'Select cached item to remove',
            )
            if (!item) return

            try {
                const res = await removeShelf({ id: item.id })
                await bindingManager.refreshAll()
                if (res.removed) {
                    void vscode.window.showInformationMessage(
                        `UniDit Cache: Removed "${item.label}".`,
                    )
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniDit removeShelfItem failed: ${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.clearShelf', async () => {
            const picked = await vscode.window.showQuickPick<
                vscode.QuickPickItem & { tier: 'current' | 'all' }
            >(
                [
                    {
                        label: '仅清空临时缓存 (Session)',
                        description: '保留 Pinned 长期缓存条目',
                        tier: 'current',
                    },
                    {
                        label: '清空全部缓存 (All)',
                        description: '同时清空 Pinned 与 Session 全部条目',
                        tier: 'all',
                    },
                ],
                { placeHolder: '选择要清空的缓存范围' },
            )
            if (!picked) return

            const confirm = await vscode.window.showWarningMessage(
                picked.tier === 'all'
                    ? '确认清空全部缓存（包括已固定的 Pinned 条目）？'
                    : '确认清空所有临时缓存（Session）条目？',
                { modal: true },
                '清空',
            )
            if (confirm !== '清空') return

            try {
                const res = await clearShelf({ tier: picked.tier })
                await bindingManager.refreshAll()
                void vscode.window.showInformationMessage(
                    `UniDit: 已清空 ${res.removedCount} 条缓存记录（${res.tier}）。`,
                )
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`清空缓存失败：${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.types.refresh', async () => {
            await typesTreeProvider.refresh()
        }),
        vscode.commands.registerCommand('unidit.types.create', async () => {
            if (await openSharedEditor(undefined, 'create')) return
            const nameRaw = await vscode.window.showInputBox({
                title: '新建类型',
                prompt: '输入类型名称',
                placeHolder: '例如：概念、定理、实验',
                validateInput: value => (value.trim() ? undefined : '类型名称不能为空'),
            })
            if (!nameRaw?.trim()) return
            const name = nameRaw.trim()

            const slotsRaw = await vscode.window.showInputBox({
                title: `新建类型：${name}`,
                prompt: '输入槽位（逗号分隔，支持 名称:目标类型，可留空）',
                placeHolder: '定义, 例子:concept, 反例',
            })
            if (slotsRaw === undefined) return

            const existingIds = typesTreeProvider.getTypes().map(t => t.id)
            const id = deriveTypeSlug(name, existingIds)
            const slots = parseSlotSpecs(slotsRaw)

            try {
                await upsertType({ type: { id, name, slots } })
                await typesTreeProvider.refresh()
                void vscode.window.showInformationMessage(`已创建类型「${name}」`)
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`创建类型失败：${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.types.edit', async (arg?: unknown) => {
            if (await openSharedEditor(arg, 'edit')) return
            const type = await pickTypeSchema(typesTreeProvider, arg, '选择要编辑的类型')
            if (!type) return

            const nameRaw = await vscode.window.showInputBox({
                title: `编辑类型：${type.name}`,
                prompt: '输入新的类型名称',
                value: type.name,
                validateInput: value => (value.trim() ? undefined : '类型名称不能为空'),
            })
            if (nameRaw === undefined || !nameRaw.trim()) return

            const descriptionRaw = await vscode.window.showInputBox({
                title: `编辑类型：${nameRaw.trim()}`,
                prompt: '输入类型描述（留空清除描述）',
                value: type.description ?? '',
            })
            if (descriptionRaw === undefined) return

            const updated = applyTypeMetadataEdit(type, {
                name: nameRaw,
                description: descriptionRaw,
            })

            try {
                await upsertType({ type: updated })
                await typesTreeProvider.refresh()
                void vscode.window.showInformationMessage(`已更新类型「${updated.name}」`)
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`编辑类型失败：${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.types.addSlot', async (arg?: unknown) => {
            if (await openSharedEditor(arg, 'addSlot')) return
            const type = await pickTypeSchema(typesTreeProvider, arg, '选择要添加槽位的类型')
            if (!type) return

            const labelRaw = await vscode.window.showInputBox({
                title: `为「${type.name}」添加槽位`,
                prompt: '输入槽位名称（支持 名称:目标类型）',
                placeHolder: '例如：例子 或 例子:concept',
                validateInput: value => (value.trim() ? undefined : '槽位名称不能为空'),
            })
            if (!labelRaw?.trim()) return

            const parsed = parseSlotSpecs(
                labelRaw,
                type.slots.map(s => s.role),
            )
            if (parsed.length === 0) return

            const nextSlots = [...type.slots]
            if (parsed.length === 1 && !parsed[0].targetType) {
                const typeOptions: Array<vscode.QuickPickItem & { targetType?: string }> = [
                    { label: '任意', description: '不限制目标类型', targetType: undefined },
                    ...typesTreeProvider.getTypes().map(t => ({
                        label: t.name,
                        description: formatTypeDescription(t),
                        targetType: t.id,
                    })),
                ]
                const pickedTarget = await vscode.window.showQuickPick(typeOptions, {
                    title: `槽位「${parsed[0].label}」的目标类型`,
                    placeHolder: '选择目标类型，或选择「任意」',
                })
                if (!pickedTarget) return
                if (pickedTarget.targetType) {
                    parsed[0].targetType = pickedTarget.targetType
                }
            }
            nextSlots.push(...parsed)

            try {
                await upsertType({ type: toTypeUpsertInput(type, nextSlots) })
                await typesTreeProvider.refresh()
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`添加槽位失败：${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.types.editSlot', async (arg?: unknown) => {
            if (await openSharedEditor(arg, 'editSlot')) return
            let type: UnionTypeSchema | undefined
            let targetRole: string | undefined

            if (arg && typeof arg === 'object' && (arg as TypeSlotTreeNode).kind === 'slot') {
                const node = arg as TypeSlotTreeNode
                type = typesTreeProvider.getTypeById(node.type.id) ?? node.type
                targetRole = node.slot.role
            } else {
                const directType = extractTypeSchemaFromArg(typesTreeProvider, arg)
                if (directType && directType.slots.length === 0) {
                    void vscode.window.showInformationMessage(`类型「${directType.name}」暂无可编辑的槽位`)
                    return
                }
                type = await pickTypeSchema(
                    typesTreeProvider,
                    arg,
                    '选择要编辑槽位的类型',
                    t => t.slots.length > 0,
                )
                if (!type) return
                const pickedSlot = await vscode.window.showQuickPick(
                    type.slots.map(s => ({
                        label: s.label,
                        description: s.targetType || '任意',
                        role: s.role,
                    })),
                    { placeHolder: `选择要编辑「${type.name}」中的槽位` },
                )
                if (!pickedSlot) return
                targetRole = pickedSlot.role
            }

            if (!type || !targetRole) return
            const currentSlot = type.slots.find(s => s.role === targetRole)
            if (!currentSlot) return

            const labelRaw = await vscode.window.showInputBox({
                title: `编辑槽位：${currentSlot.label}`,
                prompt: '输入槽位显示名称',
                value: currentSlot.label,
                validateInput: value => (value.trim() ? undefined : '槽位名称不能为空'),
            })
            if (labelRaw === undefined || !labelRaw.trim()) return

            const currentTarget = currentSlot.targetType?.trim() || undefined
            const typeOptions: Array<vscode.QuickPickItem & { targetType?: string }> = [
                {
                    label: '任意',
                    description: !currentTarget ? '不限制目标类型（当前）' : '不限制目标类型',
                    targetType: undefined,
                },
                ...typesTreeProvider.getTypes().map(t => {
                    const baseDesc = formatTypeDescription(t)
                    const isCur = currentTarget === t.id
                    return {
                        label: t.name,
                        description: isCur ? (baseDesc ? `${baseDesc} · 当前` : '当前') : baseDesc,
                        targetType: t.id,
                    }
                }),
            ]
            const pickedTarget = await vscode.window.showQuickPick(typeOptions, {
                title: `槽位「${labelRaw.trim()}」的目标类型`,
                placeHolder: '选择目标类型，或选择「任意」',
            })
            if (!pickedTarget) return

            const currentMult = normalizeSlotMultiplicity(currentSlot.multiplicity)
            const multOptions: Array<vscode.QuickPickItem & { multiplicity: UnionTypeMultiplicity }> = [
                {
                    label: '任意多值 (*)',
                    description: currentMult === '*' ? '0 或多个 (当前)' : '0 或多个',
                    multiplicity: '*',
                },
                {
                    label: '必选单值 (1)',
                    description: currentMult === '1' ? '恰好 1 个 (当前)' : '恰好 1 个',
                    multiplicity: '1',
                },
                {
                    label: '可选单值 (?)',
                    description: currentMult === '?' ? '0 或 1 个 (当前)' : '0 或 1 个',
                    multiplicity: '?',
                },
                {
                    label: '至少一个 (+)',
                    description: currentMult === '+' ? '1 或多个 (当前)' : '1 或多个',
                    multiplicity: '+',
                },
            ]
            const pickedMult = await vscode.window.showQuickPick(multOptions, {
                title: `槽位「${labelRaw.trim()}」的重数`,
                placeHolder: '选择槽位重数（* / 1 / ? / +）',
            })
            if (!pickedMult) return

            const nextSlots = updateSlotInList(type.slots, targetRole, {
                label: labelRaw,
                targetType: pickedTarget.targetType,
                multiplicity: pickedMult.multiplicity,
            })

            try {
                await upsertType({ type: toTypeUpsertInput(type, nextSlots) })
                await typesTreeProvider.refresh()
                void vscode.window.showInformationMessage(`已更新槽位「${labelRaw.trim()}」`)
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`编辑槽位失败：${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.types.removeSlot', async (arg?: unknown) => {
            let type: UnionTypeSchema | undefined
            let targetRole: string | undefined

            if (arg && typeof arg === 'object' && (arg as TypeSlotTreeNode).kind === 'slot') {
                const node = arg as TypeSlotTreeNode
                type = typesTreeProvider.getTypeById(node.type.id) ?? node.type
                targetRole = node.slot.role
            } else {
                const directType = extractTypeSchemaFromArg(typesTreeProvider, arg)
                if (directType && directType.slots.length === 0) {
                    void vscode.window.showInformationMessage(`类型「${directType.name}」暂无可移除的槽位`)
                    return
                }
                type = await pickTypeSchema(
                    typesTreeProvider,
                    arg,
                    '选择要移除槽位的类型',
                    t => t.slots.length > 0,
                )
                if (!type) return
                const pickedSlot = await vscode.window.showQuickPick(
                    type.slots.map(s => ({
                        label: s.label,
                        description: s.targetType || '任意',
                        role: s.role,
                    })),
                    { placeHolder: `选择要从「${type.name}」移除的槽位` },
                )
                if (!pickedSlot) return
                targetRole = pickedSlot.role
            }

            if (!type || !targetRole) return
            const remaining = removeSlotFromList(type.slots, targetRole)
            if (remaining.length === type.slots.length) return

            try {
                await upsertType({ type: toTypeUpsertInput(type, remaining) })
                await typesTreeProvider.refresh()
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`移除槽位失败：${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.types.delete', async (arg?: unknown) => {
            const type = await pickTypeSchema(
                typesTreeProvider,
                arg,
                '选择要删除的类型',
            )
            if (!type) return

            const prompt = isBuiltInType(type)
                ? `确认删除内置类型「${type.name}」？（可随时通过「恢复默认内置类型」找回）`
                : `确认删除类型「${type.name}」？`
            const confirm = await vscode.window.showWarningMessage(
                prompt,
                { modal: true },
                '删除',
            )
            if (confirm !== '删除') return

            try {
                await deleteType({ id: type.id })
                await typesTreeProvider.refresh()
                void vscode.window.showInformationMessage(`已删除类型「${type.name}」`)
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`删除类型失败：${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.types.resetBuiltins', async () => {
            const confirm = await vscode.window.showWarningMessage(
                '确认恢复默认内置类型？（将重新写入缺失或已修改的内置类型定义）',
                { modal: true },
                '恢复',
            )
            if (confirm !== '恢复') return

            try {
                await resetBuiltinTypes()
                await typesTreeProvider.refresh()
                void vscode.window.showInformationMessage('已恢复默认内置类型')
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`恢复默认内置类型失败：${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.types.insertTemplate', async (arg?: unknown) => {
            const type = await pickTypeSchema(typesTreeProvider, arg, '选择要插入模板的类型')
            if (!type) return

            const editor = vscode.window.activeTextEditor
            if (!editor) {
                void vscode.window.showWarningMessage('没有活动的编辑器，请先打开一个文档')
                return
            }

            const snippet = renderTypeMarkdownTemplate(type)
            await editor.edit(eb => {
                eb.insert(editor.selection.active, snippet)
            })
        }),
        vscode.commands.registerCommand('unidit.types.projectToAnki', async (arg?: unknown) => {
            await runTypeProjection(typesTreeProvider, bindingManager, arg, 'uat')
        }),
        vscode.commands.registerCommand('unidit.types.projectToUniMap', async (arg?: unknown) => {
            await runTypeProjection(typesTreeProvider, bindingManager, arg, 'umt')
        }),
        vscode.commands.registerCommand('unidit.types.extractFromArtifact', async (arg?: unknown) => {
            let filePath: string | undefined
            let source: UniditProjectionTarget | null = null

            if (arg instanceof vscode.Uri) {
                filePath = arg.fsPath
                source = inferArtifactSourceFromPath(filePath)
            } else if (typeof arg === 'string' && arg.trim()) {
                filePath = arg.trim()
                source = inferArtifactSourceFromPath(filePath)
            } else if (arg && typeof arg === 'object' && 'filePath' in arg) {
                const raw = arg as { filePath?: string; source?: UniditProjectionTarget }
                filePath = raw.filePath?.trim()
                source = raw.source ?? (filePath ? inferArtifactSourceFromPath(filePath) : null)
            }

            if (!filePath) {
                const uris = await vscode.workspace.findFiles('**/*.{uat,umt}', '**/node_modules/**', 50)
                if (uris.length > 0) {
                    type ArtifactPick = vscode.QuickPickItem & {
                        action: 'file' | 'browse'
                        fsPath?: string
                    }
                    const items: ArtifactPick[] = [
                        ...uris.map(uri => ({
                            label: path.basename(uri.fsPath),
                            description: vscode.workspace.asRelativePath(uri, false),
                            action: 'file' as const,
                            fsPath: uri.fsPath,
                        })),
                        {
                            label: '浏览本地 .uat / .umt 文件...',
                            description: '从磁盘选择制品文件',
                            action: 'browse' as const,
                        },
                    ]
                    const picked = await vscode.window.showQuickPick(items, {
                        placeHolder: '选择要提取中立标准型的 .uat / .umt 制品文件',
                    })
                    if (!picked) return
                    if (picked.action === 'file' && picked.fsPath) {
                        filePath = picked.fsPath
                    }
                }

                if (!filePath) {
                    const selected = await vscode.window.showOpenDialog({
                        canSelectMany: false,
                        openLabel: '提取中立标准型',
                        filters: {
                            'UniAnki / UniMap 类型制品': ['uat', 'umt'],
                        },
                    })
                    if (!selected || selected.length === 0) return
                    filePath = selected[0].fsPath
                }

                source = inferArtifactSourceFromPath(filePath)
            }

            if (!source) {
                const pickedSource = await vscode.window.showQuickPick<
                    vscode.QuickPickItem & { source: UniditProjectionTarget }
                >(
                    [
                        { label: 'UniAnki 模板 (.uat)', source: 'uat' },
                        { label: 'UniMap 类型配置 (.umt)', source: 'umt' },
                    ],
                    { placeHolder: '选择制品来源格式' },
                )
                if (!pickedSource) return
                source = pickedSource.source
            }

            try {
                const res = await extractTypeFromArtifact({
                    source,
                    filePath,
                    save: true,
                })
                await typesTreeProvider.refresh()
                const typeName = res.type?.name || res.type?.id || path.basename(filePath)
                const action = await vscode.window.showInformationMessage(
                    `已提取中立标准型「${typeName}」：${res.filePath}`,
                    '打开 .ud',
                )
                if (action === '打开 .ud' && res.filePath) {
                    await openFileInEditor(res.filePath, bindingManager)
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`提取中立标准型失败：${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.types.openSourceFile', async (arg?: unknown) => {
            const type = await pickTypeSchema(typesTreeProvider, arg, '选择要打开 .ud 源文件的标准型')
            if (!type) return

            const sourceRelOrAbs = formatTypeSourceRelPath(type)
            const absPath = resolveFilePath(sourceRelOrAbs, bindingManager)
            if (!fs.existsSync(absPath)) {
                void vscode.window.showWarningMessage(`未找到标准型源文件：${sourceRelOrAbs}`)
                return
            }

            try {
                await openFileInEditor(absPath, bindingManager)
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`打开 .ud 源文件失败：${msg}`)
            }
        }),
        vscode.commands.registerCommand('unidit.clusters.exportUdc', async (arg?: unknown) => {
            let clusterId: string | undefined
            if (typeof arg === 'string' && arg.trim()) {
                clusterId = arg.trim()
            } else if (arg && typeof arg === 'object' && 'cluster' in arg) {
                const node = arg as ClusterTreeNode
                clusterId = node.cluster?.rootKey
            } else {
                const clusters = bindingManager.getClusters()
                if (clusters.length === 0) {
                    void vscode.window.showInformationMessage('暂无可导出的 Cluster')
                    return
                }
                const picked = await vscode.window.showQuickPick(
                    clusters.map(c => {
                        const author = c.members.find(m => !m.isRef) ?? c.members[0]
                        return {
                            label: author ? `${author.docName}: ${author.text || c.rootKey}` : c.rootKey,
                            description: `${c.size} 成员`,
                            clusterId: c.rootKey,
                        }
                    }),
                    { placeHolder: '选择要导出为 .udc 的 Cluster' },
                )
                if (!picked) return
                clusterId = picked.clusterId
            }

            if (!clusterId) return

            try {
                const res = await exportClusterUdc({ clusterId })
                const action = await vscode.window.showInformationMessage(
                    `已导出 Cluster 为 .udc：${res.filePath}`,
                    '打开文件',
                )
                if (action === '打开文件' && res.filePath) {
                    await openFileInEditor(res.filePath, bindingManager)
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`导出 .udc 失败：${msg}`)
            }
        }),
    )

    // 7. 配置变更监听
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('unidit.macros')) {
                const macros = vscode.workspace.getConfiguration('unidit').get<Record<string, string>>('macros')
                inlineProvider.updateConfig(macros)
                macrosChangeEmitter.fire()
            }
            if (e.affectsConfiguration('unidit.serverUrl') || e.affectsConfiguration('unimap.serverUrl') ||
                e.affectsConfiguration('unimap.serverToken')) {
                configureGateway()
                void vaultIndex.refresh()
                void bindingManager.refreshAll()
                void typesTreeProvider.refresh()
            } else if (e.affectsConfiguration('unidit.vaultPath')) {
                void vaultIndex.refresh()
                void bindingManager.refreshAll()
                void typesTreeProvider.refresh()
            }
        }),
    )

    // 8. 常驻状态栏标识
    const hubStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
    hubStatus.name = 'UniDit Hub'
    hubStatus.text = '$(sparkle) UniDit'
    hubStatus.tooltip = 'UniDit: Augmented Input & Cross-Product Binding Hub'
    hubStatus.command = 'unidit.insertMacro'
    hubStatus.show()
    context.subscriptions.push(hubStatus)
}

export function deactivate(): void {
    disposeGatewayClient()
}
