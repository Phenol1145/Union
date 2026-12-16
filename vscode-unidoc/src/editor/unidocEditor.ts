import * as vscode from 'vscode'
import * as path from 'path'
import * as crypto from 'node:crypto'
import { UnidocDocument, LiveBlockType } from '../core/types'
import { parseDocument, serializeDocument } from '../core/document'
import { VaultManager } from '../core/vaultWatcher'
import { WILDCARD_DATASET_URI } from '../core/datasetEvents'
import { buildDatasetUri } from '../core/protocol'
import {
    OfficeActiveSessionState,
    OfficeToolbarCommand,
    buildUnidocLayout,
    clampThumbnailIndex
} from '../views/thumbnailModel'
import { OfficeSessionController, OfficeSessionHub } from './officeSessionHub'

export class UnidocEditorProvider implements vscode.CustomTextEditorProvider {
    public static readonly viewType = 'unidoc.editor'
    private static activeDocEmitter = new vscode.EventEmitter<UnidocDocument | null>()
    public static readonly onDidChangeActiveDoc = UnidocEditorProvider.activeDocEmitter.event
    private static currentActiveDoc: UnidocDocument | null = null
    private static currentActiveDocUri: string | null = null
    /** 当前活跃编辑器面板（供 unidoc.insertLiveBlock 命令向 Webview 投递 ADD_LIVE_BLOCK） */
    private static activeWebviewPanel: vscode.WebviewPanel | null = null

    constructor(private readonly context: vscode.ExtensionContext) {}

    public static register(context: vscode.ExtensionContext): vscode.Disposable {
        const provider = new UnidocEditorProvider(context)
        return vscode.window.registerCustomEditorProvider(UnidocEditorProvider.viewType, provider, {
            webviewOptions: {
                retainContextWhenHidden: true
            },
            supportsMultipleEditorsPerDocument: false
        })
    }

    public static getCurrentActiveDoc(): UnidocDocument | null {
        return this.currentActiveDoc
    }

    /** unidoc.insertLiveBlock 命令入口：向当前活跃的 Unidoc 编辑器插入活块引用 */
    public static async insertLiveBlockIntoActiveEditor(): Promise<void> {
        const panel = UnidocEditorProvider.activeWebviewPanel
        if (!panel) {
            vscode.window.showWarningMessage('当前未处于活跃的 UniDoc 编辑器中。')
            return
        }
        await UnidocEditorProvider.promptInsertLiveBlockInto(panel.webview)
    }

    public async resolveCustomTextEditor(
        document: vscode.TextDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken
    ): Promise<void> {
        webviewPanel.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.file(path.join(this.context.extensionPath, 'media')),
                vscode.Uri.file(path.join(this.context.extensionPath, 'out'))
            ]
        }

        const vaultRoot = VaultManager.getInstance().resolveVaultRoot(document.uri)
        const isMarkdown = document.fileName.endsWith('.md')
        const fileName = path.basename(document.fileName)
        const format = path.extname(document.fileName).replace(/^\./, '').toLowerCase() || 'udoc'
        const sessionId = `unidoc_${crypto.randomUUID()}`
        const hub = OfficeSessionHub.getInstance()

        let isUpdatingFromWebview = false
        let currentDoc = parseDocument(document.getText(), document.fileName)
        let sessionState: OfficeActiveSessionState = {
            sessionId,
            filePath: document.uri.fsPath,
            fileName,
            kind: 'unidoc',
            format,
            backend: 'native',
            editable: true,
            editMode: true,
            dirty: document.isDirty,
            thumbnails: buildUnidocLayout(currentDoc).thumbnails,
            activeThumbnailIndex: 0,
            docBlockCount: currentDoc.blocks.length
        }

        const syncSessionState = (doc: UnidocDocument, patch?: Partial<OfficeActiveSessionState>) => {
            currentDoc = doc
            const layout = buildUnidocLayout(doc)
            sessionState = {
                ...sessionState,
                dirty: document.isDirty,
                thumbnails: layout.thumbnails,
                docBlockCount: doc.blocks.length,
                ...patch
            }
            sessionState.activeThumbnailIndex = clampThumbnailIndex(
                sessionState.activeThumbnailIndex,
                sessionState.thumbnails.length
            )
            hub.updateSessionState(sessionId, sessionState)
            return layout
        }

        const updateWebview = async () => {
            const raw = document.getText()
            const doc = parseDocument(raw, document.fileName)
            UnidocEditorProvider.currentActiveDoc = doc
            UnidocEditorProvider.currentActiveDocUri = document.uri.toString()
            UnidocEditorProvider.activeDocEmitter.fire(doc)

            for (const b of doc.blocks) {
                if (b.live && b.live.protocolUri) {
                    const snap = await VaultManager.getInstance().readDatasetSnapshot(vaultRoot, b.live.protocolUri)
                    if (snap) {
                        b.live.cachedSnapshot = snap
                    }
                }
            }

            const layout = syncSessionState(doc)
            webviewPanel.webview.postMessage({
                type: 'SET_DOCUMENT',
                document: doc,
                isMarkdown,
                blockThumbIndices: layout.blockThumbIndices
            })
        }

        const controller: OfficeSessionController = {
            sessionId,
            getState: () => sessionState,
            executeCommand: async (cmd: OfficeToolbarCommand) => {
                switch (cmd.command) {
                    case 'save': {
                        await document.save()
                        syncSessionState(currentDoc, { dirty: document.isDirty })
                        break
                    }
                    case 'insertLiveBlock': {
                        await UnidocEditorProvider.promptInsertLiveBlockInto(webviewPanel.webview)
                        break
                    }
                    case 'exportMarkdown': {
                        await vscode.commands.executeCommand('unidoc.exportMarkdown')
                        break
                    }
                    case 'openBottomThumbnails': {
                        await vscode.commands.executeCommand('unidoc.openBottomThumbnails')
                        break
                    }
                    case 'addHeading':
                    case 'addParagraph': {
                        webviewPanel.webview.postMessage({
                            type: 'HOST_COMMAND',
                            command: cmd.command,
                            payload: cmd.payload
                        })
                        break
                    }
                    case 'setEditMode': {
                        syncSessionState(currentDoc, { editMode: Boolean(cmd.payload?.editMode ?? true) })
                        break
                    }
                }
            },
            jumpToThumbnail: (index: number) => {
                const target = clampThumbnailIndex(index, sessionState.thumbnails.length)
                syncSessionState(currentDoc, { activeThumbnailIndex: target })
                webviewPanel.webview.postMessage({
                    type: 'JUMP_TO_THUMBNAIL',
                    index: target
                })
            }
        }

        UnidocEditorProvider.activeWebviewPanel = webviewPanel
        hub.registerSession(controller)

        const changeDocumentSubscription = vscode.workspace.onDidChangeTextDocument((e) => {
            if (e.document.uri.toString() === document.uri.toString()) {
                if (!isUpdatingFromWebview) {
                    void updateWebview()
                }
            }
        })

        const saveDocumentSubscription = vscode.workspace.onDidSaveTextDocument((saved) => {
            if (saved.uri.toString() === document.uri.toString()) {
                syncSessionState(currentDoc, { dirty: false })
            }
        })

        const viewStateSubscription = webviewPanel.onDidChangeViewState((e) => {
            if (e.webviewPanel.active) {
                UnidocEditorProvider.activeWebviewPanel = e.webviewPanel
                const doc = parseDocument(document.getText(), document.fileName)
                UnidocEditorProvider.currentActiveDoc = doc
                UnidocEditorProvider.currentActiveDocUri = document.uri.toString()
                UnidocEditorProvider.activeDocEmitter.fire(doc)
                syncSessionState(doc)
                hub.setActiveSession(sessionId)
            }
        })

        const datasetSubscription = VaultManager.getInstance().onDidChangeDataset(async (e) => {
            const vm = VaultManager.getInstance()
            if (e.uri === WILDCARD_DATASET_URI) {
                const doc = parseDocument(document.getText(), document.fileName)
                const seen = new Set<string>()
                for (const b of doc.blocks) {
                    const liveUri = b.live?.protocolUri
                    if (!liveUri || seen.has(liveUri)) continue
                    seen.add(liveUri)
                    const snap = await vm.readDatasetSnapshot(vaultRoot, liveUri)
                    webviewPanel.webview.postMessage({
                        type: 'DATASET_CHANGED',
                        uri: liveUri,
                        snapshot: snap
                    })
                }
                return
            }

            const snap = await vm.readDatasetSnapshot(vaultRoot, e.uri)
            webviewPanel.webview.postMessage({
                type: 'DATASET_CHANGED',
                uri: e.uri,
                snapshot: snap
            })
        })

        webviewPanel.webview.onDidReceiveMessage(async (message: Record<string, unknown>) => {
            switch (message.type) {
                case 'READY': {
                    await updateWebview()
                    break
                }
                case 'UPDATE_DOCUMENT': {
                    const updatedDoc = message.document as UnidocDocument
                    UnidocEditorProvider.currentActiveDoc = updatedDoc
                    UnidocEditorProvider.currentActiveDocUri = document.uri.toString()
                    UnidocEditorProvider.activeDocEmitter.fire(updatedDoc)

                    isUpdatingFromWebview = true
                    const newText = serializeDocument(updatedDoc, isMarkdown ? 'markdown' : 'json')

                    const edit = new vscode.WorkspaceEdit()
                    const fullRange = new vscode.Range(
                        document.positionAt(0),
                        document.positionAt(document.getText().length)
                    )
                    edit.replace(document.uri, fullRange, newText)
                    await vscode.workspace.applyEdit(edit)
                    isUpdatingFromWebview = false
                    const layout = syncSessionState(updatedDoc, { dirty: document.isDirty })
                    webviewPanel.webview.postMessage({
                        type: 'THUMB_INDICES_UPDATED',
                        blockThumbIndices: layout.blockThumbIndices
                    })
                    break
                }
                case 'WRITE_BACK_DATASET': {
                    const protocolUri = String(message.protocolUri ?? '')
                    const data = message.data
                    const ok = await VaultManager.getInstance().writeDatasetSnapshot(vaultRoot, protocolUri, data)
                    if (ok) {
                        vscode.window.setStatusBarMessage(`$(check) UniDoc 活块数据已写回数据集 [${protocolUri}]`, 3000)
                    }
                    break
                }
                case 'INSERT_BLOCK_PROMPT': {
                    await UnidocEditorProvider.promptInsertLiveBlockInto(webviewPanel.webview)
                    break
                }
                case 'SESSION_STATE_SYNC': {
                    const patch = (message.patch ?? {}) as Partial<OfficeActiveSessionState>
                    syncSessionState(currentDoc, patch)
                    break
                }
                case 'NAV_STEP': {
                    const delta = message.delta === -1 ? -1 : 1
                    await hub.stepActiveThumbnail(delta)
                    break
                }
                case 'NOTIFY': {
                    if (typeof message.text === 'string' && message.text) {
                        vscode.window.showInformationMessage(message.text)
                    }
                    break
                }
            }
        })
        webviewPanel.webview.html = this.getHtmlForWebview(webviewPanel.webview)

        webviewPanel.onDidDispose(() => {
            changeDocumentSubscription.dispose()
            saveDocumentSubscription.dispose()
            viewStateSubscription.dispose()
            datasetSubscription.dispose()
            hub.unregisterSession(sessionId)
            if (UnidocEditorProvider.activeWebviewPanel === webviewPanel) {
                UnidocEditorProvider.activeWebviewPanel = null
            }
            if (UnidocEditorProvider.currentActiveDocUri === document.uri.toString()) {
                UnidocEditorProvider.currentActiveDoc = null
                UnidocEditorProvider.currentActiveDocUri = null
                UnidocEditorProvider.activeDocEmitter.fire(null)
            }
        })
    }

    /** 交互式插入活块：选择类别 → 输入实体 ID → 向 Webview 投递 ADD_LIVE_BLOCK */
    private static async promptInsertLiveBlockInto(webview: vscode.Webview) {
        const categories: { label: string; detail: string; category: string }[] = [
            { label: '多维表格 (Table)', detail: '嵌入同 Vault 多维数据集表格', category: 'tables' },
            { label: '知识图谱 (Graph)', detail: '嵌入关系网络或思维导图节点图谱', category: 'graphs' },
            { label: '代码切片 (Code Slice)', detail: '嵌入代码仓库切片与行区间', category: 'code' },
            { label: '文献摘录 (Literature)', detail: '嵌入学术文献与研报引用卡片', category: 'literature' }
        ]

        const picked = await vscode.window.showQuickPick(categories, {
            placeHolder: '选择要嵌入的正文活块类型'
        })
        if (!picked) return

        const id = await vscode.window.showInputBox({
            prompt: `请输入目标 ${picked.category} 的实体 ID (例如 sales_q3 或 main_engine)`,
            placeHolder: 'dataset_id'
        })
        if (!id) return

        const uri = buildDatasetUri(picked.category as any, id)
        const liveType: LiveBlockType =
            picked.category === 'tables'
                ? 'live-table'
                : picked.category === 'graphs'
                ? 'live-graph'
                : picked.category === 'code'
                ? 'live-code'
                : 'live-literature'

        webview.postMessage({
            type: 'ADD_LIVE_BLOCK',
            block: {
                id: 'blk_' + Math.random().toString(36).substring(2, 9),
                type: liveType,
                content: '',
                meta: { caption: `${picked.label} - ${id}` },
                live: {
                    protocolUri: uri,
                    category: picked.category,
                    targetId: id,
                    bidirectional: true,
                    lastSyncMs: Date.now()
                }
            }
        })
    }

    private getHtmlForWebview(_webview: vscode.Webview): string {
        const nonce = crypto.randomBytes(16).toString('base64').replace(/[^A-Za-z0-9]/g, '')
        return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src 'self'; img-src data: https:;">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>UniDoc Editor</title>
    <style>
        :root {
            --bg-canvas: var(--vscode-editor-background);
            --fg-text: var(--vscode-editor-foreground);
            --fg-muted: var(--vscode-descriptionForeground);
            --card-bg: var(--vscode-editorWidget-background, transparent);
            --border-color: var(--vscode-widget-border, rgba(128, 128, 128, 0.25));
            --accent: var(--vscode-focusBorder);
        }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
            font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
            font-size: var(--vscode-font-size, 13px);
            background-color: var(--bg-canvas);
            color: var(--fg-text);
            line-height: 1.6;
            padding: 24px 32px;
        }
        .doc-canvas {
            max-width: 820px;
            margin: 0 auto;
        }
        .doc-title-input {
            font-size: 24px;
            font-weight: 600;
            background: transparent;
            border: none;
            color: var(--fg-text);
            outline: none;
            width: 100%;
            padding-bottom: 8px;
            margin-bottom: 24px;
        }
        .blocks-container {
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .block-card {
            position: relative;
            border: 1px solid transparent;
            border-radius: 4px;
            padding: 8px 12px;
        }
        .block-card:hover, .block-card:focus-within {
            border-color: var(--border-color);
        }
        .block-meta-bar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-size: 11px;
            color: var(--fg-muted);
            letter-spacing: .04em;
            min-height: 18px;
            margin-bottom: 4px;
            opacity: 0;
        }
        .block-card:hover .block-meta-bar,
        .block-card:focus-within .block-meta-bar,
        .block-card.is-live .block-meta-bar {
            opacity: 1;
        }
        .block-badge {
            color: var(--fg-muted);
            font-weight: 600;
        }
        .prose-input {
            width: 100%;
            background: transparent;
            border: none;
            color: var(--fg-text);
            font-size: 14px;
            line-height: 1.7;
            resize: vertical;
            outline: none;
            font-family: inherit;
        }
        .heading-input {
            width: 100%;
            background: transparent;
            border: none;
            color: var(--fg-text);
            font-weight: 600;
            outline: none;
            font-family: inherit;
        }
        .h1 { font-size: 20px; }
        .h2 { font-size: 17px; }
        .h3 { font-size: 15px; }

        /* 活块样式（单层边框） */
        .live-embed-container {
            margin-top: 4px;
        }
        .live-table-grid {
            width: 100%;
            border-collapse: collapse;
            font-size: 13px;
        }
        .live-table-grid th, .live-table-grid td {
            border-bottom: 1px solid var(--border-color);
            padding: 4px 8px;
            text-align: left;
        }
        .live-table-grid th {
            color: var(--fg-muted);
            font-size: 11px;
            font-weight: 600;
            letter-spacing: .04em;
        }
        .live-table-grid td input {
            width: 100%;
            background: transparent;
            border: none;
            color: var(--fg-text);
            outline: none;
            font-family: inherit;
            font-size: 13px;
        }
        .live-code-box {
            background: var(--vscode-textCodeBlock-background, rgba(128, 128, 128, 0.1));
            border-radius: 4px;
            padding: 8px 12px;
            font-family: var(--vscode-editor-font-family, monospace);
            font-size: 12px;
            overflow-x: auto;
        }
        .live-lit-card {
            border-left: 2px solid var(--accent);
            padding: 4px 12px;
        }
        .live-lit-title {
            font-size: 14px;
            font-weight: 600;
        }
        .live-lit-meta {
            font-size: 12px;
            color: var(--fg-muted);
            margin-top: 4px;
        }
        .live-lit-tags {
            display: flex;
            gap: 4px;
            margin-top: 4px;
            flex-wrap: wrap;
        }
        .live-lit-tag {
            font-size: 11px;
            padding: 0 6px;
            border-radius: 8px;
            background: var(--vscode-badge-background);
            color: var(--vscode-badge-foreground);
        }
        .live-graph-box {
            padding: 8px 12px;
            border: 1px dashed var(--border-color);
            border-radius: 4px;
            font-size: 13px;
        }
        .live-graph-box .muted { color: var(--fg-muted); font-size: 12px; margin-left: 8px; }
        .del-btn {
            background: transparent;
            border: none;
            color: var(--fg-muted);
            cursor: pointer;
            font-size: 12px;
            font-family: inherit;
        }
        .del-btn:hover, .del-btn:focus-visible { color: var(--vscode-errorForeground); }
    </style>
</head>
<body>
    <div class="doc-canvas">
        <input type="text" id="docTitle" class="doc-title-input" value="UniDoc Document" />
        <main class="blocks-container" id="blocksContainer"></main>
    </div>

    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        let currentDoc = null;
        let blockThumbIndices = [];
        let activeThumbIdx = 0;

        function escapeHtml(str) {
            if (str === null || str === undefined) return '';
            return String(str).replace(/[&<>"']/g, function(m) {
                return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m] || m;
            });
        }

        function applyThumbIndices() {
            const cards = document.querySelectorAll('#blocksContainer .block-card');
            cards.forEach((card, idx) => {
                const thumbIdx = typeof blockThumbIndices[idx] === 'number' ? blockThumbIndices[idx] : idx;
                card.setAttribute('data-thumb-index', String(thumbIdx));
            });
        }

        window.addEventListener('message', event => {
            const msg = event.data;
            if (!msg) return;
            if (msg.type === 'SET_DOCUMENT') {
                currentDoc = msg.document;
                blockThumbIndices = Array.isArray(msg.blockThumbIndices) ? msg.blockThumbIndices : [];
                renderDocument(currentDoc);
            } else if (msg.type === 'THUMB_INDICES_UPDATED') {
                blockThumbIndices = Array.isArray(msg.blockThumbIndices) ? msg.blockThumbIndices : [];
                applyThumbIndices();
            } else if (msg.type === 'ADD_LIVE_BLOCK') {
                if (currentDoc) {
                    currentDoc.blocks.push(msg.block);
                    renderDocument(currentDoc);
                    emitDocUpdate();
                }
            } else if (msg.type === 'HOST_COMMAND') {
                if (!currentDoc) return;
                if (msg.command === 'addHeading') {
                    const level = (msg.payload && msg.payload.level) || 2;
                    currentDoc.blocks.push({
                        id: 'blk_' + Math.random().toString(36).substring(2, 9),
                        type: 'heading',
                        content: '新章节标题',
                        meta: { level }
                    });
                    renderDocument(currentDoc);
                    emitDocUpdate();
                } else if (msg.command === 'addParagraph') {
                    currentDoc.blocks.push({
                        id: 'blk_' + Math.random().toString(36).substring(2, 9),
                        type: 'paragraph',
                        content: ''
                    });
                    renderDocument(currentDoc);
                    emitDocUpdate();
                }
            } else if (msg.type === 'JUMP_TO_THUMBNAIL' && typeof msg.index === 'number') {
                activeThumbIdx = msg.index;
                const target = document.querySelector('#blocksContainer .block-card[data-thumb-index="' + msg.index + '"]');
                if (target) {
                    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            } else if (msg.type === 'DATASET_CHANGED') {
                if (currentDoc) {
                    const stripUri = (u) => String(u || '').split(/[?#]/)[0];
                    const targetBase = stripUri(msg.uri);
                    let changed = false;
                    for (const b of currentDoc.blocks) {
                        if (b.live && (b.live.protocolUri === msg.uri || stripUri(b.live.protocolUri) === targetBase)) {
                            b.live.cachedSnapshot = msg.snapshot;
                            changed = true;
                        }
                    }
                    if (changed) {
                        renderDocument(currentDoc);
                    }
                }
            }
        });

        document.getElementById('docTitle').addEventListener('input', (e) => {
            if (currentDoc) {
                currentDoc.title = e.target.value;
                emitDocUpdate();
            }
        });

        function emitDocUpdate() {
            if (currentDoc) {
                currentDoc.updatedAt = Date.now();
                vscode.postMessage({
                    type: 'UPDATE_DOCUMENT',
                    document: currentDoc
                });
            }
        }

        function renderDocument(doc) {
            document.getElementById('docTitle').value = doc.title || 'Untitled';
            const container = document.getElementById('blocksContainer');
            container.innerHTML = '';

            doc.blocks.forEach((block, index) => {
                const card = document.createElement('div');
                card.className = 'block-card';
                const thumbIdx = typeof blockThumbIndices[index] === 'number' ? blockThumbIndices[index] : index;
                card.setAttribute('data-thumb-index', String(thumbIdx));

                const metaBar = document.createElement('div');
                metaBar.className = 'block-meta-bar';

                const badge = document.createElement('span');
                badge.className = 'block-badge' + (block.type.startsWith('live-') ? ' live' : '');
                badge.innerText = blockTypeLabel(block);
                if (block.type.startsWith('live-')) card.classList.add('is-live');
                metaBar.appendChild(badge);

                const delBtn = document.createElement('button');
                delBtn.className = 'del-btn';
                delBtn.innerText = '删除';
                delBtn.title = '删除此块';
                delBtn.onclick = () => {
                    doc.blocks.splice(index, 1);
                    renderDocument(doc);
                    emitDocUpdate();
                };
                metaBar.appendChild(delBtn);
                card.appendChild(metaBar);

                if (block.type === 'heading') {
                    const input = document.createElement('input');
                    input.className = 'heading-input h' + (block.meta?.level || 1);
                    input.value = block.content || '';
                    input.placeholder = '输入标题内容...';
                    input.oninput = (e) => {
                        block.content = e.target.value;
                        emitDocUpdate();
                    };
                    card.appendChild(input);
                } else if (block.type.startsWith('live-')) {
                    renderLiveBlock(card, block);
                } else {
                    const textarea = document.createElement('textarea');
                    textarea.className = 'prose-input';
                    textarea.value = block.content || '';
                    textarea.placeholder = '输入正文长文内容 (支持 Markdown)...';
                    textarea.rows = Math.max(3, (block.content || '').split('\\n').length);
                    textarea.oninput = (e) => {
                        block.content = e.target.value;
                        emitDocUpdate();
                    };
                    card.appendChild(textarea);
                }

                card.addEventListener('focusin', () => {
                    const tIdx = parseInt(card.getAttribute('data-thumb-index') || '0', 10);
                    if (tIdx !== activeThumbIdx) {
                        activeThumbIdx = tIdx;
                        vscode.postMessage({ type: 'SESSION_STATE_SYNC', patch: { activeThumbnailIndex: tIdx } });
                    }
                });

                container.appendChild(card);
            });
        }

        const BLOCK_TYPE_LABELS = {
            heading: '标题',
            paragraph: '正文',
            'live-table': '活块 · 表格',
            'live-graph': '活块 · 图谱',
            'live-code': '活块 · 代码',
            'live-literature': '活块 · 文献'
        };

        function blockTypeLabel(block) {
            if (block.type === 'heading') return 'H' + ((block.meta && block.meta.level) || 1);
            return BLOCK_TYPE_LABELS[block.type] || String(block.type || '');
        }

        /** 文献卡片元信息：年份 · 期刊/会议 · 类型（最多 3 个 token；不展示作者） */
        function literatureMetaTokens(snap) {
            if (!snap || typeof snap !== 'object') return [];
            const venue = snap.venueShort || snap.venue || snap.journal || snap.conference || snap.publicationTitle || '';
            return [snap.year, venue, snap.itemType || snap.type]
                .map((v) => (v === null || v === undefined) ? '' : String(v).trim())
                .filter(Boolean)
                .slice(0, 3);
        }

        function renderLiveBlock(container, block) {
            const live = block.live || {};
            const wrap = document.createElement('div');
            wrap.className = 'live-embed-container';
            wrap.title = live.protocolUri || '';

            if (block.type === 'live-table') {
                const snap = live.cachedSnapshot || {
                    columns: ['ID', '项目名称', '指标状态', '数值'],
                    rows: [
                        ['1', '核心吞吐量', 'Normal', '12,500 ops/s'],
                        ['2', 'AST 双向映射时延', 'Optimal', '4.2 ms'],
                        ['3', 'Vault 活块同步成功率', 'Success', '100%']
                    ]
                };

                const tbl = document.createElement('table');
                tbl.className = 'live-table-grid';
                const thead = document.createElement('thead');
                const trH = document.createElement('tr');
                (snap.columns || []).forEach(col => {
                    const th = document.createElement('th');
                    th.innerText = col;
                    trH.appendChild(th);
                });
                thead.appendChild(trH);
                tbl.appendChild(thead);

                const tbody = document.createElement('tbody');
                (snap.rows || []).forEach((row, rIdx) => {
                    const tr = document.createElement('tr');
                    row.forEach((cell, cIdx) => {
                        const td = document.createElement('td');
                        const inp = document.createElement('input');
                        inp.value = cell;
                        inp.onchange = (e) => {
                            snap.rows[rIdx][cIdx] = e.target.value;
                            live.cachedSnapshot = snap;
                            emitDocUpdate();
                            vscode.postMessage({
                                type: 'WRITE_BACK_DATASET',
                                protocolUri: live.protocolUri,
                                data: snap
                            });
                        };
                        td.appendChild(inp);
                        tr.appendChild(td);
                    });
                    tbody.appendChild(tr);
                });
                tbl.appendChild(tbody);
                wrap.appendChild(tbl);
            } else if (block.type === 'live-literature') {
                const litCard = document.createElement('div');
                litCard.className = 'live-lit-card';
                const snap = (live.cachedSnapshot && typeof live.cachedSnapshot === 'object') ? live.cachedSnapshot : null;
                const safeTitle = escapeHtml((snap && snap.title) || block.meta?.caption || live.targetId || '未命名文献');
                const metaTokens = literatureMetaTokens(snap);
                const tags = (snap && Array.isArray(snap.tags)) ? snap.tags.map((t) => String((t && t.tag) || t)).filter(Boolean) : [];
                let html = '<div class="live-lit-title">' + safeTitle + '</div>';
                if (metaTokens.length) {
                    html += '<div class="live-lit-meta">' + metaTokens.map(escapeHtml).join(' · ') + '</div>';
                }
                if (tags.length) {
                    html += '<div class="live-lit-tags">' +
                        tags.slice(0, 3).map((t) => '<span class="live-lit-tag">' + escapeHtml(t) + '</span>').join('') +
                        (tags.length > 3 ? '<span class="live-lit-tag">+' + (tags.length - 3) + '</span>' : '') +
                        '</div>';
                }
                litCard.innerHTML = html;
                wrap.appendChild(litCard);
            } else if (block.type === 'live-code') {
                const codeBox = document.createElement('div');
                codeBox.className = 'live-code-box';
                const safeUri = escapeHtml(live.protocolUri || '');
                codeBox.innerHTML = '<pre><code>// Live Code Slice: ' + safeUri + '\\n' +
                    'export async function runEnginePipeline(): Promise&lt;void&gt; {\\n' +
                    '    console.log("UniDoc stream processing active");\\n' +
                    '}</code></pre>';
                wrap.appendChild(codeBox);
            } else {
                const graphBox = document.createElement('div');
                graphBox.className = 'live-graph-box';
                const safeTarget = escapeHtml(live.targetId || 'Graph Network');
                graphBox.innerHTML = '<strong>' + safeTarget + '</strong><span class="muted">图谱 · 双向同步</span>';
                wrap.appendChild(graphBox);
            }

            container.appendChild(wrap);
        }

        function isTextInput(el) {
            if (!el) return false;
            const tag = el.tagName;
            return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
        }

        window.addEventListener('keydown', (e) => {
            const prevBracket = e.key === '[' || e.key === '【' || (e.code === 'BracketLeft' && !e.shiftKey);
            const nextBracket = e.key === ']' || e.key === '】' || (e.code === 'BracketRight' && !e.shiftKey);
            if (e.altKey && (prevBracket || nextBracket)) {
                e.preventDefault();
                vscode.postMessage({ type: 'NAV_STEP', delta: prevBracket ? -1 : 1 });
                return;
            }
            if (e.key === 'Escape' && isTextInput(document.activeElement)) {
                document.activeElement.blur();
                return;
            }
            if (!isTextInput(document.activeElement) && !e.ctrlKey && !e.metaKey && !e.altKey) {
                if (prevBracket) {
                    e.preventDefault();
                    vscode.postMessage({ type: 'NAV_STEP', delta: -1 });
                } else if (nextBracket) {
                    e.preventDefault();
                    vscode.postMessage({ type: 'NAV_STEP', delta: 1 });
                }
            }
        });

        vscode.postMessage({ type: 'READY' });
    </script>
</body>
</html>`
    }
}
