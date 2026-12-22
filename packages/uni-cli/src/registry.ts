/**
 * UniDataEngine 实例注册中心（Registry Core）
 *
 * 状态存储布局（Spec §3.1，目录权限 0700）：
 * ```
 * ~/.union/
 * ├── active-server.json        # 当前活跃实例描述指针（整体 meta 快照）
 * └── instances/<pid>.json      # 存活实例清单
 * ```
 *
 * 自愈机制（Spec §3.3）：任何读取/遍历操作都会
 * 1. `process.kill(pid, 0)` 检查进程存活性；
 * 2. HTTP GET `${serverUrl}/health` 探针（默认 500ms 超时）；
 * 3. 清理陈旧状态文件并修复活跃指针，保证注册表零残留。
 *
 * 全部使用 Node 原生能力（fs/promises + http），零第三方依赖；
 * 写入均为「临时文件 + rename」原子写。
 */
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ServerInstanceMeta } from './types.js';

// ---------- 基础常量与纯工具 ----------

/** 健康探针默认超时（毫秒） */
export const DEFAULT_HEALTH_PROBE_TIMEOUT_MS = 500;

/** 状态目录（可用环境变量 UNI_STATE_DIR 覆盖，主要服务于测试与多环境隔离） */
export function defaultStateDir(): string {
  return process.env.UNI_STATE_DIR ?? path.join(os.homedir(), '.union');
}

/** PID 存活性检查（kill 0 信号）；EPERM 视为存活（进程存在但非本人所有） */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * 默认 HTTP /health 探针：2xx/3xx 视为健康。
 * `0.0.0.0` 监听地址自动归一化为 `127.0.0.1` 再探测。
 */
export function probeHttpHealth(serverUrl: string, timeoutMs = DEFAULT_HEALTH_PROBE_TIMEOUT_MS): Promise<boolean> {
  let url: URL;
  try {
    url = new URL('/health', serverUrl);
  } catch {
    return Promise.resolve(false);
  }
  if (url.hostname === '0.0.0.0') url.hostname = '127.0.0.1';
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const done = (ok: boolean): void => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };
    const req = transport.get(url, { timeout: timeoutMs }, (res) => {
      const status = res.statusCode ?? 0;
      const ok = status >= 200 && status < 400;
      res.resume();
      res.on('end', () => done(ok));
      res.on('error', () => done(false));
    });
    req.on('timeout', () => {
      req.destroy();
      done(false);
    });
    req.on('error', () => done(false));
  });
}

// ---------- 注册中心接口 ----------

/** 健康探针签名（可注入替换，便于测试） */
export type HealthProbe = (meta: ServerInstanceMeta) => Promise<boolean>;

export interface ServerRegistry {
  /** 状态根目录（如 ~/.union） */
  readonly stateDir: string;
  readonly instancesDir: string;
  readonly activeFilePath: string;

  /** 注册实例：原子写 instances/<pid>.json；若为首个实例自动设为活跃 */
  registerInstance(meta: ServerInstanceMeta): Promise<void>;
  /** 注销实例：删除文件；若注销的是活跃实例则自动转移或清理活跃指针 */
  unregisterInstance(pid: number): Promise<void>;
  /** 列出全部健康实例（读取前先自愈清理陈旧条目），按启动时间升序 */
  listInstances(): Promise<ServerInstanceMeta[]>;
  /** 读取当前活跃实例（含自愈：指向失效时自动转移/清理），无则 null */
  getActiveInstance(): Promise<ServerInstanceMeta | null>;
  /** 将指定 id 或 port 的实例设为活跃（原子写 active-server.json） */
  setActiveInstance(idOrPort: string | number): Promise<ServerInstanceMeta>;
  /** 自愈清理：删除死进程/探针失败/损坏的实例文件并修复活跃指针，返回清理数量 */
  pruneStaleInstances(): Promise<number>;
  /** 使用注册中心配置的探针检查单个实例健康 */
  probe(meta: ServerInstanceMeta): Promise<boolean>;
}

export interface RegistryOptions {
  /** 状态根目录，默认 ~/.union（或 UNI_STATE_DIR） */
  stateDir?: string;
  /** 健康探针；传 null 表示跳过 HTTP 探针（仅 PID 检查） */
  probe?: HealthProbe | null;
  /** 探针超时（仅对默认探针生效），默认 500ms */
  probeTimeoutMs?: number;
}

// ---------- 内部辅助 ----------

const INSTANCE_FILE_RE = /^(\d+)\.json$/;

/** 默认探针：基于 meta.serverUrl 的 /health GET */
function createDefaultProbe(timeoutMs: number): HealthProbe {
  return (meta) => probeHttpHealth(meta.serverUrl, timeoutMs);
}

/** 原子写 JSON（临时文件 + rename，目录不存在时递归创建） */
async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`);
  await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmp, filePath);
}

async function readJsonOrNull(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/** 线格式校验：必需字段存在且类型正确（容忍多余字段，向后兼容） */
function isValidMeta(v: unknown): v is ServerInstanceMeta {
  if (v === null || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.id === 'string' &&
    m.id.length > 0 &&
    Number.isInteger(m.pid) &&
    (m.pid as number) > 0 &&
    Number.isInteger(m.port) &&
    (m.port as number) > 0 &&
    typeof m.host === 'string' &&
    typeof m.serverUrl === 'string' &&
    typeof m.wsUrl === 'string' &&
    typeof m.vaultRoot === 'string' &&
    typeof m.startedAt === 'string' &&
    typeof m.version === 'string'
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------- 工厂实现 ----------

export function createServerRegistry(options: RegistryOptions = {}): ServerRegistry {
  const stateDir = options.stateDir ?? defaultStateDir();
  const instancesDir = path.join(stateDir, 'instances');
  const activeFilePath = path.join(stateDir, 'active-server.json');
  const probeFn: HealthProbe | null =
    options.probe === null ? null : (options.probe ?? createDefaultProbe(options.probeTimeoutMs ?? DEFAULT_HEALTH_PROBE_TIMEOUT_MS));

  async function ensureLayout(): Promise<void> {
    await fs.mkdir(instancesDir, { recursive: true, mode: 0o700 });
    try {
      await fs.chmod(stateDir, 0o700);
      await fs.chmod(instancesDir, 0o700);
    } catch {
      // 权限收紧为尽力而为（如目录由外部创建），不影响功能
    }
  }

  function instanceFilePath(pid: number): string {
    return path.join(instancesDir, `${pid}.json`);
  }

  /** 读取并校验单个实例文件；损坏返回 null */
  async function readInstanceFile(pid: number): Promise<ServerInstanceMeta | null> {
    const v = await readJsonOrNull(instanceFilePath(pid));
    return isValidMeta(v) ? v : null;
  }

  async function readActive(): Promise<ServerInstanceMeta | null> {
    const v = await readJsonOrNull(activeFilePath);
    return isValidMeta(v) ? v : null;
  }

  async function writeActive(meta: ServerInstanceMeta): Promise<void> {
    await atomicWriteJson(activeFilePath, meta);
  }

  async function removeActive(): Promise<void> {
    await fs.rm(activeFilePath, { force: true });
  }

  /** 从剩余实例文件中挑选下一个健康活跃实例（无则删除活跃指针） */
  async function repairActivePointer(reasonPid?: number): Promise<void> {
    const active = await readActive();
    if (!active) return;
    if (reasonPid !== undefined && active.pid !== reasonPid) return;

    const candidates: ServerInstanceMeta[] = [];
    let entries: string[] = [];
    try {
      entries = await fs.readdir(instancesDir);
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!INSTANCE_FILE_RE.test(entry)) continue;
      const pid = Number(entry.slice(0, -'.json'.length));
      const meta = await readInstanceFile(pid);
      if (meta && isPidAlive(meta.pid) && (probeFn ? await probeFn(meta) : true)) {
        candidates.push(meta);
      }
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : a.pid - b.pid));
      await writeActive(candidates[0]);
    } else {
      await removeActive();
    }
  }

  const registry: ServerRegistry = {
    stateDir,
    instancesDir,
    activeFilePath,

    async registerInstance(meta: ServerInstanceMeta): Promise<void> {
      if (!isValidMeta(meta)) {
        throw new Error(`非法实例元数据：${JSON.stringify(meta)}`);
      }
      await ensureLayout();
      await atomicWriteJson(instanceFilePath(meta.pid), meta);
      // Spec §4.1：首个运行实例自动设置为活跃
      if (!(await readActive())) {
        await writeActive(meta);
      }
    },

    async unregisterInstance(pid: number): Promise<void> {
      await fs.rm(instanceFilePath(pid), { force: true });
      await repairActivePointer(pid);
    },

    async listInstances(): Promise<ServerInstanceMeta[]> {
      await registry.pruneStaleInstances();
      let entries: string[] = [];
      try {
        entries = await fs.readdir(instancesDir);
      } catch {
        return [];
      }
      const metas: ServerInstanceMeta[] = [];
      for (const entry of entries) {
        if (!INSTANCE_FILE_RE.test(entry)) continue;
        const pid = Number(entry.slice(0, -'.json'.length));
        const meta = await readInstanceFile(pid);
        if (meta) metas.push(meta);
      }
      metas.sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : a.pid - b.pid));
      return metas;
    },

    async getActiveInstance(): Promise<ServerInstanceMeta | null> {
      await registry.pruneStaleInstances();
      const active = await readActive();
      if (!active) return null;
      // 双保险：活跃指针必须对应仍存活的注册条目
      try {
        await fs.access(instanceFilePath(active.pid));
      } catch {
        return null;
      }
      return active;
    },

    async setActiveInstance(idOrPort: string | number): Promise<ServerInstanceMeta> {
      const instances = await registry.listInstances();
      const key = String(idOrPort).trim();
      const target =
        instances.find((m) => m.id === key) ??
        instances.find((m) => String(m.port) === key) ??
        instances.find((m) => String(m.pid) === key);
      if (!target) {
        throw new Error(`未找到实例 \`${key}\`（可先执行 uni server list 查看存活实例）`);
      }
      await writeActive(target);
      return target;
    },

    async pruneStaleInstances(): Promise<number> {
      await ensureLayout();
      let entries: string[] = [];
      try {
        entries = await fs.readdir(instancesDir);
      } catch {
        return 0;
      }
      let pruned = 0;
      let activeNeedsRepair = false;
      const active = await readActive();
      const survivors: ServerInstanceMeta[] = [];
      const markStale = async (pid: number): Promise<void> => {
        await fs.rm(instanceFilePath(pid), { force: true });
        pruned++;
        if (active && active.pid === pid) activeNeedsRepair = true;
      };
      for (const entry of entries) {
        if (!INSTANCE_FILE_RE.test(entry)) continue;
        const pid = Number(entry.slice(0, -'.json'.length));
        const meta = await readInstanceFile(pid);
        if (
          !meta || // 文件损坏
          meta.pid !== pid || // PID 与文件名不符
          !isPidAlive(meta.pid) || // 进程已死
          (probeFn ? !(await probeFn(meta)) : false) // 探针失败
        ) {
          await markStale(pid);
        } else {
          survivors.push(meta);
        }
      }
      if (active && activeNeedsRepair) {
        if (survivors.length > 0) {
          survivors.sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : a.pid - b.pid));
          await writeActive(survivors[0]);
        } else {
          await removeActive();
        }
      }
      return pruned;
    },

    probe(meta: ServerInstanceMeta): Promise<boolean> {
      if (!probeFn) return Promise.resolve(isPidAlive(meta.pid));
      return probeFn(meta);
    },
  };

  return registry;
}

/** 进程级默认注册中心（状态目录在调用时解析，支持 UNI_STATE_DIR 热切换） */
export function getDefaultRegistry(): ServerRegistry {
  return createServerRegistry();
}

/** 等待某实例文件出现（daemon 启动确认用）；超时返回 null */
export async function waitForInstanceFile(
  registry: ServerRegistry,
  pid: number,
  timeoutMs: number,
  pollIntervalMs = 150
): Promise<ServerInstanceMeta | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const filePath = path.join(registry.instancesDir, `${pid}.json`);
    const v = await readJsonOrNull(filePath);
    if (isValidMeta(v)) return v;
    if (Date.now() >= deadline) return null;
    await sleep(pollIntervalMs);
  }
}
