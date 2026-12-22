import * as vscode from 'vscode';
import {
  AnnotationSyncService,
  formatAnnotationExcerptMarkdown,
  PdfAnnotationRect,
  PdfAnnotationSession,
  PdfAnnotationViewItem,
  RectCacheStore,
} from './annotationSync';
import { gatewayClient, resetGatewayClient } from './datasetSync';
import {
  buildExternalMountRegisterPayload,
  buildFolderMountModeItems,
  buildManagedFolderCandidates,
  isUniStorageInstalled,
  type FolderMountMode,
  type UniStorageMountLike,
  type UniStorageZoneLike,
} from './folderMountHelper';
import { ZoteroPdfEditorProvider } from './pdf/zoteroPdfEditorProvider';
import { AnnotationTreeNode, AnnotationsTreeProvider } from './views/annotationsTreeProvider';
import { ZoteroClient } from './zoteroClient';

export interface OpenPdfForAnnotationArgs {
  pdfPath?: string;
  materialId?: string;
  title?: string;
  page?: number;
}

class ExtensionStateRectCache implements RectCacheStore {
  private static readonly STORAGE_KEY = 'unipapers.annotationRectsCache.v1';

  constructor(private readonly state: vscode.Memento) {}

  private readAll(): Record<string, PdfAnnotationRect[]> {
    return this.state.get<Record<string, PdfAnnotationRect[]>>(
      ExtensionStateRectCache.STORAGE_KEY,
      {}
    );
  }

  public get(annotationId: string): PdfAnnotationRect[] | undefined {
    return this.readAll()[annotationId];
  }

  public async set(annotationId: string, rects: PdfAnnotationRect[]): Promise<void> {
    const all = { ...this.readAll(), [annotationId]: rects };
    // Keep cache bounded to recent 2000 annotations
    const keys = Object.keys(all);
    if (keys.length > 2000) {
      for (const oldKey of keys.slice(0, keys.length - 2000)) {
        delete all[oldKey];
      }
    }
    await this.state.update(ExtensionStateRectCache.STORAGE_KEY, all);
  }

  public async delete(annotationId: string): Promise<void> {
    const all = { ...this.readAll() };
    if (annotationId in all) {
      delete all[annotationId];
      await this.state.update(ExtensionStateRectCache.STORAGE_KEY, all);
    }
  }
}

export function getUnipapersConfig<T>(key: string, defaultValue: T): T {
  const cfg = vscode.workspace.getConfiguration('unipapers');
  const value = cfg.get<T>(key);
  return value !== undefined ? value : defaultValue;
}

export function activate(context: vscode.ExtensionContext): void {
  let lastActiveTextEditor: vscode.TextEditor | undefined = vscode.window.activeTextEditor;
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((ed) => {
      if (ed && ed.document.uri.scheme === 'file') {
        lastActiveTextEditor = ed;
      }
    })
  );

  const getTargetTextEditor = (): vscode.TextEditor | undefined => {
    if (vscode.window.activeTextEditor) {
      return vscode.window.activeTextEditor;
    }
    if (
      lastActiveTextEditor &&
      vscode.window.visibleTextEditors.includes(lastActiveTextEditor)
    ) {
      return lastActiveTextEditor;
    }
    return vscode.window.visibleTextEditors.find((e) => e.document.uri.scheme === 'file');
  };

  const zoteroReadOnly = new ZoteroClient({
    getGateway: gatewayClient,
    onUnavailable: () => {
      vscode.window.setStatusBarMessage('$(warning) Zotero 批注读取不可用，仍可阅读本地 PDF', 5000);
    },
    zoteroDataDir: getUnipapersConfig<string>('zoteroDataDir', '~/Zotero'),
  });

  const rectCache = new ExtensionStateRectCache(context.globalState);
  const annotationSync = new AnnotationSyncService(gatewayClient, zoteroReadOnly, rectCache);
  const annotationsTreeProvider = new AnnotationsTreeProvider();

  const treeView = vscode.window.createTreeView('unipapers.annotationsView', {
    treeDataProvider: annotationsTreeProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(treeView);

  const insertExcerptText = async (markdownText: string): Promise<void> => {
    if (!markdownText.trim()) {
      vscode.window.showInformationMessage('当前批注无文本内容可插入。');
      return;
    }
    const editor = getTargetTextEditor();
    if (editor) {
      await editor.edit((editBuilder) => {
        for (const sel of editor.selections) {
          if (sel.isEmpty) {
            editBuilder.insert(sel.active, markdownText);
          } else {
            editBuilder.replace(sel, markdownText);
          }
        }
      });
      vscode.window.setStatusBarMessage('$(check) 已插入批注摘录到当前编辑器', 3500);
    } else {
      await vscode.env.clipboard.writeText(markdownText);
      vscode.window.showInformationMessage('当前无活动文本编辑器，已复制批注摘录到剪贴板。');
    }
  };

  const exportAnnotationsProductForSession = async (
    session?: PdfAnnotationSession,
    requestedFormat?: 'markdown' | 'json' | 'both'
  ): Promise<void> => {
    const targetSession = session ?? pdfEditorProvider.getActiveSession() ?? annotationsTreeProvider.getActiveSession();
    if (!targetSession) {
      vscode.window.showInformationMessage('请先打开一个 PDF 文件再导出批注产物。');
      return;
    }

    let format = requestedFormat;
    if (!format) {
      const defaultFormat = getUnipapersConfig<'both' | 'markdown' | 'json'>(
        'defaultExportFormat',
        'both'
      );
      const options: Array<{ label: string; description: string; value: 'both' | 'markdown' | 'json' }> = [
        {
          label: 'Markdown + JSON (both)',
          description: '同时生成 .annotations.md 与 .annotations.json 成品到 Product 区',
          value: 'both',
        },
        {
          label: 'Markdown (.annotations.md)',
          description: '仅生成可读 Markdown 批注成品到 Product 区',
          value: 'markdown',
        },
        {
          label: 'JSON (.annotations.json)',
          description: '仅生成结构化 JSON 批注成品到 Product 区',
          value: 'json',
        },
      ];
      options.sort((a, b) => (a.value === defaultFormat ? -1 : b.value === defaultFormat ? 1 : 0));

      const picked = await vscode.window.showQuickPick(options, {
        title: `导出 PDF 批注产物：${targetSession.title}`,
        placeHolder: '选择输出至 Product 区的产物格式',
      });
      if (!picked) {
        return;
      }
      format = picked.value;
    }

    try {
      const res = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `UniPapers: 正在编译 ${targetSession.title} 的批注产物...`,
        },
        () => annotationSync.exportAnnotationsProduct(targetSession, format)
      );

      const openBtnLabel =
        format === 'json' ? '打开生成的 JSON 产物' : '打开生成的 Markdown 产物';
      const chosen = await vscode.window.showInformationMessage(
        `已产出 ${res.count} 条批注成品至 Product 区：${res.outPath}`,
        openBtnLabel
      );
      if (chosen === openBtnLabel && res.outPath) {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(res.outPath));
        await vscode.window.showTextDocument(doc, { preview: false });
      }
    } catch (err) {
      vscode.window.showErrorMessage(`导出批注产物失败: ${(err as Error).message}`);
    }
  };

  const pdfEditorProvider = new ZoteroPdfEditorProvider(context.extensionUri, annotationSync, {
    onActiveSessionChanged: (session) => {
      annotationsTreeProvider.setActiveSession(session);
    },
    onSessionAnnotationsChanged: (session) => {
      const current = annotationsTreeProvider.getActiveSession();
      if (!current || current.uriString === session.uriString) {
        annotationsTreeProvider.setActiveSession(session);
      } else {
        annotationsTreeProvider.refresh();
      }
    },
    onExcerptToEditor: async ({ session, quoteText, note, page }) => {
      const md = formatAnnotationExcerptMarkdown(
        { quoteText, note: note ?? '', page },
        { title: session.title }
      );
      await insertExcerptText(md);
    },
    onExportProduct: async (session) => {
      await exportAnnotationsProductForSession(session);
    },
  });

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      ZoteroPdfEditorProvider.viewType,
      pdfEditorProvider,
      {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: false,
      }
    )
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('unipapers') || e.affectsConfiguration('unimap')) {
        zoteroReadOnly.updateConfig({
          zoteroDataDir: getUnipapersConfig<string>('zoteroDataDir', '~/Zotero'),
        });
        resetGatewayClient();
        void pdfEditorProvider.refreshSession();
      }
    })
  );

  const commands: vscode.Disposable[] = [
    vscode.commands.registerCommand(
      'unipapers.openPdfForAnnotation',
      async (arg?: OpenPdfForAnnotationArgs | vscode.Uri) => {
        try {
          if (arg instanceof vscode.Uri) {
            await pdfEditorProvider.openPdf({ fsPath: arg.fsPath });
            return;
          }

          if (arg && typeof arg === 'object') {
            if (arg.pdfPath) {
              const fsPath = await annotationSync.resolvePdfFsPath(arg.pdfPath);
              await pdfEditorProvider.openPdf({
                fsPath,
                materialId: arg.materialId,
                title: arg.title,
                page: arg.page,
              });
              return;
            }
            if (arg.materialId) {
              const resolved = await annotationSync.resolvePdfPathByMaterialId(arg.materialId);
              await pdfEditorProvider.openPdf({
                fsPath: resolved.fsPath,
                materialId: resolved.materialId,
                title: arg.title || resolved.title,
                page: arg.page,
              });
              return;
            }
          }

          const workingDir = getUnipapersConfig<string>('workingDir', '').trim();
          const picked = await vscode.window.showOpenDialog({
            canSelectMany: false,
            defaultUri: workingDir ? vscode.Uri.file(workingDir) : undefined,
            filters: { 'PDF Documents': ['pdf'] },
            openLabel: '打开 PDF 进行批注',
          });
          if (!picked || picked.length === 0) {
            return;
          }
          await pdfEditorProvider.openPdf({ fsPath: picked[0].fsPath });
        } catch (err) {
          vscode.window.showErrorMessage(`打开 PDF 失败: ${(err as Error).message}`);
        }
      }
    ),

    vscode.commands.registerCommand(
      'unipapers.exportAnnotationsProduct',
      async (arg?: AnnotationTreeNode | { format?: 'markdown' | 'json' | 'both' }) => {
        const session =
          arg && 'payload' in arg && arg.payload.session
            ? arg.payload.session
            : undefined;
        const format =
          arg && 'format' in arg && arg.format ? arg.format : undefined;
        await exportAnnotationsProductForSession(session, format);
      }
    ),

    vscode.commands.registerCommand(
      'unipapers.refreshAnnotations',
      async (arg?: AnnotationTreeNode) => {
        const uriString = arg?.payload?.session?.uriString;
        await pdfEditorProvider.refreshSession(uriString);
        vscode.window.setStatusBarMessage('$(sync) 已刷新当前 PDF 批注列表', 2500);
      }
    ),

    vscode.commands.registerCommand(
      'unipapers.jumpToAnnotation',
      async (
        arg?: AnnotationTreeNode | { uriString?: string; page?: number; annotationKey?: string },
        directAnn?: PdfAnnotationViewItem
      ) => {
        if (arg && 'payload' in arg && arg.payload.annotation && arg.payload.session) {
          await pdfEditorProvider.jumpTo(arg.payload.session.uriString, {
            page: arg.payload.annotation.page,
            annotationKey: arg.payload.annotation.id,
          });
          return;
        }
        if (typeof arg === 'string' && directAnn) {
          await pdfEditorProvider.jumpTo(arg, {
            page: directAnn.page,
            annotationKey: directAnn.id,
          });
          return;
        }
        if (arg && typeof arg === 'object' && 'uriString' in arg && arg.uriString) {
          await pdfEditorProvider.jumpTo(arg.uriString, {
            page: arg.page,
            annotationKey: arg.annotationKey,
          });
        }
      }
    ),

    vscode.commands.registerCommand(
      'unipapers.deleteAnnotation',
      async (arg?: AnnotationTreeNode) => {
        const session = arg?.payload?.session ?? pdfEditorProvider.getActiveSession();
        const ann = arg?.payload?.annotation;
        if (!session || !ann) {
          return;
        }
        try {
          await pdfEditorProvider.deleteAnnotationFromSession(session, ann.id);
          vscode.window.setStatusBarMessage('$(trash) 已删除批注', 2500);
        } catch (err) {
          vscode.window.showErrorMessage(`删除批注失败: ${(err as Error).message}`);
        }
      }
    ),

    vscode.commands.registerCommand(
      'unipapers.insertExcerptToEditor',
      async (arg?: AnnotationTreeNode | { quoteText?: string; note?: string; page?: number; title?: string }) => {
        if (arg && 'payload' in arg && arg.payload.annotation) {
          const md = formatAnnotationExcerptMarkdown(arg.payload.annotation, {
            title: arg.payload.session?.title,
          });
          await insertExcerptText(md);
          return;
        }
        if (arg && typeof arg === 'object' && ('quoteText' in arg || 'note' in arg)) {
          const md = formatAnnotationExcerptMarkdown(
            {
              quoteText: arg.quoteText || '',
              note: arg.note || '',
              page: arg.page || 1,
            },
            { title: arg.title }
          );
          await insertExcerptText(md);
          return;
        }

        const activeSession = pdfEditorProvider.getActiveSession() ?? annotationsTreeProvider.getActiveSession();
        if (!activeSession || activeSession.annotations.length === 0) {
          vscode.window.showInformationMessage('当前打开的 PDF 暂无批注可插入。');
          return;
        }

        const picked = await vscode.window.showQuickPick(
          activeSession.annotations.map((ann) => ({
            label: (ann.quoteText || ann.note || '(空白批注)').replace(/\s+/g, ' ').trim(),
            description: `第 ${ann.page} 页`,
            detail: ann.quoteText && ann.note ? `批注: ${ann.note}` : undefined,
            ann,
          })),
          {
            title: `选择要插入的 PDF 批注摘录：${activeSession.title}`,
            placeHolder: '搜索批注文本或笔记...',
          }
        );
        if (picked) {
          const md = formatAnnotationExcerptMarkdown(picked.ann, {
            title: activeSession.title,
          });
          await insertExcerptText(md);
        }
      }
    ),

    vscode.commands.registerCommand('unipapers.openUniMaterials', async () => {
      const allCommands = await vscode.commands.getCommands(true);
      if (allCommands.includes('unistorage.openWorkbench')) {
        await vscode.commands.executeCommand('unistorage.openWorkbench');
      } else if (allCommands.includes('unimaterials.openWorkbench')) {
        await vscode.commands.executeCommand('unimaterials.openWorkbench');
      } else {
        vscode.window.showInformationMessage(
          'UniStorage 扩展尚未安装或未启用。文献库导入（DOI/arXiv/本地入库）、分类标签与 BibTeX 引文导出由 UniStorage 统一负责；您仍可打开本地 PDF 进行批注。'
        );
      }
    }),

    vscode.commands.registerCommand('unipapers.selectWorkingDir', async () => {
      try {
        const hasUniStorage = isUniStorageInstalled((id) => vscode.extensions.getExtension(id));
        const modeItems = buildFolderMountModeItems(hasUniStorage);
        let selectedMode: FolderMountMode;

        if (modeItems.length === 1) {
          selectedMode = modeItems[0].mode;
        } else {
          const modePick = await vscode.window.showQuickPick(modeItems, {
            title: 'UniPapers: 挂载 / 切换工作目录',
            placeHolder: '选择工作目录挂载方式',
          });
          if (!modePick) {
            return;
          }
          selectedMode = modePick.mode;
        }

        let selectedDir: string | undefined;

        if (selectedMode === 'unistorage') {
          const client = gatewayClient();
          const [mountsRes, zonesRes] = await Promise.allSettled([
            client.call<{ mounts?: UniStorageMountLike[] }>('storage', 'mounts.list', {
              role: 'workspace',
            }),
            client.call<{ zones?: UniStorageZoneLike[] }>('storage', 'zones.list', {
              space: 'workspace',
            }),
          ]);
          if (mountsRes.status === 'rejected' && zonesRes.status === 'rejected') {
            const errReason = mountsRes.reason instanceof Error ? mountsRes.reason.message : String(mountsRes.reason);
            vscode.window.showWarningMessage(
              `UniPapers: 读取 UniStorage 受管目录失败（${errReason}），请检查授权或改用「挂载外部文件夹」。`
            );
            return;
          }
          const mounts = mountsRes.status === 'fulfilled' ? mountsRes.value?.mounts : [];
          const zones = zonesRes.status === 'fulfilled' ? zonesRes.value?.zones : [];
          const candidates = buildManagedFolderCandidates(mounts, zones);
          if (candidates.length === 0) {
            vscode.window.showWarningMessage(
              'UniPapers: 未找到可用的 UniStorage 受管文件夹，请确认 UniGateway 已启动或改用“挂载外部文件夹”。'
            );
            return;
          }

          const picked = await vscode.window.showQuickPick(
            candidates.map((c) => ({
              label: c.label,
              description: [c.kind === 'mount' ? 'Mount' : 'Zone', c.relPath || '']
                .filter(Boolean)
                .join(' · '),
              detail: c.absPath,
              candidate: c,
            })),
            {
              title: '选择 UniStorage 受管文件夹作为 UniPapers 工作目录',
              placeHolder: '搜索 Workspace / 挂载目录...',
              matchOnDescription: true,
              matchOnDetail: true,
            }
          );
          if (!picked) {
            return;
          }
          selectedDir = picked.candidate.absPath;
        } else {
          const currentWorkingDir = getUnipapersConfig<string>('workingDir', '').trim();
          const chosen = await vscode.window.showOpenDialog({
            canSelectFolders: true,
            canSelectFiles: false,
            canSelectMany: false,
            defaultUri: currentWorkingDir ? vscode.Uri.file(currentWorkingDir) : undefined,
            openLabel: '设为 UniPapers 工作目录',
          });
          if (!chosen || chosen.length === 0) {
            return;
          }
          selectedDir = chosen[0].fsPath;
          await gatewayClient()
            .call('storage', 'mounts.add', buildExternalMountRegisterPayload(selectedDir, 'unipapers'))
            .catch(() => null);
        }

        await vscode.workspace
          .getConfiguration('unipapers')
          .update('workingDir', selectedDir, vscode.ConfigurationTarget.Global);
        annotationsTreeProvider.refresh();
        await pdfEditorProvider.refreshSession();
        vscode.window.showInformationMessage(`UniPapers: 已切换工作目录至 ${selectedDir}`);
      } catch (err) {
        vscode.window.showErrorMessage(`切换工作目录失败: ${(err as Error).message}`);
      }
    }),
  ];

  context.subscriptions.push(...commands);
}

export function deactivate(): void {}
