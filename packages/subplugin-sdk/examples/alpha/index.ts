import type { SubpluginApi, SubpluginManifestInput } from '@uni/subplugin-sdk'

export interface AlphaFormatterService {
  readonly version: string
  formatGreeting(name: string): string
}

export const manifest: SubpluginManifestInput = {
  schemaVersion: 1,
  id: 'example.alpha',
  version: '1.0.0',
  apiVersion: 1,
  boundary: 'builtin',
  dependencies: {},
  capabilities: ['command.register', 'service.export'],
  optionalCapabilities: ['ui.notify'],
  resourceRoot: 'examples/alpha',
  activationTriggers: ['command:alpha.greet', 'explicit'],
}

export const lifecycleEvents: string[] = []

export function resetLifecycleEvents(): void {
  lifecycleEvents.length = 0
}

/** Independently compiled builtin example subplugin with zero runtime host/Cordis imports. */
export function setup(api: SubpluginApi): void {
  const service: AlphaFormatterService = Object.freeze({
    version: manifest.version,
    formatGreeting(name: string): string {
      return `[alpha@${manifest.version}] Hello, ${name}!`
    },
  })

  api.provide<AlphaFormatterService>(service)
  api.registerContribution('command', 'alpha.greet', (name: unknown) =>
    service.formatGreeting(typeof name === 'string' && name ? name : 'Union'),
  )
  api.registerDisposable({
    dispose() {
      lifecycleEvents.push('alpha:disposed')
    },
  })
  lifecycleEvents.push('alpha:setup')
}
