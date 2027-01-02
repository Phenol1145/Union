import * as vscode from 'vscode'
import { gatewayErrorMessage } from './gateway'
import {
    deleteArtifact,
    extractUatToUnidit,
    getArtifact,
    listArtifacts,
    upsertPresetArtifact,
    upsertTemplateArtifact,
} from './artifactsClient'
import {
    validatePresetArtifact,
    validateTemplateArtifact,
    type UniAnkiPresetArtifact,
    type UniAnkiTemplateArtifact,
} from './artifactsHelpers'
import { renderTemplateStudioHtml, type TemplateStudioState } from './templateStudioHtml'
import { BrowserPanel } from './browserPanel'
import { ReviewPanel } from './reviewPanel'

/**
 * UniAnki 独立模板与预设编辑器面板（WebviewPanel）
 *
 * 与卡片浏览器完全解耦：可从侧边栏 `unianki.templates` 或卡片浏览器「模板工坊」按钮直接打开，
 * 支持 `.uat` 模板编辑与 `.uap` 预设编辑双模式。
 */

export interface OpenTemplateStudioOptions {
    kind?: 'uat' | 'uap'
    id?: string
    createNew?: boolean
}

export class TemplateStudioPanel {
    public static current: TemplateStudioPanel | null = null

    private readonly panel: vscode.WebviewPanel
    private mode: 'uat' | 'uap' = 'uat'
    private templates: UniAnkiTemplateArtifact[] = []
    private presets: UniAnkiPresetArtifact[] = []
    private activeTemplate: UniAnkiTemplateArtifact | null = null
    private activePreset: UniAnkiPresetArtifact | null = null
    private isNew = false
    private fallback = false
    private statusMessage = ''
    public dispose(): void {
        if (!this.disposed) this.panel.dispose()
    }

    private disposed = false

    public static async open(options: OpenTemplateStudioOptions = {}): Promise<TemplateStudioPanel> {
        const kind: 'uat' | 'uap' = options.kind === 'uap' ? 'uap' : 'uat'
        if (TemplateStudioPanel.current && !TemplateStudioPanel.current.disposed) {
            const cur = TemplateStudioPanel.current
            cur.panel.reveal(vscode.ViewColumn.Active)
            await cur.loadTarget(kind, options.id, !!options.createNew)
            return cur
        }
        const instance = new TemplateStudioPanel(kind)
        TemplateStudioPanel.current = instance
        await instance.loadTarget(kind, options.id, !!options.createNew)
        return instance
    }

    private constructor(initialMode: 'uat' | 'uap') {
        this.mode = initialMode
        this.panel = vscode.window.createWebviewPanel(
            'unianki.templateStudio',
            initialMode === 'uap' ? 'UniAnki 预设编辑器 (.uap)' : 'UniAnki 模板编辑器 (.uat)',
            vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true },
        )

        // 先注册消息监听，再赋值 webview.html（遵循 Webview 安全规范）
        this.panel.webview.onDidReceiveMessage((msg) => void this.handleMessage(msg))
        this.panel.onDidDispose(() => {
            this.disposed = true
            if (TemplateStudioPanel.current === this) TemplateStudioPanel.current = null
        })

        this.panel.webview.html = renderTemplateStudioHtml(this.buildState())
    }

    public async reload(): Promise<void> {
        if (this.disposed) return
        const activeId = this.mode === 'uap' ? this.activePreset?.id : this.activeTemplate?.id
        await this.loadTarget(this.mode, activeId, this.isNew)
    }

    private async loadTarget(kind: 'uat' | 'uap', id?: string, createNew = false): Promise<void> {
        this.mode = kind
        this.isNew = createNew
        this.statusMessage = ''

        try {
            const res = await listArtifacts()
            this.templates = res.templates
            this.presets = res.presets
            this.fallback = res.fallback
        } catch (err) {
            this.statusMessage = gatewayErrorMessage(err)
        }

        if (kind === 'uat') {
            if (createNew) {
                this.activeTemplate = null
            } else if (id) {
                const detail = await getArtifact('uat', id)
                this.activeTemplate = (detail.artifact as UniAnkiTemplateArtifact | null)
                    ?? this.templates.find((t) => t.id === id)
                    ?? this.templates[0]
                    ?? null
            } else {
                this.activeTemplate = this.templates[0] ?? null
            }
            this.activePreset = null
        } else {
            if (createNew) {
                this.activePreset = null
            } else if (id) {
                const detail = await getArtifact('uap', id)
                this.activePreset = (detail.artifact as UniAnkiPresetArtifact | null)
                    ?? this.presets.find((p) => p.id === id)
                    ?? this.presets[0]
                    ?? null
            } else {
                this.activePreset = this.presets[0] ?? null
            }
            this.activeTemplate = null
        }

        this.updateTitle()
        this.pushState()
    }

    private updateTitle(): void {
        if (this.mode === 'uap') {
            const name = this.activePreset?.name
            this.panel.title = name ? `预设 · ${name}` : '新建预设 (.uap)'
        } else {
            const name = this.activeTemplate?.name
            this.panel.title = name ? `模板 · ${name}` : '新建模板 (.uat)'
        }
    }

    private buildState(): TemplateStudioState {
        return {
            mode: this.mode,
            templates: this.templates,
            presets: this.presets,
            activeTemplate: this.activeTemplate,
            activePreset: this.activePreset,
            isNew: this.isNew,
            fallback: this.fallback,
            statusMessage: this.statusMessage,
        }
    }

    private pushState(): void {
        if (this.disposed) return
        void this.panel.webview.postMessage({ type: 'state', state: this.buildState() })
    }

    private pushStatus(message: string): void {
        this.statusMessage = message
        if (this.disposed) return
        void this.panel.webview.postMessage({ type: 'status', message })
    }

    private notifySiblings(): void {
        void vscode.commands.executeCommand('unianki.templates.refresh')
        void BrowserPanel.current?.reload()
        void ReviewPanel.current?.reload()
    }

    private async handleMessage(msg: {
        type?: string
        kind?: 'uat' | 'uap'
        id?: string
        filePath?: string
        artifact?: Record<string, unknown>
    }): Promise<void> {
        if (!msg || !msg.type) return
        try {
            switch (msg.type) {
                case 'ready': {
                    this.pushState()
                    return
                }
                case 'switchArtifact': {
                    if ((msg.kind === 'uat' || msg.kind === 'uap') && msg.id) {
                        await this.loadTarget(msg.kind, msg.id, false)
                    }
                    return
                }
                case 'openSource': {
                    if (msg.filePath) {
                        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(msg.filePath))
                        await vscode.window.showTextDocument(doc, { preview: false })
                    }
                    return
                }
                case 'saveTemplate': {
                    const checked = validateTemplateArtifact((msg.artifact ?? {}) as Partial<UniAnkiTemplateArtifact>)
                    if (!checked.ok) {
                        this.pushStatus(checked.error)
                        return
                    }
                    const saved = await upsertTemplateArtifact(checked.artifact)
                    const list = await listArtifacts()
                    this.templates = list.templates
                    this.presets = list.presets
                    this.fallback = saved.fallback
                    this.activeTemplate = saved.artifact
                    this.isNew = false
                    this.statusMessage = saved.fallback
                        ? `已保存模板「${saved.artifact.name}」（引擎模型）`
                        : `已保存模板「${saved.artifact.name}」(.uat)`
                    this.updateTitle()
                    this.pushState()
                    this.notifySiblings()
                    return
                }
                case 'deleteTemplate': {
                    const id = msg.id ?? this.activeTemplate?.id
                    if (!id) return
                    const target = this.templates.find((t) => t.id === id)
                    const confirmDel = await vscode.window.showWarningMessage(
                        `确定删除模板「${target?.name ?? id}」(.uat)？`,
                        { modal: true },
                        '删除模板',
                    )
                    if (confirmDel !== '删除模板') return
                    await deleteArtifact('uat', id)
                    await this.loadTarget('uat', undefined, false)
                    this.pushStatus(`已删除模板「${target?.name ?? id}」`)
                    this.notifySiblings()
                    return
                }
                case 'extractToUnidit': {
                    const fp = msg.filePath ?? this.activeTemplate?.filePath
                    if (!fp) {
                        this.pushStatus('请先保存为 .uat 文件后再提取为 UniDit 标准型')
                        return
                    }
                    const res = await extractUatToUnidit(fp)
                    const label = res.name || res.typeId || res.filePath || '.ud'
                    this.pushStatus(`已提取为 UniDit 标准型：${label}`)
                    void vscode.window.showInformationMessage(`UniAnki：已提取为 UniDit 标准型「${label}」。`)
                    return
                }
                case 'savePreset': {
                    const checked = validatePresetArtifact((msg.artifact ?? {}) as Partial<UniAnkiPresetArtifact>)
                    if (!checked.ok) {
                        this.pushStatus(checked.error)
                        return
                    }
                    const saved = await upsertPresetArtifact(checked.artifact)
                    const list = await listArtifacts()
                    this.templates = list.templates
                    this.presets = list.presets
                    this.fallback = saved.fallback
                    this.activePreset = saved.artifact
                    this.isNew = false
                    this.statusMessage = saved.fallback
                        ? `已保存预设「${saved.artifact.name}」（本地缓存）`
                        : `已保存预设「${saved.artifact.name}」(.uap)`
                    this.updateTitle()
                    this.pushState()
                    this.notifySiblings()
                    return
                }
                case 'deletePreset': {
                    const id = msg.id ?? this.activePreset?.id
                    if (!id) return
                    const target = this.presets.find((p) => p.id === id)
                    const confirmDel = await vscode.window.showWarningMessage(
                        `确定删除预设「${target?.name ?? id}」(.uap)？`,
                        { modal: true },
                        '删除预设',
                    )
                    if (confirmDel !== '删除预设') return
                    await deleteArtifact('uap', id)
                    await this.loadTarget('uap', undefined, false)
                    this.pushStatus(`已删除预设「${target?.name ?? id}」`)
                    this.notifySiblings()
                    return
                }
            }
        } catch (err) {
            const errMsg = gatewayErrorMessage(err)
            this.pushStatus(errMsg)
            void vscode.window.showWarningMessage(`UniAnki：${errMsg}`)
        }
    }
}
