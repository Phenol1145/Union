/**
 * Shared command ownership and host-capability coordination between UniStorage and UniData.
 *
 * - Single-host runtime (`union.union`): probes the host capability table (`isModuleEnabled('unidata')` /
 *   `union.capabilities`) instead of legacy `vscode.extensions.getExtension('union.unidata')`.
 * - Standalone VS Code runtime: falls back to `vscode.extensions.getExtension('union.unidata')`.
 */

export const SHARED_DATASET_COMMAND_MAP: Readonly<Record<string, string>> = Object.freeze({
    'unidataset.openDataset': 'unistorage.openDataset',
    'unidataset.openQueryConsole': 'unistorage.openQueryConsole',
    'unidataset.createDatasetItem': 'unistorage.newDataset',
    'unidataset.refresh': 'unistorage.refreshDatasets',
    'unidataset.openDynamics': 'unistorage.openDynamics',
    'unidataset.renameDatasetItem': 'unistorage.renameDatasetItem',
    'unidataset.deleteDatasetItem': 'unistorage.deleteDatasetItem',
    'unidataset.saveDatasetItem': 'unistorage.saveDatasetItem',
    'unidataset.reloadDatasetItem': 'unistorage.reloadDatasetItem',
    'unidataset.exportTableToUniOffice': 'unistorage.exportTableToUniOffice',
})

export const SHARED_DATASET_COMMAND_IDS: readonly string[] = Object.freeze(
    Object.keys(SHARED_DATASET_COMMAND_MAP),
)

export const UNISTORAGE_EXCLUSIVE_DATASET_ALIAS = Object.freeze({
    aliasCommand: 'unidataset.newDataset',
    targetCommand: 'unistorage.newDataset',
})

export const UNIDATA_EXCLUSIVE_COMMAND_IDS: readonly string[] = Object.freeze([
    'unidataset.migrateToUniMaterials',
    'unidataset.checkServer',
    'unidataset.setServerUrl',
    'unidataset.syncZotero',
    'unidataset.importFolderAsVault',
    'unidataset.createVirtualFolder',
    'unidataset.rebuildVaultIndex',
    'unidataset.assignVirtualFolder',
    'unidataset.queryPointer',
    'unidataset.decomposePointer',
])

export interface HostCapabilityProbe {
    readonly hostKind?: string
    isModuleEnabled?: (moduleId: string) => boolean
}

export function isUniDataAvailableInHostOrRegistry(options: {
    readonly getExtension?: (id: string) => { readonly exports?: unknown } | undefined
}): boolean {
    const hostExt = options.getExtension?.('union.union')
    const hostApi = hostExt?.exports as HostCapabilityProbe | undefined
    if (hostApi && hostApi.hostKind === 'single-host' && typeof hostApi.isModuleEnabled === 'function') {
        return hostApi.isModuleEnabled('unidata')
    }
    return Boolean(options.getExtension?.('union.unidata'))
}
