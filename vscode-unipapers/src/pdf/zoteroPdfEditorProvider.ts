import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  AnnotationSyncService,
  PdfAnnotationRect,
  PdfAnnotationSession,
  viewItemToWebviewDto,
} from '../annotationSync';

interface PdfCustomDocument extends vscode.CustomDocument {
  readonly uri: vscode.Uri;
  readonly session: PdfAnnotationSession;
}

export interface PdfEditorCallbacks {
  onActiveSessionChanged: (session: PdfAnnotationSession | undefined) => void;
  onSessionAnnotationsChanged: (session: PdfAnnotationSession) => void;
  onExcerptToEditor: (params: {
    session: PdfAnnotationSession;
    quoteText: string;
    note?: string;
    page: number;
  }) => Promise<void>;
  onExportProduct: (session: PdfAnnotationSession) => Promise<void>;
}

interface PendingOpenOptions {
  materialId?: string;
  title?: string;
  page?: number;
}

export class ZoteroPdfEditorProvider
  implements vscode.CustomReadonlyEditorProvider<PdfCustomDocument>
{
  public static readonly viewType = 'unipapers.pdfViewer';

  private readonly pendingOpens = new Map<string, PendingOpenOptions>();
  private readonly pendingJumps = new Map<string, { page?: number; annotationKey?: string }>();
  private readonly outputChannel = vscode.window.createOutputChannel('UniPapers');
  private readonly webviewPanels = new Map<
    string,
    { panel: vscode.WebviewPanel; session: PdfAnnotationSession }
  >();
  private activeSession: PdfAnnotationSession | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly annotationSync: AnnotationSyncService,
    private readonly callbacks: PdfEditorCallbacks
  ) {}

  public getActiveSession(): PdfAnnotationSession | undefined {
    return this.activeSession;
  }

  public async openPdf(opts: {
    fsPath: string;
    materialId?: string;
    title?: string;
    page?: number;
  }): Promise<void> {
    const resolved = path.resolve(opts.fsPath);
    const fileUri = vscode.Uri.file(resolved);
    const docKey = fileUri.toString();

    const existing = this.webviewPanels.get(docKey);
    if (existing) {
      if (opts.materialId) {
        existing.session.materialId = opts.materialId;
      }
      if (opts.title) {
        existing.session.title = opts.title;
      }
      this.activeSession = existing.session;
      this.callbacks.onActiveSessionChanged(existing.session);
      existing.panel.reveal(vscode.ViewColumn.Active);
      if (opts.page !== undefined && opts.page > 0) {
        await existing.panel.webview.postMessage({
          type: 'jumpTo',
          page: opts.page,
        });
      }
      return;
    }

    this.pendingOpens.set(resolved, {
      materialId: opts.materialId,
      title: opts.title,
      page: opts.page,
    });

    await vscode.commands.executeCommand(
      'vscode.openWith',
      fileUri,
      ZoteroPdfEditorProvider.viewType
    );
  }

  public async openCustomDocument(uri: vscode.Uri): Promise<PdfCustomDocument> {
    const resolved = path.resolve(uri.fsPath);
    const pending = this.pendingOpens.get(resolved);
    this.pendingOpens.delete(resolved);

    const session: PdfAnnotationSession = {
      uriString: uri.toString(),
      fsPath: resolved,
      title: pending?.title || path.basename(resolved),
      materialId: pending?.materialId,
      synced: false,
      syncSource: 'local',
      annotations: [],
    };

    if (pending?.page !== undefined && pending.page > 0) {
      this.pendingJumps.set(uri.toString(), { page: pending.page });
    }

    return {
      uri,
      session,
      dispose: () => {},
    };
  }

  public async resolveCustomEditor(
    document: PdfCustomDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void> {
    const docKey = document.uri.toString();
    const session = document.session;
    this.webviewPanels.set(docKey, { panel: webviewPanel, session });

    const activateThisSession = () => {
      this.activeSession = session;
      this.callbacks.onActiveSessionChanged(session);
    };

    if (webviewPanel.active) {
      activateThisSession();
    } else if (!this.activeSession) {
      activateThisSession();
    }

    webviewPanel.onDidChangeViewState((ev) => {
      if (ev.webviewPanel.active) {
        activateThisSession();
      }
    });

    webviewPanel.onDidDispose(() => {
      this.webviewPanels.delete(docKey);
      this.pendingJumps.delete(docKey);
      if (this.activeSession?.uriString === docKey) {
        const nextActive = Array.from(this.webviewPanels.values()).find(
          (entry) => entry.panel.active
        ) ?? Array.from(this.webviewPanels.values())[0];
        this.activeSession = nextActive?.session;
        this.callbacks.onActiveSessionChanged(this.activeSession);
      }
    });

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    const pdfWorkerJsUri = webviewPanel.webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'pdfjs', 'pdf.worker.bundle.js')
    );
    const pdfViewerAppJsUri = webviewPanel.webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'pdfjs', 'pdfViewerApp.js')
    );
    const pdfCssUri = webviewPanel.webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'pdfjs', 'pdf_viewer.css')
    );
    const cMapUri = webviewPanel.webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'pdfjs', 'cmaps')
    );
    const standardFontsUri = webviewPanel.webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'pdfjs', 'standard_fonts')
    );

    webviewPanel.webview.html = this.buildViewerHtml(webviewPanel.webview, {
      pdfWorkerJsUri: pdfWorkerJsUri.toString(),
      pdfViewerAppJsUri: pdfViewerAppJsUri.toString(),
      pdfCssUri: pdfCssUri.toString(),
      paperTitle: session.title,
    });

    const sendPdfBytes = async () => {
      try {
        const buf = await fs.promises.readFile(session.fsPath);
        this.outputChannel.appendLine(
          `[INFO] Loaded PDF (${buf.length} bytes): ${session.fsPath}`
        );
        await webviewPanel.webview.postMessage({
          type: 'pdfBase64',
          base64: buf.toString('base64'),
          cMapUrl: cMapUri.toString() + '/',
          standardFontDataUrl: standardFontsUri.toString() + '/',
        });
      } catch (err) {
        const msg = (err as Error).message || String(err);
        this.outputChannel.appendLine(`[ERROR] Failed reading PDF file: ${msg}`);
        await webviewPanel.webview.postMessage({
          type: 'pdfReadError',
          message: msg,
        });
      }
    };

    const sendAnnotations = async () => {
      try {
        const loaded = await this.annotationSync.loadAnnotations(session);
        await webviewPanel.webview.postMessage({
          type: 'annotationsLoaded',
          synced: session.synced,
          syncSource: session.syncSource,
          materialId: session.materialId,
          annotations: loaded.map(viewItemToWebviewDto),
        });
        this.callbacks.onSessionAnnotationsChanged(session);
      } catch (err) {
        this.outputChannel.appendLine(
          `[WARN] Failed fetching annotations: ${(err as Error).message}`
        );
      }
    };

    webviewPanel.webview.onDidReceiveMessage(async (msg) => {
      try {
        switch (msg.type) {
          case 'webviewReady':
            await Promise.all([sendPdfBytes(), sendAnnotations()]);
            break;

          case 'pdfRendered': {
            session.pageCount = Number(msg.numPages) || undefined;
            this.callbacks.onSessionAnnotationsChanged(session);
            this.outputChannel.appendLine(
              `[INFO] Rendered PDF (${msg.numPages} pages): ${session.fsPath}`
            );
            const jump = this.pendingJumps.get(docKey);
            if (jump) {
              this.pendingJumps.delete(docKey);
              await webviewPanel.webview.postMessage({
                type: 'jumpTo',
                page: jump.page,
                annotationKey: jump.annotationKey,
              });
            }
            break;
          }

          case 'logError':
            this.outputChannel.appendLine(`[WEBVIEW ERROR] ${msg.message}`);
            break;

          case 'refreshAnnotations':
            await sendAnnotations();
            vscode.window.setStatusBarMessage('$(sync) 已刷新当前 PDF 批注', 2500);
            break;

          case 'createAnnotation': {
            const rects: PdfAnnotationRect[] = Array.isArray(msg.position?.rects)
              ? msg.position.rects
              : [];
            const pageIndex = Number(msg.position?.pageIndex ?? 0);
            try {
              const created = await this.annotationSync.createAnnotation(session, {
                quoteText: String(msg.annotationText || ''),
                note: String(msg.annotationComment || ''),
                color: String(msg.annotationColor || '#ffd400'),
                pageIndex,
                rects,
                sortIndex: String(msg.annotationSortIndex || ''),
              });
              await webviewPanel.webview.postMessage({
                type: 'annotationCreated',
                tempId: msg.tempId,
                synced: true,
                syncSource: session.syncSource,
                materialId: session.materialId,
                annotation: viewItemToWebviewDto(created),
              });
              this.callbacks.onSessionAnnotationsChanged(session);
              vscode.window.setStatusBarMessage('$(check) 高亮批注已同步写入 UniMaterials', 2500);
            } catch (err) {
              this.outputChannel.appendLine(
                `[WARN] Failed persisting annotation to UniDataEngine: ${(err as Error).message}`
              );
              await webviewPanel.webview.postMessage({
                type: 'annotationLocalOnly',
                tempId: msg.tempId,
              });
              vscode.window.setStatusBarMessage(
                '$(warning) UniGateway 服务暂不可达，批注仅保留在当前会话',
                4000
              );
            }
            break;
          }

          case 'updateAnnotation': {
            const key = String(msg.key || '');
            if (!key || key.startsWith('temp_') || key.startsWith('local_')) {
              return;
            }
            const updated = await this.annotationSync.updateAnnotation(session, key, {
              note: msg.annotationComment !== undefined ? String(msg.annotationComment) : undefined,
              color: msg.annotationColor !== undefined ? String(msg.annotationColor) : undefined,
            });
            await webviewPanel.webview.postMessage({
              type: 'annotationUpdated',
              oldKey: key,
              annotation: viewItemToWebviewDto(updated),
            });
            this.callbacks.onSessionAnnotationsChanged(session);
            vscode.window.setStatusBarMessage('$(check) 批注修改已同步', 2500);
            break;
          }

          case 'deleteAnnotation': {
            const key = String(msg.key || '');
            if (!key || key.startsWith('temp_') || key.startsWith('local_')) {
              return;
            }
            await this.annotationSync.deleteAnnotation(session, key);
            await webviewPanel.webview.postMessage({
              type: 'annotationDeleted',
              key,
            });
            this.callbacks.onSessionAnnotationsChanged(session);
            vscode.window.setStatusBarMessage('$(trash) 已删除高亮批注', 2500);
            break;
          }

          case 'quoteAnnotation':
            await this.callbacks.onExcerptToEditor({
              session,
              quoteText: String(msg.text || ''),
              note: String(msg.note || ''),
              page: Number(msg.pageLabel || 1),
            });
            break;

          case 'exportAnnotationsProduct':
            await this.callbacks.onExportProduct(session);
            break;
        }
      } catch (err) {
        vscode.window.showErrorMessage(`PDF 批注同步错误: ${(err as Error).message}`);
      }
    });
  }

  public async refreshSession(uriString?: string): Promise<void> {
    const entry = uriString
      ? this.webviewPanels.get(uriString)
      : this.activeSession
        ? this.webviewPanels.get(this.activeSession.uriString)
        : undefined;
    if (!entry) {
      return;
    }
    const loaded = await this.annotationSync.loadAnnotations(entry.session);
    await entry.panel.webview.postMessage({
      type: 'annotationsLoaded',
      synced: entry.session.synced,
      syncSource: entry.session.syncSource,
      materialId: entry.session.materialId,
      annotations: loaded.map(viewItemToWebviewDto),
    });
    this.callbacks.onSessionAnnotationsChanged(entry.session);
  }

  public async deleteAnnotationFromSession(
    session: PdfAnnotationSession,
    annotationId: string
  ): Promise<void> {
    await this.annotationSync.deleteAnnotation(session, annotationId);
    const entry = this.webviewPanels.get(session.uriString);
    if (entry) {
      await entry.panel.webview.postMessage({
        type: 'annotationDeleted',
        key: annotationId,
      });
    }
    this.callbacks.onSessionAnnotationsChanged(session);
  }

  public async jumpTo(
    documentUriOrPath: string,
    opts: { page?: number; annotationKey?: string }
  ): Promise<boolean> {
    let entry = this.webviewPanels.get(documentUriOrPath);
    if (!entry) {
      const normalized = path.resolve(documentUriOrPath);
      entry = Array.from(this.webviewPanels.values()).find(
        (item) => item.session.fsPath === normalized || item.session.materialId === documentUriOrPath
      );
    }
    if (!entry) {
      return false;
    }

    await entry.panel.webview.postMessage({
      type: 'jumpTo',
      page: opts.page,
      annotationKey: opts.annotationKey,
    });
    entry.panel.reveal(vscode.ViewColumn.Active);
    this.activeSession = entry.session;
    this.callbacks.onActiveSessionChanged(entry.session);
    return true;
  }

  private buildViewerHtml(
    webview: vscode.Webview,
    cfg: {
      pdfWorkerJsUri: string;
      pdfViewerAppJsUri: string;
      pdfCssUri: string;
      paperTitle: string;
    }
  ): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const escapedTitle = cfg.paperTitle
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    return /* html */ `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' ${webview.cspSource}; worker-src blob: ${webview.cspSource}; style-src 'unsafe-inline' ${webview.cspSource}; img-src data: blob: ${webview.cspSource}; font-src data: ${webview.cspSource}; connect-src data: blob: ${webview.cspSource};" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<link rel="stylesheet" href="${cfg.pdfCssUri}" />
<style>
  * {
    box-sizing: border-box;
  }
  body {
    margin: 0;
    padding: 0;
    overflow: hidden;
    background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
    color: var(--vscode-foreground);
    font-family: var(--vscode-font-family);
    display: flex;
    flex-direction: column;
    height: 100vh;
  }
  .topbar {
    min-height: 38px;
    background: var(--vscode-editorGroupHeader-tabsBackground, #1e1e1e);
    border-bottom: 1px solid var(--vscode-panel-border, #3c3c3c);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    padding: 4px 10px;
    gap: 6px 10px;
    z-index: 50;
    user-select: none;
  }
  .topbar-group {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
  }
  .topbar-title-group {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1 1 140px;
    min-width: 120px;
    overflow: hidden;
  }
  .doc-title {
    font-size: 13px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sync-badge {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .sync-badge::before {
    content: '';
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--vscode-testing-iconPassed, var(--vscode-charts-green));
  }
  .sync-badge.unsynced::before {
    background: var(--vscode-editorWarning-foreground, var(--vscode-charts-yellow));
  }
  .tb-sep {
    width: 1px;
    height: 16px;
    background: var(--vscode-panel-border, rgba(128,128,128,0.35));
    margin: 0 4px;
  }
  button.tb-btn {
    background: transparent;
    color: var(--vscode-foreground);
    border: 1px solid transparent;
    border-radius: 3px;
    padding: 2px 8px;
    font-size: 12px;
    cursor: pointer;
    height: 25px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }
  button.tb-btn:hover {
    background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.15));
  }
  button.tb-btn.primary-btn {
    background: var(--vscode-button-background, #0e639c);
    color: var(--vscode-button-foreground, #fff);
    border-color: transparent;
  }
  button.tb-btn.primary-btn:hover {
    background: var(--vscode-button-hoverBackground, #1177bb);
  }
  button.tb-btn.danger-btn {
    color: var(--vscode-errorForeground, #f48771);
  }
  input.page-input {
    width: 40px;
    text-align: center;
    height: 24px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, #555);
    border-radius: 3px;
    font-size: 12px;
  }
  .color-dot {
    width: 15px;
    height: 15px;
    border-radius: 50%;
    cursor: pointer;
    border: 2px solid transparent;
    display: inline-block;
    transition: transform 0.1s;
    flex-shrink: 0;
  }
  .color-dot.active, .color-dot:hover {
    transform: scale(1.2);
    border-color: var(--vscode-focusBorder, #ffffff);
  }

  .workspace {
    display: flex;
    flex: 1;
    overflow: hidden;
    position: relative;
  }
  .pdf-scroll {
    flex: 1;
    overflow: auto;
    padding: 18px 0 48px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
  }
  .pdf-page-shell {
    position: relative;
    background: #ffffff;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
    flex-shrink: 0;
  }
  .pdf-page-shell canvas {
    display: block;
  }
  .pdf-page-shell .textLayer {
    position: absolute;
    inset: 0;
    z-index: 4;
    opacity: 1;
  }
  .zot-ann-layer {
    position: absolute;
    inset: 0;
    z-index: 3;
    pointer-events: none;
  }
  .zot-hl-rect {
    position: absolute;
    mix-blend-mode: multiply;
    opacity: 0.42;
    border-radius: 0;
    pointer-events: none;
    transition: opacity 0.12s;
  }
  .zot-hl-rect.selected {
    opacity: 0.68;
    outline: 2px solid rgba(20, 20, 20, 0.75);
  }

  .floating-popover {
    position: fixed;
    z-index: 130;
    background: var(--vscode-editorWidget-background, #252526);
    color: var(--vscode-editorWidget-foreground, var(--vscode-foreground));
    border: 1px solid var(--vscode-editorWidget-border, var(--vscode-widget-border, #454545));
    border-radius: 4px;
    padding: 4px 8px;
    display: none;
    align-items: center;
    gap: 7px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.55);
  }
  .floating-popover.visible {
    display: flex;
  }

  #floatingDrawerExpandBtn {
    position: absolute;
    top: 12px;
    right: 16px;
    z-index: 40;
    background: var(--vscode-editorWidget-background, #252526);
    color: var(--vscode-foreground);
    border: 1px solid var(--vscode-widget-border, #454545);
    border-radius: 3px;
    padding: 4px 8px;
    font-size: 12px;
    cursor: pointer;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
    display: none;
    align-items: center;
    gap: 5px;
  }
  #floatingDrawerExpandBtn.visible {
    display: inline-flex;
  }
  #floatingDrawerExpandBtn:hover {
    background: var(--vscode-list-hoverBackground, #2a2d2e);
  }

  .ann-drawer {
    width: 250px;
    min-width: 180px;
    max-width: 480px;
    background: var(--vscode-sideBar-background, #252526);
    border-left: 1px solid var(--vscode-panel-border, #3c3c3c);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    position: relative;
    flex-shrink: 0;
  }
  .ann-drawer.collapsed {
    display: none !important;
  }
  .drawer-resizer {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 5px;
    cursor: col-resize;
    z-index: 10;
  }
  .drawer-resizer:hover {
    background: var(--vscode-focusBorder, #007fd4);
  }
  .drawer-header {
    padding: 8px 8px 8px 12px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
    color: var(--vscode-descriptionForeground);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
  }
  .ann-list {
    flex: 1;
    overflow-y: auto;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .ann-card {
    border-left: 3px solid #ffd400;
    border-radius: 2px;
    padding: 4px 8px;
    font-size: 13px;
    cursor: pointer;
  }
  .ann-card:hover {
    background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.08));
  }
  .ann-card.active {
    background: var(--vscode-list-inactiveSelectionBackground, rgba(128,128,128,0.15));
  }
  .ann-quote {
    line-height: 1.45;
    margin-bottom: 4px;
    word-break: break-word;
    display: -webkit-box;
    -webkit-line-clamp: 4;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .ann-card.active .ann-quote {
    -webkit-line-clamp: unset;
  }
  .ann-meta .ann-colors,
  .ann-actions {
    opacity: 0;
    transition: opacity .12s;
  }
  .ann-card:hover .ann-colors,
  .ann-card:focus-within .ann-colors,
  .ann-card.active .ann-colors,
  .ann-card:hover .ann-actions,
  .ann-card:focus-within .ann-actions,
  .ann-card.active .ann-actions {
    opacity: 1;
  }
  .ann-empty {
    padding: 16px 12px;
    text-align: center;
    color: var(--vscode-descriptionForeground);
    font-size: 12px;
  }
  .ann-meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    margin-bottom: 4px;
  }
  .ann-comment-box {
    width: 100%;
    font-size: 12px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.3));
    border-radius: 3px;
    padding: 4px 6px;
    resize: vertical;
    margin-top: 4px;
  }
  .ann-actions {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    margin-top: 4px;
    gap: 4px;
  }
  .mini-btn {
    background: transparent;
    color: var(--vscode-descriptionForeground);
    border: 1px solid transparent;
    border-radius: 3px;
    font-size: 11px;
    padding: 2px 6px;
    cursor: pointer;
  }
  .mini-btn:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.15));
  }
</style>
</head>
<body>
  <div class="topbar">
    <div class="topbar-title-group">
      <span class="doc-title" title="${escapedTitle}">${escapedTitle}</span>
      <span id="syncBadge" class="sync-badge" title="UniMaterials 就绪">就绪</span>
    </div>

    <div class="topbar-group">
      <button class="tb-btn" id="btnPrevPg" title="上一页">&lsaquo;</button>
      <input type="text" id="pageInput" class="page-input" value="1" />
      <span id="pageTotal" style="font-size:12px;color:var(--vscode-descriptionForeground);">/ -</span>
      <button class="tb-btn" id="btnNextPg" title="下一页">&rsaquo;</button>

      <span class="tb-sep"></span>
      <button class="tb-btn" id="btnZoomOut" title="缩小">-</button>
      <span id="zoomLabel" style="font-size:12px;min-width:40px;text-align:center;color:var(--vscode-descriptionForeground);">125%</span>
      <button class="tb-btn" id="btnZoomIn" title="放大">+</button>
    </div>

    <div class="topbar-group">
      <span title="默认高亮颜色" style="display:inline-flex;gap:4px;align-items:center;" id="toolbarColors"></span>
      <button class="tb-btn" id="btnHighlightNow" title="高亮当前选中的 PDF 文本">高亮</button>
      <button class="tb-btn" id="btnSync" title="刷新批注列表">刷新</button>
      <button class="tb-btn" id="btnToggleDrawer" title="展开/收起批注栏">批注 0</button>
      <button class="tb-btn primary-btn" id="btnExportProduct" title="导出批注产物至 Product 区 (.annotations.md / .annotations.json)">导出</button>
    </div>
  </div>

  <div id="selPopover" class="floating-popover">
    <span id="popoverColors" style="display:inline-flex;gap:6px;align-items:center;"></span>
    <button class="tb-btn" id="btnPopNote" style="height:22px;font-size:12px;" title="高亮并添加批注">批注</button>
  </div>

  <div id="hlActionPopover" class="floating-popover">
    <span id="hlActionColors" style="display:inline-flex;gap:5px;align-items:center;"></span>
    <button class="tb-btn" id="btnHlQuote" style="height:22px;font-size:12px;" title="插入摘录到当前编辑器">摘录</button>
    <button class="tb-btn" id="btnHlComment" style="height:22px;font-size:12px;" title="在批注栏编辑评论">批注</button>
    <button class="tb-btn danger-btn" id="btnHlDelete" style="height:22px;font-size:12px;" title="删除此高亮 (Delete / Backspace)">删除</button>
  </div>

  <div class="workspace">
    <button id="floatingDrawerExpandBtn" class="visible" title="展开批注栏">批注 0</button>

    <div class="pdf-scroll" id="pdfScroll">
      <div id="loadingStatus" style="padding:48px 20px;color:var(--vscode-descriptionForeground);font-size:13px;">正在读取 PDF…</div>
    </div>

    <div class="ann-drawer collapsed" id="annDrawer">
      <div class="drawer-resizer" id="drawerResizer" title="拖拽调整宽度"></div>
      <div class="drawer-header">
        <span id="drawerTitle">批注</span>
        <button class="mini-btn" id="btnCollapseDrawer" title="收起批注栏">&times;</button>
      </div>
      <div class="ann-list" id="annList"></div>
    </div>
  </div>

  <script nonce="${nonce}" src="${cfg.pdfWorkerJsUri}"></script>
  <script nonce="${nonce}" src="${cfg.pdfViewerAppJsUri}"></script>
</body>
</html>`;
  }
}
