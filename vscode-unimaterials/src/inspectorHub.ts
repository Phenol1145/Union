import type { StorageEntryMeta, StorageEntryRecord } from './materialsHelpers'

export interface InspectorState {
    entry: StorageEntryRecord | null
    meta: StorageEntryMeta | null
    metaKeys: string[]
    saving: boolean
    savedAt: number | null
    error: string | null
}

export type InspectorDisposable = { dispose(): void }

/**
 * UniStorage 底部面板（文件快照与属性）状态中心
 *
 * - 纯内存事件总线（无 vscode 强依赖，便于单元测试直接导入校验）
 * - 接收来自工作台（物理位置 / 逻辑视图）或侧边栏的条目选中广播
 * - 在底部面板完成属性/注释保存后通知工作台刷新当前逻辑视图
 */
export class InspectorHub {
    private static instance: InspectorHub | null = null

    private state: InspectorState = {
        entry: null,
        meta: null,
        metaKeys: [],
        saving: false,
        savedAt: null,
        error: null,
    }

    private readonly stateListeners = new Set<(state: InspectorState) => void>()
    private readonly metaSavedListeners = new Set<(meta: StorageEntryMeta) => void>()

    public static getInstance(): InspectorHub {
        if (!InspectorHub.instance) {
            InspectorHub.instance = new InspectorHub()
        }
        return InspectorHub.instance
    }

    public getState(): InspectorState {
        return {
            entry: this.state.entry ? { ...this.state.entry } : null,
            meta: this.state.meta
                ? {
                      ...this.state.meta,
                      tags: Array.isArray(this.state.meta.tags) ? this.state.meta.tags.slice() : undefined,
                      properties: { ...(this.state.meta.properties || {}) },
                  }
                : null,
            metaKeys: this.state.metaKeys.slice(),
            saving: this.state.saving,
            savedAt: this.state.savedAt,
            error: this.state.error,
        }
    }

    public setSelection(
        entry: StorageEntryRecord | null,
        meta?: StorageEntryMeta | null,
        metaKeys?: string[],
    ): void {
        const sameEntry =
            Boolean(entry && this.state.entry && entry.physicalId === this.state.entry.physicalId)
        this.state = {
            entry: entry ? { ...entry } : null,
            meta: meta !== undefined ? meta : sameEntry ? this.state.meta : null,
            metaKeys: Array.isArray(metaKeys) ? Array.from(new Set(metaKeys)).sort() : this.state.metaKeys,
            saving: false,
            savedAt: sameEntry ? this.state.savedAt : null,
            error: null,
        }
        this.emitState()
    }

    public updateMeta(meta: StorageEntryMeta, metaKeys?: string[]): void {
        const mergedKeys = Array.isArray(metaKeys)
            ? Array.from(new Set([...metaKeys, ...Object.keys(meta.properties || {})])).sort()
            : Array.from(new Set([...this.state.metaKeys, ...Object.keys(meta.properties || {})])).sort()

        const nextEntry =
            this.state.entry && this.state.entry.physicalId === meta.physicalId
                ? {
                      ...this.state.entry,
                      note: meta.note,
                      status: meta.status,
                      triageStatus: meta.status ?? this.state.entry.triageStatus,
                      rating: meta.rating ?? this.state.entry.rating,
                      tags: meta.tags ?? this.state.entry.tags,
                      properties: { ...(meta.properties || {}) },
                  }
                : this.state.entry

        this.state = {
            ...this.state,
            entry: nextEntry,
            meta:
                this.state.entry && this.state.entry.physicalId === meta.physicalId
                    ? {
                          ...meta,
                          tags: Array.isArray(meta.tags) ? meta.tags.slice() : undefined,
                          properties: { ...(meta.properties || {}) },
                      }
                    : this.state.meta,
            metaKeys: mergedKeys,
            saving: false,
            savedAt: meta.updatedAt || Date.now(),
            error: null,
        }
        this.emitState()
    }

    public setMetaKeys(keys: string[]): void {
        this.state = {
            ...this.state,
            metaKeys: Array.from(new Set(keys.map((k) => String(k || '').trim()).filter(Boolean))).sort(),
        }
        this.emitState()
    }

    public setSaving(saving: boolean, error: string | null = null): void {
        this.state = {
            ...this.state,
            saving,
            error,
        }
        this.emitState()
    }

    public clear(): void {
        this.state = {
            entry: null,
            meta: null,
            metaKeys: this.state.metaKeys,
            saving: false,
            savedAt: null,
            error: null,
        }
        this.emitState()
    }

    public notifyMetaSaved(meta: StorageEntryMeta): void {
        for (const listener of Array.from(this.metaSavedListeners)) {
            try {
                listener(meta)
            } catch {
                // ignore listener errors
            }
        }
    }

    public onDidChangeState(listener: (state: InspectorState) => void): InspectorDisposable {
        this.stateListeners.add(listener)
        return {
            dispose: () => {
                this.stateListeners.delete(listener)
            },
        }
    }

    public onDidMetaSaved(listener: (meta: StorageEntryMeta) => void): InspectorDisposable {
        this.metaSavedListeners.add(listener)
        return {
            dispose: () => {
                this.metaSavedListeners.delete(listener)
            },
        }
    }

    private emitState(): void {
        const snapshot = this.getState()
        for (const listener of Array.from(this.stateListeners)) {
            try {
                listener(snapshot)
            } catch {
                // ignore listener errors
            }
        }
    }
}
