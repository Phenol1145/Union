import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { sanitizeSvgMarkup } from './designHelpers'

export interface SvgProvenanceRecord {
    readonly sourcePath?: string
    readonly sourceSha256: string
    readonly sanitizedSha256: string
    readonly strippedCount: number
    readonly warnings: readonly string[]
    readonly sanitizedSvg: string
}

export function computeSvgProvenance(rawSvg: string, sourcePath?: string): SvgProvenanceRecord {
    const sourceSha256 = createHash('sha256').update(rawSvg, 'utf8').digest('hex')
    const sanitized = sanitizeSvgMarkup(rawSvg)
    const sanitizedSha256 = createHash('sha256').update(sanitized.svg, 'utf8').digest('hex')
    return {
        ...(sourcePath ? { sourcePath } : {}),
        sourceSha256,
        sanitizedSha256,
        strippedCount: sanitized.strippedCount,
        warnings: sanitized.warnings,
        sanitizedSvg: sanitized.svg,
    }
}

export function assertWritableDesignPath(targetPath: string, allowedRoot?: string): string {
    if (typeof targetPath !== 'string' || !targetPath.trim() || /[\x00-\x1f\x7f]/.test(targetPath)) {
        throw new Error(`UNSAFE_PATH: invalid design target path "${targetPath}"`)
    }
    if (targetPath.split(/[\\/]/).includes('..')) {
        throw new Error(`UNSAFE_PATH: path traversal not allowed: ${targetPath}`)
    }
    const resolved = path.resolve(targetPath)
    if (allowedRoot) {
        const rootAbs = path.resolve(allowedRoot)
        const rel = path.relative(rootAbs, resolved)
        if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
            throw new Error(`UNSAFE_PATH: design path escapes allowed root: ${targetPath}`)
        }
    }

    if (fs.existsSync(resolved)) {
        const st = fs.lstatSync(resolved)
        if (st.isSymbolicLink() || !st.isFile()) {
            throw new Error(`UNSAFE_PATH: target is symlink or non-file: ${resolved}`)
        }
        try {
            fs.accessSync(resolved, fs.constants.W_OK)
        } catch {
            throw new Error(`READ_ONLY_PATH: target file is read-only: ${resolved}`)
        }
        return resolved
    }

    let cursor = path.dirname(resolved)
    while (cursor && !fs.existsSync(cursor)) {
        const parent = path.dirname(cursor)
        if (parent === cursor) break
        cursor = parent
    }
    if (cursor && fs.existsSync(cursor)) {
        const dStat = fs.lstatSync(cursor)
        if (dStat.isSymbolicLink() || !dStat.isDirectory()) {
            throw new Error(`UNSAFE_PATH: invalid parent directory: ${cursor}`)
        }
        try {
            fs.accessSync(cursor, fs.constants.W_OK)
        } catch {
            throw new Error(`READ_ONLY_PATH: target directory is read-only: ${cursor}`)
        }
    }

    return resolved
}
