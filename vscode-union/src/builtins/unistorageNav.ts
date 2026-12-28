import { randomUUID } from 'node:crypto'
import type { GatewayRemoteClient } from '@uni/gateway-client'
import type * as vscode from 'vscode'
import type { OpenWorkbenchOptions } from '../../../vscode-unimaterials/src/workbenchPanel'

export const storageTabs = ['materials', 'workspace', 'product'] as const
type Tab = typeof storageTabs[number]
type Node = { section: Tab | 'bases'; dir: string }

// The TreeItem ID identifies a UI row. Context actions need the original dataset ID.
export function datasetTarget(raw: unknown): unknown {
    const item = raw as {kind?: string; datasetId?: string; category?: string; name?: string} | undefined
    if (item?.kind === 'category') return { category: item.category }
    if (item?.kind === 'item' && item.datasetId) return { category: item.category, id: item.datasetId, name: item.name }
    return raw
}

function validRelative(file: string): boolean {
    return typeof file === 'string' && !/[\\:\x00-\x1f]/.test(file)
        && file.split('/').every(part => part && !part.startsWith('.') && part !== 'node_modules')
}

export function createStorageNav(code: typeof import('vscode'), client: () => GatewayRemoteClient) {
    const state = code.TreeItemCollapsibleState
    function row(id: string, label: string, icon: string, options: OpenWorkbenchOptions, node?: Node) {
        const item = new code.TreeItem(label, node ? state.Collapsed : state.None)
        item.id = 'unistorage.nav:' + id
        item.iconPath = new code.ThemeIcon(icon)
        item.command = {
            command: options.tab ? 'unistorage.openSpace' : 'unistorage.openWorkbench',
            title: '打开' + label,
            arguments: [options],
        }
        return Object.assign(item, { options, node })
    }

    function roots() {
        const bases = row('bases', '逻辑视图', 'filter', { domain:'views' }, { section:'bases', dir:'' })
        bases.contextValue = 'unistorage.basesRoot'
        const labels = { materials:'Materials', workspace:'Workspace', product:'Product' }
        const icons = { materials:'library', workspace:'folder-library', product:'package' }
        return [bases, ...storageTabs.map(tab => {
            const item = row(tab, labels[tab], icons[tab], {tab}, {section:tab,dir:''})
            item.contextValue = 'unistorage.space.' + tab
            return item
        })]
    }

    async function list({section,dir}: Node): Promise<vscode.TreeItem[]> {
        const remote = client()
        if (section === 'bases') {
            const {views,vaultScope} = await remote.storage.views.list()
            return views.map(({id:baseViewId,name,builtin,layout}) => {
                const item = row('view:' + baseViewId, name, 'list-tree', { domain:'views',baseViewId })
                item.contextValue = 'unistorage.baseView.' + (builtin ? 'builtin' : 'custom')
                item.description = layout
                return Object.assign(item,{baseViewId,vaultScope})
            })
        }
        if (section === 'materials') {
            const {zones} = await remote.storage.zones.list({space:section})
            return zones.filter(zone => zone.space === section && validRelative(zone.relPath)).map(zone => {
                const item = row(section + ':' + zone.relPath, zone.label || zone.name, 'library',
                    {tab:section, materialZone:zone.relPath})
                item.contextValue = 'unistorage.zone'
                return item
            })
        }

        const entries = section === 'workspace'
            ? (await remote.vault.listEntries({dir})).map(e => ({file:e.path,folder:e.kind === 'folder'}))
            : (await remote.product.list({relDir:dir})).map(e => ({file:e.relPath,folder:e.type === 'dir'}))
        const items = []
        for (const {file, folder} of entries) {
            if (!validRelative(file)) continue
            const last = file.lastIndexOf('/')
            if (file.slice(0,Math.max(0,last)) !== dir) continue
            const options: OpenWorkbenchOptions = section === 'workspace'
                ? {tab:section, ...folder ? {workspaceDir:file} : {workspaceFile:file}}
                : {tab:section, ...folder ? {productDir:file} : {productFile:file}}
            const item = row(section + ':' + file, file.slice(last + 1), folder ? 'folder' : 'file', options,
                folder ? {section, dir:file} : undefined)
            item.contextValue = 'unistorage.' + section + (folder ? '.dir' : '.file')
            items.push(item)
        }
        return items
    }

    async function children(raw?: unknown): Promise<vscode.TreeItem[]> {
        if (raw == null) return roots()
        const node = (raw as {node?: Node}).node
        if (!node) return []
        try {
            return await list(node)
        } catch {
            const retry = new code.TreeItem('无法读取，点击重新连接', state.None)
            retry.iconPath = new code.ThemeIcon('warning')
            retry.command = {command:'unistorage.checkServer',title:'重新连接'}
            return [retry]
        }
    }
    async function createView() {
        const remote = client()
        const original = await remote.server.info()
        if (!original.vaultRoot) throw new Error('没有可用资料库')
        const name = (await code.window.showInputBox({
            prompt: '新建逻辑视图，定义将保存到当前工作区的 UniMaterials 目录',
            placeHolder: '视图名称', value: '未命名视图',
        }))?.trim()
        if (!name) return
        const layouts = [
            { label:'表格', layout:'table' }, { label:'卡片', layout:'cards' },
            { label:'列表', layout:'list' }, { label:'看板', layout:'board' },
        ] as const
        const selected = await code.window.showQuickPick(layouts,{ placeHolder:'选择初始布局' })
        if (!selected) return
        if (remote !== client() || (await remote.server.info()).vaultRoot !== original.vaultRoot) {
            throw new Error('资料库已更换')
        }
        // The server only accepts lowercase ASCII and hyphens in view IDs.
        const id = 'view-' + randomUUID()
        await remote.storage.views.upsert({view:{
            id, name, source:{spaces:[]}, layout:selected.layout, sortBy:'mtimeDesc',
            groupBy:selected.layout === 'board' ? 'triageStatus' : 'none',
        }})
        const {view} = await remote.storage.views.get({id})
        if (!view || view.name !== name) throw new Error('无法确认视图已保存')
        return view
    }
    return {children, createView}
}
