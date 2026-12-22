import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as vscode from 'vscode'
import { mergeUnikeysConfigs, parseUnikeysConfig, starterUnikeysConfig, serializeUnikeysConfig, type UnikeysConfig } from '../../src/services/unikeys/schema'

/**
 * Unikeys 统一配置文件（纯客户端快捷键配置，跨端双向同步的 VSCode 侧）
 *
 * - 项目级：工作区文件夹 .unimap/unikeys.json（无工作区时回落全局）
 * - 全局级：$XDG_CONFIG_HOME/unimap/unikeys.json，缺省 ~/.config/unimap/unikeys.json
 * - 合并语义与 web 端一致：全局为底、项目覆盖（mergeUnikeysConfigs）
 * - fs.watch 目录级监听（对原子 rename 稳健）→ onChange 回调热重载
 */

/** 全局配置路径（UNI_STATE_DIR / XDG 感知） */
export function globalUnikeysPath(): string {
    const stateDir = process.env.UNI_STATE_DIR?.trim()
    if (stateDir && path.isAbsolute(stateDir)) {
        return path.join(stateDir, 'unikeys', 'unikeys.json')
    }
    const xdg = process.env.XDG_CONFIG_HOME
    const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), '.config')
    return path.join(base, 'unimap', 'unikeys.json')
}

/** 项目级配置路径：工作区文件夹 .unimap/unikeys.json（无工作区回落全局） */
export function projectUnikeysPath(): string {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    if (!ws) return globalUnikeysPath()
    return path.join(ws, '.unimap', 'unikeys.json')
}

function readMaybe(file: string): unknown {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
        return null
    }
}

export interface UnikeysFileConfig {
    /** 合并后的配置（全局 ⊕ 项目） */
    merged: UnikeysConfig
    /** 解析问题（坏 JSON / 坏条目） */
    issues: string[]
    paths: { global: string; project: string }
}

/** 读全局 + 项目两级并合并（与 web 端 readAll 同语义） */
export function loadUnikeysFiles(): UnikeysFileConfig {
    const globalFile = globalUnikeysPath()
    const projectFile = projectUnikeysPath()
    const globalParsed = parseUnikeysConfig(readMaybe(globalFile))
    const projectParsed = parseUnikeysConfig(readMaybe(projectFile))
    const issues = [
        ...globalParsed.issues.map(i => `[全局 ${globalFile}] ${i}`),
        ...projectParsed.issues.map(i => `[项目 ${projectFile}] ${i}`),
    ]
    return {
        merged: mergeUnikeysConfigs(globalParsed.config, projectParsed.config),
        issues,
        paths: { global: globalFile, project: projectFile },
    }
}

/** 原子写入（tmp + rename）；scope 对应两级路径 */
export function writeUnikeysFile(scope: 'global' | 'project', content: string): string {
    const file = scope === 'global' ? globalUnikeysPath() : projectUnikeysPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, file)
    return file
}

/** 不存在时以起手模板创建并返回路径 */
export function ensureUnikeysFile(scope: 'global' | 'project'): string {
    const file = scope === 'global' ? globalUnikeysPath() : projectUnikeysPath()
    if (!fs.existsSync(file)) {
        writeUnikeysFile(scope, serializeUnikeysConfig(starterUnikeysConfig()))
    }
    return file
}

/**
 * 监听两级配置文件变更（目录级 fs.watch + 防抖）。
 * 返回释放函数。
 */
export function watchUnikeysFiles(onChange: () => void): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null
    const fire = (): void => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(onChange, 150)
    }

    const watchers: Array<fs.FSWatcher | null> = []
    const watchScope = (file: string): void => {
        const dir = path.dirname(file)
        const base = path.basename(file)
        try {
            watchers.push(fs.watch(dir, (_event, filename) => {
                if (filename === base) fire()
            }))
        } catch {
            watchers.push(null) // 目录不存在：写入时会重建，调用方可重挂
        }
    }

    watchScope(projectUnikeysPath())
    watchScope(globalUnikeysPath())

    return () => {
        if (timer) clearTimeout(timer)
        for (const w of watchers) w?.close()
        watchers.length = 0
    }
}
