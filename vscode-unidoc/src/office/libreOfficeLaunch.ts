/**
 * LibreOffice 桌面端联动（B 轨，纯 Node 可测核心）
 *
 * - soffice 二进制解析：显式配置 > UNI_SOFFICE_PATH 环境变量 > 标准候选位姿探测；
 * - `launchInLibreOffice`：detached 拉起系统 LibreOffice GUI 直接打开文件
 *   （soffice 自身会复用已运行实例，重复调用安全）；
 * - `createDebouncedCallback`：外部保存热重载去抖（LibreOffice 落盘为 temp+rename，
 *   会触发一串 watcher 事件，需收敛为一次重载）。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'

/** soffice 标准安装位姿（按探测顺序） */
export const SOFFICE_CANDIDATE_PATHS: readonly string[] = [
    '/usr/local/bin/soffice',
    '/opt/homebrew/bin/soffice',
    '/usr/bin/soffice',
    '/snap/bin/libreoffice',
    '/Applications/LibreOffice.app/Contents/MacOS/soffice'
]

export type FileExistsFn = (p: string) => boolean

/**
 * 解析 soffice 可执行文件路径：
 * 显式配置存在则直接采用（信任用户）；
 * 否则取 UNI_SOFFICE_PATH；最后按候选位姿探测；均未命中返回 null。
 */
export function resolveSofficePath(configured: string | undefined, existsFn: FileExistsFn = (p) => fs.existsSync(p), env: NodeJS.ProcessEnv = process.env): string | null {
    const explicit = (configured ?? '').trim()
    if (explicit) return explicit

    const fromEnv = (env.UNI_SOFFICE_PATH ?? '').trim()
    if (fromEnv) return fromEnv

    for (const candidate of SOFFICE_CANDIDATE_PATHS) {
        if (existsFn(candidate)) return candidate
    }
    return null
}

export interface LaunchOptions {
    sofficePath: string
    /** 注入替身以便测试（缺省真实 spawn） */
    spawnFn?: (command: string, args: string[], options: { detached: boolean; stdio: 'ignore' }) => ChildProcess
}

/** 拉起系统 LibreOffice GUI 打开文件（detached，不阻塞扩展宿主） */
export function launchInLibreOffice(fileFsPath: string, options: LaunchOptions): ChildProcess {
    const spawnFn = options.spawnFn ?? spawn
    const child = spawnFn(options.sofficePath, [fileFsPath], {
        detached: true,
        stdio: 'ignore'
    })
    child.unref()
    return child
}

export interface DebouncedCallback<A extends unknown[] = unknown[]> {
    schedule: (...args: A) => void
    cancel: () => void
}

/** 简单去抖：连续事件收敛为最后一次（热重载防抖） */
export function createDebouncedCallback<A extends unknown[]>(fn: (...args: A) => void, waitMs = 400, timerApi: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } = { setTimeout, clearTimeout }): DebouncedCallback<A> {
    let timer: NodeJS.Timeout | undefined
    const schedule = (...args: A) => {
        if (timer !== undefined) timerApi.clearTimeout(timer)
        timer = timerApi.setTimeout(() => {
            timer = undefined
            fn(...args)
        }, waitMs)
    }
    const cancel = () => {
        if (timer !== undefined) {
            timerApi.clearTimeout(timer)
            timer = undefined
        }
    }
    return { schedule, cancel }
}
