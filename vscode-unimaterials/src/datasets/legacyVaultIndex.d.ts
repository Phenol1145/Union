import type { DatasetApi, VirtualFolderEntry } from '@uni/gateway-client'

type Lists = Pick<DatasetApi, 'list' | 'listVirtualFolders'>
export function isLegacyVaultIndex(category: string, value: unknown, folders: unknown): boolean
export function listVisibleDatasets(api: Lists, category: string): Promise<Array<Record<string, unknown>>>
export function listVisibleFolders(api: Lists): Promise<VirtualFolderEntry[]>
