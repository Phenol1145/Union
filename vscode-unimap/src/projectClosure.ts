import * as fs from 'fs'
import * as path from 'path'

/**
 * UniMap 项目闭包聚焦模式（Project Closure Focus Mode）纯逻辑与本地回退模块
 *
 * - 零 vscode 运行时依赖，便于独立单元测试
 * - 定义 `.union/unimap.usv` 项目闭包数据结构与辅助函数
 * - 提供服务端 `storage.closure.*` RPC 响应归一化与本地 `.union/unimap.usv` 优雅降级读写
 */

export const UNION_CLOSURE_DIR = '.union'
export const UNIMAP_CLOSURE_FILE = 'unimap.usv'

const MAP_EXT_RE = /\.(um|olook|mmd|mermaid)$/i
const SKIP_SCAN_DIRS = new Set(['.git', '.union', 'node_modules', '.vscode', 'out', 'dist'])

export interface ClosureFileEntry {
    name: string
    relPath: string
    absPath: string
    physicalId: string
    access: 'ro' | 'rw'
    exists: boolean
    ext: string
}

export interface ActiveProjectClosure {
    projectDir: string
    viewPath: string
    name: string
    writableFiles: ClosureFileEntry[]
    readonlyRefs: ClosureFileEntry[]
}

export interface WorkspaceFolderLike {
    uri?: {
        scheme?: string
        fsPath?: string
    }
}

export interface LocalClosurePinInput {
    physicalId?: string
    relPath?: string
    absPath?: string
    label?: string
    access?: 'ro' | 'rw'
}

export interface LocalClosureUnpinInput {
    physicalId?: string
    relPath?: string
    absPath?: string
}

interface StoredClosureRef {
    physicalId?: string
    relPath?: string
    absPath?: string
    label?: string
    name?: string
    access?: 'ro' | 'rw'
}

interface StoredClosureUsvDoc {
    format?: string
    version?: number
    plugin?: string
    name?: string
    projectDir?: string
    readonlyRefs?: StoredClosureRef[]
    pinnedRefs?: StoredClosureRef[]
    refs?: StoredClosureRef[]
    pins?: StoredClosureRef[]
    updatedAt?: string
}

/** 返回项目目录下的 `.union/unimap.usv` 绝对路径 */
export function closureViewFilePath(projectDir: string): string {
    return path.join(projectDir, UNION_CLOSURE_DIR, UNIMAP_CLOSURE_FILE)
}

/**
 * 从 VSCode workspaceFolders 中探测首个本地 `file:` scheme 工作区目录路径；
 * 无本地工作区时返回 `null`。
 */
export function detectWorkspaceProjectDir(
    workspaceFolders?: ReadonlyArray<WorkspaceFolderLike> | null,
): string | null {
    if (!workspaceFolders || workspaceFolders.length === 0) return null
    for (const folder of workspaceFolders) {
        const uri = folder?.uri
        if (!uri || uri.scheme !== 'file') continue
        const fsPath = typeof uri.fsPath === 'string' ? uri.fsPath.trim() : ''
        if (fsPath) return fsPath
    }
    return null
}

/** 检查指定项目目录下是否存在本地 `.union/unimap.usv` 闭包文件 */
export function hasLocalUnionClosure(projectDir: string | null | undefined): boolean {
    if (!projectDir || !projectDir.trim()) return false
    try {
        return fs.existsSync(closureViewFilePath(projectDir))
    } catch {
        return false
    }
}

/** 格式化项目闭包模式下的 TreeView description */
export function formatClosureViewDescription(
    closure: ActiveProjectClosure,
    vaultName?: string,
): string {
    const label = (closure.name || path.basename(closure.projectDir) || closure.projectDir).trim()
    const rwCount = closure.writableFiles.length
    const roCount = closure.readonlyRefs.length
    const base = `项目闭包: ${label} (${rwCount}可写 · ${roCount}只读)`
    const trimmedVault = typeof vaultName === 'string' ? vaultName.trim() : ''
    return trimmedVault ? `${base} · ${trimmedVault}` : base
}

function toPosixPath(p: string): string {
    return p.replace(/\\/g, '/')
}

function extOf(nameOrPath: string): string {
    const ext = path.extname(nameOrPath || '').toLowerCase()
    return ext
}

function normalizeEntry(raw: unknown, fallbackAccess: 'ro' | 'rw'): ClosureFileEntry | null {
    if (!raw || typeof raw !== 'object') return null
    const obj = raw as Record<string, unknown>
    const absPath = typeof obj.absPath === 'string' ? obj.absPath.trim() : ''
    const relPath = typeof obj.relPath === 'string' ? toPosixPath(obj.relPath.trim()) : ''
    const rawName = typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim()
        : typeof obj.label === 'string' && obj.label.trim()
            ? obj.label.trim()
            : path.basename(absPath || relPath)
    if (!rawName && !absPath && !relPath) return null
    const name = rawName || path.basename(absPath || relPath)
    const physicalId = typeof obj.physicalId === 'string' && obj.physicalId.trim()
        ? obj.physicalId.trim()
        : (relPath ? `vault://${relPath}` : absPath)
    const access: 'ro' | 'rw' = obj.access === 'ro' || obj.access === 'rw' ? obj.access : fallbackAccess
    const exists = typeof obj.exists === 'boolean'
        ? obj.exists
        : (absPath ? fs.existsSync(absPath) : true)
    const ext = typeof obj.ext === 'string' && obj.ext.trim()
        ? obj.ext.trim().toLowerCase()
        : extOf(absPath || relPath || name)
    return {
        name,
        relPath,
        absPath,
        physicalId,
        access,
        exists,
        ext,
    }
}

/**
 * 归一化服务端 `storage.closure.resolve` RPC 返回载荷为标准 `ActiveProjectClosure`。
 * 兼容 `{ writableFiles, readonlyRefs }`、`{ files }`、`{ closure: ... }` 等可能返回结构。
 */
export function normalizeClosureResolveResult(
    raw: unknown,
    fallbackProjectDir: string,
): ActiveProjectClosure | null {
    if (!raw || typeof raw !== 'object') return null
    const root = raw as Record<string, unknown>
    const payload = (root.closure && typeof root.closure === 'object'
        ? root.closure
        : root) as Record<string, unknown>

    const projectDir = typeof payload.projectDir === 'string' && payload.projectDir.trim()
        ? payload.projectDir.trim()
        : fallbackProjectDir
    const viewPath = typeof payload.viewPath === 'string' && payload.viewPath.trim()
        ? payload.viewPath.trim()
        : closureViewFilePath(projectDir)
    const name = typeof payload.name === 'string' && payload.name.trim()
        ? payload.name.trim()
        : (path.basename(projectDir) || projectDir)

    const writableFiles: ClosureFileEntry[] = []
    const readonlyRefs: ClosureFileEntry[] = []

    if (Array.isArray(payload.writableFiles)) {
        for (const item of payload.writableFiles) {
            const entry = normalizeEntry(item, 'rw')
            if (entry) writableFiles.push(entry)
        }
    }
    if (Array.isArray(payload.readonlyRefs)) {
        for (const item of payload.readonlyRefs) {
            const entry = normalizeEntry(item, 'ro')
            if (entry) readonlyRefs.push(entry)
        }
    }

    if (writableFiles.length === 0 && readonlyRefs.length === 0 && Array.isArray(payload.files)) {
        for (const item of payload.files) {
            const entry = normalizeEntry(item, 'rw')
            if (!entry) continue
            if (entry.access === 'ro') readonlyRefs.push(entry)
            else writableFiles.push(entry)
        }
    }

    return {
        projectDir,
        viewPath,
        name,
        writableFiles,
        readonlyRefs,
    }
}

/** 扫描本地项目目录中的可写导图文件（.um / .olook / .mmd / .mermaid），跳过隐藏/构建目录 */
function scanLocalWritableMaps(projectDir: string, maxDepth = 4): ClosureFileEntry[] {
    const results: ClosureFileEntry[] = []
    const walk = (dir: string, depth: number): void => {
        if (depth > maxDepth) return
        let entries: fs.Dirent[]
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true })
        } catch {
            return
        }
        entries.sort((a, b) => a.name.localeCompare(b.name))
        for (const dirent of entries) {
            if (dirent.name.startsWith('.') && SKIP_SCAN_DIRS.has(dirent.name)) continue
            if (SKIP_SCAN_DIRS.has(dirent.name)) continue
            const fullPath = path.join(dir, dirent.name)
            if (dirent.isDirectory()) {
                if (dirent.name.startsWith('.')) continue
                walk(fullPath, depth + 1)
            } else if (dirent.isFile() && MAP_EXT_RE.test(dirent.name)) {
                const relPath = toPosixPath(path.relative(projectDir, fullPath))
                results.push({
                    name: dirent.name,
                    relPath,
                    absPath: fullPath,
                    physicalId: fullPath,
                    access: 'rw',
                    exists: true,
                    ext: extOf(dirent.name),
                })
            }
        }
    }
    walk(projectDir, 0)
    return results
}

function readLocalUsvDoc(viewPath: string): StoredClosureUsvDoc | null {
    try {
        const text = fs.readFileSync(viewPath, 'utf8')
        const parsed = JSON.parse(text) as unknown
        if (parsed && typeof parsed === 'object') {
            return parsed as StoredClosureUsvDoc
        }
        return {}
    } catch {
        return null
    }
}

function extractStoredReadonlyRefs(doc: StoredClosureUsvDoc | null): StoredClosureRef[] {
    if (!doc) return []
    const rawList = doc.readonlyRefs ?? doc.pinnedRefs ?? doc.refs ?? doc.pins
    if (!Array.isArray(rawList)) return []
    return rawList.filter((item): item is StoredClosureRef => Boolean(item && typeof item === 'object'))
}

/**
 * 本地回退解析 `.union/unimap.usv`（当 UniDataEngine daemon 尚未重启或暂不支持 `storage.closure.resolve` 时使用）。
 */
export function resolveLocalClosureFallback(projectDir: string): ActiveProjectClosure | null {
    if (!hasLocalUnionClosure(projectDir)) return null
    const viewPath = closureViewFilePath(projectDir)
    const doc = readLocalUsvDoc(viewPath)
    const name = (typeof doc?.name === 'string' && doc.name.trim())
        ? doc.name.trim()
        : (path.basename(projectDir) || projectDir)

    const writableFiles = scanLocalWritableMaps(projectDir)
    const readonlyRefs: ClosureFileEntry[] = []
    for (const ref of extractStoredReadonlyRefs(doc)) {
        const entry = normalizeEntry(ref, 'ro')
        if (entry) readonlyRefs.push(entry)
    }

    return {
        projectDir,
        viewPath,
        name,
        writableFiles,
        readonlyRefs,
    }
}

/** 本地回退初始化 `.union/unimap.usv` */
export function initLocalClosureFallback(projectDir: string, name?: string): ActiveProjectClosure {
    const unionDir = path.join(projectDir, UNION_CLOSURE_DIR)
    const viewPath = closureViewFilePath(projectDir)
    fs.mkdirSync(unionDir, { recursive: true })
    if (!fs.existsSync(viewPath)) {
        const doc: StoredClosureUsvDoc = {
            format: 'uni-storage-view',
            version: 1,
            plugin: 'unimap',
            name: (name && name.trim()) || path.basename(projectDir) || 'Project',
            projectDir,
            readonlyRefs: [],
            updatedAt: new Date().toISOString(),
        }
        fs.writeFileSync(viewPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
    }
    return resolveLocalClosureFallback(projectDir) ?? {
        projectDir,
        viewPath,
        name: (name && name.trim()) || path.basename(projectDir) || 'Project',
        writableFiles: scanLocalWritableMaps(projectDir),
        readonlyRefs: [],
    }
}

/** 本地回退：向 `.union/unimap.usv` 追加只读引用（按 physicalId / absPath / relPath 去重） */
export function pinLocalClosureFallback(
    projectDir: string,
    input: LocalClosurePinInput,
): ActiveProjectClosure {
    const viewPath = closureViewFilePath(projectDir)
    if (!fs.existsSync(viewPath)) {
        initLocalClosureFallback(projectDir)
    }
    const existingDoc = readLocalUsvDoc(viewPath) ?? {
        format: 'uni-storage-view',
        version: 1,
        plugin: 'unimap',
        name: path.basename(projectDir) || 'Project',
        projectDir,
    }
    const refs = extractStoredReadonlyRefs(existingDoc)
    const nextRef: StoredClosureRef = {
        physicalId: input.physicalId || (input.relPath ? `vault://${toPosixPath(input.relPath)}` : input.absPath || ''),
        relPath: input.relPath ? toPosixPath(input.relPath) : '',
        absPath: input.absPath || '',
        label: input.label || path.basename(input.absPath || input.relPath || ''),
        access: input.access ?? 'ro',
    }
    const duplicate = refs.some(r =>
        (nextRef.physicalId && r.physicalId === nextRef.physicalId)
        || (nextRef.absPath && r.absPath === nextRef.absPath)
        || (nextRef.relPath && r.relPath === nextRef.relPath),
    )
    if (!duplicate) {
        refs.push(nextRef)
    }
    const updated: StoredClosureUsvDoc = {
        ...existingDoc,
        plugin: 'unimap',
        projectDir,
        readonlyRefs: refs,
        updatedAt: new Date().toISOString(),
    }
    fs.writeFileSync(viewPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')
    return resolveLocalClosureFallback(projectDir) ?? {
        projectDir,
        viewPath,
        name: existingDoc.name || path.basename(projectDir) || 'Project',
        writableFiles: scanLocalWritableMaps(projectDir),
        readonlyRefs: [],
    }
}

/** 本地回退：从 `.union/unimap.usv` 移除只读引用 */
export function unpinLocalClosureFallback(
    projectDir: string,
    target: LocalClosureUnpinInput,
): ActiveProjectClosure {
    const viewPath = closureViewFilePath(projectDir)
    if (!fs.existsSync(viewPath)) {
        return {
            projectDir,
            viewPath,
            name: path.basename(projectDir) || 'Project',
            writableFiles: scanLocalWritableMaps(projectDir),
            readonlyRefs: [],
        }
    }
    const existingDoc = readLocalUsvDoc(viewPath) ?? {}
    const refs = extractStoredReadonlyRefs(existingDoc)
    const filtered = refs.filter(r => {
        if (target.physicalId && r.physicalId === target.physicalId) return false
        if (target.absPath && r.absPath === target.absPath) return false
        if (target.relPath && r.relPath && toPosixPath(r.relPath) === toPosixPath(target.relPath)) return false
        return true
    })
    const updated: StoredClosureUsvDoc = {
        ...existingDoc,
        plugin: 'unimap',
        projectDir,
        readonlyRefs: filtered,
        updatedAt: new Date().toISOString(),
    }
    fs.writeFileSync(viewPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')
    return resolveLocalClosureFallback(projectDir) ?? {
        projectDir,
        viewPath,
        name: existingDoc.name || path.basename(projectDir) || 'Project',
        writableFiles: scanLocalWritableMaps(projectDir),
        readonlyRefs: [],
    }
}

/** 在项目目录中生成不冲突的分叉副本绝对路径（例如 `arch.um` -> `arch.um` 或 `arch (copy).um` / `arch (copy 2).um`） */
export function uniqueProjectCopyPath(projectDir: string, sourceFileName: string): string {
    const cleanName = path.basename(sourceFileName || 'forked-map.um')
    const ext = path.extname(cleanName) || '.um'
    const stem = cleanName.slice(0, cleanName.length - ext.length) || 'forked-map'
    let candidate = path.join(projectDir, `${stem}${ext}`)
    if (!fs.existsSync(candidate)) return candidate
    candidate = path.join(projectDir, `${stem} (copy)${ext}`)
    let index = 2
    while (fs.existsSync(candidate)) {
        candidate = path.join(projectDir, `${stem} (copy ${index})${ext}`)
        index += 1
    }
    return candidate
}
