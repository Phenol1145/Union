import type { SubpluginApi, SubpluginManifestInput } from '@uni/subplugin-sdk'

interface AlphaServiceContract {
  readonly version: string
  formatGreeting(name: string): string
}

export const manifest: SubpluginManifestInput = {
  schemaVersion: 1,
  id: 'example.beta',
  version: '1.0.0',
  apiVersion: 1,
  boundary: 'builtin',
  dependencies: {
    'example.alpha': '^1.0.0',
  },
  capabilities: ['command.register'],
  optionalCapabilities: ['ui.notify'],
  resourceRoot: 'examples/beta',
  activationTriggers: ['command:beta.run', 'explicit'],
}

export const lifecycleEvents: string[] = []

export function resetLifecycleEvents(): void {
  lifecycleEvents.length = 0
}

/** Independently compiled builtin example subplugin consuming example.alpha via Cordis DI. */
export function setup(api: SubpluginApi): void {
  const alpha = api.service<AlphaServiceContract>('example.alpha')

  api.registerContribution('command', 'beta.run', (name: unknown) =>
    `beta -> ${alpha.formatGreeting(typeof name === 'string' && name ? name : 'Union')}`,
  )
  api.registerDisposable({
    dispose() {
      lifecycleEvents.push('beta:disposed')
    },
  })
  lifecycleEvents.push('beta:setup')
}
