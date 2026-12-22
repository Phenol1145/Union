import type { SubpluginApi } from '@uni/subplugin-sdk'
import type {
  ManifestModuleRegistryEntry,
  VscodeWebviewPanelLike,
  VscodeWebviewViewLike,
} from './../host/types.js'

interface VscodeUiHostFacade {
  getModuleMetadata(moduleId: string): {
    readonly registry: ManifestModuleRegistryEntry
    readonly viewTypes: Readonly<Record<string, 'tree' | 'webview'>>
  }
  openSkeletonPanel(opts: {
    readonly moduleId: string
    readonly viewType: string
    readonly title: string
    readonly html: string
  }): VscodeWebviewPanelLike
  showNotification(message: string): Promise<void>
}

interface ContextBusFacade {
  getActiveWorkspace(): { readonly workspaceId: string } | undefined
}

interface SessionBridgeFacade {
  openSession(input: {
    readonly moduleId: string
    readonly workspaceId: string
  }): unknown
}

function escapeHtml(text: string): string {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function renderSkeletonHtml(title: string, details: readonly string[]): string {
  const listItems = details.map((d) => `<li>${escapeHtml(d)}</li>`).join('')
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 16px;">
  <h2>${escapeHtml(title)}</h2>
  <p>Loaded lazily inside Union single-host runtime.</p>
  <ul>${listItems}</ul>
</body>
</html>`
}

export function createBuiltinSkeletonSetup(shortId: string): (api: SubpluginApi) => Promise<void> {
  return async function setup(api: SubpluginApi): Promise<void> {
    const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
    const bus = api.hostService<ContextBusFacade>('union.contextBus')
    const meta = ui.getModuleMetadata(shortId)
    const { registry, viewTypes } = meta

    let sessionSnapshotSummary = 'gateway-session:deferred'
    try {
      const sessionBridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
      const wsId = bus.getActiveWorkspace()?.workspaceId || 'empty-window'
      sessionBridge.openSession({ moduleId: shortId, workspaceId: wsId })
      sessionSnapshotSummary = `gateway-session:scoped(${wsId})`
    } catch {
      // Module may not request gateway.client capability.
    }

    const openPanels = new Set<VscodeWebviewPanelLike>()
    api.onDispose(() => {
      for (const panel of openPanels) {
        try {
          panel.dispose()
        } catch {
          // Ignore already disposed panels.
        }
      }
      openPanels.clear()
    })

    for (const cmdId of registry.commands) {
      api.registerContribution('command', cmdId, async (...args: unknown[]) => {
        const shouldOpenPanel = /(?:open|studio|browser|dashboard|editor|map|preview|console|calendar|view)/i.test(cmdId)
        if (shouldOpenPanel) {
          const viewType = `${shortId}.skeleton.${cmdId.split('.').slice(1).join('_') || 'main'}`
          const panel = ui.openSkeletonPanel({
            moduleId: shortId,
            viewType,
            title: `${shortId} (${cmdId})`,
            html: renderSkeletonHtml(`${shortId} · ${cmdId}`, [
              `canonicalId: ${api.id}`,
              `resourceRoot: ${api.resourceRoot}`,
              `command: ${cmdId}`,
              sessionSnapshotSummary,
            ]),
          })
          openPanels.add(panel)
          panel.onDidDispose(() => {
            openPanels.delete(panel)
          })
        }
        return {
          ok: true,
          moduleId: shortId,
          canonicalId: api.id,
          commandId: cmdId,
          argsCount: args.length,
        }
      })
    }

    for (const viewId of registry.views) {
      const vType = viewTypes[viewId] || 'tree'
      if (vType === 'webview') {
        api.registerContribution('view', viewId, (rawView: unknown) => {
          const webviewView = rawView as VscodeWebviewViewLike
          webviewView.webview.options = { enableScripts: false }
          webviewView.webview.html = renderSkeletonHtml(`${shortId} View · ${viewId}`, [
            `canonicalId: ${api.id}`,
            `viewId: ${viewId}`,
            sessionSnapshotSummary,
          ])
          return { ok: true, viewId, type: 'webview' }
        })
      } else {
        api.registerContribution('view', viewId, () => [
          {
            id: `${viewId}:status`,
            label: `${shortId} (${viewId})`,
            description: 'Lazy-loaded in Union single-host',
          },
        ])
      }
    }

    for (const viewType of registry.customEditors) {
      api.registerContribution(
        'customEditor',
        viewType,
        (rawPayload: unknown) => {
          const payload = rawPayload as { readonly uri: string; readonly webviewPanel: VscodeWebviewPanelLike }
          payload.webviewPanel.webview.options = { enableScripts: false }
          payload.webviewPanel.webview.html = renderSkeletonHtml(`${shortId} CustomEditor · ${viewType}`, [
            `canonicalId: ${api.id}`,
            `viewType: ${viewType}`,
            `uri: ${payload.uri}`,
            sessionSnapshotSummary,
          ])
          return { ok: true, viewType, uri: payload.uri }
        },
      )
    }

    for (const langId of registry.languages) {
      api.registerContribution('language', langId, (docUri?: unknown) => ({
        ok: true,
        moduleId: shortId,
        languageId: langId,
        uri: typeof docUri === 'string' ? docUri : null,
      }))
    }
  }
}
