import * as vscode from 'vscode';
import type { PdfAnnotationSession, PdfAnnotationViewItem } from '../annotationSync';

export type AnnotationTreeNodeKind =
  | 'guidance'
  | 'session'
  | 'page-group'
  | 'annotation'
  | 'empty';

export interface AnnotationTreeNodePayload {
  session?: PdfAnnotationSession;
  page?: number;
  items?: PdfAnnotationViewItem[];
  annotation?: PdfAnnotationViewItem;
  commandId?: string;
}

export class AnnotationTreeNode extends vscode.TreeItem {
  constructor(
    public readonly kind: AnnotationTreeNodeKind,
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly payload: AnnotationTreeNodePayload = {}
  ) {
    super(label, collapsibleState);
  }
}

export class AnnotationsTreeProvider
  implements vscode.TreeDataProvider<AnnotationTreeNode>
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    AnnotationTreeNode | undefined | void
  >();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private activeSession: PdfAnnotationSession | undefined;

  public setActiveSession(session: PdfAnnotationSession | undefined): void {
    this.activeSession = session;
    this._onDidChangeTreeData.fire();
  }

  public getActiveSession(): PdfAnnotationSession | undefined {
    return this.activeSession;
  }

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: AnnotationTreeNode): vscode.TreeItem {
    return element;
  }

  public getChildren(element?: AnnotationTreeNode): AnnotationTreeNode[] {
    if (!element) {
      return this.getRootNodes();
    }
    if (element.kind === 'page-group' && element.payload.session && element.payload.items) {
      return element.payload.items.map((ann) =>
        this.buildAnnotationNode(element.payload.session!, ann)
      );
    }
    return [];
  }

  private getRootNodes(): AnnotationTreeNode[] {
    const session = this.activeSession;
    if (!session) {
      const openNode = new AnnotationTreeNode(
        'guidance',
        '打开 PDF',
        vscode.TreeItemCollapsibleState.None,
        { commandId: 'unipapers.openPdfForAnnotation' }
      );
      openNode.contextValue = 'unipapers-empty';
      openNode.iconPath = new vscode.ThemeIcon('file-pdf');
      openNode.tooltip = '打开 PDF 开始批注（也可在资源管理器中双击 .pdf）';
      openNode.command = {
        command: 'unipapers.openPdfForAnnotation',
        title: '打开 PDF 进行批注',
      };

      const materialsNode = new AnnotationTreeNode(
        'guidance',
        'UniMaterials 文献库',
        vscode.TreeItemCollapsibleState.None,
        { commandId: 'unipapers.openUniMaterials' }
      );
      materialsNode.contextValue = 'unipapers-empty';
      materialsNode.iconPath = new vscode.ThemeIcon('library');
      materialsNode.tooltip = '管理与导入文献：DOI / arXiv / 分类 / 引文导出';
      materialsNode.command = {
        command: 'unipapers.openUniMaterials',
        title: '打开 UniMaterials 工作台',
      };

      return [openNode, materialsNode];
    }

    const syncLabel =
      session.syncSource === 'materials'
        ? session.materialId
          ? 'UniMaterials 已绑定'
          : 'UniMaterials 就绪'
        : session.syncSource === 'zotero-readonly'
          ? 'Zotero 只读合并'
          : '离线本地模式';

    const sessionNode = new AnnotationTreeNode(
      'session',
      session.title,
      vscode.TreeItemCollapsibleState.None,
      { session }
    );
    sessionNode.contextValue = 'unipapers-session';
    sessionNode.iconPath = new vscode.ThemeIcon('file-pdf');
    sessionNode.description = `${session.annotations.length}`;
    sessionNode.tooltip = [
      session.fsPath,
      [
        `${session.annotations.length} 条批注`,
        session.pageCount ? `${session.pageCount} 页` : undefined,
        syncLabel,
      ]
        .filter(Boolean)
        .join(' · '),
    ].join('\n');

    if (session.annotations.length === 0) {
      const emptyNode = new AnnotationTreeNode(
        'empty',
        '暂无批注',
        vscode.TreeItemCollapsibleState.None
      );
      emptyNode.tooltip = '在 PDF 页面划词即可创建高亮与摘录';
      emptyNode.contextValue = 'unipapers-empty';
      emptyNode.iconPath = new vscode.ThemeIcon('info');
      return [sessionNode, emptyNode];
    }

    const byPage = new Map<number, PdfAnnotationViewItem[]>();
    for (const ann of session.annotations) {
      const pg = ann.page >= 1 ? ann.page : 1;
      const list = byPage.get(pg);
      if (list) {
        list.push(ann);
      } else {
        byPage.set(pg, [ann]);
      }
    }

    const pageNodes: AnnotationTreeNode[] = Array.from(byPage.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([page, items]) => {
        const group = new AnnotationTreeNode(
          'page-group',
          `第 ${page} 页`,
          vscode.TreeItemCollapsibleState.Expanded,
          { session, page, items }
        );
        group.id = `page:${session.uriString}:${page}`;
        group.contextValue = 'unipapers-page-group';
        group.iconPath = new vscode.ThemeIcon('bookmark');
        group.description = `${items.length}`;
        return group;
      });

    return [sessionNode, ...pageNodes];
  }

  private buildAnnotationNode(
    session: PdfAnnotationSession,
    ann: PdfAnnotationViewItem
  ): AnnotationTreeNode {
    const rawText = (ann.quoteText || ann.note || '(空白批注)').replace(/\s+/g, ' ').trim();
    const label = rawText.length > 48 ? `${rawText.slice(0, 48)}…` : rawText;

    const node = new AnnotationTreeNode(
      'annotation',
      label,
      vscode.TreeItemCollapsibleState.None,
      { session, annotation: ann }
    );
    node.id = `ann:${session.uriString}:${ann.id}`;
    node.contextValue = 'unipapers-annotation';
    node.iconPath = new vscode.ThemeIcon(ann.quoteText ? 'quote' : 'note');

    // Note text lives in the tooltip; the description only flags read-only items.
    node.description = ann.readOnly ? '只读' : undefined;

    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**第 ${ann.page} 页** · ${ann.readOnly ? 'Zotero 只读回显' : 'UniMaterials'}\n\n`);
    if (ann.quoteText) {
      md.appendMarkdown(`> ${ann.quoteText}\n\n`);
    }
    if (ann.note) {
      md.appendMarkdown(`**笔记**: ${ann.note}\n\n`);
    }
    node.tooltip = md;

    node.command = {
      command: 'unipapers.jumpToAnnotation',
      title: '跳转至批注位置',
      arguments: [node],
    };

    return node;
  }
}
