import { randomBytes } from 'crypto'

/** Webview 内联脚本 CSP nonce（每次渲染 HTML 生成一次） */
export function createNonce(): string {
    return randomBytes(16).toString('base64').replace(/[^A-Za-z0-9]/g, '')
}
