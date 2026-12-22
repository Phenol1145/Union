import {
  FRONTEND_SDK_API_VERSION,
  SubpluginError,
  createFrontendHost,
  planSubpluginGraph,
  validateSubpluginManifest,
} from '../../../../packages/subplugin-sdk/dist/index.js'
import { getBusinessEntry } from './catalog'
import { createWorkbenchHostServices, type WorkbenchHostServicesBundle } from './hostServices'
import { assertNoForbiddenHostInjection } from './security'
import { createWorkbenchAdapterRuntime } from './standaloneHost'
import type { CapabilityPolicy, FrontendHost, HostServiceRegistration, WorkbenchAdapterRuntime } from './types'

export interface CreateSdkBackedWorkbenchOptions {
  readonly resourceBaseDir?: string
  readonly dynamicResourceBaseDir?: string
  readonly capabilityPolicy?: CapabilityPolicy
  readonly extraHostServices?: Readonly<Record<string, HostServiceRegistration>>
  readonly initialDisabledModules?: readonly string[]
  readonly initialFiles?: Readonly<Record<string, string>>
}

/**
 * Node / @uni/subplugin-sdk Cordis-backed Standalone Workbench Host.
 * Directly reuses `createFrontendHost` (#78) with Standalone Workbench host services,
 * strictly blocking VS Code APIs, SecretStorage, admin tokens, and backend engines.
 */
export function createSdkBackedWorkbenchHost(options: CreateSdkBackedWorkbenchOptions = {}): {
  readonly host: FrontendHost
  readonly runtime: WorkbenchAdapterRuntime
  readonly services: WorkbenchHostServicesBundle
} {
  if (options.extraHostServices !== undefined) {
    assertNoForbiddenHostInjection(options.extraHostServices, 'extraHostServices')
  }

  const services = createWorkbenchHostServices({
    initialFiles: options.initialFiles,
  })
  const disabledModules = new Set<string>(options.initialDisabledModules ?? [])
  const mergedServices: Record<string, HostServiceRegistration> = {
    ...services.toSubpluginHostServices(),
    ...(options.extraHostServices ?? {}),
  }

  const basePolicy = options.capabilityPolicy
  const host = createFrontendHost({
    apiVersion: FRONTEND_SDK_API_VERSION,
    resourceBaseDir: options.resourceBaseDir ?? process.cwd(),
    dynamicResourceBaseDir: options.dynamicResourceBaseDir ?? process.cwd(),
    hostServices: mergedServices,
    capabilityPolicy: manifest => {
      const entry = getBusinessEntry(manifest.id)
      if (entry && disabledModules.has(entry.moduleId)) {
        return []
      }
      if (typeof basePolicy === 'function') return basePolicy(manifest)
      if (Array.isArray(basePolicy)) return basePolicy
      return [...manifest.capabilities, ...manifest.optionalCapabilities]
    },
  })

  const runtime = createWorkbenchAdapterRuntime({
    host,
    initialDisabledModules: options.initialDisabledModules,
  })

  return Object.freeze({ host, runtime, services })
}

export {
  FRONTEND_SDK_API_VERSION,
  SubpluginError,
  createFrontendHost,
  planSubpluginGraph,
  validateSubpluginManifest,
}
