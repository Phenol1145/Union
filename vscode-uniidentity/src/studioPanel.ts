import * as crypto from 'node:crypto'
import * as vscode from 'vscode'
import {
  addIdentityFragment,
  composeIdentityPrompt,
  type ComposedPromptResult,
  type IdentityRecord,
  updateIdentityMeta,
} from './identityStore'
import { buildIdentityStudioHtml } from './studioHtml'

export interface StudioHostCallbacks {
  getIdentities: () => IdentityRecord[]
  getStatus: () => { rootPath: string; gatewayOnline: boolean }
  refreshAll: () => Promise<IdentityRecord[]>
  createNewIdentity: () => Promise<IdentityRecord | null>
  mountFolder: () => Promise<void>
}

export class IdentityStudioPanel {
  public static readonly viewType = 'uniidentity.studio'
  private static instance: IdentityStudioPanel | null = null

  private readonly panel: vscode.WebviewPanel
  private readonly disposables: vscode.Disposable[] = []
  private selectedDir = ''
  private callbacks: StudioHostCallbacks

  public static createOrShow(
    callbacks: StudioHostCallbacks,
    initialDir?: string,
  ): IdentityStudioPanel {
    if (IdentityStudioPanel.instance) {
      IdentityStudioPanel.instance.callbacks = callbacks
      if (initialDir) {
        IdentityStudioPanel.instance.selectedDir = initialDir
      }
      IdentityStudioPanel.instance.panel.reveal(vscode.ViewColumn.Active)
      void IdentityStudioPanel.instance.postState()
      return IdentityStudioPanel.instance
    }

    const panel = vscode.window.createWebviewPanel(
      IdentityStudioPanel.viewType,
      'UniIdentity Studio',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      },
    )

    const instance = new IdentityStudioPanel(panel, callbacks, initialDir)
    IdentityStudioPanel.instance = instance
    return instance
  }

  public static refreshIfOpen(): void {
    if (IdentityStudioPanel.instance) {
      void IdentityStudioPanel.instance.postState()
    }
  }

  private constructor(
    panel: vscode.WebviewPanel,
    callbacks: StudioHostCallbacks,
    initialDir?: string,
  ) {
    this.panel = panel
    this.callbacks = callbacks
    this.selectedDir = initialDir ?? ''

    // Security invariant: register onDidReceiveMessage BEFORE assigning webview.html
    this.panel.webview.onDidReceiveMessage(
      (msg: Record<string, unknown>) => {
        void this.handleMessage(msg)
      },
      null,
      this.disposables,
    )

    this.panel.onDidDispose(
      () => {
        IdentityStudioPanel.instance = null
        while (this.disposables.length > 0) {
          this.disposables.pop()?.dispose()
        }
      },
      null,
      this.disposables,
    )

    const nonce = crypto.randomBytes(16).toString('base64')
    this.panel.webview.html = buildIdentityStudioHtml(nonce, this.panel.webview.cspSource)
  }

  private async handleMessage(msg: Record<string, unknown>): Promise<void> {
    const type = typeof msg.type === 'string' ? msg.type : ''
    switch (type) {
      case 'ready':
        await this.postState()
        return

      case 'selectIdentity':
        if (typeof msg.dir === 'string') {
          this.selectedDir = msg.dir
          await this.postState()
        }
        return

      case 'toggleFragment': {
        const dir = typeof msg.dir === 'string' ? msg.dir : ''
        const filename = typeof msg.filename === 'string' ? msg.filename : ''
        const enabled = Boolean(msg.enabled)
        if (!dir || !filename) return
        try {
          updateIdentityMeta(dir, { enabledFiles: { [filename]: enabled } })
          await this.callbacks.refreshAll()
          await this.postState()
        } catch (err) {
          void vscode.window.showErrorMessage(
            `UniIdentity: Failed to toggle fragment: ${err instanceof Error ? err.message : String(err)}`,
          )
        }
        return
      }

      case 'moveFragment': {
        const dir = typeof msg.dir === 'string' ? msg.dir : ''
        const filename = typeof msg.filename === 'string' ? msg.filename : ''
        const direction = msg.direction === -1 ? -1 : 1
        if (!dir || !filename) return
        const target = this.callbacks.getIdentities().find((i) => i.dir === dir)
        if (!target) return
        const nextOrder = [...target.meta.order]
        const idx = nextOrder.indexOf(filename)
        const swapIdx = idx + direction
        if (idx < 0 || swapIdx < 0 || swapIdx >= nextOrder.length) return
        const temp = nextOrder[idx]
        nextOrder[idx] = nextOrder[swapIdx]
        nextOrder[swapIdx] = temp
        try {
          updateIdentityMeta(dir, { order: nextOrder })
          await this.callbacks.refreshAll()
          await this.postState()
        } catch (err) {
          void vscode.window.showErrorMessage(
            `UniIdentity: Failed to reorder fragment: ${err instanceof Error ? err.message : String(err)}`,
          )
        }
        return
      }

      case 'openFile': {
        const absPath = typeof msg.absPath === 'string' ? msg.absPath : ''
        if (!absPath) return
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(absPath))
        return
      }

      case 'copyPrompt': {
        const current = this.resolveSelected()
        if (!current) return
        try {
          const composed = composeIdentityPrompt(current.dir)
          await vscode.env.clipboard.writeText(composed.prompt)
          void vscode.window.showInformationMessage(
            `UniIdentity: Copied composed prompt (${composed.charCount} chars, ~${composed.estimatedTokens} tokens).`,
          )
        } catch (err) {
          void vscode.window.showErrorMessage(
            `UniIdentity: Copy failed: ${err instanceof Error ? err.message : String(err)}`,
          )
        }
        return
      }

      case 'newIdentity': {
        const created = await this.callbacks.createNewIdentity()
        if (created) {
          this.selectedDir = created.dir
        }
        await this.postState()
        return
      }

      case 'addFragment': {
        const dir = typeof msg.dir === 'string' ? msg.dir : this.selectedDir
        if (!dir) return
        const rawName = await vscode.window.showInputBox({
          prompt: 'Enter new fragment filename (e.g. MEMORY.md or RULES.md)',
          placeHolder: 'MEMORY.md',
        })
        if (!rawName || !rawName.trim()) return
        try {
          const { absPath } = addIdentityFragment(dir, rawName.trim())
          await this.callbacks.refreshAll()
          await this.postState()
          await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(absPath))
        } catch (err) {
          void vscode.window.showErrorMessage(
            `UniIdentity: Failed to add fragment: ${err instanceof Error ? err.message : String(err)}`,
          )
        }
        return
      }

      case 'mountFolder': {
        await this.callbacks.mountFolder()
        await this.postState()
        return
      }

      case 'refresh': {
        await this.callbacks.refreshAll()
        await this.postState()
        return
      }
    }
  }

  private resolveSelected(): IdentityRecord | null {
    const identities = this.callbacks.getIdentities()
    if (identities.length === 0) {
      this.selectedDir = ''
      return null
    }
    const found = identities.find((i) => i.dir === this.selectedDir)
    if (found) return found
    this.selectedDir = identities[0].dir
    return identities[0]
  }

  public async postState(): Promise<void> {
    const identities = this.callbacks.getIdentities()
    const selected = this.resolveSelected()
    let composed: ComposedPromptResult | null = null
    if (selected) {
      try {
        composed = composeIdentityPrompt(selected.dir)
      } catch {
        composed = null
      }
    }
    const status = this.callbacks.getStatus()
    await this.panel.webview.postMessage({
      type: 'state',
      identities,
      selectedDir: this.selectedDir,
      composed,
      rootPath: status.rootPath,
      gatewayOnline: status.gatewayOnline,
    })
  }
}
