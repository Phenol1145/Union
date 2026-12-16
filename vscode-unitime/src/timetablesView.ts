import * as vscode from 'vscode'
import type { TimeTable } from './types'

export class TimeTableTreeItem extends vscode.TreeItem {
    public readonly timetable: TimeTable

    constructor(timetable: TimeTable) {
        super(timetable.name, vscode.TreeItemCollapsibleState.None)
        this.id = timetable.id
        this.timetable = timetable
        this.contextValue = 'timetable'

        const segments = Array.isArray(timetable.segments) ? timetable.segments : []
        const repeatCount = Math.max(1, Number(timetable.repeatCount) || 1)
        const singleCycleSec = segments.reduce((sum, s) => sum + Math.max(0, Number(s.durationSec) || 0), 0)
        const totalMin = Math.round((singleCycleSec * repeatCount) / 60)

        const repeatSuffix = repeatCount > 1 ? ` ×${repeatCount}` : ''
        this.description = `${segments.length} 段${repeatSuffix} · ${totalMin}m`
        this.iconPath = new vscode.ThemeIcon(timetable.builtin ? 'calendar' : 'list-ordered')

        const segLines = segments.map((seg, idx) => {
            const min = Math.round((Number(seg.durationSec) || 0) / 60)
            const kindLabel = seg.kind === 'break' ? '休息' : '专注'
            return `${idx + 1}. ${seg.title}（${kindLabel} ${min}m）`
        })
        const header = [
            timetable.name + (timetable.builtin ? ' [内置]' : ''),
            timetable.description || '',
            `共 ${segments.length} 段，循环 ${repeatCount} 次，总计约 ${totalMin} 分钟`,
            `源文件: ${timetable.filePath || `UniTime/plans/${timetable.id}.utp`}`,
        ].filter(Boolean)
        this.tooltip = [...header, '', ...segLines].join('\n')

        this.command = {
            command: 'unitime.openWorkbench',
            title: '打开时间表编辑器',
            arguments: [{ tab: 'timetables', timetableId: timetable.id }],
        }
    }
}

export class TimeTablesTreeProvider implements vscode.TreeDataProvider<TimeTableTreeItem> {
    private readonly _onDidChangeTreeData = new vscode.EventEmitter<TimeTableTreeItem | undefined | void>()
    public readonly onDidChangeTreeData = this._onDidChangeTreeData.event

    private timetables: TimeTable[] = []

    public updateData(timetables: TimeTable[]): void {
        this.timetables = Array.isArray(timetables) ? timetables : []
        this._onDidChangeTreeData.fire()
    }

    public getTimeTables(): TimeTable[] {
        return this.timetables
    }

    public getTreeItem(element: TimeTableTreeItem): vscode.TreeItem {
        return element
    }

    public getChildren(element?: TimeTableTreeItem): TimeTableTreeItem[] {
        if (element) return []
        return this.timetables.map((tt) => new TimeTableTreeItem(tt))
    }

    public dispose(): void {
        this._onDidChangeTreeData.dispose()
    }
}
