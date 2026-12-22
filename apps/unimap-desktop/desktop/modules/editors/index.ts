import type { SubpluginModule, WorkbenchBusinessEntryDescriptor } from '../../adapters/types'
import { defaultBusinessEntryLoader } from '../../adapters/standaloneHost'
import { createUniChemModule } from './unichem'
import { createUniDesignModule } from './unidesign'
import { createUniKeysModule } from './unikeys'
import { createUniOfficeModule } from './unioffice'

export * from './shared'
export * from './unikeys'
export * from './unioffice'
export * from './unidesign'
export * from './unichem'

export const EDITORS_BATCH_MODULE_IDS = Object.freeze([
  'unikeys',
  'unioffice',
  'unidesign',
  'unichem',
] as const)

export type EditorsBatchModuleId = (typeof EDITORS_BATCH_MODULE_IDS)[number]

export function createEditorsLoaderFactory(options: {
  readonly fallbackStorage?: Map<string, string>
  readonly fallbackFactory?: (entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule>
} = {}): (entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule> {
  const sharedStorage = options.fallbackStorage ?? new Map<string, string>()
  const fallback = options.fallbackFactory ?? defaultBusinessEntryLoader

  return (entry: WorkbenchBusinessEntryDescriptor) => {
    switch (entry.moduleId) {
      case 'unikeys':
        return async () => createUniKeysModule(sharedStorage)
      case 'unioffice':
        return async () => createUniOfficeModule(sharedStorage)
      case 'unidesign':
        return async () => createUniDesignModule(sharedStorage)
      case 'unichem':
        return async () => createUniChemModule(sharedStorage)
      default:
        return fallback(entry)
    }
  }
}
