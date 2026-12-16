import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/**
 * Unikeys 统一配置文件定位（纯客户端快捷键配置，与 Vault 数据无关）
 *
 * - 全局级：$XDG_CONFIG_HOME/unimap/unikeys.json，缺省 ~/.config/unimap/unikeys.json
 * - 项目级：工作区文件夹 .unimap/unikeys.json（见 extension.projectUnikeysPath）
 */

/** 全局配置路径（XDG 感知） */
export function globalUnikeysPath(): string {
    const xdg = process.env.XDG_CONFIG_HOME
    const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), '.config')
    return path.join(base, 'unimap', 'unikeys.json')
}

export interface UnikeysFileResult {
    /** 文件存在且读到内容（UTF-8 文本）；不存在返回 null */
    text: string | null
}

export function readUnikeysFile(file: string): UnikeysFileResult {
    try {
        return { text: fs.readFileSync(file, 'utf8') }
    } catch {
        return { text: null }
    }
}

/** 原子写入：临时文件 + rename（避免读端看到半截 JSON） */
export function writeUnikeysFile(file: string, text: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
    fs.writeFileSync(tmp, text, 'utf8')
    fs.renameSync(tmp, file)
}

/** 宽松解析（文件可能是 null / 坏 JSON） */
export function parseMaybeJson(text: string | null): unknown {
    if (!text) return null
    try {
        return JSON.parse(text)
    } catch {
        return null
    }
}
