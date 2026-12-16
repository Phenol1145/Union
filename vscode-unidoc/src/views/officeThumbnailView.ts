/**
 * UniOffice 底部单行横向缩略图导航条（unidoc.bottomThumbnails）
 *
 * 居中跟随当前激活页/工作表/幻灯片/章节，提供相对位置计数器（current / total），
 * 支持点击直达、[ / ]（含中文【 / 】）及左右方向键翻页与滚轮横向滑动。
 */
import * as vscode from 'vscode'
import { OfficeSessionHub } from '../editor/officeSessionHub'
import { OfficeActiveSessionState } from './thumbnailModel'
import { createNonce } from './webviewNonce'

export class OfficeThumbnailViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
    public static readonly viewId = 'unidoc.bottomThumbnails'

    private view: vscode.WebviewView | undefined
    private readonly disposables: vscode.Disposable[] = []

    constructor() {
        const hub = OfficeSessionHub.getInstance()
        this.disposables.push(
            hub.onDidChangeSession((state) => {
                this.postSessionState(state)
            })
        )
    }

    public resolveWebviewView(webviewView: vscode.WebviewView): void {
        this.view = webviewView
        webviewView.webview.options = {
            enableScripts: true
        }
        const msgSub = webviewView.webview.onDidReceiveMessage(async (msg: unknown) => {
            if (!msg || typeof msg !== 'object') return
            const data = msg as { type?: string; index?: number; delta?: number }
            const hub = OfficeSessionHub.getInstance()
            switch (data.type) {
                case 'READY': {
                    this.postSessionState(hub.getActiveState())
                    break
                }
                case 'JUMP_THUMBNAIL': {
                    if (typeof data.index === 'number') {
                        await hub.jumpActiveThumbnail(data.index)
                    }
                    break
                }
                case 'STEP_THUMBNAIL': {
                    const delta = data.delta === -1 ? -1 : 1
                    await hub.stepActiveThumbnail(delta)
                    break
                }
            }
        })

        this.disposables.push(msgSub)
        webviewView.webview.html = this.getHtml(createNonce())
        webviewView.onDidDispose(() => {
            if (this.view === webviewView) {
                this.view = undefined
            }
        })
    }

    private postSessionState(state: OfficeActiveSessionState | null): void {
        if (!this.view) return
        void this.view.webview.postMessage({
            type: 'SESSION_STATE',
            state
        })
    }

    public dispose(): void {
        for (const d of this.disposables) d.dispose()
        this.disposables.length = 0
    }

    private getHtml(nonce: string): string {
        return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
        height: 100%;
        width: 100%;
        overflow: hidden;
        font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
        font-size: var(--vscode-font-size, 13px);
        color: var(--vscode-foreground);
        background: var(--vscode-panel-background, var(--vscode-editor-background));
    }
    body { display: flex; flex-direction: column; }
    .strip-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 4px 12px;
        flex-shrink: 0;
        min-height: 24px;
    }
    .header-left { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
    /* L1 */
    .doc-name {
        font-size: 13px;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 240px;
    }
    /* L2 */
    .kind-badge {
        font-size: 11px;
        letter-spacing: .04em;
        color: var(--vscode-descriptionForeground);
        white-space: nowrap;
    }
    .pos-counter {
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        color: var(--vscode-descriptionForeground);
        white-space: nowrap;
    }
    .strip-viewport {
        flex: 1;
        display: flex;
        flex-direction: row;
        flex-wrap: nowrap;
        align-items: center;
        overflow-x: auto;
        overflow-y: hidden;
        gap: 8px;
        padding: 4px 12px 8px;
        scroll-behavior: smooth;
    }
    .strip-viewport::-webkit-scrollbar { height: 6px; }
    .strip-viewport::-webkit-scrollbar-track { background: transparent; }
    .strip-viewport::-webkit-scrollbar-thumb { background: var(--vscode-scrollbarSlider-background); border-radius: 3px; }
    .strip-viewport::-webkit-scrollbar-thumb:hover { background: var(--vscode-scrollbarSlider-hoverBackground); }
    .empty-state {
        width: 100%;
        text-align: center;
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
    }
    .thumb-card {
        flex: 0 0 auto;
        width: 140px;
        height: 80px;
        border-radius: 4px;
        border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.25));
        background: var(--vscode-editor-background);
        padding: 8px;
        display: flex;
        flex-direction: column;
        gap: 4px;
        cursor: pointer;
        user-select: none;
        overflow: hidden;
    }
    .thumb-card:hover { background: var(--vscode-list-hoverBackground); }
    .thumb-card.active {
        border-color: var(--vscode-focusBorder);
        background: var(--vscode-list-inactiveSelectionBackground, var(--vscode-list-hoverBackground));
    }
    .card-top { display: flex; align-items: center; gap: 8px; }
    .card-badge {
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        color: var(--vscode-descriptionForeground);
        flex-shrink: 0;
    }
    .thumb-card.active .card-badge { color: var(--vscode-foreground); font-weight: 600; }
    .card-meta {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        margin-left: auto;
    }
    .card-title {
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .card-preview {
        font-size: 11px;
        line-height: 1.35;
        color: var(--vscode-descriptionForeground);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }
</style>
</head>
<body tabindex="0">
<div class="strip-header">
    <div class="header-left">
        <span class="doc-name" id="docName">缩略导航</span>
        <span class="kind-badge" id="kindBadge" style="display:none;"></span>
    </div>
    <span class="pos-counter" id="posCounter" title="[ / ] 翻页 · 点击跳转 · 滚轮横滑">0 / 0</span>
</div>
<div class="strip-viewport" id="stripViewport">
    <div class="empty-state">打开文档后显示缩略图</div>
</div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
let session = null;

function clampIndex(index, total) {
    if (!total || total <= 0) return 0;
    return Math.max(0, Math.min(total - 1, Math.trunc(index || 0)));
}

function formatRelativePosition(activeIndex, total) {
    if (!total || total <= 0) return '0 / 0';
    return (clampIndex(activeIndex, total) + 1) + ' / ' + total;
}

function computeCenteredScrollLeft(itemLeft, itemWidth, viewportWidth, scrollWidth) {
    if (!viewportWidth || viewportWidth <= 0) return 0;
    const maxScroll = Math.max(0, scrollWidth - viewportWidth);
    const target = itemLeft + itemWidth / 2 - viewportWidth / 2;
    return Math.max(0, Math.min(maxScroll, target));
}

function kindLabel(kind) {
    switch (kind) {
        case 'document': return '章节';
        case 'spreadsheet': return '工作表';
        case 'presentation': return '幻灯片';
        case 'unidoc': return '长文结构';
        default: return '';
    }
}

function centerActiveCard() {
    const viewport = document.getElementById('stripViewport');
    const activeCard = viewport.querySelector('.thumb-card.active');
    if (!activeCard) return;
    const targetLeft = computeCenteredScrollLeft(
        activeCard.offsetLeft,
        activeCard.offsetWidth,
        viewport.clientWidth,
        viewport.scrollWidth
    );
    viewport.scrollTo({ left: targetLeft, behavior: 'smooth' });
}

function render() {
    const docNameEl = document.getElementById('docName');
    const kindBadgeEl = document.getElementById('kindBadge');
    const posCounterEl = document.getElementById('posCounter');
    const viewport = document.getElementById('stripViewport');

    if (!session || session.kind === 'none') {
        docNameEl.textContent = '缩略导航';
        docNameEl.removeAttribute('title');
        kindBadgeEl.style.display = 'none';
        posCounterEl.textContent = '0 / 0';
        viewport.innerHTML = '<div class="empty-state">打开文档后显示缩略图</div>';
        return;
    }

    const thumbs = Array.isArray(session.thumbnails) ? session.thumbnails : [];
    const activeIdx = clampIndex(session.activeThumbnailIndex, thumbs.length);

    docNameEl.textContent = session.fileName || '未命名';
    docNameEl.title = session.filePath || session.fileName || '';
    const label = kindLabel(session.kind);
    if (label) {
        kindBadgeEl.textContent = label;
        kindBadgeEl.style.display = 'inline-block';
    } else {
        kindBadgeEl.style.display = 'none';
    }
    posCounterEl.textContent = formatRelativePosition(activeIdx, thumbs.length);

    if (thumbs.length === 0) {
        viewport.innerHTML = '<div class="empty-state">暂无缩略项</div>';
        return;
    }

    viewport.innerHTML = '';
    thumbs.forEach((entry, idx) => {
        const card = document.createElement('div');
        card.className = 'thumb-card kind-' + (entry.kind || 'page') + (idx === activeIdx ? ' active' : '');
        card.setAttribute('data-index', String(idx));
        card.title = entry.title || ('项 ' + (idx + 1));

        const top = document.createElement('div');
        top.className = 'card-top';
        const badge = document.createElement('span');
        badge.className = 'card-badge';
        badge.textContent = entry.badge || String(idx + 1);
        top.appendChild(badge);

        if (entry.meta) {
            const meta = document.createElement('span');
            meta.className = 'card-meta';
            meta.textContent = entry.meta;
            top.appendChild(meta);
        }

        const title = document.createElement('div');
        title.className = 'card-title';
        title.textContent = entry.title || ('项 ' + (idx + 1));

        const preview = document.createElement('div');
        preview.className = 'card-preview';
        preview.textContent = entry.preview || '';

        card.appendChild(top);
        card.appendChild(title);
        card.appendChild(preview);
        card.onclick = () => {
            vscode.postMessage({ type: 'JUMP_THUMBNAIL', index: idx });
        };
        viewport.appendChild(card);
    });

    requestAnimationFrame(centerActiveCard);
}

const stripViewport = document.getElementById('stripViewport');
stripViewport.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        stripViewport.scrollLeft += e.deltaY;
    }
}, { passive: false });

window.addEventListener('keydown', (e) => {
    const prev = e.key === '[' || e.key === '【' || (e.code === 'BracketLeft' && !e.shiftKey) || e.key === 'ArrowLeft';
    const next = e.key === ']' || e.key === '】' || (e.code === 'BracketRight' && !e.shiftKey) || e.key === 'ArrowRight';
    if (prev) {
        e.preventDefault();
        vscode.postMessage({ type: 'STEP_THUMBNAIL', delta: -1 });
    } else if (next) {
        e.preventDefault();
        vscode.postMessage({ type: 'STEP_THUMBNAIL', delta: 1 });
    }
});

window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || msg.type !== 'SESSION_STATE') return;
    session = msg.state;
    render();
});

render();
vscode.postMessage({ type: 'READY' });
</script>
</body>
</html>`
    }
}
