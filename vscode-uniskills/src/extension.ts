import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { SkillsBrowserPanel } from './browserPanel'
import {
  listPluginMounts,
  registerMaterialsMount,
  resolveGatewayConnection,
  resolveMaterialsRoot,
} from './gatewayClient'
import {
  createSkillScaffold,
  discoverSkills,
  ensureSkillsRoot,
  type SkillRecord,
  type SkillRootSource,
} from './skillsStore'
import { SkillsTreeProvider } from './skillsTreeProvider'

const LOCAL_MOUNTS_KEY = 'uniskills.localMounts'
const OWNER_PLUGIN = 'uniskills'

interface LocalMountEntry {
  absPath: string
  label: string
}

function configuredServerUrl(): string {
  const own = (vscode.workspace.getConfiguration('uniskills').get<string>('serverUrl') ?? '').trim()
  if (own && own !== 'auto') return own
  const shared = (vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ?? '').trim()
  if (shared && shared !== 'auto') return shared
  return 'auto'
}

function configuredRootOverride(): string {
  return (vscode.workspace.getConfiguration('uniskills').get<string>('rootOverride') ?? '').trim()
}

export function activate(context: vscode.ExtensionContext): void {
  const treeProvider = new SkillsTreeProvider()
  const treeView = vscode.window.createTreeView('uniskills.tree', {
    treeDataProvider: treeProvider,
    showCollapseAll: false,
  })
  context.subscriptions.push(treeView, treeProvider)

  let primarySkillsRoot = ''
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

  const refreshAll = async (): Promise<SkillRecord[]> => {
    const wsFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    const explicitServerUrl = configuredServerUrl()
    const rootOverride = configuredRootOverride()

    const resolved = await resolveMaterialsRoot({
      explicitServerUrl,
      rootOverride: rootOverride ? path.dirname(rootOverride) : undefined,
      workspaceFolder: wsFolder,
    })
    gatewayOnline = resolved.gatewayOnline
    primarySkillsRoot = ensureSkillsRoot(
      rootOverride ? rootOverride : path.join(resolved.materialsRoot, 'Skills'),
    )

    const conn = resolveGatewayConnection(explicitServerUrl)
    // Best-effort auto-registration into UniStorage Materials Vault
    void registerMaterialsMount(conn, {
      absPath: primarySkillsRoot,
      label: 'UniSkills',
      ownerPlugin: OWNER_PLUGIN,
    })

    const roots: SkillRootSource[] = [{ absPath: primarySkillsRoot, label: 'Vault' }]
    const seen = new Set<string>([path.resolve(primarySkillsRoot)])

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

    const skills = discoverSkills(roots)
    treeProvider.setSkills(skills)
    SkillsBrowserPanel.refreshIfOpen()
    return skills
  }

  const createNewSkillFlow = async (): Promise<SkillRecord | null> => {
    if (!primarySkillsRoot) {
      await refreshAll()
    }
    const name = await vscode.window.showInputBox({
      prompt: 'Enter a name for the new Skill (slugified as folder name)',
      placeHolder: 'literature-synthesis',
    })
    if (!name || !name.trim()) return null

    const description =
      (await vscode.window.showInputBox({
        prompt: 'Enter a concise description for SKILL.md frontmatter',
        placeHolder: 'Use when synthesizing papers into structured evidence tables.',
      })) ?? ''

    try {
      const created = createSkillScaffold(primarySkillsRoot, name.trim(), description.trim())
      await refreshAll()
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(created.skillFile))
      return created
    } catch (err) {
      void vscode.window.showErrorMessage(
        `UniSkills: Failed to create skill: ${err instanceof Error ? err.message : String(err)}`,
      )
      return null
    }
  }

  const mountExternalSkillsFlow = async (): Promise<void> => {
    const defaultAgentsSkills = path.join(os.homedir(), '.agents', 'skills')
    const hasDefaultAgentsDir = fs.existsSync(defaultAgentsSkills)

    const picked = await vscode.window.showQuickPick(
      [
        {
          label: 'Mount ~/.agents/skills (Zero-Copy)',
          description: hasDefaultAgentsDir ? defaultAgentsSkills : `${defaultAgentsSkills} (not found yet)`,
          action: 'agents-default' as const,
        },
        {
          label: 'Pick External Skills Folder...',
          description: 'Select any directory containing <skill-name>/SKILL.md folders',
          action: 'pick-folder' as const,
        },
      ],
      {
        placeHolder: 'Mount an external Skills directory into UniStorage Materials Vault',
      },
    )
    if (!picked) return

    let targetPath = ''
    let label = ''
    if (picked.action === 'agents-default') {
      if (!fs.existsSync(defaultAgentsSkills)) {
        void vscode.window.showWarningMessage(
          `UniSkills: Directory not found: ${defaultAgentsSkills}`,
        )
        return
      }
      targetPath = defaultAgentsSkills
      label = '~/.agents/skills'
    } else {
      const uris = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Mount Skills Folder',
      })
      if (!uris || uris.length === 0) return
      targetPath = uris[0].fsPath
      label = path.basename(targetPath) || 'External Skills'
    }

    const conn = resolveGatewayConnection(configuredServerUrl())
    const mountedRemote = await registerMaterialsMount(conn, {
      absPath: targetPath,
      label,
      ownerPlugin: OWNER_PLUGIN,
    })
    await addLocalMount({ absPath: targetPath, label })
    await refreshAll()

    void vscode.window.showInformationMessage(
      mountedRemote
        ? `UniSkills: Zero-copy mounted "${label}" into UniStorage Materials Vault.`
        : `UniSkills: Gateway offline; mounted "${label}" locally.`,
    )
  }

  const browserCallbacks = {
    getSkills: () => treeProvider.getSkills(),
    getStatus: () => ({ rootPath: primarySkillsRoot, gatewayOnline }),
    refreshAll,
    createNewSkill: createNewSkillFlow,
    mountExternalSkills: mountExternalSkillsFlow,
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('uniskills.newSkill', async () => {
      await createNewSkillFlow()
    }),
    vscode.commands.registerCommand('uniskills.openBrowser', async (arg?: unknown) => {
      if (!primarySkillsRoot) {
        await refreshAll()
      }
      const initialFile =
        arg && typeof arg === 'object' && 'skillFile' in arg
          ? String((arg as { skillFile?: string }).skillFile || '')
          : undefined
      SkillsBrowserPanel.createOrShow(browserCallbacks, initialFile)
    }),
    vscode.commands.registerCommand('uniskills.mountExternalSkills', async () => {
      await mountExternalSkillsFlow()
    }),
    vscode.commands.registerCommand('uniskills.refresh', async () => {
      await refreshAll()
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc.uri.scheme === 'file' && path.basename(doc.uri.fsPath) === 'SKILL.md') {
        void refreshAll()
      }
    }),
  )

  void refreshAll()
}

export function deactivate(): void {
  // no-op
}
