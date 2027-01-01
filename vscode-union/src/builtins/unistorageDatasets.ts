import type { GatewayRemoteClient } from '@uni/gateway-client'
import type * as vscode from 'vscode'
import { CATEGORY_CONFIG, extractDatasetId } from '../../../vscode-unimaterials/src/datasets/datasetModel'
import { listVisibleDatasets } from '../../../vscode-unimaterials/src/datasets/legacyVaultIndex.js'
import { BUILTIN_SYSTEM_TABLES, getDatasetFileExtension } from '../../../vscode-unimaterials/src/systemTablesHelpers'
import { algorithmCatalog, isAlgorithmEntry } from './unistorageAlgorithm.js'
import type { createDatasetLogicalTree } from './unistorageLogicalTree.js'

type Category = 'tables' | 'graphs'

/** Listing is lazy and read-only. Tree IDs are distinct from the dataset IDs used by the editor. */
export function createDatasetTree(code: typeof import('vscode'), client: () => GatewayRemoteClient) {
    const state = code.TreeItemCollapsibleState
    // These entries never acquire the resourceId or context menu of an editable file.
    const folders = new WeakMap<object, { scope:string; logical:boolean; items:vscode.TreeItem[] }>()
    async function catalogFolder(category?: Category, scope?: string) {
        const remote = client()
        const endpoint = remote.currentServerUrl
        const catalog = await algorithmCatalog(remote).catch(() => undefined)
        if (!catalog || (scope && scope !== catalog.vaultScope) || remote.currentServerUrl !== endpoint) return
        const key = 'unistorage.algorithm:' + catalog.vaultScope + ':' + (category ?? 'all-files')
        const items = catalog.datasets.filter(d => !category || d.category === category).map(d => {
            const row = new code.TreeItem(d.name, state.None)
            row.id = key + ':' + d.id
            row.contextValue = 'unistorage.algorithmDataset'
            row.iconPath = new code.ThemeIcon(d.category === 'graphs' ? 'type-hierarchy' : 'table')
            row.description = String(d.count) + (d.category === 'graphs' ? ' 题' : ' 项')
            row.tooltip = (d.category === 'graphs' ? 'GraphDB' : 'TensorDB') + ' · 只读 · v' + catalog.revision
            const ref = { kind:'algorithmDataset', id:d.id, scope:catalog.vaultScope }
            row.command = { command:'unistorage.openDataset', title:'查看题库', arguments:[ref] }
            return Object.assign(row, {kind:ref.kind, datasetId:d.id, scope:ref.scope})
        })
        if (!items.length) return
        const folder = new code.TreeItem('算法题库', state.Collapsed)
        folder.id = key
        folder.contextValue = 'unistorage.algorithmFolder'
        folder.iconPath = new code.ThemeIcon('library')
        folder.description = category === 'graphs' ? 'GraphDB' : category === 'tables' ? 'TensorDB' : 'GraphDB · TensorDB'
        folders.set(folder, { scope:catalog.vaultScope, logical:!category, items })
        return Object.assign(folder, { kind:'algorithmFolder' })
    }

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
        const folder = await catalogFolder(category)
        if (folder) rows.unshift(folder)
        if (seen.size) return rows
        const create = new code.TreeItem('新建' + kind + '…', state.None)
        create.iconPath = new code.ThemeIcon('add')
        create.command = { command: 'unistorage.newDataset', title: '新建' + kind, arguments: [{ category }] }
        return [...rows,create]
    }

    async function children(raw?: unknown): Promise<vscode.TreeItem[]> {
        if (raw == null) return roots()
        const folder = folders.get(raw)
        if (folder && !folder.logical) return folder.items
        const { kind, category } = raw as { kind?: string; category?: string }
        if (kind === 'systemTablesGroup') return systemTables()
        if (kind === 'category' && (category === 'tables' || category === 'graphs')) return datasets(category)
        return []
    }

    async function logicalChildren(logical: ReturnType<typeof createDatasetLogicalTree>, parent?: unknown) {
        const active = logical.selected()
        if (isAlgorithmEntry(parent)) {
            const folder = folders.get(parent as object)
            return folder?.logical && active?.viewId === 'all-files' && active.scope === folder.scope && logical.connected()
                ? folder.items : []
        }
        const rows = await logical.children(parent)
        if (parent != null || active?.viewId !== 'all-files' || !logical.connected()) return rows
        const folder = await catalogFolder(undefined, active.scope)
        const now = logical.selected()
        if (now?.viewId !== active.viewId || now.scope !== active.scope || !logical.connected()) return []
        if (folder) rows.splice(1, 0, folder)
        return rows
    }

    return { children, logicalChildren }
}
