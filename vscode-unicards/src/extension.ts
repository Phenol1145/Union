import * as vscode from 'vscode'
import { DecksView, pickLecture, validateDeckName, type DeckNode } from './decksView'
import { TemplatesTreeView, type TemplateTreeNode } from './templatesTreeView'
import { TemplateStudioPanel, type OpenTemplateStudioOptions } from './templateStudioPanel'
import {
    deleteArtifact,
    extractUatToUnidit,
    listUniditTypes,
    projectUniditToUat,
} from './artifactsClient'
import { isBuiltinModelId } from './editorHelpers'
import { ReviewPanel } from './reviewPanel'
import { BrowserPanel } from './browserPanel'
import { StatsPanel } from './statsPanel'
import { CardStripHub } from './cardStripHub'
import { CardStripViewProvider } from './cardStripView'
import { disposeLineageOutput, inspectCardLineage, type LineageInspectTarget } from './lineageInspector'
import {
    buildExternalMountRegisterPayload,
    buildFolderMountModeItems,
    buildUniStorageFolderItems,
    isUniStorageInstalled,
    type FolderMountModeItem,
    type UniStorageFolderPickItem,
} from './folderMountPicker'
import {
    CLIENT_ID,
    bindLocalOwner,
    disposeGatewayClient,
    gatewayClient,
    gatewayErrorMessage,
    onGatewayEvent,
    pingServer,
    resetGatewayClient,
    serverUrlFromConfig,
} from './gateway'

/**
 * UniAnki VSCode 扩展（薄客户端，原生 Anki 引擎 + FSRS-5 + Lecture M:N 组织）
 *
 * 宿主零本地业务计算：Lecture/牌组/笔记/卡片/调度/模板/统计/.apkg 全部经 GatewayRemoteClient
 * （unianki.serverUrl -> unicards.serverUrl -> unimap.serverUrl -> 'auto'，支持远端 UniDataEngine 跨机访问）。
 */

const TREE_REFRESH_DEBOUNCE_MS = 250

let decksViewRef: DecksView | null = null
let templatesViewRef: TemplatesTreeView | null = null
let cardStripProviderRef: CardStripViewProvider | null = null
let serverStatusItem: vscode.StatusBarItem | null = null
let treeRefreshTimer: ReturnType<typeof setTimeout> | null = null

function scheduleTreeRefresh(): void {
    if (treeRefreshTimer) clearTimeout(treeRefreshTimer)
    treeRefreshTimer = setTimeout(() => {
        treeRefreshTimer = null
        decksViewRef?.refresh()
        templatesViewRef?.refresh()
    }, TREE_REFRESH_DEBOUNCE_MS)
}

// ---------- 服务端连通性状态栏 ----------

async function refreshServerStatus(silent = false): Promise<void> {
    const status = serverStatusItem
    if (!status) return
    try {
        const summary = await pingServer()
        if (serverStatusItem !== status) return
        status.text = `$(layout) UniAnki · ${summary.vaultName}`
        status.tooltip = `UniGateway 已连接\n地址：${summary.serverUrl}\nVault：${summary.vaultRoot}\n客户端：${CLIENT_ID}`
        status.backgroundColor = undefined
        status.command = 'unianki.checkServer'
        decksViewRef?.refresh()
        templatesViewRef?.refresh()
    } catch (err) {
        if (serverStatusItem !== status) return
        status.text = '$(plug) UniAnki Server 离线'
        status.tooltip = `无法连接 UniGateway（${gatewayClient().currentServerUrl}）\n${gatewayErrorMessage(err)}\n可先执行 uni server start 启动本地实例，或配置远端地址\n点击重连服务端`
        status.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
        status.command = 'unianki.checkServer'
        if (!silent) {
            void vscode.window.showWarningMessage(
                `UniAnki：无法连接 UniGateway（${gatewayClient().currentServerUrl}）。可先执行 uni server start，或配置远端地址。`,
                '配置服务端',
            ).then(picked => {
                if (picked === '配置服务端') void vscode.commands.executeCommand('unianki.setServerUrl')
            })
        }
    }
}

// ---------- 跨客户端 WS 实时刷新 ----------

function startCardsBroadcastWatcher(): vscode.Disposable {
    return onGatewayEvent(ev => {
        if (ev.type === 'vault-switched') {
            if (ev.client === CLIENT_ID) return
            void vscode.window.showInformationMessage(
                `UniGateway 已被其他客户端切换到 Vault「${ev.payload.name ?? ev.payload.root ?? ''}」，Lecture 列表已刷新。`,
            )
            scheduleTreeRefresh()
            void ReviewPanel.current?.reload()
            void BrowserPanel.current?.reload()
            void StatsPanel.current?.reload()
            if (!BrowserPanel.current) void cardStripProviderRef?.refreshFromGateway()
            return
        }
        if (ev.type !== 'rpc' || !ev.ok) return
        if (ev.client === CLIENT_ID) return // 自写回声：操作路径自行刷新
        if (ev.ns !== 'cards' && ev.ns !== 'anki' && ev.ns !== 'unidit') return
        scheduleTreeRefresh()
        void StatsPanel.current?.reload()
        void TemplateStudioPanel.current?.reload()
        if (ev.method !== 'answer' && ev.method !== 'undo') {
            // 复习会话仅在结构变化时重载（避免打乱当前答题节奏）
            void ReviewPanel.current?.reload()
            void BrowserPanel.current?.reload()
            if (!BrowserPanel.current) void cardStripProviderRef?.refreshFromGateway()
        }
    })
}

// ---------- 命令处理器 ----------

type NodeLike = DeckNode | { deck?: { id: string; name: string }; lectureId?: string; lectureName?: string; id?: string; name?: string }

function extractLectureTarget(node?: NodeLike): { lectureId?: string; lectureName?: string } {
    if (!node) return {}
    if ('lectureId' in node && node.lectureId) {
        return { lectureId: node.lectureId, lectureName: node.lectureName }
    }
    if ('deck' in node && node.deck?.id) {
        return { lectureId: node.deck.id, lectureName: node.deck.name }
    }
    if ('id' in node && typeof node.id === 'string' && node.id) {
        return { lectureId: node.id, lectureName: 'name' in node ? node.name : undefined }
    }
    return {}
}

async function reviewDeckCommand(node?: NodeLike): Promise<void> {
    let { lectureId, lectureName } = extractLectureTarget(node)
    if (!lectureId) {
        const picked = await pickLecture('选择要复习的 Lecture（取消 = 复习全部）')
        lectureId = picked?.id
        lectureName = picked?.name ?? '全部 Lectures'
    }
    await ReviewPanel.open({ lectureId, lectureName })
}

/** 结构变化后的全量刷新：侧边栏树 + 模板预设树 + 已打开面板 + 底部卡片条 */
function refreshAllViews(): void {
    decksViewRef?.refresh()
    templatesViewRef?.refresh()
    void BrowserPanel.current?.reload()
    void ReviewPanel.current?.reload()
    void StatsPanel.current?.reload()
    void TemplateStudioPanel.current?.reload()
    if (!BrowserPanel.current) {
        void cardStripProviderRef?.refreshFromGateway()
    }
}

async function createDeckCommand(node?: DeckNode): Promise<void> {
    const parentPrefix = node?.deck?.name ? `${node.deck.name}::` : ''
    const name = await vscode.window.showInputBox({
        prompt: parentPrefix
            ? `在「${node!.deck.name}」下新建子 Lecture（支持 Course::Lecture 层级）`
            : 'Lecture 名称（支持 Course::Lecture 层级）',
        value: parentPrefix,
        placeHolder: parentPrefix ? `${parentPrefix}Lecture 01` : 'CS101::Lecture 01',
        validateInput: validateDeckName,
    })
    if (!name) return
    try {
        const lecture = await gatewayClient().cards.upsertLecture({ name: name.trim() })
        void vscode.window.showInformationMessage(`UniAnki：Lecture「${lecture.name}」已就绪。`)
        refreshAllViews()
    } catch (err) {
        void vscode.window.showWarningMessage(gatewayErrorMessage(err))
    }
}

async function deleteDeckCommand(node?: DeckNode): Promise<void> {
    const lecture = node?.lecture ?? (node?.deck?.id ? node.deck : undefined) ?? (await pickLecture('选择要删除的 Lecture'))
    if (!lecture || !lecture.id) return
    const noteCount = 'noteCount' in lecture && typeof lecture.noteCount === 'number' ? lecture.noteCount : lecture.totalCount
    const confirmDel = await vscode.window.showWarningMessage(
        `删除 Lecture「${lecture.name}」（关联 ${noteCount} 条笔记 / ${lecture.totalCount} 张卡）？仅解除本 Lecture 关联，跨 Lecture 共享笔记与 FSRS 调度状态将完整保留。`,
        { modal: true },
        '删除 Lecture',
    )
    if (confirmDel !== '删除 Lecture') return
    try {
        const res = await gatewayClient().cards.deleteLecture({ id: lecture.id, deleteOrphanNotes: false })
        void vscode.window.showInformationMessage(
            `UniAnki：已删除 Lecture「${lecture.name}」（移除 ${res.removedLinks} 条关联；跨 Lecture 共享笔记与所有笔记已完整保留）。`,
        )
        refreshAllViews()
    } catch (err) {
        void vscode.window.showWarningMessage(gatewayErrorMessage(err))
    }
}

async function newNoteCommand(node?: DeckNode): Promise<void> {
    const { lectureId, lectureName } = extractLectureTarget(node)
    await BrowserPanel.open({
        openBlank: true,
        blankForLectureId: lectureId,
        lectureId,
        lectureName,
    })
}

/** 编辑模式：定位到 Lecture 的卡片浏览器（编辑器抽屉自动打开，空 Lecture 直接开新建卡） */
async function openEditModeCommand(node?: NodeLike): Promise<void> {
    let { lectureId, lectureName } = extractLectureTarget(node)
    if (!lectureId) {
        const picked = await pickLecture('选择要编辑的 Lecture（取消 = 跳过）')
        if (!picked) return
        lectureId = picked.id
        lectureName = picked.name
    }
    await BrowserPanel.open({ editMode: true, lectureId, lectureName })
}

async function seedDemoCommand(): Promise<void> {
    try {
        const result = await gatewayClient().cards.seedDemo()
        const message = result.seeded
            ? `UniAnki：演示数据已导入（${result.addedDecks} 牌组 / ${result.addedNotes} 笔记 / ${result.addedCards} 卡片）。点击 Lecture 即可开始复习！`
            : 'UniAnki：演示数据已存在，未重复导入。'
        void vscode.window.showInformationMessage(message)
        refreshAllViews()
    } catch (err) {
        void vscode.window.showWarningMessage(gatewayErrorMessage(err))
    }
}

async function importApkgCommand(): Promise<void> {
    const uris = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        filters: { 'Anki Deck Package (*.apkg)': ['apkg'] },
        title: 'UniAnki: 选择要导入的 .apkg 牌组包',
        openLabel: '导入 .apkg',
    })
    if (!uris || uris.length === 0) return
    const filePath = uris[0].fsPath
    try {
        const result = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: 'UniAnki: 正在导入 .apkg 牌组包…',
            },
            () => gatewayClient().anki.importApkg({ filePath }),
        )
        refreshAllViews()
        void vscode.window.showInformationMessage(
            `UniAnki：已导入 .apkg（发现 ${result.notesFound} 条笔记，新增 ${result.notesAdded} 笔记 / 更新 ${result.notesUpdated} 笔记 / 新增 ${result.cardsAdded} 张卡片；当前总计 ${result.totalNotes} 笔记 / ${result.totalCards} 卡片）。`,
        )
    } catch (err) {
        void vscode.window.showWarningMessage(`UniAnki 导入 .apkg 失败：${gatewayErrorMessage(err)}`)
    }
}

async function exportApkgCommand(node?: DeckNode | { deck?: { id: string; name: string } }): Promise<void> {
    let deckId: string | undefined
    let deckName: string | undefined
    try {
        const decks = await gatewayClient().anki.listDecks()
        if (node && 'deck' in node && node.deck?.name) {
            const matched = decks.find((d) => d.id === node.deck!.id || d.name === node.deck!.name)
            if (matched) {
                deckId = matched.id
                deckName = matched.name
            }
        }
        if (!deckId && decks.length > 0) {
            const sorted = [...decks].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
            type ExportDeckPick = vscode.QuickPickItem & { deckId?: string; deckName?: string }
            const items: ExportDeckPick[] = [
                {
                    label: '$(layers) 全部牌组',
                    description: `导出当前 Vault 全部 ${decks.length} 个牌组`,
                },
                ...sorted.map((d): ExportDeckPick => ({
                    label: d.name,
                    description: `共 ${d.totalCount} 张卡`,
                    deckId: d.id,
                    deckName: d.name,
                })),
            ]
            const picked = await vscode.window.showQuickPick(items, {
                title: 'UniAnki: 选择要导出的牌组',
                placeHolder: '选择单个牌组或导出全部牌组',
            })
            if (!picked) return
            deckId = picked.deckId
            deckName = picked.deckName
        }
    } catch (err) {
        void vscode.window.showWarningMessage(gatewayErrorMessage(err))
        return
    }

    const defaultFileName = deckName
        ? `${deckName.replace(/::/g, '-').replace(/[^\w\u4e00-\u9fff.-]+/g, '_')}.apkg`
        : 'unianki-export.apkg'
    const outInput = await vscode.window.showInputBox({
        title: 'UniAnki: 导出 .apkg 至交付产物区',
        prompt: '输入交付产物区（productRoot）内的相对文件名（留空使用默认文件名）',
        value: defaultFileName,
        placeHolder: 'unianki-export.apkg 或 exports/deck.apkg',
        validateInput: val => {
            const trimmed = val.trim()
            if (!trimmed) return undefined
            if (trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.includes('..')) {
                return '请输入交付产物区内的相对路径，不允许绝对路径或 ..'
            }
            return undefined
        },
    })
    if (outInput === undefined) return
    const outPath = outInput.trim() || undefined

    try {
        const result = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: 'UniAnki: 正在导出 .apkg 至交付产物区…',
            },
            () =>
                gatewayClient().anki.exportApkg({
                    deckId,
                    outPath,
                    includeScheduling: true,
                    includeMedia: true,
                }),
        )
        const sizeKb = (result.sizeBytes / 1024).toFixed(1)
        void vscode.window.showInformationMessage(
            `UniAnki：已导出 .apkg 至 ${result.outPath}（${sizeKb} KB）。`,
        )
    } catch (err) {
        void vscode.window.showWarningMessage(`UniAnki 导出 .apkg 失败：${gatewayErrorMessage(err)}`)
    }
}

async function backendInfoCommand(): Promise<void> {
    try {
        const info = await gatewayClient().anki.backendInfo()
        const engineLabel = `${info.engine}${info.ankiVersion ? ` (v${info.ankiVersion})` : ''}`
        const fsrsLabel = info.fsrsEnabled ? 'FSRS 已启用' : 'FSRS 未启用'
        const countsLabel = `牌组 ${info.deckCount} / 笔记 ${info.noteCount} / 卡片 ${info.cardCount}`
        const colLabel = info.collectionPath ?? '(无)'
        const action = await vscode.window.showInformationMessage(
            `UniAnki 引擎状态：${engineLabel} | ${fsrsLabel} | ${countsLabel} | Collection: ${colLabel}`,
            ...(info.collectionPath ? ['复制集合路径'] : []),
        )
        if (action === '复制集合路径' && info.collectionPath) {
            await vscode.env.clipboard.writeText(info.collectionPath)
        }
    } catch (err) {
        void vscode.window.showWarningMessage(`UniAnki 获取引擎状态失败：${gatewayErrorMessage(err)}`)
    }
}

async function setServerUrlCommand(): Promise<void> {
    const current = serverUrlFromConfig()
    const value = await vscode.window.showInputBox({
        prompt: 'UniGateway 地址（POST /rpc + WS /ws）',
        value: current,
        placeHolder: 'auto 或 http://127.0.0.1:47290',
        validateInput: val => {
            const trimmed = val.trim()
            if (!trimmed || trimmed === 'auto') return undefined
            if (!/^https?:\/\/.+/i.test(trimmed)) return '格式：http://host:port 或 auto'
            return undefined
        },
    })
    if (!value || value.trim() === current) return
    await vscode.workspace.getConfiguration('unianki').update('serverUrl', value.trim(), vscode.ConfigurationTarget.Global)
}

/**
 * 挂载 / 切换 UniAnki 工作目录（统一双选项逻辑）：
 * - 已安装 UniStorage（union.unistorage / union.unimaterials）：提供「挂载 UniStorage 受管文件夹」与「挂载外部文件夹」
 * - 未安装 UniStorage：仅提供「挂载外部文件夹」（不给出第一个选项）
 */
async function selectWorkingDirCommand(available?: () => Promise<boolean>): Promise<void> {
    const hasUniStorage = available ? await available() : isUniStorageInstalled(id => vscode.extensions.getExtension(id))
    const modeItems = buildFolderMountModeItems(hasUniStorage)
    const pickedMode = await vscode.window.showQuickPick<FolderMountModeItem>(modeItems, {
        title: 'UniAnki: 挂载 / 切换工作目录',
        placeHolder: '选择挂载工作目录的方式',
        matchOnDescription: true,
        matchOnDetail: true,
    })
    if (!pickedMode) return

    let targetPath: string | undefined
    if (pickedMode.mode === 'unistorage') {
        const client = gatewayClient()
        const [mountsRes, zonesRes] = await Promise.allSettled([
            client.storage.mounts.list({ role: 'workspace' }),
            client.storage.zones.list({ space: 'workspace' }),
        ])
        if (mountsRes.status === 'rejected' && zonesRes.status === 'rejected') {
            void vscode.window.showErrorMessage(
                `UniAnki 获取 UniStorage 受管文件夹失败：${gatewayErrorMessage(mountsRes.reason)}`,
            )
            return
        }
        const mounts = mountsRes.status === 'fulfilled' ? mountsRes.value.mounts : []
        const zones = zonesRes.status === 'fulfilled' ? zonesRes.value.zones : []
        const workspaceRoot = zonesRes.status === 'fulfilled' ? zonesRes.value.roots?.workspaceRoot : undefined

        const folderItems = buildUniStorageFolderItems({ mounts, zones, workspaceRoot })
        if (folderItems.length === 0) {
            void vscode.window.showInformationMessage(
                'UniAnki：未在 UniStorage 中找到可用的受管工作区文件夹，可改用「挂载外部文件夹」。',
            )
            return
        }
        const selected = await vscode.window.showQuickPick<UniStorageFolderPickItem>(folderItems, {
            title: 'UniAnki: 挂载 UniStorage 受管文件夹',
            placeHolder: '选择要挂载为 UniAnki 工作目录的 UniStorage 受管文件夹',
            matchOnDescription: true,
            matchOnDetail: true,
        })
        if (!selected) return
        targetPath = selected.absPath
    } else {
        const uris = await vscode.window.showOpenDialog({
            canSelectFolders: true,
            canSelectFiles: false,
            canSelectMany: false,
            openLabel: '挂载此外部文件夹',
        })
        if (!uris || uris.length === 0) return
        targetPath = uris[0].fsPath
        const registerPayload = buildExternalMountRegisterPayload(targetPath, 'unianki')
        await gatewayClient()
            .call('storage', 'mounts.add', registerPayload)
            .catch(() => null)
    }

    if (!targetPath) return
    await vscode.workspace.getConfiguration('unianki').update('workingDir', targetPath, vscode.ConfigurationTarget.Global)
    templatesViewRef?.refresh()
    void vscode.window.showInformationMessage(`UniAnki：已挂载工作目录「${targetPath}」。`)
}

async function importFromUniditCommand(): Promise<void> {
    try {
        const types = await listUniditTypes()
        if (types.length === 0) {
            void vscode.window.showInformationMessage('UniAnki：当前 Vault 中未发现 UniDit 标准型 (.ud)。')
            return
        }
        const picked = await vscode.window.showQuickPick(
            types.map((t) => ({
                label: t.name,
                description: t.fieldCount !== undefined ? `${t.fieldCount} 字段` : '',
                detail: t.description,
                typeId: t.id,
            })),
            {
                title: 'UniAnki: 从 UniDit 标准型投影 (.ud -> .uat)',
                placeHolder: '选择要投影为 UniAnki 模板 (.uat) 的 UniDit 标准型',
            },
        )
        if (!picked) return
        const res = await projectUniditToUat(picked.typeId)
        templatesViewRef?.refresh()
        void BrowserPanel.current?.reload()
        void vscode.window.showInformationMessage(
            `UniAnki：已将 UniDit 标准型「${picked.label}」投影为模板 (.uat)。`,
        )
        if (res.artifact?.id) {
            await TemplateStudioPanel.open({ kind: 'uat', id: res.artifact.id })
        }
    } catch (err) {
        void vscode.window.showWarningMessage(`从 UniDit 投影失败：${gatewayErrorMessage(err)}`)
    }
}

async function openTemplateSourceCommand(node?: TemplateTreeNode): Promise<void> {
    if (!node || node.kind === 'group') return
    const filePath = node.artifact.filePath
    if (!filePath) {
        void vscode.window.showInformationMessage(
            `UniAnki：「${node.artifact.name}」尚未落盘为独立源文件，请先在编辑页中保存。`,
        )
        return
    }
    try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath))
        await vscode.window.showTextDocument(doc, { preview: false })
    } catch (err) {
        void vscode.window.showWarningMessage(`打开源文件失败：${(err as Error).message}`)
    }
}

async function extractTemplateToUniditCommand(node?: TemplateTreeNode): Promise<void> {
    if (!node || node.kind !== 'uat') return
    const filePath = node.artifact.filePath
    if (!filePath) {
        void vscode.window.showWarningMessage(
            `UniAnki：模板「${node.artifact.name}」尚未落盘为 .uat 文件，请先在编辑页中保存后再提取。`,
        )
        return
    }
    try {
        const res = await extractUatToUnidit(filePath)
        const label = res.name || res.typeId || res.filePath || '.ud'
        void vscode.window.showInformationMessage(`UniAnki：已提取为 UniDit 标准型「${label}」。`)
    } catch (err) {
        void vscode.window.showWarningMessage(`提取为 UniDit 标准型失败：${gatewayErrorMessage(err)}`)
    }
}

async function deleteTemplateOrPresetCommand(node?: TemplateTreeNode): Promise<void> {
    if (!node || node.kind === 'group') return
    if (node.kind === 'uat' && (node.artifact.builtin || isBuiltinModelId(node.artifact.id))) {
        void vscode.window.showWarningMessage(`UniAnki：内置模板「${node.artifact.name}」不可删除。`)
        return
    }
    if (node.kind === 'uap' && node.artifact.builtin) {
        void vscode.window.showWarningMessage(`UniAnki：默认预设「${node.artifact.name}」不可删除。`)
        return
    }
    const kindLabel = node.kind === 'uat' ? '模板 (.uat)' : '预设 (.uap)'
    const confirmDel = await vscode.window.showWarningMessage(
        `确定删除${kindLabel}「${node.artifact.name}」？`,
        { modal: true },
        '删除',
    )
    if (confirmDel !== '删除') return
    try {
        await deleteArtifact(node.kind, node.artifact.id)
        templatesViewRef?.refresh()
        void BrowserPanel.current?.reload()
        void ReviewPanel.current?.reload()
        void TemplateStudioPanel.current?.reload()
        void vscode.window.showInformationMessage(`UniAnki：已删除${kindLabel}「${node.artifact.name}」。`)
    } catch (err) {
        void vscode.window.showWarningMessage(`删除失败：${gatewayErrorMessage(err)}`)
    }
}

// ---------- 激活入口 ----------

/** Both hosts use the same panels and Gateway. Only the owner registers VS Code contributions. */
export interface AnkiWorkbenchHost {
    registerTree<T extends object>(id: string, provider: vscode.TreeDataProvider<T>): void
    registerStrip(id: string, provider: CardStripViewProvider): void
    registerCommand<T>(id: string, run: (arg: T) => unknown): void
    addDisposable(disposable: vscode.Disposable): void
    hasStorage?: () => Promise<boolean>
    localOwnerToken?: (httpBase: string) => string | undefined
}

export function activate(context: vscode.ExtensionContext): void {
    const addDisposable = (d: vscode.Disposable) => { context.subscriptions.push(d) }
    mountAnkiWorkbench({
        addDisposable,
        registerTree: (id, provider) => addDisposable(vscode.window.createTreeView(id, {
            treeDataProvider: provider, showCollapseAll: id === 'unianki.decks',
        })),
        registerStrip: (id, provider) => addDisposable(vscode.window.registerWebviewViewProvider(id, provider, {
            webviewOptions: { retainContextWhenHidden: true },
        })),
        registerCommand: (id, handler) => addDisposable(vscode.commands.registerCommand(id, handler)),
    })
}

export function mountAnkiWorkbench(host: AnkiWorkbenchHost): void {
    bindLocalOwner(host.localOwnerToken)
    decksViewRef = new DecksView()
    templatesViewRef = new TemplatesTreeView()
    cardStripProviderRef = new CardStripViewProvider()
    host.registerTree('unianki.decks', decksViewRef)
    host.registerTree('unianki.templates', templatesViewRef)
    host.addDisposable(cardStripProviderRef)
    host.registerStrip(CardStripViewProvider.viewId, cardStripProviderRef)

    serverStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90)
    serverStatusItem.name = 'UniAnki Server'
    serverStatusItem.text = '$(layout) UniAnki'
    serverStatusItem.show()

    host.addDisposable(serverStatusItem)
    host.addDisposable(startCardsBroadcastWatcher())

    host.registerCommand('unianki.reviewDeck', (node?: NodeLike) => reviewDeckCommand(node))
    host.registerCommand('unianki.createDeck', () => createDeckCommand())
    host.registerCommand('unianki.createSubDeck', (node?: DeckNode) => createDeckCommand(node))
    host.registerCommand('unianki.deleteDeck', (node?: DeckNode) => deleteDeckCommand(node))
    host.registerCommand('unianki.createLecture', (node?: DeckNode) => createDeckCommand(node))
    host.registerCommand('unianki.deleteLecture', (node?: DeckNode) => deleteDeckCommand(node))
    host.registerCommand('unianki.newNote', (node?: DeckNode) => newNoteCommand(node))
    host.registerCommand('unianki.openBrowser', () => BrowserPanel.open())
    host.registerCommand('unianki.openEditMode', (node?: NodeLike) => openEditModeCommand(node))
    host.registerCommand('unianki.openStats', () => StatsPanel.open())
    host.registerCommand('unianki.openTemplateStudio', (opts?: OpenTemplateStudioOptions) =>
        TemplateStudioPanel.open(opts ?? { kind: 'uat' }),
    )
    host.registerCommand('unianki.manageTemplates', () =>
        TemplateStudioPanel.open({ kind: 'uat' }),
    )
    host.registerCommand('unianki.templates.create', () =>
        TemplateStudioPanel.open({ kind: 'uat', createNew: true }),
    )
    host.registerCommand('unianki.presets.create', () =>
        TemplateStudioPanel.open({ kind: 'uap', createNew: true }),
    )
    host.registerCommand('unianki.templates.importFromUnidit', () =>
        importFromUniditCommand(),
    )
    host.registerCommand('unianki.templates.refresh', () => {
        templatesViewRef?.refresh()
    })
    host.registerCommand('unianki.templates.openEditor', (node?: TemplateTreeNode) => {
        if (node && node.kind !== 'group') {
            return TemplateStudioPanel.open({ kind: node.kind, id: node.artifact.id })
        } else {
            return TemplateStudioPanel.open({ kind: 'uat' })
        }
    })
    host.registerCommand('unianki.templates.extractToUnidit', (node?: TemplateTreeNode) =>
        extractTemplateToUniditCommand(node),
    )
    host.registerCommand('unianki.templates.openSource', (node?: TemplateTreeNode) =>
        openTemplateSourceCommand(node),
    )
    host.registerCommand('unianki.templates.deleteItem', (node?: TemplateTreeNode) =>
        deleteTemplateOrPresetCommand(node),
    )
    host.registerCommand('unianki.focusCardStrip', () => vscode.commands.executeCommand('unianki.bottomCards.focus'))
    host.registerCommand('unianki.prevCard', () => CardStripHub.getInstance().stepCard(-1))
    host.registerCommand('unianki.nextCard', () => CardStripHub.getInstance().stepCard(1))
    host.registerCommand('unianki.inspectCardLineage', (arg?: string | LineageInspectTarget) => inspectCardLineage(arg))
    host.registerCommand('unianki.seedDemo', () => seedDemoCommand())
    host.registerCommand('unianki.importApkg', () => importApkgCommand())
    host.registerCommand('unianki.exportApkg', (node?: DeckNode) => exportApkgCommand(node))
    host.registerCommand('unianki.backendInfo', () => backendInfoCommand())
    host.registerCommand('unianki.refresh', () => {
        decksViewRef?.refresh()
        templatesViewRef?.refresh()
        if (!BrowserPanel.current) void cardStripProviderRef?.refreshFromGateway()
    })
    host.registerCommand('unianki.checkServer', () => refreshServerStatus())
    host.registerCommand('unianki.setServerUrl', () => setServerUrlCommand())
    host.registerCommand('unianki.selectWorkingDir', () => selectWorkingDirCommand(host.hasStorage))
    host.addDisposable(vscode.workspace.onDidChangeConfiguration(e => {
        if (
            e.affectsConfiguration('unianki.serverUrl') ||
            e.affectsConfiguration('unicards.serverUrl') ||
            e.affectsConfiguration('unimap.serverUrl')
        ) {
            resetGatewayClient()
            void refreshServerStatus(true)
        }
        if (e.affectsConfiguration('unianki.workingDir')) {
            templatesViewRef?.refresh()
        }
    }))
    host.addDisposable(new vscode.Disposable(() => {
        if (treeRefreshTimer) clearTimeout(treeRefreshTimer)
        treeRefreshTimer = null
        decksViewRef = null
        templatesViewRef = null
        cardStripProviderRef = null
        serverStatusItem = null
        BrowserPanel.current?.dispose()
        ReviewPanel.current?.dispose()
        TemplateStudioPanel.current?.dispose()
        StatsPanel.current?.dispose()
        CardStripHub.getInstance().reset()
        disposeLineageOutput()
        disposeGatewayClient()
    }))

    void refreshServerStatus(true)
}

export function deactivate(): void {
    disposeLineageOutput()
    // 无本地状态需要落盘：全部数据在 UniGateway 侧
}
