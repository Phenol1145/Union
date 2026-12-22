/**
 * UniGateway 活跃实例自动发现（discovery）
 *
 * 统一发现链（优先级从高到低）：
 *   1. explicit URL（调用方显式传入且不为 'auto' / 空）
 *   2. 环境变量 UNI_SERVER_URL
 *   3. ~/.union/active-server.json（可用 UNI_STATE_DIR 隔离）—— 读取时健康探活，
 *      指针失效则自愈：扫描 ~/.union/instances/ 选取健康实例修复指针并清理陈旧条目
 *   4. 默认兜底 http://127.0.0.1:47290
 *
 * 环境适配：浏览器 / VSCode Webview 无文件系统时自动跳过文件链（仅 1/2/4 生效）；
 * Node 环境（扩展宿主 / CLI / 脚本）按需动态加载 node:fs，保持零第三方依赖。
 */
import type { GatewayIdentity } from './types.js';
import { DEFAULT_UNIGATEWAY_SERVER_URL, normalizeServerUrl } from './urlUtil.js';

// ---------- 常量与基础类型 ----------

/** 显式服务地址环境变量（最高优先级的隐式来源） */
export const UNI_SERVER_URL_ENV = 'UNI_SERVER_URL';
/** 状态目录隔离环境变量（与 @uni/uni-cli registry 约定一致） */
export const UNI_STATE_DIR_ENV = 'UNI_STATE_DIR';
/** 活跃实例指针文件名（相对状态目录） */
export const ACTIVE_SERVER_FILE = 'active-server.json';
/** 存活实例清单目录名（相对状态目录） */
export const INSTANCES_DIR = 'instances';
/** 健康探针默认超时（毫秒） */
export const DEFAULT_DISCOVERY_PROBE_TIMEOUT_MS = 800;

/** 活跃实例描述（宽格式：仅 serverUrl 必需，容忍注册表线格式向后演进） */
export interface ActiveServerMetaLike extends Partial<GatewayIdentity> {
  id?: string;
  pid?: number;
  host?: string;
  port?: number;
  serverUrl: string;
  wsUrl?: string;
  vaultRoot?: string;
  workspaceRoot?: string;
  materialsRoot?: string;
  productRoot?: string;
  startedAt?: string;
  token?: string;
}

/** 发现来源 */
export type DiscoverySource = 'explicit' | 'env' | 'active-server' | 'default';

export interface ResolvedActiveServer {
  /** 归一化后的 HTTP 基址（http://host:port） */
  url: string;
  source: DiscoverySource;
  /** 是否经过自愈（活跃指针失效后由健康实例修复） */
  healed: boolean;
  /** 命中的实例描述（来源为 active-server 时存在） */
  meta?: ActiveServerMetaLike;
}

export interface DiscoveryOptions {
  /** 状态根目录（默认 ~/.union 或 UNI_STATE_DIR） */
  stateDir?: string;
  /** 环境变量集合（默认 process.env；测试可注入） */
  env?: Record<string, string | undefined>;
  /** fetch 实现（默认全局 fetch；测试可注入） */
  fetchFn?: typeof fetch;
  /** 健康探针超时（毫秒），默认 800 */
  probeTimeoutMs?: number;
  /** 是否允许写回修复 active-server.json 与清理陈旧实例文件，默认 true */
  selfHeal?: boolean;
}

// ---------- Node 能力懒加载（浏览器环境自动降级） ----------

interface NodeModules {
  fs: typeof import('node:fs/promises');
  os: typeof import('node:os');
}

let nodeModulesPromise: Promise<NodeModules | null> | null = null;

function loadNodeModules(): Promise<NodeModules | null> {
  if (!nodeModulesPromise) {
    nodeModulesPromise = (async () => {
      try {
        const isNode =
          typeof process !== 'undefined' &&
          typeof (process as { versions?: { node?: string } }).versions?.node === 'string';
        if (!isNode) return null;
        const [fs, os] = await Promise.all([
          import('node:fs/promises'),
          import('node:os'),
        ]);
        return { fs, os };
      } catch {
        return null;
      }
    })();
  }
  return nodeModulesPromise;
}

function currentEnv(options?: DiscoveryOptions): Record<string, string | undefined> {
  if (options?.env) return options.env;
  if (typeof process !== 'undefined' && process.env) return process.env as Record<string, string | undefined>;
  return {};
}

function globalFetch(): typeof fetch | null {
  const f = (globalThis as { fetch?: typeof fetch }).fetch;
  return typeof f === 'function' ? f : null;
}

function joinPath(dir: string, name: string): string {
  const left = dir.endsWith('/') ? dir.slice(0, -1) : dir;
  const right = name.startsWith('/') ? name.slice(1) : name;
  return `${left}/${right}`;
}

/** 解析状态根目录：options.stateDir → UNI_STATE_DIR → ~/.union（不可得返回 null） */
export async function resolveDiscoveryStateDir(options?: DiscoveryOptions): Promise<string | null> {
  const explicit = options?.stateDir?.trim();
  if (explicit) return explicit;
  const env = currentEnv(options);
  const fromEnv = env[UNI_STATE_DIR_ENV]?.trim();
  if (fromEnv) return fromEnv;
  const mods = await loadNodeModules();
  if (!mods) return null;
  return joinPath(mods.os.homedir(), '.union');
}

// ---------- 健康探针 ----------

/**
 * HTTP GET ${serverUrl}/health 探针：2xx 视为健康。
 * 无可用 fetch 实现（极端环境）时返回 false。
 */
export async function probeServerHealth(
  serverUrl: string,
  fetchFn?: typeof fetch | null,
  timeoutMs: number = DEFAULT_DISCOVERY_PROBE_TIMEOUT_MS
): Promise<boolean> {
  const doFetch = fetchFn ?? globalFetch();
  if (!doFetch) return false;
  let httpBase: string;
  try {
    httpBase = normalizeServerUrl(serverUrl).httpBase;
  } catch {
    return false;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(`${httpBase}/health`, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 活跃指针廉价读取（无探活，供客户端每次请求前比对） ----------

/** 读取并宽松校验 active-server.json（不存在 / 损坏 / 无 serverUrl 返回 null） */
export async function loadActiveServerMeta(options?: DiscoveryOptions): Promise<ActiveServerMetaLike | null> {
  const stateDir = await resolveDiscoveryStateDir(options);
  if (!stateDir) return null;
  const mods = await loadNodeModules();
  if (!mods) return null;
  try {
    const text = await mods.fs.readFile(joinPath(stateDir, ACTIVE_SERVER_FILE), 'utf8');
    const v = JSON.parse(text) as unknown;
    if (v !== null && typeof v === 'object' && typeof (v as ActiveServerMetaLike).serverUrl === 'string' && (v as ActiveServerMetaLike).serverUrl.trim()) {
      return v as ActiveServerMetaLike;
    }
    return null;
  } catch {
    return null;
  }
}

/** 读取环境变量 UNI_SERVER_URL（归一化；未设置返回 null） */
export function envServerUrl(options?: DiscoveryOptions): string | null {
  const raw = currentEnv(options)[UNI_SERVER_URL_ENV]?.trim();
  if (!raw) return null;
  return normalizeServerUrl(raw).httpBase;
}

// ---------- 状态目录自愈解析 ----------

const INSTANCE_FILE_RE = /^(\d+)\.json$/;

function sortCandidates(list: ActiveServerMetaLike[]): void {
  list.sort((a, b) => {
    const sa = a.startedAt ?? '';
    const sb = b.startedAt ?? '';
    if (sa !== sb) return sa < sb ? -1 : 1;
    return (a.pid ?? 0) - (b.pid ?? 0);
  });
}

/** 原子写 JSON（临时文件 + rename；目录不存在时递归创建） */
async function atomicWriteJson(filePath: string, data: unknown): Promise<boolean> {
  const mods = await loadNodeModules();
  if (!mods) return false;
  const dir = filePath.slice(0, filePath.lastIndexOf('/'));
  const name = filePath.slice(filePath.lastIndexOf('/') + 1);
  await mods.fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = joinPath(dir, `.${name}.${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`);
  await mods.fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await mods.fs.rename(tmp, filePath);
  return true;
}

/**
 * 从状态目录解析活跃实例（含健康探活自愈）：
 * 1. active-server.json 健康 → 直接采用；
 * 2. 指针失效 / 缺失 → 扫描 instances/ 探活，选取最早启动的健康实例，
 *    写回修复 active-server.json 并清理探活失败的陈旧条目（selfHeal）；
 * 3. 无任何健康实例 → 清理陈旧状态，返回 null（由上层回落默认兜底）。
 */
async function resolveFromStateDir(
  options?: DiscoveryOptions
): Promise<ResolvedActiveServer | null> {
  const stateDir = await resolveDiscoveryStateDir(options);
  if (!stateDir) return null;
  const mods = await loadNodeModules();
  if (!mods) return null;
  const fetchFn = options?.fetchFn ?? globalFetch();
  const probeTimeoutMs = options?.probeTimeoutMs ?? DEFAULT_DISCOVERY_PROBE_TIMEOUT_MS;
  const selfHeal = options?.selfHeal !== false;

  const activeFilePath = joinPath(stateDir, ACTIVE_SERVER_FILE);
  const instancesDir = joinPath(stateDir, INSTANCES_DIR);

  const readMetaFile = async (filePath: string): Promise<ActiveServerMetaLike | null> => {
    try {
      const v = JSON.parse(await mods.fs.readFile(filePath, 'utf8')) as unknown;
      if (v !== null && typeof v === 'object' && typeof (v as ActiveServerMetaLike).serverUrl === 'string' && (v as ActiveServerMetaLike).serverUrl.trim()) {
        return v as ActiveServerMetaLike;
      }
      return null;
    } catch {
      return null;
    }
  };

  const active = await readMetaFile(activeFilePath);
  if (active) {
    const url = normalizeServerUrl(active.serverUrl).httpBase;
    if (await probeServerHealth(url, fetchFn, probeTimeoutMs)) {
      return { url, source: 'active-server', healed: false, meta: active };
    }
  }

  // 自愈：扫描存活实例清单，逐个探活
  let entries: string[] = [];
  try {
    entries = await mods.fs.readdir(instancesDir);
  } catch {
    entries = [];
  }
  const scanned: Array<{ file: string; meta: ActiveServerMetaLike }> = [];
  const healthy: ActiveServerMetaLike[] = [];
  for (const entry of entries) {
    if (!INSTANCE_FILE_RE.test(entry)) continue;
    const filePath = joinPath(instancesDir, entry);
    const meta = await readMetaFile(filePath);
    if (!meta) {
      if (selfHeal) await mods.fs.rm(filePath, { force: true });
      continue;
    }
    const url = normalizeServerUrl(meta.serverUrl).httpBase;
    if (await probeServerHealth(url, fetchFn, probeTimeoutMs)) {
      scanned.push({ file: filePath, meta });
      healthy.push(meta);
    } else if (selfHeal) {
      await mods.fs.rm(filePath, { force: true });
    }
  }
  if (healthy.length === 0) {
    if (selfHeal && active) await mods.fs.rm(activeFilePath, { force: true });
    return null;
  }
  sortCandidates(healthy);
  const winner = healthy[0]!;
  const winnerUrl = normalizeServerUrl(winner.serverUrl).httpBase;
  if (selfHeal) {
    // 修复活跃指针（原子写）；探活失败/损坏的实例文件已在扫描时清理
    await atomicWriteJson(activeFilePath, winner);
  }
  return {
    url: winnerUrl,
    source: 'active-server',
    healed: !active || normalizeServerUrl(active.serverUrl).httpBase !== winnerUrl,
    meta: winner,
  };
}

// ---------- 统一发现入口 ----------

/**
 * 解析当前应连接的 UniGateway 地址（完整发现链）。
 *
 * @param explicitUrl 显式地址；提供且不为 'auto' / 空时直接采用（探活跳过）
 * @param options 发现选项（状态目录 / 环境变量 / fetch 注入等）
 */
export async function resolveActiveServer(
  explicitUrl?: string,
  options?: DiscoveryOptions
): Promise<ResolvedActiveServer> {
  // 1. 显式地址（含 'auto' 视为未提供）
  const raw = (explicitUrl ?? '').trim();
  if (raw && raw.toLowerCase() !== 'auto') {
    return { url: normalizeServerUrl(raw).httpBase, source: 'explicit', healed: false };
  }
  // 2. 环境变量（显式覆盖语义，不做探活）
  const fromEnv = envServerUrl(options);
  if (fromEnv) {
    return { url: fromEnv, source: 'env', healed: false };
  }
  // 3. active-server.json（健康探活 + 自愈）
  const fromState = await resolveFromStateDir(options);
  if (fromState) {
    return fromState;
  }
  // 4. 默认兜底
  return { url: DEFAULT_UNIGATEWAY_SERVER_URL, source: 'default', healed: false };
}

/** resolveActiveServer 的快捷包装：仅返回 URL 字符串 */
export async function resolveActiveServerUrl(explicitUrl?: string, options?: DiscoveryOptions): Promise<string> {
  return (await resolveActiveServer(explicitUrl, options)).url;
}

/** 语义化别名：自动发现 ~/.union/active-server.json 活跃 UniGateway 实例 */
export const discoverActiveServer = resolveActiveServer;
