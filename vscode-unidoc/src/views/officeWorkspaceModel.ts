/**
 * UniOffice 工作台树模型（纯逻辑，零 vscode 依赖，可被 node --test 直接单测）
 *
 * 职责：工作区 / Vault Office 文件扫描与归类、扫描根去重、
 * LibreOffice 后端状态节点文案格式化、侧边栏转换目标 URI 提取。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { LibreOfficeBackendMode } from '../office/backendRouting'

export type OfficeFileCategory = 'document' | 'spreadsheet' | 'presentation' | 'native'

export interface OfficeCategoryMeta {
    category: OfficeFileCategory
    label: string
    extensions: readonly string[]
}

/** 文档库分区定义（顺序即侧边栏展示顺序，仅展示非空分区） */
export const OFFICE_FILE_CATEGORIES: readonly OfficeCategoryMeta[] = [
    { category: 'document', label: '文档 (.docx / .doc / .odt / .rtf)', extensions: ['docx', 'doc', 'odt', 'rtf'] },
    { category: 'spreadsheet', label: '表格 (.xlsx / .xls / .ods / .csv)', extensions: ['xlsx', 'xls', 'ods', 'csv'] },
    { category: 'presentation', label: '演示文稿 (.pptx / .ppt / .odp)', extensions: ['pptx', 'ppt', 'odp'] },
    { category: 'native', label: '结构化长文 (.udoc / .unidoc)', extensions: ['udoc', 'unidoc'] }
]

const CATEGORY_BY_EXTENSION: ReadonlyMap<string, OfficeFileCategory> = new Map(
    OFFICE_FILE_CATEGORIES.flatMap((meta) => meta.extensions.map((ext) => [ext, meta.category] as const))
)

const NATIVE_EXTENSIONS: ReadonlySet<string> = new Set(
    OFFICE_FILE_CATEGORIES.find((meta) => meta.category === 'native')?.extensions ?? []
)

/** LibreOffice 可转换的 Office 扩展名（不含结构化长文） */
export const CONVERTIBLE_OFFICE_EXTENSIONS: ReadonlySet<string> = new Set(
    OFFICE_FILE_CATEGORIES.filter((meta) => meta.category !== 'native').flatMap((meta) => [...meta.extensions])
)

export function extensionOf(fileName: string): string {
    const idx = fileName.lastIndexOf('.')
    if (idx <= 0 || idx === fileName.length - 1) return ''
    return fileName.slice(idx + 1).toLowerCase()
}

export function categorizeOfficeFile(fileName: string): OfficeFileCategory | null {
    return CATEGORY_BY_EXTENSION.get(extensionOf(fileName)) ?? null
}

export function isUnidocNativeFile(fileName: string): boolean {
    return NATIVE_EXTENSIONS.has(extensionOf(fileName))
}

// ---------- 文件扫描 ----------

/** 扫描时跳过的目录名（依赖 / 构建产物 / Uni 元数据） */
export const DEFAULT_SCAN_EXCLUDE_DIRS: readonly string[] = [
    'node_modules',
    '.git',
    'dist',
    'out',
    '.unimap',
    '.unidataset',
    '.vscode',
    '.vscode-test',
    'build',
    'target',
    'coverage',
    '.cache'
]

export const DEFAULT_MAX_SCAN_DEPTH = 8
export const DEFAULT_MAX_SCAN_FILES = 500

export interface OfficeScanOptions {
    maxDepth?: number
    maxFiles?: number
    excludeDirs?: readonly string[]
}

export interface OfficeFileEntry {
    /** 绝对路径 */
    filePath: string
    /** 相对扫描根的展示路径（/ 分隔） */
    relPath: string
    category: OfficeFileCategory
}

export interface OfficeScanResult {
    entries: OfficeFileEntry[]
    /** 是否因达到 maxFiles 上限而截断 */
    truncated: boolean
}

function normalizeExcludes(excludeDirs: readonly string[]): ReadonlySet<string> {
    return new Set(excludeDirs.map((d) => d.trim()).filter(Boolean))
}

function isSameOrInside(outer: string, inner: string): boolean {
    if (outer === inner) return true
    return inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep)
}

/** 扫描根去重：相同 / 嵌套的根只保留最外层（工作区根 + Vault 根重叠场景） */
export function dedupeScanRoots(roots: string[]): string[] {
    const unique = Array.from(new Set(roots.map((r) => r.trim()).filter(Boolean).map((r) => path.resolve(r))))
    unique.sort((a, b) => a.split(path.sep).length - b.split(path.sep).length || a.localeCompare(b))
    const kept: string[] = []
    for (const candidate of unique) {
        if (kept.some((k) => isSameOrInside(k, candidate))) continue
        kept.push(candidate)
    }
    return kept
}

/**
 * 递归扫描各根目录下的 Office / Unidoc 文件（同步、有界：深度 + 数量上限，排除目录剪枝）
 */
export function scanOfficeFiles(roots: string[], options: OfficeScanOptions = {}): OfficeScanResult {
    const maxDepth = options.maxDepth ?? DEFAULT_MAX_SCAN_DEPTH
    const maxFiles = options.maxFiles ?? DEFAULT_MAX_SCAN_FILES
    const excludes = normalizeExcludes(options.excludeDirs ?? DEFAULT_SCAN_EXCLUDE_DIRS)

    const entries: OfficeFileEntry[] = []
    const seen = new Set<string>()
    let truncated = false

    const walk = (root: string, relDir: string, depth: number): void => {
        if (truncated) return
        const absDir = relDir ? path.join(root, relDir) : root
        let dirents: fs.Dirent[]
        try {
            dirents = fs.readdirSync(absDir, { withFileTypes: true })
        } catch {
            return
        }

        const subdirs: string[] = []
        for (const dirent of dirents) {
            if (dirent.isDirectory()) {
                if (!excludes.has(dirent.name) && depth < maxDepth) subdirs.push(dirent.name)
                continue
            }
            if (!dirent.isFile()) continue
            const category = categorizeOfficeFile(dirent.name)
            if (!category) continue
            if (entries.length >= maxFiles) {
                truncated = true
                break
            }
            const filePath = path.join(absDir, dirent.name)
            if (seen.has(filePath)) continue
            seen.add(filePath)
            entries.push({
                filePath,
                relPath: relDir ? `${relDir}/${dirent.name}` : dirent.name,
                category
            })
        }

        for (const subdir of subdirs) {
            if (truncated) return
            walk(root, relDir ? `${relDir}/${subdir}` : subdir, depth + 1)
        }
    }

    for (const root of dedupeScanRoots(roots)) {
        walk(root, '', 0)
    }

    return { entries, truncated }
}

export interface OfficeCategoryGroup {
    category: OfficeFileCategory
    label: string
    files: OfficeFileEntry[]
}

/** 按固定分区顺序分组（仅保留非空分区，组内按展示路径排序） */
export function groupOfficeFilesByCategory(entries: OfficeFileEntry[]): OfficeCategoryGroup[] {
    const groups: OfficeCategoryGroup[] = []
    for (const meta of OFFICE_FILE_CATEGORIES) {
        const files = entries
            .filter((e) => e.category === meta.category)
            .sort(
                (a, b) =>
                    a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: 'base' }) ||
                    a.filePath.localeCompare(b.filePath)
            )
        if (files.length > 0) {
            groups.push({ category: meta.category, label: meta.label, files })
        }
    }
    return groups
}

// ---------- 后端引擎状态节点 ----------

export type OfficeBackendStatusKind = 'pending' | 'off' | 'online' | 'no-soffice' | 'offline'

export interface OfficeBackendStatusState {
    kind: OfficeBackendStatusKind
    mode: LibreOfficeBackendMode
    version?: string | null
    unoAvailable?: boolean
    binaryPath?: string | null
    reason?: string
}

export interface OfficeBackendStatusView {
    label: string
    detail: string
    tone: 'ok' | 'warn' | 'info'
}

/** 后端状态 → 侧边栏状态行文案（online 绿勾 / 其余橙警或蓝信息） */
export function formatBackendStatus(state: OfficeBackendStatusState): OfficeBackendStatusView {
    switch (state.kind) {
        case 'online': {
            const versionPart = `LibreOffice${state.version ? ` ${state.version}` : ''}`
            return {
                label: `${versionPart} · 就绪${state.unoAvailable ? ' (UNO)' : ''}`,
                detail: state.binaryPath ? `后端二进制：${state.binaryPath}` : '经 UniEngine Server headless soffice 检视',
                tone: 'ok'
            }
        }
        case 'no-soffice':
            return {
                label: '轻量本地解析（Server 离线 / soffice 未就绪）',
                detail: 'UniEngine Server 可达，但未发现 LibreOffice（soffice）。可安装 LibreOffice 或设置 unidoc.sofficePath。',
                tone: 'warn'
            }
        case 'offline':
            return {
                label: '轻量本地解析（Server 离线 / soffice 未就绪）',
                detail: state.reason
                    ? `无法连接 UniEngine Server：${state.reason}。Office 文件将以轻量本地解析打开。`
                    : '无法连接 UniEngine Server。Office 文件将以轻量本地解析打开。',
                tone: 'warn'
            }
        case 'off':
            return {
                label: '轻量本地解析（LibreOffice 后端已关闭）',
                detail: 'unidoc.libreofficeBackend = off，始终使用轻量本地解析。',
                tone: 'info'
            }
        case 'pending':
        default:
            return {
                label: '正在检测后端状态…',
                detail: '探活 UniEngine Server office.health（LibreOffice / soffice）。',
                tone: 'info'
            }
    }
}

// ---------- 侧边栏转换目标提取 ----------

/**
 * 从命令参数中提取待转换源文件路径：
 * 侧边栏 OfficeWorkspaceItem（{ filePath }）、vscode.Uri（{ fsPath, scheme: 'file' }）或裸字符串。
 */
export function extractConversionSourceFsPath(target: unknown): string | undefined {
    if (!target) return undefined
    if (typeof target === 'string') {
        const trimmed = target.trim()
        return trimmed || undefined
    }
    if (typeof target !== 'object') return undefined
    const obj = target as Record<string, unknown>
    if (typeof obj.filePath === 'string' && obj.filePath.trim()) return obj.filePath
    if (typeof obj.fsPath === 'string' && obj.fsPath.trim()) {
        const scheme = obj.scheme
        if (scheme === undefined || scheme === 'file') return obj.fsPath
    }
    return undefined
}
