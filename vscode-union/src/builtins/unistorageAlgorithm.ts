import type { GatewayRemoteClient } from '@uni/gateway-client'
import type { HostUiFacade, HostWebviewPanelLike } from '../../../vscode-unimaterials/src/datasets/singleHostEngine'
import { algorithmDatasetHtml } from './unistorageAlgorithmView.js'

const allowed = new Map([
    ['algorithm.problems', 'graphs'], ['algorithm.topic', 'tables'],
    ['algorithm.difficulty', 'tables'], ['algorithm.contest', 'tables'],
])

interface Descriptor {
    id: string
    category: 'tables' | 'graphs'
    name: string
    count: number
}

interface Catalog {
    revision: number
    vaultScope: string
    datasets: Descriptor[]
}

// Only public, derived collections. No account data, file paths or URLs in tree commands.
export async function algorithmCatalog(remote: GatewayRemoteClient): Promise<Catalog | undefined> {
    const result = await remote.call<Catalog>('algorithm', 'datasets', {})
    if (!result || !Number.isSafeInteger(result.revision) || result.revision < 1 ||
        !/^vault=[0-9a-f]{64}$/.test(result.vaultScope) || !Array.isArray(result.datasets)) return
    const datasets = result.datasets.filter((row, index, list) =>
        row && allowed.get(row.id) === row.category && allowed.has(row.id) &&
        Number.isSafeInteger(row.count) && row.count >= 0 &&
        typeof row.name === 'string' && row.name.trim() &&
        index === list.findIndex(d => d?.id === row.id))
    return { vaultScope:result.vaultScope, revision:result.revision, datasets }
}

export function isAlgorithmEntry(value: unknown) {
    const kind = (value as {kind?:string} | undefined)?.kind
    return kind === 'algorithmFolder' || kind === 'algorithmDataset'
}

interface Page {
    revision: number
    vaultScope: string
    total: number
    offset: number
    columns: string[]
    rows: string[][]
    nodes: { id:string; kind:string; label:string }[]
    edges: { from:string; to:string; label:string }[]
}

const pageSize = 25
const sites = new Set(['codeforces','leetcode','luogu'])
export async function openAlgorithmDataset(
    input: unknown, ui: HostUiFacade, client: () => GatewayRemoteClient,
    panels: Set<HostWebviewPanelLike>, disposed: () => boolean,
) {
    const arg = input as { kind?:string; datasetId?:string; id?:string; scope?:string }
    const id = arg?.datasetId ?? arg?.id
    if (arg?.kind !== 'algorithmDataset' || !id || !allowed.has(id)) return {ok:false, reason:'INVALID_DATASET'}
    const remote = client()
    const endpoint = remote.currentServerUrl
    const connected = () => !disposed() && remote.currentServerUrl === endpoint && remote === client()
    const catalog = await algorithmCatalog(remote)
    const descriptor = catalog?.datasets.find(row => row.id === id)
    if (!catalog || !descriptor || (arg.scope !== undefined && catalog.vaultScope !== arg.scope) || !connected()) {
        return {ok:false, reason:'STALE_CATALOG'}
    }

    const {vaultScope} = catalog
    let revision = catalog.revision
    const viewType = 'unistorage.algorithmDataset'
    const panel = ui.openSkeletonPanel({moduleId:'unistorage',viewType,title:descriptor.name,html:''})
    const webview = panel.webview
    webview.options = {enableScripts:true,localResourceRoots:[]}
    panels.add(panel)
    let closed = false
    let sequence = 0
    const listener = webview.onDidReceiveMessage?.(async raw => {
        if (closed || disposed() || !raw || typeof raw !== 'object') return
        const {type,offset,search,site,refresh} = raw as Record<string,unknown>
        if (type !== 'page' || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
            (search !== undefined && (typeof search !== 'string' || search.length > 200)) ||
            (site !== undefined && (typeof site !== 'string' || !sites.has(site)))) return
        const request = ++sequence
        const current = () => !closed && !disposed() && request === sequence
        // Only an explicit refresh can adopt a newer revision. Never follow a changed vault.
        const reload = refresh === true && offset === 0
        try {
            if (!connected()) throw new Error('DISCONNECTED')
            const page = await remote.call<Page>('algorithm','dataset',{
                id,offset,limit:pageSize,expectedVaultScope:vaultScope,
                ...(!reload && {expectedRevision:revision}),
                ...(site && {site}), ...(search?.trim() && {search:search.trim()}),
            })
            if (!current()) return
            if (!connected() || page.vaultScope !== vaultScope || !Number.isSafeInteger(page.revision) ||
                page.revision < 1 || (!reload && page.revision !== revision) || page.offset !== offset ||
                !Number.isSafeInteger(page.total) || page.total < 0 || !Array.isArray(page.rows) ||
                page.rows.length > pageSize || !Array.isArray(page.columns) ||
                !Array.isArray(page.edges) || !Array.isArray(page.nodes)) throw new Error('STALE_PAGE')
            revision = page.revision
            const {total,columns,rows,nodes,edges} = page
            await webview.postMessage?.({type:'page',page:{revision,total,offset,columns,rows,nodes,edges}})
        } catch {
            if (current()) await webview.postMessage?.({type:'error'})
        }
    })
    panel.onDidDispose(() => {
        closed = true
        listener?.dispose()
        panels.delete(panel)
    })
    webview.html = algorithmDatasetHtml(descriptor.category === 'graphs', pageSize)
    return {ok:true,moduleId:'unistorage',commandId:'unistorage.openDataset',viewType,id,revision}
}
