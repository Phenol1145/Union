// Shared by the standalone dataset views and the single extension. Old gateways
// return the original payload and a separate folder reference. Neither alone
// proves ownership: users can create tables with the same name or ID prefix.
const retiredFolder = folder => folder?.system === true && folder.id === '.sort'

function matchesDerivedId(category, value) {
    if (value?.virtualFolder !== '.sort' || typeof value.name !== 'string') return false
    if (category !== 'tables' && category !== 'graphs') return false
    const slug = value.name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '') || 'vault'
    return value.id === (category === 'tables' ? 'sort_table_' : 'sort_graph_') + slug
}

export function isLegacyVaultIndex(category, value, folders) {
    return matchesDerivedId(category, value) && Array.isArray(folders) && folders.some(f =>
        retiredFolder(f) && Array.isArray(f.items) && f.items.some(r => r?.category === category && r.id === value.id))
}

export async function listVisibleDatasets(api, category) {
    const response = await api.list({ category })
    if (!Array.isArray(response)) return []
    const items = response.filter(item => item && typeof item === 'object')
    if (!items.some(item => matchesDerivedId(category, item))) return items
    try {
        const { folders } = await api.listVirtualFolders({})
        return items.filter(item => !isLegacyVaultIndex(category, item, folders))
    } catch {
        // A missing legacy folder API must not conceal user data.
        return items
    }
}

export async function listVisibleFolders(api) {
    const { folders } = await api.listVirtualFolders({})
    if (!Array.isArray(folders)) return []
    const visible = folders.filter(f => !retiredFolder(f))
    // Only load the corresponding datasets if a user group also contains a
    // reference from the retired system group. Preserve missing user links.
    const hidden = new Set()
    const retired = folders.filter(retiredFolder).flatMap(f => Array.isArray(f.items) ? f.items : [])
    const key = r => r.category + '/' + r.id
    for (const category of ['tables', 'graphs']) {
        const ids = new Set(retired.filter(r => r?.category === category).map(r => r.id))
        if (!ids.size || !visible.some(f => Array.isArray(f.items) &&
            f.items.some(r => r?.category === category && ids.has(r.id)))) continue
        try {
            const items = await api.list({ category })
            if (Array.isArray(items)) for (const item of items) {
                if (isLegacyVaultIndex(category, item, folders)) hidden.add(key({ category, id: item.id }))
            }
        } catch { /* No payload means there is insufficient evidence to hide the link. */ }
    }
    if (!hidden.size) return visible
    return visible.map(f => ({ ...f, items: (f.items ?? []).filter(r => r && !hidden.has(key(r))) }))
}
