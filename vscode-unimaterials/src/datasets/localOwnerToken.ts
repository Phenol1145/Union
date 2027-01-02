import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

// Workspace settings may choose an endpoint, never a credential path or token.
// Read the active instance only on demand and re-check after every switch.
export function localOwnerToken(httpBase: string): string | undefined {
    if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}$/.test(httpBase)) return
    const dir = process.env.UNI_STATE_DIR?.trim() || join(homedir(), '.union')
    if (!isAbsolute(dir)) return
    const file = join(dir, 'active-server.json')
    try {
        const parent = lstatSync(dir)
        if (!parent.isDirectory() || (process.platform !== 'win32' &&
            (parent.uid !== process.getuid?.() || (parent.mode & 0o022)))) return
        const info = lstatSync(file)
        if (!info.isFile()) return
        const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
        try {
            const stat = fstatSync(fd)
            if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536 || stat.ino !== info.ino ||
                stat.dev !== info.dev || (process.platform !== 'win32' &&
                (stat.uid !== process.getuid?.() || (stat.mode & 0o077)))) return
            const meta = JSON.parse(readFileSync(fd, 'utf8'))
            if (meta?.serverUrl === httpBase && typeof meta.token === 'string' &&
                /^[\x21-\x7e]{1,4096}$/.test(meta.token)) return meta.token
        } finally { closeSync(fd) }
    } catch { /* Missing or invalid registry: keep the ordinary anonymous transport. */ }
}
