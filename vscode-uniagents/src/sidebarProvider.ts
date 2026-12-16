import * as vscode from 'vscode';
import type { GlobalTelemetryStats, TelemetrySessionView } from './types';
import type { TelemetrySnapshot } from './types';

/**
 * 活跃会话侧边栏树（薄客户端版）——会话管理分区视图
 * 数据源：遥测快照（agents.getTelemetry 轮询 / WS 事件触发刷新）。
 * 分区：全局指标总览 | 活跃运行中 (BUSY) | 待命会话 (IDLE/PAUSED) | 丢失缓冲区
 */

export type SessionTreeItemKind =
  | 'header_metric'
  | 'metric_item'
  | 'header_busy'
  | 'header_idle'
  | 'session_item'
  | 'archived_item'
  | 'offline';

export class SessionTreeItem extends vscode.TreeItem {
  constructor(
    public readonly label: string,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly kind: SessionTreeItemKind,
    public readonly sessionData?: TelemetrySessionView,
    public readonly descriptionText?: string
  ) {
    super(label, collapsibleState);
    this.description = descriptionText;

    if (kind === 'session_item' && sessionData) {
      this.contextValue = 'uniagents.sessionItem';
      this.tooltip = `Agent ID: ${sessionData.agentId}\n目标: ${sessionData.currentObjective || '无'}\n状态: ${sessionData.status}\n总 Token: ${sessionData.totalTokens.total}`;
      const statusIcon =
        sessionData.status === 'BUSY'
          ? new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.green'))
          : sessionData.status === 'PAUSED'
            ? new vscode.ThemeIcon('debug-pause', new vscode.ThemeColor('charts.orange'))
            : new vscode.ThemeIcon('pass', new vscode.ThemeColor('charts.blue'));
      this.iconPath = statusIcon;
      this.command = {
        command: 'uniagents.openDashboard',
        title: '打开控制台',
        arguments: [sessionData.agentId],
      };
    } else if (kind === 'metric_item') {
      this.iconPath = new vscode.ThemeIcon('pulse', new vscode.ThemeColor('charts.yellow'));
    } else if (kind === 'archived_item') {
      this.iconPath = new vscode.ThemeIcon('archive', new vscode.ThemeColor('charts.orange'));
    } else if (kind === 'header_metric') {
      this.iconPath = new vscode.ThemeIcon('dashboard');
    } else if (kind === 'header_busy') {
      this.iconPath = new vscode.ThemeIcon('run-all', new vscode.ThemeColor('charts.green'));
    } else if (kind === 'header_idle') {
      this.iconPath = new vscode.ThemeIcon('comment', new vscode.ThemeColor('charts.blue'));
    } else if (kind === 'offline') {
      this.iconPath = new vscode.ThemeIcon('debug-disconnect', new vscode.ThemeColor('charts.red'));
    }
  }
}

export class ActiveSessionsProvider implements vscode.TreeDataProvider<SessionTreeItem> {
  private _onDidChangeTreeData: vscode.EventEmitter<SessionTreeItem | undefined | null | void> = new vscode.EventEmitter();
  readonly onDidChangeTreeData: vscode.Event<SessionTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

  constructor(private snapshot: TelemetrySnapshot | null) {}

  public update(snapshot: TelemetrySnapshot): void {
    this.snapshot = snapshot;
    this._onDidChangeTreeData.fire();
  }

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: SessionTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: SessionTreeItem): Thenable<SessionTreeItem[]> {
    if (!this.snapshot || !this.snapshot.online) {
      if (!element) {
        return Promise.resolve([
          new SessionTreeItem(
            'UniEngine Server 离线',
            vscode.TreeItemCollapsibleState.None,
            'offline',
            undefined,
            this.snapshot ? this.snapshot.serverUrl : ''
          ),
        ]);
      }
      return Promise.resolve([]);
    }

    const stats: GlobalTelemetryStats = this.snapshot.stats;
    const busy = this.snapshot.sessions.filter(s => s.status === 'BUSY');
    const idle = this.snapshot.sessions.filter(s => s.status === 'IDLE' || s.status === 'PAUSED');
    const archivedCount = this.snapshot.archivedCount ?? 0;

    if (!element) {
      const metricsHeader = new SessionTreeItem(
        '全局指标总览',
        vscode.TreeItemCollapsibleState.Expanded,
        'header_metric',
        undefined,
        `${stats.activeSessionCount} 活跃 / ${stats.tokensPerSec ?? 0} tps`
      );

      const busyHeader = new SessionTreeItem(
        '活跃运行中 (BUSY)',
        vscode.TreeItemCollapsibleState.Expanded,
        'header_busy',
        undefined,
        `${busy.length} 个运行中`
      );

      const idleHeader = new SessionTreeItem(
        '待命会话 (IDLE/PAUSED)',
        vscode.TreeItemCollapsibleState.Expanded,
        'header_idle',
        undefined,
        `${idle.length} 个待命`
      );

      const archivedItem = new SessionTreeItem(
        '丢失缓冲区 (Archived)',
        vscode.TreeItemCollapsibleState.None,
        'archived_item',
        {
          agentId: '__lost_buffer__',
          agentTypeName: 'LostBuffer',
          displayName: '丢失缓冲区恢复中心',
          startedAtMs: 0,
          lastActiveMs: 0,
          status: 'LOST_BUFFER',
          currentObjective: undefined,
          totalTokens: { input: 0, output: 0, total: 0 },
          memoryBytesEst: 0,
          ganttSpanCount: 0,
          ganttSpans: [],
          fileChanges: [],
          logs: [],
        },
        `${archivedCount} 个归档 · 点击打开恢复中心`
      );
      // 归档条目点击 → 打开丢失缓冲区恢复中心（而非普通控制台）
      archivedItem.command = {
        command: 'uniagents.openLostBuffer',
        title: '打开归档恢复中心',
        arguments: [],
      };

      return Promise.resolve([metricsHeader, busyHeader, idleHeader, archivedItem]);
    }

    if (element.kind === 'header_metric') {
      const memMb = ((stats.totalMemoryBytes ?? 0) / (1024 * 1024)).toFixed(1);
      const persistedCount = this.snapshot.persistedMemoryCount ?? 0;
      const persistedMemoryItem = new SessionTreeItem(
        '持久化历史记忆 (Phase 3C)',
        vscode.TreeItemCollapsibleState.None,
        'metric_item',
        undefined,
        `${persistedCount} 条跨重启保留 · 点击检视图谱`
      );
      persistedMemoryItem.command = {
        command: 'uniagents.inspectMemoryGraph',
        title: '检视持久化记忆图谱',
        arguments: [],
      };

      return Promise.resolve([
        new SessionTreeItem('并发活跃 Agent 数', vscode.TreeItemCollapsibleState.None, 'metric_item', undefined, `${stats.activeSessionCount} 个并发运行`),
        new SessionTreeItem('全局 Token 吞吐', vscode.TreeItemCollapsibleState.None, 'metric_item', undefined, `总计 ${stats.totalTokens} tokens (当前 ~${stats.tokensPerSec ?? 0} t/s)`),
        new SessionTreeItem('会话内存估算占用', vscode.TreeItemCollapsibleState.None, 'metric_item', undefined, `~${memMb} MB`),
        persistedMemoryItem,
      ]);
    }

    if (element.kind === 'header_busy' || element.kind === 'header_idle') {
      const sessions = element.kind === 'header_busy' ? busy : idle;
      if (sessions.length === 0) {
        return Promise.resolve([
          new SessionTreeItem(
            element.kind === 'header_busy' ? '暂无运行中的会话' : '暂无待命会话',
            vscode.TreeItemCollapsibleState.None,
            'metric_item',
            undefined,
            element.kind === 'header_busy' ? '发送消息或调度任务后运行' : '点击标题栏新建对话'
          ),
        ]);
      }

      const items = sessions.map(s => {
        const title = `${s.displayName}`;
        const desc = s.currentObjective ? `[${s.status}] ${s.currentObjective.slice(0, 24)}...` : `[${s.status}]`;
        return new SessionTreeItem(title, vscode.TreeItemCollapsibleState.None, 'session_item', s, desc);
      });

      return Promise.resolve(items);
    }

    return Promise.resolve([]);
  }
}
