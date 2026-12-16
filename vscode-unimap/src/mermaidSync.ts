/**
 * Webview ↔ TextDocument 文本同步守卫（纯函数，无 vscode 依赖，可无头测试）
 *
 * 根因修复「重编译吞字 / 光标跳跃」：webview 防抖 edit 消息（可能多条在途）经
 * applyEdit 异步落盘后触发 onDidChangeTextDocument。若只用单个 lastTextFromWebview
 * 比对，早先 edit 的文档事件会因与最新已发送文本不一致而被误判为「外部变更」，
 * 进而回推 setText 用旧文本覆盖 webview 中用户正在输入的最新内容。
 *
 * 方案：knownWebviewTexts 集合 + 编辑序列号双重校验——
 * - webview 发出的每条 edit 文本都记入集合；文档变更事件文本命中集合即视为
 *   自身回声（消费后移除），绝不回推 setText；
 * - 未命中集合的文档变更才是外部变更（undo / redo / 其他客户端），回推 setText。
 */

/** 已发送文本集合容量上限（超出按插入序淘汰最旧，防长会话膨胀） */
const KNOWN_TEXTS_LIMIT = 64

export interface WebviewEditSync {
    /** 最近一次 webview edit 的序列号（单调递增；过期消息直接丢弃） */
    lastSeq: number
    /** webview 已发送、等待文档回声确认的文本集合 */
    knownWebviewTexts: Set<string>
}

export function createWebviewEditSync(): WebviewEditSync {
    return { lastSeq: 0, knownWebviewTexts: new Set() }
}

/**
 * 登记 webview 发来的 edit 文本。
 * @returns false 表示序列号过期或文本与集合语义重复，应忽略该消息
 */
export function noteWebviewEdit(sync: WebviewEditSync, text: string, seq?: number): boolean {
    if (typeof seq === 'number') {
        if (seq <= sync.lastSeq) return false
        sync.lastSeq = seq
    }
    sync.knownWebviewTexts.add(text)
    while (sync.knownWebviewTexts.size > KNOWN_TEXTS_LIMIT) {
        const oldest = sync.knownWebviewTexts.values().next().value
        if (oldest === undefined) break
        sync.knownWebviewTexts.delete(oldest)
    }
    return true
}

/**
 * 分类 onDidChangeTextDocument 之后的文档全文：
 * - true  → 外部变更，需要向 webview 回推 setText
 * - false → webview 自身编辑的回声（吞字根因），静默吞掉
 */
export function shouldPushTextToWebview(sync: WebviewEditSync, documentText: string): boolean {
    if (sync.knownWebviewTexts.has(documentText)) {
        sync.knownWebviewTexts.delete(documentText)
        return false
    }
    return true
}

/** 文档关闭 / 保存落定后清空在途集合 */
export function resetWebviewEditSync(sync: WebviewEditSync): void {
    sync.lastSeq = 0
    sync.knownWebviewTexts.clear()
}
