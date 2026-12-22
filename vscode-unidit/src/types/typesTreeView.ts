import type * as vscode from 'vscode'
import { listTypes } from '../gateway'
import {
    buildSlotTooltip,
    buildTypeTooltip,
    formatSlotDescription,
    formatTypeDescription,
    IMPLICIT_SORRY_DESCRIPTION,
    IMPLICIT_SORRY_LABEL,
    IMPLICIT_SORRY_TOOLTIP,
    isBuiltInType,
    isSlotTargetTypeDefined,
    resolveSlotIconColorId,
    type SlotIconColorId,
    type UnionTypeSchema,
    type UnionTypeSlot,
} from './typeHelpers'

function getVscode(): typeof vscode | undefined {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('vscode') as typeof vscode
    } catch {
        return undefined
    }
}

export type TypesLoadStatus = 'loading' | 'online' | 'offline'

export interface TypeSlotTreeNode {
    kind: 'slot'
    type: UnionTypeSchema
    slot: UnionTypeSlot
    label: string
    description?: string
    tooltip: string
    targetTypeDefined: boolean
    iconColorId: SlotIconColorId
    contextValue: 'typeSlot'
}

export interface TypeSorryTreeNode {
    kind: 'sorry'
    type: UnionTypeSchema
    label: string
    description: string
    tooltip: string
    contextValue: 'typeSlot:sorry'
}

export type TypeChildTreeNode = TypeSlotTreeNode | TypeSorryTreeNode

export interface TypeSchemaTreeNode {
    kind: 'type'
    type: UnionTypeSchema
    label: string
    description?: string
    tooltip: string
    contextValue: 'type:builtin' | 'type:custom'
    children: TypeChildTreeNode[]
}

export interface TypePlaceholderTreeNode {
    kind: 'placeholder'
    label: string
    description?: string
    tooltip?: string
    contextValue: 'typePlaceholder'
}

export type UniditTypesTreeNode =
    | TypeSchemaTreeNode
    | TypeSlotTreeNode
    | TypeSorryTreeNode
    | TypePlaceholderTreeNode

/**
 * 纯函数构建 Types 视图树模型（不依赖 VSCode 运行时，便于单测）。
 * - 顶层：每个 UnionTypeSchema（或空状态/离线占位）
 * - 子级：每个显式槽位 + 内置的 `Sorry` 逃生边
 */
export function buildTypesTreeNodes(
    types: readonly UnionTypeSchema[],
    status: TypesLoadStatus,
    errorMessage?: string,
): Array<TypeSchemaTreeNode | TypePlaceholderTreeNode> {
    if (status === 'offline') {
        return [
            {
                kind: 'placeholder',
                label: '未连接 UniGateway',
                description: '点击刷新重试',
                tooltip: errorMessage || '无法获取类型列表，请确认 UniGateway 已启动后刷新。',
                contextValue: 'typePlaceholder',
            },
        ]
    }

    if (types.length === 0) {
        return [
            {
                kind: 'placeholder',
                label: status === 'loading' ? '加载中...' : '暂无类型定义',
                description: status === 'loading' ? undefined : '点击 + 新建',
                contextValue: 'typePlaceholder',
            },
        ]
    }

    const definedTypeIds = new Set(types.map(t => t.id))

    return types.map(type => {
        const slotChildren: TypeChildTreeNode[] = type.slots.map(slot => {
            const targetTypeDefined = isSlotTargetTypeDefined(slot, definedTypeIds)
            const iconColorId = resolveSlotIconColorId(slot, definedTypeIds)
            return {
                kind: 'slot',
                type,
                slot,
                label: slot.label,
                description: formatSlotDescription(slot),
                tooltip: buildSlotTooltip(slot, definedTypeIds),
                targetTypeDefined,
                iconColorId,
                contextValue: 'typeSlot',
            }
        })

        slotChildren.push({
            kind: 'sorry',
            type,
            label: IMPLICIT_SORRY_LABEL,
            description: IMPLICIT_SORRY_DESCRIPTION,
            tooltip: IMPLICIT_SORRY_TOOLTIP,
            contextValue: 'typeSlot:sorry',
        })

        return {
            kind: 'type',
            type,
            label: type.name,
            description: formatTypeDescription(type),
            tooltip: buildTypeTooltip(type),
            contextValue: isBuiltInType(type) ? 'type:builtin' : 'type:custom',
            children: slotChildren,
        }
    })
}

export class UniditTypesTreeProvider
    implements vscode.TreeDataProvider<UniditTypesTreeNode>, vscode.Disposable
{
    private readonly changeEmitter: vscode.EventEmitter<UniditTypesTreeNode | undefined | void>
    public readonly onDidChangeTreeData: vscode.Event<UniditTypesTreeNode | undefined | void>

    private types: UnionTypeSchema[] = []
    private definedTypeIds: Set<string> = new Set()
    private status: TypesLoadStatus = 'loading'
    private lastError: string | undefined

    constructor(
        private readonly fetcher: () => Promise<{ types: UnionTypeSchema[] }> = () => listTypes(),
    ) {
        const vs = getVscode()
        if (!vs) {
            throw new Error('UniditTypesTreeProvider requires VSCode runtime')
        }
        this.changeEmitter = new vs.EventEmitter<UniditTypesTreeNode | undefined | void>()
        this.onDidChangeTreeData = this.changeEmitter.event
    }

    public getTypes(): readonly UnionTypeSchema[] {
        return this.types
    }

    public getTypeById(id: string): UnionTypeSchema | undefined {
        return this.types.find(t => t.id === id)
    }

    public isOnline(): boolean {
        return this.status === 'online'
    }

    private refreshVersion = 0
    public async refresh(): Promise<void> {
        const version = ++this.refreshVersion
        try {
            const res = await this.fetcher()
            if (version !== this.refreshVersion) return
            this.types = Array.isArray(res?.types) ? res.types : []
            this.definedTypeIds = new Set(this.types.map(t => t.id))
            this.status = 'online'
            this.lastError = undefined
        } catch (err) {
            if (version !== this.refreshVersion) return
            this.types = []
            this.definedTypeIds = new Set()
            this.status = 'offline'
            this.lastError = err instanceof Error ? err.message : String(err)
        }
        this.changeEmitter.fire()
    }

    public getTreeItem(element: UniditTypesTreeNode): vscode.TreeItem {
        const vs = getVscode()!

        if (element.kind === 'type') {
            const item = new vs.TreeItem(
                element.label,
                vs.TreeItemCollapsibleState.Collapsed,
            )
            item.description = element.description
            item.tooltip = element.tooltip
            item.iconPath = new vs.ThemeIcon('symbol-structure')
            item.contextValue = element.contextValue
            return item
        }

        if (element.kind === 'slot') {
            const item = new vs.TreeItem(element.label, vs.TreeItemCollapsibleState.None)
            item.description = element.description
            item.tooltip = element.tooltip
            const colorId = resolveSlotIconColorId(element.slot, this.definedTypeIds)
            item.iconPath = new vs.ThemeIcon('symbol-field', new vs.ThemeColor(colorId))
            item.contextValue = element.contextValue
            return item
        }

        if (element.kind === 'sorry') {
            const item = new vs.TreeItem(element.label, vs.TreeItemCollapsibleState.None)
            item.description = element.description
            item.tooltip = element.tooltip
            item.iconPath = new vs.ThemeIcon(
                'circle-outline',
                new vs.ThemeColor('disabledForeground'),
            )
            item.contextValue = element.contextValue
            return item
        }

        const placeholder = new vs.TreeItem(element.label, vs.TreeItemCollapsibleState.None)
        placeholder.description = element.description
        placeholder.tooltip = element.tooltip
        placeholder.contextValue = element.contextValue
        return placeholder
    }

    public getChildren(element?: UniditTypesTreeNode): UniditTypesTreeNode[] {
        if (!element) {
            return buildTypesTreeNodes(this.types, this.status, this.lastError)
        }
        if (element.kind === 'type') {
            return element.children
        }
        return []
    }

    public dispose(): void {
        this.changeEmitter.dispose()
    }
}
