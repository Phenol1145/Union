import * as crypto from 'node:crypto'
import * as vscode from 'vscode'
import { buildSkillsBrowserHtml } from './browserHtml'
import { type SkillRecord } from './skillsStore'

export interface BrowserHostCallbacks {
  getSkills: () => SkillRecord[]
  getStatus: () => { rootPath: string; gatewayOnline: boolean }
  refreshAll: () => Promise<SkillRecord[]>
  createNewSkill: () => Promise<SkillRecord | null>
  mountExternalSkills: () => Promise<void>
}

export class SkillsBrowserPanel {
  public static readonly viewType = 'uniskills.browser'
  private static instance: SkillsBrowserPanel | null = null

  private readonly panel: vscode.WebviewPanel
  private readonly disposables: vscode.Disposable[] = []
  private selectedFile = ''
  private callbacks: BrowserHostCallbacks

  public static createOrShow(
    callbacks: BrowserHostCallbacks,
    initialFile?: string,
  ): SkillsBrowserPanel {
    if (SkillsBrowserPanel.instance) {
      SkillsBrowserPanel.instance.callbacks = callbacks
      if (initialFile) {
        SkillsBrowserPanel.instance.selectedFile = initialFile
      }
      SkillsBrowserPanel.instance.panel.reveal(vscode.ViewColumn.Active)
      void SkillsBrowserPanel.instance.postState()
      return SkillsBrowserPanel.instance
    }

    const panel = vscode.window.createWebviewPanel(
      SkillsBrowserPanel.viewType,
      'UniSkills Browser',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      },
    )

    const instance = new SkillsBrowserPanel(panel, callbacks, initialFile)
    SkillsBrowserPanel.instance = instance
    return instance
  }

  public static refreshIfOpen(): void {
    if (SkillsBrowserPanel.instance) {
      void SkillsBrowserPanel.instance.postState()
    }
  }

  private constructor(
    panel: vscode.WebviewPanel,
    callbacks: BrowserHostCallbacks,
    initialFile?: string,
  ) {
    this.panel = panel
    this.callbacks = callbacks
    this.selectedFile = initialFile ?? ''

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
        SkillsBrowserPanel.instance = null
        while (this.disposables.length > 0) {
          this.disposables.pop()?.dispose()
        }
      },
      null,
      this.disposables,
    )

    const nonce = crypto.randomBytes(16).toString('base64')
    this.panel.webview.html = buildSkillsBrowserHtml(nonce, this.panel.webview.cspSource)
  }

  private async handleMessage(msg: Record<string, unknown>): Promise<void> {
    const type = typeof msg.type === 'string' ? msg.type : ''
    switch (type) {
      case 'ready':
        await this.postState()
        return

      case 'openSkillFile': {
        const skillFile = typeof msg.skillFile === 'string' ? msg.skillFile : ''
        if (!skillFile) return
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(skillFile))
        return
      }

      case 'copySkillRef': {
        const name = typeof msg.name === 'string' ? msg.name.trim() : ''
        if (!name) return
        const ref = `/skill ${name}`
        await vscode.env.clipboard.writeText(ref)
        void vscode.window.showInformationMessage(`UniSkills: Copied "${ref}" to clipboard.`)
        return
      }

      case 'newSkill': {
        const created = await this.callbacks.createNewSkill()
        if (created) {
          this.selectedFile = created.skillFile
        }
        await this.postState()
        return
      }

      case 'mountExternalSkills': {
        await this.callbacks.mountExternalSkills()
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

  public async postState(): Promise<void> {
    const skills = this.callbacks.getSkills()
    const status = this.callbacks.getStatus()
    await this.panel.webview.postMessage({
      type: 'state',
      skills,
      selectedFile: this.selectedFile,
      rootPath: status.rootPath,
      gatewayOnline: status.gatewayOnline,
    })
  }
}
