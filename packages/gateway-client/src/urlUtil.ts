/**
 * URL 归一化工具（remoteClient 与 discovery 共享，避免相互依赖形成环）
 */

export const DEFAULT_UNIGATEWAY_SERVER_URL = 'http://127.0.0.1:47290';
/** @deprecated Use DEFAULT_UNIGATEWAY_SERVER_URL. */
export const DEFAULT_UNIENGINE_SERVER_URL = DEFAULT_UNIGATEWAY_SERVER_URL;

export interface NormalizedEndpoints {
  httpBase: string;
  wsUrl: string;
}

/** 归一化 serverUrl：补全协议、去掉尾斜杠、推导 WebSocket 端点 */
export function normalizeServerUrl(serverUrl: string): NormalizedEndpoints {
  let raw = (serverUrl || DEFAULT_UNIGATEWAY_SERVER_URL).trim();
  if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
  const base = raw.replace(/\/+$/, '');
  const wsBase = base.replace(/^http/i, 'ws');
  return { httpBase: base, wsUrl: `${wsBase}/ws` };
}
