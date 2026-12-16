/**
 * UniOffice 侧边栏控制与格式面板（unidoc.toolbar）
 *
 * 承接从主编辑器顶部剥离的全部文件操作、模式切换、上下文格式工具与快捷翻页，
 * 释放主编辑区实现无干扰沉浸式写作、表格编辑与幻灯片创作。
 */
import * as vscode from 'vscode'
import { OfficeSessionHub } from '../editor/officeSessionHub'
import { OfficeActiveSessionState } from './thumbnailModel'
import { createNonce } from './webviewNonce'

export class OfficeToolbarViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
    public static readonly viewId = 'unidoc.toolbar'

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
            const data = msg as { type?: string; command?: string; payload?: Record<string, unknown>; delta?: number; kind?: string }
            const hub = OfficeSessionHub.getInstance()
            switch (data.type) {
                case 'READY': {
                    this.postSessionState(hub.getActiveState())
                    break
                }
                case 'COMMAND': {
                    if (typeof data.command === 'string' && data.command) {
                        await hub.dispatchCommand({ command: data.command, payload: data.payload })
                    }
                    break
                }
                case 'NAV_STEP': {
                    const delta = data.delta === -1 ? -1 : 1
                    await hub.stepActiveThumbnail(delta)
                    break
                }
                case 'CREATE_FILE': {
                    const cmdMap: Record<string, string> = {
                        word: 'unidoc.newWord',
                        sheet: 'unidoc.newSheet',
                        presentation: 'unidoc.newPresentation',
                        unidoc: 'unidoc.newDocument'
                    }
                    const targetCmd = data.kind ? cmdMap[data.kind] : undefined
                    if (targetCmd) {
                        await vscode.commands.executeCommand(targetCmd)
                    }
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
    body {
        font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
        font-size: var(--vscode-font-size, 13px);
        color: var(--vscode-foreground);
        background: var(--vscode-sideBar-background);
        padding: 12px;
    }
    #root { display: flex; flex-direction: column; gap: 16px; }
    .section { display: flex; flex-direction: column; gap: 8px; }
    /* L1：文件标题 */
    .file-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .file-name {
        flex: 1;
        min-width: 0;
        font-size: 14px;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .pill {
        flex-shrink: 0;
        font-size: 11px;
        padding: 0 6px;
        border-radius: 8px;
        background: var(--vscode-badge-background);
        color: var(--vscode-badge-foreground);
    }
    .sub-row {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
    }
    .dirty-dot {
        display: inline-flex;
        align-items: center;
        gap: 4px;
    }
    .dirty-dot::before {
        content: '';
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--vscode-focusBorder);
    }
    /* L2：分区标题 */
    .section-title {
        font-size: 11px;
        font-weight: 600;
        color: var(--vscode-descriptionForeground);
        letter-spacing: .04em;
        text-transform: uppercase;
    }
    /* L3：正文 / 次要信息 */
    .muted {
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .grid { display: grid; gap: 4px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .grid.g3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .grid.g4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    .span-all { grid-column: 1 / -1; }
    button.tool-btn {
        background: var(--vscode-button-secondaryBackground, transparent);
        color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
        border: 1px solid transparent;
        border-radius: 4px;
        padding: 4px 8px;
        font-size: 12px;
        font-family: inherit;
        cursor: pointer;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    button.tool-btn:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground, var(--vscode-toolbar-hoverBackground)); }
    button.tool-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
    button.tool-btn.primary {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        font-weight: 600;
    }
    button.tool-btn.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
    button.tool-btn.ghost { background: transparent; border-color: var(--vscode-widget-border, rgba(128,128,128,.3)); }
    button.tool-btn.ghost:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground); }
    button.tool-btn.active { border-color: var(--vscode-focusBorder); }
    button.tool-btn:disabled { opacity: .45; cursor: default; }
    .nav-strip { display: flex; align-items: center; gap: 4px; }
    .nav-counter {
        flex: 1;
        text-align: center;
        font-variant-numeric: tabular-nums;
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
    }
    .formula-box { display: flex; align-items: center; gap: 4px; }
    .cell-addr {
        min-width: 36px;
        text-align: center;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
    }
    input.formula-input {
        flex: 1;
        min-width: 0;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, transparent);
        border-radius: 4px;
        padding: 4px 8px;
        font-size: 12px;
        font-family: inherit;
        outline: none;
    }
    input.formula-input:focus { border-color: var(--vscode-focusBorder); }
</style>
</head>
<body>
<div id="root"></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
let session = null;
let lastSyncedCellKey = '';

function escapeHtml(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, (m) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[m]);
}

function sendCmd(command, payload) {
    vscode.postMessage({ type: 'COMMAND', command, payload });
}

function sendStep(delta) {
    vscode.postMessage({ type: 'NAV_STEP', delta });
}

function formatPos(activeIndex, total) {
    if (!total || total <= 0) return '0 / 0';
    const idx = Math.max(0, Math.min(total - 1, activeIndex || 0));
    return (idx + 1) + ' / ' + total;
}

function backendLabel(backend) {
    if (backend === 'libreoffice') return 'LibreOffice 后端';
    if (backend === 'native') return 'UniDoc 原生';
    return '轻量本地解析';
}

/** 按钮工厂：label 为短文本，tip 为完整说明（title tooltip） */
function btn(attrs, label, tip, cls, disabled) {
    return '<button class="tool-btn' + (cls ? ' ' + cls : '') + '" ' + attrs +
        (tip ? ' title="' + escapeHtml(tip) + '"' : '') + (disabled ? ' disabled' : '') + '>' + label + '</button>';
}

function section(title, body, titleTip) {
    return '<div class="section"><div class="section-title"' + (titleTip ? ' title="' + escapeHtml(titleTip) + '"' : '') + '>' +
        escapeHtml(title) + '</div>' + body + '</div>';
}

function render() {
    const root = document.getElementById('root');
    if (!session || session.kind === 'none') {
        root.innerHTML = [
            '<div class="section">',
            '  <div class="muted" title="支持 .docx / .xlsx / .csv / .pptx / .udoc / .md">打开文档后显示格式与导航工具</div>',
            '  ' + btn('data-create="word"', '新建 Word 文档', '新建 Word (.docx)', 'primary'),
            '  <div class="grid g3">',
            '    ' + btn('data-create="sheet"', '表格', '新建表格 (.xlsx/.csv)', 'ghost'),
            '    ' + btn('data-create="presentation"', '演示', '新建演示文稿 (.pptx)', 'ghost'),
            '    ' + btn('data-create="unidoc"', '长文', '新建长文 (.udoc)', 'ghost'),
            '  </div>',
            '</div>'
        ].join('');
        root.querySelectorAll('[data-create]').forEach((el) => {
            el.onclick = () => vscode.postMessage({ type: 'CREATE_FILE', kind: el.getAttribute('data-create') });
        });
        return;
    }

    const total = Array.isArray(session.thumbnails) ? session.thumbnails.length : 0;
    const isNative = session.kind === 'unidoc';
    const navUnit = session.kind === 'spreadsheet' ? '工作表' : (session.kind === 'presentation' ? '幻灯片' : '页/节');
    const modeToggleHtml = session.editable
        ? btn('id="toggleModeBtn"', session.editMode ? '编辑中' : '预览', session.editMode ? '点击切换为预览' : '点击开启页面编辑', 'ghost' + (session.editMode ? ' active' : ''))
        : btn('', '只读', '当前格式只读（请用 LibreOffice 编辑）', 'ghost', true);

    const fileActionsHtml = isNative
        ? [
            btn('data-cmd="save"', '保存', '保存 (Cmd+S)', 'primary'),
            btn('data-cmd="openBottomThumbnails"', '缩略视图', '打开底部缩略视图栏')
          ].join('')
        : [
            btn('data-cmd="save"', '保存', '保存 (Cmd+S)', 'primary span-all', !session.editable),
            btn('data-cmd="openInLibreOffice"', 'LibreOffice', '在 LibreOffice 桌面端打开'),
            btn('data-cmd="toggleLoPreview"', '高保真预览', 'LibreOffice 高保真预览'),
            btn('data-cmd="convertWithLibreOffice"', '转换格式', '使用 LibreOffice 转换格式'),
            btn('data-cmd="openBottomThumbnails"', '缩略视图', '打开底部缩略视图栏')
          ].join('');

    let contextHtml = '';
    if (session.kind === 'document') {
        const off = !session.editMode;
        const fmt = (action, label, tip) => btn('data-fmt="' + action + '"', label, tip, '', off);
        contextHtml = section('格式', [
            '<div class="grid g4">',
            fmt('bold', '<b>B</b>', '加粗'),
            fmt('italic', '<i>I</i>', '斜体'),
            fmt('underline', '<u>U</u>', '下划线'),
            fmt('strikeThrough', '<s>S</s>', '删除线'),
            fmt('h1', 'H1', '一级标题'),
            fmt('h2', 'H2', '二级标题'),
            fmt('h3', 'H3', '三级标题'),
            fmt('p', '正文', '正文段落'),
            fmt('insertUnorderedList', '无序', '无序列表'),
            fmt('insertOrderedList', '有序', '有序列表'),
            fmt('blockquote', '引用', '引用块'),
            fmt('code', '代码', '代码块'),
            fmt('insertTable', '表格', '插入 3x3 表格'),
            fmt('insertHorizontalRule', '分割线', '插入分割线'),
            fmt('undo', '撤销', '撤销'),
            fmt('redo', '重做', '重做'),
            fmt('removeFormat', '清除', '清除格式'),
            btn('data-cmd="excerptSelection" style="grid-column: span 3;"', '摘录到 Vault', '摘录选中内容至 Vault'),
            '</div>'
        ].join(''));
    } else if (session.kind === 'spreadsheet') {
        const cell = session.activeCell || { sheetIndex: 0, sheetName: 'Sheet1', row: 0, col: 0, address: 'A1', value: '' };
        const editOff = !session.editMode;
        const sheetOff = !session.editMode || session.isCsv;
        const delSheetOff = !session.editMode || session.isCsv || (session.sheetCount || 1) <= 1;
        contextHtml = section('单元格', [
            '<div class="formula-box">',
            '  <span class="cell-addr" id="cellAddr">' + escapeHtml(cell.address || 'A1') + '</span>',
            '  <input type="text" class="formula-input" id="formulaInput" value="' + escapeHtml(cell.value || '') + '"' + (editOff ? ' disabled' : '') + ' placeholder="回车提交" title="输入单元格内容，回车提交" />',
            '</div>',
            '<div class="grid g4">',
            btn('data-cmd="addRow"', '+ 行', '插入行', '', editOff),
            btn('data-cmd="deleteRow"', '- 行', '删除行', '', editOff),
            btn('data-cmd="addCol"', '+ 列', '插入列', '', editOff),
            btn('data-cmd="deleteCol"', '- 列', '删除列', '', editOff),
            '</div>',
            '<div class="grid g3">',
            btn('data-cmd="addSheet"', '+ 表', '新建工作表', '', sheetOff),
            btn('data-cmd="renameSheet"', '重命名', '重命名工作表', '', sheetOff),
            btn('data-cmd="deleteSheet"', '删除', '删除工作表', '', delSheetOff),
            '</div>',
            btn('data-cmd="exportSheetToDataset"', '转入数据集', '转入 Vault tables 数据集', 'ghost')
        ].join(''));
    } else if (session.kind === 'presentation') {
        const editOff = !session.editMode;
        contextHtml = section('幻灯片', [
            '<div class="muted" title="当前页">' + escapeHtml(session.slideTitle || '未命名幻灯片') + '</div>',
            '<div class="grid g3">',
            btn('data-cmd="addSlide"', '+ 新页', '新建幻灯片', '', editOff),
            btn('data-cmd="duplicateSlide"', '复制', '复制当前页', '', editOff),
            btn('data-cmd="deleteSlide"', '删除', '删除当前页', '', editOff),
            btn('data-cmd="addBullet"', '+ 要点', '添加要点', '', editOff),
            btn('data-cmd="moveSlideUp"', '上移', '上移一页', '', editOff),
            btn('data-cmd="moveSlideDown"', '下移', '下移一页', '', editOff),
            '</div>'
        ].join(''));
    } else if (session.kind === 'unidoc') {
        contextHtml = section('块 · ' + (session.docBlockCount || 0), [
            '<div class="grid">',
            btn('data-cmd="addHeading"', '+ 标题', '添加标题块'),
            btn('data-cmd="addParagraph"', '+ 正文', '添加正文块'),
            btn('data-cmd="insertLiveBlock"', '+ 活块', '插入活块'),
            btn('data-cmd="exportMarkdown"', '导出 MD', '导出 Markdown'),
            '</div>'
        ].join(''), '流式块数量');
    }

    const headerTip = (session.filePath || '') + '\\n' + backendLabel(session.backend);
    root.innerHTML = [
        '<div class="section">',
        '  <div class="file-row" title="' + escapeHtml(headerTip) + '">',
        '    <span class="file-name">' + escapeHtml(session.fileName) + '</span>',
        '    <span class="pill">' + escapeHtml((session.format || session.kind).toUpperCase()) + '</span>',
        '  </div>',
        '  <div class="sub-row">',
        '    ' + modeToggleHtml,
        (session.dirty ? '    <span class="dirty-dot" title="有未保存修改">未保存</span>' : ''),
        '  </div>',
        '</div>',
        section('文件', '<div class="grid">' + fileActionsHtml + '</div>'),
        section('导航', [
            '<div class="nav-strip">',
            btn('id="prevBtn"', '&lsaquo;', '上一' + navUnit + ' ([)', 'ghost', total <= 1),
            '<span class="nav-counter">' + formatPos(session.activeThumbnailIndex, total) + '</span>',
            btn('id="nextBtn"', '&rsaquo;', '下一' + navUnit + ' (])', 'ghost', total <= 1),
            '</div>'
        ].join(''), '[ / ] 快速切换'),
        contextHtml
    ].join('');

    const toggleModeBtn = document.getElementById('toggleModeBtn');
    if (toggleModeBtn) {
        toggleModeBtn.onclick = () => sendCmd('setEditMode', { editMode: !session.editMode });
    }
    const prevBtn = document.getElementById('prevBtn');
    if (prevBtn) prevBtn.onclick = () => sendStep(-1);
    const nextBtn = document.getElementById('nextBtn');
    if (nextBtn) nextBtn.onclick = () => sendStep(1);

    root.querySelectorAll('[data-cmd]').forEach((el) => {
        el.onclick = () => sendCmd(el.getAttribute('data-cmd'));
    });
    root.querySelectorAll('[data-fmt]').forEach((el) => {
        el.onmousedown = (e) => e.preventDefault();
        el.onclick = () => sendCmd('formatDoc', { action: el.getAttribute('data-fmt') });
    });

    const formulaInput = document.getElementById('formulaInput');
    if (formulaInput && session.activeCell) {
        lastSyncedCellKey = session.activeCell.sheetIndex + ':' + session.activeCell.row + ':' + session.activeCell.col;
        formulaInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                sendCmd('setCellValue', {
                    row: session.activeCell.row,
                    col: session.activeCell.col,
                    value: formulaInput.value
                });
            }
        });
        formulaInput.addEventListener('change', () => {
            sendCmd('setCellValue', {
                row: session.activeCell.row,
                col: session.activeCell.col,
                value: formulaInput.value
            });
        });
    }
}

window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || msg.type !== 'SESSION_STATE') return;
    const prevFormulaFocused = document.activeElement && document.activeElement.id === 'formulaInput';
    const nextCellKey = msg.state && msg.state.activeCell
        ? (msg.state.activeCell.sheetIndex + ':' + msg.state.activeCell.row + ':' + msg.state.activeCell.col)
        : '';
    session = msg.state;
    if (prevFormulaFocused && nextCellKey && nextCellKey === lastSyncedCellKey) {
        // 正在输入单元格公式时同格刷新不打断焦点
        const addrEl = document.getElementById('cellAddr');
        if (addrEl && session.activeCell) addrEl.textContent = session.activeCell.address;
        return;
    }
    render();
});

render();
vscode.postMessage({ type: 'READY' });
</script>
</body>
</html>`
    }
}
