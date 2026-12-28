import type { GatewayRemoteClient } from '@uni/gateway-client'
import type * as vscode from 'vscode'
import { CATEGORY_CONFIG, extractDatasetId } from '../../../vscode-unimaterials/src/datasets/datasetModel'
import { listVisibleDatasets } from '../../../vscode-unimaterials/src/datasets/legacyVaultIndex.js'
import { BUILTIN_SYSTEM_TABLES, getDatasetFileExtension } from '../../../vscode-unimaterials/src/systemTablesHelpers'

type Category = 'tables' | 'graphs'

/** Listing is lazy and read-only. Tree IDs are distinct from the dataset IDs used by the editor. */
export function createDatasetTree(code: typeof import('vscode'), client: () => GatewayRemoteClient) {
    const state = code.TreeItemCollapsibleState

    function categoryNode(category: Category) {
        const meta = CATEGORY_CONFIG[category]
        const item = new code.TreeItem(meta.label, state.Collapsed)
        item.id = 'unistorage.datasets:' + category
        item.iconPath = new code.ThemeIcon(meta.icon)
        item.description = getDatasetFileExtension(category) ?? ''
        item.contextValue = 'unidataset.category'
        return Object.assign(item, { kind: 'category', category })
    }

    function roots() {
        const group = new code.TreeItem('系统表 (Read-Only + Append)', state.Collapsed)
        group.id = 'unistorage.datasets:systemTables'
        group.iconPath = new code.ThemeIcon('shield')
        group.description = String(BUILTIN_SYSTEM_TABLES.length)
        group.contextValue = 'unidataset.systemTablesGroup'
        return [Object.assign(group, { kind: 'systemTablesGroup' }), categoryNode('tables'), categoryNode('graphs')]
    }

    function systemTables() {
        return BUILTIN_SYSTEM_TABLES.map(({ id: tableId, name, description }) => {
            const row = new code.TreeItem(name, state.None)
            row.id = 'unistorage.datasets:systemTables:' + tableId
            row.contextValue = 'unidataset.systemTable'
            row.tooltip = description
            row.iconPath = new code.ThemeIcon(tableId === 'vault_files' ? 'files' : 'plug')
            row.command = { command: 'unistorage.openSystemTable', title: '打开系统表', arguments: [{ tableId }] }
            return Object.assign(row, { kind: 'systemTable', tableId, name })
        })
    }

    async function datasets(category: Category): Promise<vscode.TreeItem[]> {
        const rows: vscode.TreeItem[] = []
        const seen = new Set<string>()
        const kind = category === 'tables' ? '数据表' : '图谱'
        try {
            for (const record of await listVisibleDatasets(client().dataset, category)) {
                const id = extractDatasetId(record)
                if (!id.trim() || seen.has(id)) continue
                seen.add(id)
                const meta = record.meta as Record<string, unknown> | undefined
                const name = [record.name, record.title, meta?.title, meta?.name].find(
                    (value): value is string => typeof value === 'string' && !!value.trim(),
                ) ?? id
                const row = new code.TreeItem(name, state.None)
                row.id = 'unistorage.datasets:' + category + ':' + id
                row.contextValue = category === 'tables' ? 'unidataset.item' : 'unidataset.graphItem'
                row.iconPath = new code.ThemeIcon(CATEGORY_CONFIG[category].itemIcon)
                row.tooltip = name + '\n' + category + '/' + id
                row.command = { command: 'unistorage.openDataset', title: '打开' + kind, arguments: [{ category, id, name }] }
                rows.push(Object.assign(row, { kind: 'item', category, datasetId: id, name }))
            }
        } catch {
            const retry = new code.TreeItem('无法加载' + kind + '，点击重试', state.None)
            retry.iconPath = new code.ThemeIcon('warning')
            retry.command = { command: 'unistorage.refreshDatasets', title: '刷新数据集' }
            return [retry]
        }
        if (rows.length) return rows
        const create = new code.TreeItem('新建' + kind + '…', state.None)
        create.iconPath = new code.ThemeIcon('add')
        create.command = { command: 'unistorage.newDataset', title: '新建' + kind, arguments: [{ category }] }
        return [create]
    }

    async function children(raw?: unknown): Promise<vscode.TreeItem[]> {
        if (raw == null) return roots()
        const { kind, category } = raw as { kind?: string; category?: string }
        if (kind === 'systemTablesGroup') return systemTables()
        if (kind === 'category' && (category === 'tables' || category === 'graphs')) return datasets(category)
        return []
    }

    return { children }
}
