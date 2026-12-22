import type { PanelId as RegistryPanelId } from '../panels/registry'

/**
 * Union Workbench 会话持久化、工作区切换与多类型文档标签模型
 *
 * 全部核心状态机为纯函数 / 可注入 StorageLike，便于在 Node/Vitest
 * 与真实 Chromium 浏览器中一致验证关闭重开、工作区切换与异常恢复。
 */

export type DocumentTabKind = 'mindmap' | 'table' | 'literature'
export type WorkbenchTheme = 'light' | 'dark' | 'fresh'

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export interface WorkspaceEntry {
  id: string
  name: string
  kind: 'local' | 'gateway'
  gatewayUrl?: string
  createdAt: number
  lastOpenedAt: number
}

export interface WorkbenchTab {
  id: string
  kind: DocumentTabKind
  docId: string
  title: string
  isSample?: boolean
  updatedAt: number
}

export interface RecentDocEntry {
  id: string
  kind: DocumentTabKind
  docId: string
  title: string
  workspaceId: string
  openedAt: number
  isSample?: boolean
}

export interface WorkspaceViewState {
  openTabs: WorkbenchTab[]
  activeTabId: string | null
  activeNavId: string
  recentDocs: RecentDocEntry[]
}

export interface WorkbenchSessionState {
  version: 1
  firstLaunchDone: boolean
  activeWorkspaceId: string
  workspaces: WorkspaceEntry[]
  workspaceStates: Record<string, WorkspaceViewState>
  disabledModules: string[]
  navCollapsed: boolean
  rightDrawerOpen: boolean
  activePanelId: RegistryPanelId
  taskDrawerOpen: boolean
  theme: WorkbenchTheme
}

export interface WorkbenchTaskItem {
  id: string
  title: string
  detail?: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  createdAt: number
  finishedAt?: number
}

export const WORKBENCH_SESSION_STORAGE_KEY = 'union:workbench:session:v1'
export const DEFAULT_WORKSPACE_ID = 'ws-local-default'

const VALID_TAB_KINDS = new Set<DocumentTabKind>(['mindmap', 'table', 'literature'])
const VALID_PANEL_IDS = new Set<RegistryPanelId>(['pointer', 'cards', 'quote', 'agents', 'views'])
const VALID_THEMES = new Set<WorkbenchTheme>(['light', 'dark', 'fresh'])

export function tabIdFor(kind: DocumentTabKind, docId: string): string {
  return `${kind}:${docId}`
}

export function createDefaultWorkspace(now = Date.now()): WorkspaceEntry {
  return {
    id: DEFAULT_WORKSPACE_ID,
    name: '本地默认工作区',
    kind: 'local',
    createdAt: now,
    lastOpenedAt: now,
  }
}

export function createEmptyWorkspaceViewState(): WorkspaceViewState {
  return {
    openTabs: [],
    activeTabId: null,
    activeNavId: 'home',
    recentDocs: [],
  }
}

export function createDefaultSessionState(now = Date.now()): WorkbenchSessionState {
  return {
    version: 1,
    firstLaunchDone: false,
    activeWorkspaceId: DEFAULT_WORKSPACE_ID,
    workspaces: [createDefaultWorkspace(now)],
    workspaceStates: {
      [DEFAULT_WORKSPACE_ID]: createEmptyWorkspaceViewState(),
    },
    disabledModules: [],
    navCollapsed: false,
    rightDrawerOpen: false,
    activePanelId: 'views',
    taskDrawerOpen: false,
    theme: 'light',
  }
}

function sanitizeTab(raw: unknown): WorkbenchTab | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<WorkbenchTab>
  if (!r.docId || typeof r.docId !== 'string') return null
  if (!r.kind || !VALID_TAB_KINDS.has(r.kind)) return null
  return {
    id: typeof r.id === 'string' && r.id ? r.id : tabIdFor(r.kind, r.docId),
    kind: r.kind,
    docId: r.docId,
    title: typeof r.title === 'string' && r.title.trim() ? r.title.trim() : '未命名文档',
    isSample: Boolean(r.isSample),
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now(),
  }
}

function sanitizeRecentDoc(raw: unknown, fallbackWsId: string): RecentDocEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<RecentDocEntry>
  if (!r.docId || typeof r.docId !== 'string') return null
  if (!r.kind || !VALID_TAB_KINDS.has(r.kind)) return null
  return {
    id: typeof r.id === 'string' && r.id ? r.id : tabIdFor(r.kind, r.docId),
    kind: r.kind,
    docId: r.docId,
    title: typeof r.title === 'string' && r.title.trim() ? r.title.trim() : '未命名文档',
    workspaceId: typeof r.workspaceId === 'string' && r.workspaceId ? r.workspaceId : fallbackWsId,
    openedAt: typeof r.openedAt === 'number' && Number.isFinite(r.openedAt) ? r.openedAt : Date.now(),
    isSample: Boolean(r.isSample),
  }
}

export function normalizeSessionState(raw: unknown, now = Date.now()): WorkbenchSessionState {
  const base = createDefaultSessionState(now)
  if (!raw || typeof raw !== 'object') return base

  const obj = raw as Partial<WorkbenchSessionState>
  const workspaces: WorkspaceEntry[] = []
  const seenWsIds = new Set<string>()
  if (Array.isArray(obj.workspaces)) {
    for (const item of obj.workspaces) {
      if (!item || typeof item !== 'object') continue
      const w = item as Partial<WorkspaceEntry>
      if (!w.id || typeof w.id !== 'string' || seenWsIds.has(w.id)) continue
      seenWsIds.add(w.id)
      workspaces.push({
        id: w.id,
        name: typeof w.name === 'string' && w.name.trim() ? w.name.trim() : w.id,
        kind: w.kind === 'gateway' ? 'gateway' : 'local',
        gatewayUrl: typeof w.gatewayUrl === 'string' ? w.gatewayUrl : undefined,
        createdAt: typeof w.createdAt === 'number' ? w.createdAt : now,
        lastOpenedAt: typeof w.lastOpenedAt === 'number' ? w.lastOpenedAt : now,
      })
    }
  }
  if (workspaces.length === 0) {
    workspaces.push(createDefaultWorkspace(now))
  }

  const activeWorkspaceId =
    typeof obj.activeWorkspaceId === 'string' && workspaces.some(w => w.id === obj.activeWorkspaceId)
      ? obj.activeWorkspaceId
      : workspaces[0].id

  const workspaceStates: Record<string, WorkspaceViewState> = {}
  const rawStates = obj.workspaceStates && typeof obj.workspaceStates === 'object' ? obj.workspaceStates : {}
  for (const ws of workspaces) {
    const rawWs = (rawStates as Record<string, unknown>)[ws.id] as Partial<WorkspaceViewState> | undefined
    const openTabs: WorkbenchTab[] = []
    const seenTabs = new Set<string>()
    if (Array.isArray(rawWs?.openTabs)) {
      for (const t of rawWs.openTabs) {
        const clean = sanitizeTab(t)
        if (clean && !seenTabs.has(clean.id)) {
          seenTabs.add(clean.id)
          openTabs.push(clean)
        }
      }
    }

    const recentDocs: RecentDocEntry[] = []
    const seenRecent = new Set<string>()
    if (Array.isArray(rawWs?.recentDocs)) {
      for (const d of rawWs.recentDocs) {
        const clean = sanitizeRecentDoc(d, ws.id)
        if (clean && !seenRecent.has(clean.id)) {
          seenRecent.add(clean.id)
          recentDocs.push(clean)
        }
      }
    }

    const activeTabId =
      typeof rawWs?.activeTabId === 'string' && openTabs.some(t => t.id === rawWs.activeTabId)
        ? rawWs.activeTabId
        : null

    const activeNavId =
      typeof rawWs?.activeNavId === 'string' && rawWs.activeNavId.trim()
        ? rawWs.activeNavId.trim()
        : activeTabId
          ? navIdForTabKind(openTabs.find(t => t.id === activeTabId)!.kind)
          : 'home'

    workspaceStates[ws.id] = {
      openTabs,
      activeTabId,
      activeNavId,
      recentDocs: recentDocs.slice(0, 20),
    }
  }

  return {
    version: 1,
    firstLaunchDone: Boolean(obj.firstLaunchDone),
    activeWorkspaceId,
    workspaces,
    workspaceStates,
    disabledModules: Array.isArray(obj.disabledModules)
      ? Array.from(new Set(obj.disabledModules.filter((x): x is string => typeof x === 'string' && x.length > 0)))
      : [],
    navCollapsed: Boolean(obj.navCollapsed),
    rightDrawerOpen: Boolean(obj.rightDrawerOpen),
    activePanelId: obj.activePanelId && VALID_PANEL_IDS.has(obj.activePanelId) ? obj.activePanelId : 'views',
    taskDrawerOpen: Boolean(obj.taskDrawerOpen),
    theme: obj.theme && VALID_THEMES.has(obj.theme) ? obj.theme : 'light',
  }
}

export function navIdForTabKind(kind: DocumentTabKind): string {
  if (kind === 'mindmap') return 'unimap'
  if (kind === 'table') return 'unidata'
  return 'unipapers'
}

export function getBrowserStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage
    }
  } catch {
    // 隐私模式或禁用 localStorage 时返回 null
  }
  return null
}

export function loadWorkbenchSession(storage: StorageLike | null = getBrowserStorage()): WorkbenchSessionState {
  if (!storage) return createDefaultSessionState()
  try {
    const raw = storage.getItem(WORKBENCH_SESSION_STORAGE_KEY)
    if (!raw) return createDefaultSessionState()
    return normalizeSessionState(JSON.parse(raw))
  } catch {
    return createDefaultSessionState()
  }
}

export function saveWorkbenchSession(
  state: WorkbenchSessionState,
  storage: StorageLike | null = getBrowserStorage(),
): boolean {
  if (!storage) return false
  try {
    storage.setItem(WORKBENCH_SESSION_STORAGE_KEY, JSON.stringify(state))
    return true
  } catch {
    return false
  }
}

export function getActiveWorkspaceState(session: WorkbenchSessionState): WorkspaceViewState {
  if (!session.workspaceStates[session.activeWorkspaceId]) {
    session.workspaceStates[session.activeWorkspaceId] = createEmptyWorkspaceViewState()
  }
  return session.workspaceStates[session.activeWorkspaceId]
}

export function getActiveTab(session: WorkbenchSessionState): WorkbenchTab | null {
  const ws = getActiveWorkspaceState(session)
  if (!ws.activeTabId) return null
  return ws.openTabs.find(t => t.id === ws.activeTabId) ?? null
}

export function recordRecentDocument(
  session: WorkbenchSessionState,
  entry: Omit<RecentDocEntry, 'id' | 'workspaceId' | 'openedAt'> & { openedAt?: number },
): void {
  const wsState = getActiveWorkspaceState(session)
  const id = tabIdFor(entry.kind, entry.docId)
  const next: RecentDocEntry = {
    id,
    kind: entry.kind,
    docId: entry.docId,
    title: entry.title.trim() || '未命名文档',
    workspaceId: session.activeWorkspaceId,
    openedAt: entry.openedAt ?? Date.now(),
    isSample: entry.isSample,
  }
  wsState.recentDocs = [next, ...wsState.recentDocs.filter(d => d.id !== id)].slice(0, 20)
}

export function openDocumentTab(
  session: WorkbenchSessionState,
  input: { kind: DocumentTabKind; docId: string; title: string; isSample?: boolean },
): WorkbenchTab {
  const wsState = getActiveWorkspaceState(session)
  const id = tabIdFor(input.kind, input.docId)
  const now = Date.now()
  let tab = wsState.openTabs.find(t => t.id === id)
  if (tab) {
    tab.title = input.title.trim() || tab.title
    tab.updatedAt = now
    if (input.isSample !== undefined) tab.isSample = input.isSample
  } else {
    tab = {
      id,
      kind: input.kind,
      docId: input.docId,
      title: input.title.trim() || '未命名文档',
      isSample: input.isSample,
      updatedAt: now,
    }
    wsState.openTabs.push(tab)
  }
  wsState.activeTabId = tab.id
  wsState.activeNavId = navIdForTabKind(tab.kind)
  recordRecentDocument(session, {
    kind: tab.kind,
    docId: tab.docId,
    title: tab.title,
    isSample: tab.isSample,
    openedAt: now,
  })
  return tab
}

export function activateDocumentTab(session: WorkbenchSessionState, tabId: string): WorkbenchTab | null {
  const wsState = getActiveWorkspaceState(session)
  const tab = wsState.openTabs.find(t => t.id === tabId)
  if (!tab) return null
  wsState.activeTabId = tab.id
  wsState.activeNavId = navIdForTabKind(tab.kind)
  recordRecentDocument(session, {
    kind: tab.kind,
    docId: tab.docId,
    title: tab.title,
    isSample: tab.isSample,
  })
  return tab
}

export function closeDocumentTab(session: WorkbenchSessionState, tabId: string): WorkbenchTab | null {
  const wsState = getActiveWorkspaceState(session)
  const idx = wsState.openTabs.findIndex(t => t.id === tabId)
  if (idx < 0) return getActiveTab(session)
  wsState.openTabs.splice(idx, 1)

  if (wsState.activeTabId === tabId) {
    if (wsState.openTabs.length === 0) {
      wsState.activeTabId = null
      wsState.activeNavId = 'home'
      return null
    }
    const nextIdx = Math.min(idx, wsState.openTabs.length - 1)
    const nextTab = wsState.openTabs[nextIdx]
    wsState.activeTabId = nextTab.id
    wsState.activeNavId = navIdForTabKind(nextTab.kind)
    return nextTab
  }
  return getActiveTab(session)
}

export function cycleDocumentTab(session: WorkbenchSessionState, delta: -1 | 1): WorkbenchTab | null {
  const wsState = getActiveWorkspaceState(session)
  if (wsState.openTabs.length === 0) return null
  const idx = wsState.openTabs.findIndex(t => t.id === wsState.activeTabId)
  const baseIdx = idx < 0 ? 0 : idx
  const nextIdx = ((baseIdx + delta) % wsState.openTabs.length + wsState.openTabs.length) % wsState.openTabs.length
  return activateDocumentTab(session, wsState.openTabs[nextIdx].id)
}

export function createWorkspaceEntry(
  session: WorkbenchSessionState,
  input: { name: string; kind?: 'local' | 'gateway'; gatewayUrl?: string },
): WorkspaceEntry {
  const now = Date.now()
  const entry: WorkspaceEntry = {
    id: `ws-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: input.name.trim() || `工作区 ${session.workspaces.length + 1}`,
    kind: input.kind === 'gateway' ? 'gateway' : 'local',
    gatewayUrl: input.gatewayUrl?.trim() || undefined,
    createdAt: now,
    lastOpenedAt: now,
  }
  session.workspaces.push(entry)
  session.workspaceStates[entry.id] = createEmptyWorkspaceViewState()
  session.activeWorkspaceId = entry.id
  return entry
}

export function switchWorkspaceEntry(session: WorkbenchSessionState, workspaceId: string): WorkspaceEntry | null {
  const target = session.workspaces.find(w => w.id === workspaceId)
  if (!target) return null
  target.lastOpenedAt = Date.now()
  session.activeWorkspaceId = target.id
  getActiveWorkspaceState(session)
  return target
}

export function renameWorkspaceEntry(session: WorkbenchSessionState, workspaceId: string, name: string): boolean {
  const target = session.workspaces.find(w => w.id === workspaceId)
  const clean = name.trim()
  if (!target || !clean) return false
  target.name = clean
  return true
}

export function removeWorkspaceEntry(session: WorkbenchSessionState, workspaceId: string): boolean {
  if (session.workspaces.length <= 1) return false
  const idx = session.workspaces.findIndex(w => w.id === workspaceId)
  if (idx < 0) return false
  session.workspaces.splice(idx, 1)
  delete session.workspaceStates[workspaceId]
  if (session.activeWorkspaceId === workspaceId) {
    session.activeWorkspaceId = session.workspaces[Math.min(idx, session.workspaces.length - 1)].id
  }
  return true
}

export function toggleModuleDisabledState(session: WorkbenchSessionState, moduleId: string): boolean {
  const clean = moduleId.trim().toLowerCase()
  if (!clean) return false
  const idx = session.disabledModules.indexOf(clean)
  if (idx >= 0) {
    session.disabledModules.splice(idx, 1)
    return false
  }
  session.disabledModules.push(clean)
  return true
}
