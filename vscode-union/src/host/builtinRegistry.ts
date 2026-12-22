import * as path from 'node:path'
import type { SubpluginCapability, SubpluginManifestInput, SubpluginModule } from '@uni/subplugin-sdk'
import type { ManifestModuleRegistryEntry } from './types.js'

export const BUILTIN_MODULE_IDS = [
  'uniagents',
  'unianki',
  'unichem',
  'unidata',
  'unidesign',
  'unidit',
  'uniidentity',
  'unikeys',
  'unilab',
  'unimanager',
  'unimap',
  'unimcp',
  'unioffice',
  'unipapers',
  'unisearch',
  'uniskills',
  'unistorage',
  'unitime',
] as const

export type BuiltinModuleId = (typeof BUILTIN_MODULE_IDS)[number]

const BASE_BUILTIN_CAPABILITIES: readonly SubpluginCapability[] = [
  'view.render',
  'selection.emit',
  'edit.propose',
  'proposal.emit',
  'task.observe',
  'ui.notify',
  'command.register',
  'customEditor.register',
  'language.register',
  'workspace.fs',
  'service.export',
  'gateway.client',
  'storage.state',
]

export function buildBuiltinSubpluginManifest(
  entry: ManifestModuleRegistryEntry,
  options: { readonly version: string },
): SubpluginManifestInput {
  const capabilities: SubpluginCapability[] = [...BASE_BUILTIN_CAPABILITIES]
  if (entry.moduleId === 'unikeys') {
    capabilities.push('command.override')
  }

  return {
    schemaVersion: 1,
    id: entry.sdkManifestId || `union.${entry.moduleId}`,
    version: options.version,
    apiVersion: 1,
    boundary: 'builtin',
    dependencies: {},
    capabilities,
    optionalCapabilities: [],
    resourceRoot: entry.resourceRoot || `modules/${entry.moduleId}`,
    activationTriggers: entry.activationTriggers as SubpluginManifestInput['activationTriggers'],
  }
}

export function createBuiltinModuleLoader(options: {
  readonly baseDir: string
  readonly shortId: string
  readonly onFileLoaded?: (relPath: string, absPath: string) => void
  readonly customLoader?: (shortId: string) => Promise<SubpluginModule>
}): () => Promise<SubpluginModule> {
  return async () => {
    if (options.customLoader) {
      return options.customLoader(options.shortId)
    }
    const relPath = `builtins/${options.shortId}.js`
    const absPath = path.join(options.baseDir, 'builtins', `${options.shortId}.js`)
    // Dynamic runtime require inside lazy loader — NEVER imported at host startup.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const loaded = require(absPath) as SubpluginModule
    options.onFileLoaded?.(relPath, absPath)
    return loaded
  }
}
