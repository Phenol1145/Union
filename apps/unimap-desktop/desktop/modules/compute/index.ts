import type { SubpluginManifest, SubpluginModule, WorkbenchAdapterRuntime } from '../../adapters/types'
import { createUniLabSubpluginModule, type UniLabSubpluginOptions } from './unilab'
import { createUniTimeSubpluginModule, type UniTimeSubpluginOptions } from './unitime'
import { createUniManagerSubpluginModule, type UniManagerSubpluginOptions } from './unimanager'

export * from './types'
export * from './unilab'
export * from './unitime'
export * from './unimanager'

export interface ComputeBatchRegistrationOptions {
  readonly unilab?: UniLabSubpluginOptions
  readonly unitime?: UniTimeSubpluginOptions
  readonly unimanager?: UniManagerSubpluginOptions
}

export function registerComputeBatchModules(
  runtime: WorkbenchAdapterRuntime,
  options: ComputeBatchRegistrationOptions = {},
): readonly SubpluginManifest[] {
  const loaders: Record<'unilab' | 'unitime' | 'unimanager', () => Promise<SubpluginModule>> = {
    unilab: async () => createUniLabSubpluginModule(options.unilab),
    unitime: async () => createUniTimeSubpluginModule(options.unitime),
    unimanager: async () => createUniManagerSubpluginModule(options.unimanager),
  }

  const registered: SubpluginManifest[] = []
  for (const moduleId of ['unilab', 'unitime', 'unimanager'] as const) {
    const entry = runtime.getModuleEntry(moduleId)
    if (!entry) continue
    registered.push(
      runtime.host.register({
        manifest: entry.manifest,
        load: loaders[moduleId],
      }),
    )
  }
  return Object.freeze(registered)
}
