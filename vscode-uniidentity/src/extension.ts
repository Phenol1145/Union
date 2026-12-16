import * as path from 'node:path'
import * as vscode from 'vscode'
import {
  listPluginMounts,
  registerMaterialsMount,
  resolveGatewayConnection,
  resolveMaterialsRoot,
} from './gatewayClient'
import {
  createIdentity,
  ensureIdentitiesRoot,
  type IdentityRecord,
  type IdentityRootSource,
  listIdentities,
} from './identityStore'
import { IdentityTreeProvider } from './identityTreeProvider'
import { IdentityStudioPanel } from './studioPanel'

const LOCAL_MOUNTS_KEY = 'uniidentity.localMounts'
const OWNER_PLUGIN = 'uniidentity'

interface LocalMountEntry {
  absPath: string
  label: string
}

function configuredServerUrl(): string {
  const own = (vscode.workspace.getConfiguration('uniidentity').get<string>('serverUrl') ?? '').trim()
  if (own && own !== 'auto') return own
  const shared = (vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ?? '').trim()
  if (shared && shared !== 'auto') return shared
  return 'auto'
}

function configuredRootOverride(): string {
  return (vscode.workspace.getConfiguration('uniidentity').get<string>('rootOverride') ?? '').trim()
}

export function activate(context: vscode.ExtensionContext): void {
  const treeProvider = new IdentityTreeProvider()
  const treeView = vscode.window.createTreeView('uniidentity.tree', {
    treeDataProvider: treeProvider,
    showCollapseAll: true,
  })
  context.subscriptions.push(treeView, treeProvider)

  let primaryIdentitiesRoot = ''
  let gatewayOnline = false

  const getLocalMounts = (): LocalMountEntry[] => {
    const raw = context.globalState.get<LocalMountEntry[]>(LOCAL_MOUNTS_KEY, [])
    return Array.isArray(raw)
      ? raw.filter((x) => x && typeof x.absPath === 'string' && x.absPath.trim().length > 0)
      : []
  }

  const addLocalMount = async (entry: LocalMountEntry): Promise<void> => {
    const normalized = path.resolve(entry.absPath)
    const current = getLocalMounts()
    if (current.some((m) => path.resolve(m.absPath) === normalized)) return
    await context.globalState.update(LOCAL_MOUNTS_KEY, [
      ...current,
      { absPath: normalized, label: entry.label },
    ])
  }

  const refreshAll = async (): Promise<IdentityRecord[]> => {
    const wsFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    const explicitServerUrl = configuredServerUrl()
    const rootOverride = configuredRootOverride()

    const resolved = await resolveMaterialsRoot({
      explicitServerUrl,
      rootOverride: rootOverride ? path.dirname(rootOverride) : undefined,
      workspaceFolder: wsFolder,
    })
    gatewayOnline = resolved.gatewayOnline
    primaryIdentitiesRoot = ensureIdentitiesRoot(
      rootOverride ? rootOverride : path.join(resolved.materialsRoot, 'Identities'),
    )

    const conn = resolveGatewayConnection(explicitServerUrl)
    // Best-effort auto-registration into UniStorage Materials Vault
    void registerMaterialsMount(conn, {
      absPath: primaryIdentitiesRoot,
      label: 'UniIdentity',
      ownerPlugin: OWNER_PLUGIN,
    })

    const roots: IdentityRootSource[] = [{ absPath: primaryIdentitiesRoot, label: 'Vault' }]
    const seen = new Set<string>([path.resolve(primaryIdentitiesRoot)])

    const remoteMounts = await listPluginMounts(conn, OWNER_PLUGIN)
    for (const m of remoteMounts) {
      const norm = path.resolve(m.absPath)
      if (seen.has(norm)) continue
      seen.add(norm)
      roots.push({ absPath: norm, label: m.label || path.basename(norm) })
    }

    for (const m of getLocalMounts()) {
      const norm = path.resolve(m.absPath)
      if (seen.has(norm)) continue
      seen.add(norm)
      roots.push({ absPath: norm, label: m.label || path.basename(norm) })
    }

    const identities = listIdentities(roots)
    treeProvider.setIdentities(identities)
    IdentityStudioPanel.refreshIfOpen()
    return identities
  }

  const createNewIdentityFlow = async (): Promise<IdentityRecord | null> => {
    if (!primaryIdentitiesRoot) {
      await refreshAll()
    }
    const name = await vscode.window.showInputBox({
      prompt: 'Enter a display name for the new Identity',
      placeHolder: 'Senior Architect',
    })
    if (!name || !name.trim()) return null

    const description =
      (await vscode.window.showInputBox({
        prompt: 'Optional short description for this Identity',
        placeHolder: 'System rules, persona, and project background',
      })) ?? ''

    try {
      const created = createIdentity(primaryIdentitiesRoot, {
        name: name.trim(),
        description: description.trim(),
      })
      await refreshAll()
      const systemFile = created.files.find((f) => f.filename === 'SYSTEM.md')
      if (systemFile) {
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(systemFile.absPath))
      }
      return created
    } catch (err) {
      void vscode.window.showErrorMessage(
        `UniIdentity: Failed to create identity: ${err instanceof Error ? err.message : String(err)}`,
      )
      return null
    }
  }

  const mountFolderFlow = async (): Promise<void> => {
    const hasUniStorage = Boolean(vscode.extensions.getExtension('union.unistorage'))

    let mode: 'unistorage' | 'external' = 'external'
    if (hasUniStorage) {
      const picked = await vscode.window.showQuickPick(
        [
          {
            label: 'Mount into UniStorage Materials Vault',
            description: 'Registers folder via UniStorage storage.mounts.add (ownerPlugin: uniidentity)',
            mode: 'unistorage' as const,
          },
          {
            label: 'Mount External Folder (Local Only)',
            description: 'Discover identities from an external folder without modifying UniStorage mounts',
            mode: 'external' as const,
          },
        ],
        {
          placeHolder: 'Choose how to mount an Identity folder',
        },
      )
      if (!picked) return
      mode = picked.mode
    }

    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: mode === 'unistorage' ? 'Mount in UniStorage' : 'Mount External Folder',
    })
    if (!uris || uris.length === 0) return
    const targetPath = uris[0].fsPath
    const label = path.basename(targetPath) || 'Mounted Identities'

    if (mode === 'unistorage') {
      const conn = resolveGatewayConnection(configuredServerUrl())
      const ok = await registerMaterialsMount(conn, {
        absPath: targetPath,
        label,
        ownerPlugin: OWNER_PLUGIN,
      })
      await addLocalMount({ absPath: targetPath, label })
      void vscode.window.showInformationMessage(
        ok
          ? `UniIdentity: Mounted "${label}" into UniStorage Materials Vault.`
          : `UniIdentity: Gateway offline; mounted "${label}" locally.`,
      )
    } else {
      await addLocalMount({ absPath: targetPath, label })
      void vscode.window.showInformationMessage(`UniIdentity: Mounted external folder "${label}".`)
    }

    await refreshAll()
  }

  const studioCallbacks = {
    getIdentities: () => treeProvider.getIdentities(),
    getStatus: () => ({ rootPath: primaryIdentitiesRoot, gatewayOnline }),
    refreshAll,
    createNewIdentity: createNewIdentityFlow,
    mountFolder: mountFolderFlow,
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('uniidentity.newIdentity', async () => {
      await createNewIdentityFlow()
    }),
    vscode.commands.registerCommand('uniidentity.openStudio', async (arg?: unknown) => {
      if (!primaryIdentitiesRoot) {
        await refreshAll()
      }
      const initialDir =
        arg && typeof arg === 'object' && 'record' in arg
          ? (arg as { record?: IdentityRecord }).record?.dir
          : undefined
      IdentityStudioPanel.createOrShow(studioCallbacks, initialDir)
    }),
    vscode.commands.registerCommand('uniidentity.mountFolder', async () => {
      await mountFolderFlow()
    }),
    vscode.commands.registerCommand('uniidentity.refresh', async () => {
      await refreshAll()
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc.uri.scheme === 'file' && doc.uri.fsPath.toLowerCase().endsWith('.md')) {
        void refreshAll()
      }
    }),
  )

  void refreshAll()
}

export function deactivate(): void {
  // no-op
}
