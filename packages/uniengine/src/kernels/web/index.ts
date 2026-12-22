/**
 * Web Kernel — 统一网络访问效应内核
 *
 * 能力：
 * - 可注入 fetch transport（便于单测与代理替换）
 * - AbortController 超时控制
 * - 可配置重试（仅针对网络错误、超时与 5xx，不重试策略拦截与 4xx）
 * - 域名白名单 / 黑名单与自定义策略钩子（policyHook）
 * - 可选 TTL 内存缓存（GET 请求默认可命中）
 */

import { CdpBrowserManager, type CdpBrowserManagerOptions } from '../cdpBrowser.js';

export type WebTransport = (input: string, init?: RequestInit) => Promise<Response>;

export interface WebPolicyContext {
  url: string;
  parsedUrl: URL;
  method: string;
  headers: Record<string, string>;
}

export type WebPolicyHook = (
  ctx: WebPolicyContext
) => void | boolean | Promise<void | boolean>;

export interface WebCacheOptions {
  enabled?: boolean;
  defaultTtlMs?: number;
  maxEntries?: number;
}

export interface WebPolicyOptions {
  /** 域名白名单（如 ['api.example.com', 'github.com']，匹配精确域名及其子域名） */
  allowedDomains?: string[];
  /** 域名黑名单（优先于白名单） */
  blockedDomains?: string[];
  /** 自定义策略拦截钩子：返回 false 或抛错即拒绝请求 */
  policyHook?: WebPolicyHook;
}

export interface WebKernelOptions extends WebPolicyOptions {
  transport?: WebTransport;
  defaultTimeoutMs?: number;
  defaultRetries?: number;
  retryDelayMs?: number;
  cache?: WebCacheOptions;
  /** Optional pre-configured embedded CDP browser manager */
  browser?: CdpBrowserManager;
  /** Optional configuration for the default embedded CDP browser manager */
  cdpOptions?: CdpBrowserManagerOptions;
}

export interface WebRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array | ArrayBuffer;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  /** 单次请求缓存覆盖：false 禁用缓存，数字指定该次 TTL（ms） */
  cacheTtlMs?: number | false;
  signal?: AbortSignal;
}

export interface WebRawResponse {
  url: string;
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  bodyText: string;
  fromCache: boolean;
}

export interface WebSseResult {
  url: string;
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  isEventStream: boolean;
  /** 非 SSE 响应（例如服务端降级返回 application/json）时的完整响应文本 */
  bodyText?: string;
}

export class WebKernelError extends Error {
  public readonly code: 'POLICY_BLOCKED' | 'TIMEOUT' | 'HTTP_ERROR' | 'NETWORK_ERROR' | 'INVALID_URL';
  public readonly status?: number;
  public readonly url?: string;

  constructor(
    code: 'POLICY_BLOCKED' | 'TIMEOUT' | 'HTTP_ERROR' | 'NETWORK_ERROR' | 'INVALID_URL',
    message: string,
    extra?: { status?: number; url?: string; cause?: unknown }
  ) {
    super(message, extra?.cause !== undefined ? { cause: extra.cause } : undefined);
    this.name = 'WebKernelError';
    this.code = code;
    this.status = extra?.status;
    this.url = extra?.url;
  }
}

interface WebCacheEntry {
  response: WebRawResponse;
  expiresAt: number;
}

function domainMatches(hostname: string, pattern: string): boolean {
  const host = hostname.toLowerCase();
  const pat = pattern.toLowerCase().replace(/^\*\./, '');
  return host === pat || host.endsWith(`.${pat}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class WebKernel {
  public readonly browser: CdpBrowserManager;
  private readonly transport: WebTransport;
  private readonly defaultTimeoutMs: number;
  private readonly defaultRetries: number;
  private readonly retryDelayMs: number;
  private readonly allowedDomains?: string[];
  private readonly blockedDomains?: string[];
  private readonly policyHook?: WebPolicyHook;
  private readonly cacheEnabled: boolean;
  private readonly defaultCacheTtlMs: number;
  private readonly maxCacheEntries: number;
  private readonly cache = new Map<string, WebCacheEntry>();

  constructor(options: WebKernelOptions = {}) {
    this.browser = options.browser ?? new CdpBrowserManager(options.cdpOptions);
    this.transport = options.transport ?? (async () => {
      throw new WebKernelError('POLICY_BLOCKED', 'UniFlowEngine 网络服务未配置');
    });
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 15_000;
    this.defaultRetries = options.defaultRetries ?? 0;
    this.retryDelayMs = options.retryDelayMs ?? 100;
    this.allowedDomains = options.allowedDomains;
    this.blockedDomains = options.blockedDomains;
    this.policyHook = options.policyHook;
    this.cacheEnabled = options.cache?.enabled === true;
    this.defaultCacheTtlMs = options.cache?.defaultTtlMs ?? 60_000;
    this.maxCacheEntries = options.cache?.maxEntries ?? 256;
  }

  public async stopBrowser(): Promise<void> {
    await this.browser.stop();
  }

  public clearCache(): void {
    this.cache.clear();
  }

  public getCacheSize(): number {
    return this.cache.size;
  }

  private async enforcePolicy(
    url: string,
    method: string,
    headers: Record<string, string>
  ): Promise<URL> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch (err) {
      throw new WebKernelError('INVALID_URL', `无效 URL: ${url}`, { url, cause: err });
    }

    const host = parsedUrl.hostname;
    if (this.blockedDomains?.some((d) => domainMatches(host, d))) {
      throw new WebKernelError('POLICY_BLOCKED', `域名被黑名单策略拦截: ${host}`, { url });
    }
    if (
      this.allowedDomains &&
      this.allowedDomains.length > 0 &&
      !this.allowedDomains.some((d) => domainMatches(host, d))
    ) {
      throw new WebKernelError('POLICY_BLOCKED', `域名不在白名单内: ${host}`, { url });
    }

    if (this.policyHook) {
      let allowed: void | boolean;
      try {
        allowed = await this.policyHook({ url, parsedUrl, method, headers });
      } catch (err) {
        if (err instanceof WebKernelError) throw err;
        throw new WebKernelError(
          'POLICY_BLOCKED',
          err instanceof Error ? err.message : `策略钩子拒绝访问: ${url}`,
          { url, cause: err }
        );
      }
      if (allowed === false) {
        throw new WebKernelError('POLICY_BLOCKED', `策略钩子拒绝访问: ${url}`, { url });
      }
    }

    return parsedUrl;
  }

  private readCache(key: string): WebRawResponse | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    // LRU touch
    this.cache.delete(key);
    this.cache.set(key, entry);
    return { ...entry.response, headers: { ...entry.response.headers }, fromCache: true };
  }

  private writeCache(key: string, response: WebRawResponse, ttlMs: number): void {
    if (ttlMs <= 0) return;
    if (this.cache.size >= this.maxCacheEntries && !this.cache.has(key)) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, {
      response: { ...response, headers: { ...response.headers }, fromCache: false },
      expiresAt: Date.now() + ttlMs,
    });
  }

  public async fetchRaw(url: string, options: WebRequestOptions = {}): Promise<WebRawResponse> {
    const method = (options.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = { ...(options.headers ?? {}) };

    await this.enforcePolicy(url, method, headers);

    const effectiveCacheTtl =
      options.cacheTtlMs === false
        ? 0
        : typeof options.cacheTtlMs === 'number'
          ? options.cacheTtlMs
          : this.cacheEnabled
            ? this.defaultCacheTtlMs
            : 0;
    const canCache = method === 'GET' && effectiveCacheTtl > 0;
    const cacheKey = `${method}:${url}`;

    if (canCache) {
      const cached = this.readCache(cacheKey);
      if (cached) return cached;
    }

    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const retries = method === 'GET' ? Math.max(0, options.retries ?? this.defaultRetries) : 0;
    const retryDelayMs = options.retryDelayMs ?? this.retryDelayMs;

    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const controller = new AbortController();
      let timedOut = false;
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              controller.abort();
            }, timeoutMs)
          : undefined;

      const onExternalAbort = (): void => controller.abort();
      if (options.signal) {
        if (options.signal.aborted) controller.abort();
        else options.signal.addEventListener('abort', onExternalAbort, { once: true });
      }

      try {
        const res = await this.transport(url, {
          method,
          headers,
          body: options.body as RequestInit['body'],
          signal: controller.signal,
        });
        const bodyText = await res.text();
        const resHeaders: Record<string, string> = {};
        res.headers.forEach((value, key) => {
          resHeaders[key.toLowerCase()] = value;
        });

        const rawResp: WebRawResponse = {
          url: res.url || url,
          status: res.status,
          ok: res.ok,
          headers: resHeaders,
          bodyText,
          fromCache: false,
        };

        // 5xx 允许重试
        if (res.status >= 500 && attempt < retries) {
          lastError = new WebKernelError('HTTP_ERROR', `HTTP ${res.status} (${url})`, {
            status: res.status,
            url,
          });
          if (retryDelayMs > 0) await sleep(retryDelayMs);
          continue;
        }

        if (canCache && rawResp.ok) {
          this.writeCache(cacheKey, rawResp, effectiveCacheTtl);
        }
        return rawResp;
      } catch (err) {
        if (options.signal?.aborted || err instanceof WebKernelError && err.code === 'POLICY_BLOCKED') {
          throw err;
        }
        lastError = timedOut
          ? new WebKernelError('TIMEOUT', `请求超时 (${timeoutMs}ms): ${url}`, {
              url,
              cause: err,
            })
          : new WebKernelError(
              'NETWORK_ERROR',
              err instanceof Error ? err.message : String(err),
              { url, cause: err }
            );
        if (attempt < retries) {
          if (retryDelayMs > 0) await sleep(retryDelayMs);
          continue;
        }
        throw lastError;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        if (options.signal) options.signal.removeEventListener('abort', onExternalAbort);
      }
    }

    throw lastError;
  }

  public async getJson<T = unknown>(url: string, options: WebRequestOptions = {}): Promise<T> {
    const res = await this.fetchRaw(url, {
      ...options,
      method: 'GET',
      headers: {
        accept: 'application/json',
        ...(options.headers ?? {}),
      },
    });
    if (!res.ok) {
      throw new WebKernelError('HTTP_ERROR', `HTTP ${res.status}: ${res.bodyText.slice(0, 200)}`, {
        status: res.status,
        url,
      });
    }
    return JSON.parse(res.bodyText) as T;
  }

  public async postJson<T = unknown>(
    url: string,
    body: unknown,
    options: WebRequestOptions = {}
  ): Promise<T> {
    const res = await this.fetchRaw(url, {
      ...options,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(options.headers ?? {}),
      },
      body: JSON.stringify(body),
      cacheTtlMs: false,
    });
    if (!res.ok) {
      throw new WebKernelError('HTTP_ERROR', `HTTP ${res.status}: ${res.bodyText.slice(0, 200)}`, {
        status: res.status,
        url,
      });
    }
    return res.bodyText ? (JSON.parse(res.bodyText) as T) : (undefined as T);
  }

  /**
   * 流式 SSE 请求（封装在 WebKernel 策略与超时边界内）：
   * - 若响应 Content-Type 为 text/event-stream，则逐事件解析并实时回调 onEvent(data, eventType)
   * - 若服务端未支持流式而降级返回 application/json（或其他非 SSE 类型），自动读取完整文本并通过 bodyText 返回
   */
  public async fetchSse(
    url: string,
    options: WebRequestOptions,
    onEvent: (data: string, eventType?: string) => void
  ): Promise<WebSseResult> {
    const method = (options.method ?? 'POST').toUpperCase();
    const headers: Record<string, string> = { ...(options.headers ?? {}) };

    await this.enforcePolicy(url, method, headers);

    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const resetIdleTimer = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs);
      }
    };

    resetIdleTimer();

    const onExternalAbort = (): void => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const res = await this.transport(url, {
        method,
        headers,
        body: options.body as RequestInit['body'],
        signal: controller.signal,
      });
      const resHeaders: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        resHeaders[key.toLowerCase()] = value;
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new WebKernelError('HTTP_ERROR', `HTTP ${res.status}: ${errText.slice(0, 200)}`, {
          status: res.status,
          url,
        });
      }

      const contentType = (resHeaders['content-type'] ?? '').toLowerCase();
      const isEventStream = contentType.includes('text/event-stream');

      if (!isEventStream) {
        const bodyText = await res.text();
        return {
          url,
          status: res.status,
          ok: true,
          headers: resHeaders,
          isEventStream: false,
          bodyText,
        };
      }

      let lineBuf = '';
      let currentEvent: string | undefined;
      let dataLines: string[] = [];

      const flushEvent = (): void => {
        if (dataLines.length === 0) {
          currentEvent = undefined;
          return;
        }
        const payload = dataLines.join('\n');
        const evName = currentEvent;
        dataLines = [];
        currentEvent = undefined;
        onEvent(payload, evName);
      };

      const processLine = (rawLine: string): void => {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        if (line === '') {
          flushEvent();
          return;
        }
        if (line.startsWith(':')) return; // SSE comment / keep-alive
        const colonIdx = line.indexOf(':');
        const field = colonIdx >= 0 ? line.slice(0, colonIdx) : line;
        let value = colonIdx >= 0 ? line.slice(colonIdx + 1) : '';
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') {
          currentEvent = value;
        } else if (field === 'data') {
          dataLines.push(value);
        }
      };

      const feedText = (chunkText: string): void => {
        lineBuf += chunkText;
        let nlIdx = lineBuf.indexOf('\n');
        while (nlIdx >= 0) {
          const line = lineBuf.slice(0, nlIdx);
          lineBuf = lineBuf.slice(nlIdx + 1);
          processLine(line);
          nlIdx = lineBuf.indexOf('\n');
        }
      };

      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        try {
          for (;;) {
            const { value, done } = await reader.read();
            resetIdleTimer();
            if (done) break;
            if (value) {
              feedText(decoder.decode(value, { stream: true }));
            }
          }
          const trailing = decoder.decode();
          if (trailing) feedText(trailing);
        } finally {
          try {
            reader.releaseLock();
          } catch {
            // ignore
          }
        }
      } else {
        const fullText = await res.text();
        feedText(fullText);
      }

      if (lineBuf.length > 0) {
        processLine(lineBuf);
        lineBuf = '';
      }
      flushEvent();

      return {
        url,
        status: res.status,
        ok: true,
        headers: resHeaders,
        isEventStream: true,
      };
    } catch (err) {
      if (err instanceof WebKernelError) {
        throw err;
      }
      throw timedOut
        ? new WebKernelError('TIMEOUT', `流式请求超时 (${timeoutMs}ms): ${url}`, {
            url,
            cause: err,
          })
        : new WebKernelError(
            'NETWORK_ERROR',
            err instanceof Error ? err.message : String(err),
            { url, cause: err }
          );
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
