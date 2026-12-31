/**
 * UniDataEngine 进程管理器（serverManager）
 *
 * 职责（Spec §4.1）：
 * - 前台模式：进程内启动 UniDataEngine 并挂载 UniGateway（动态 import，避免 list/use 等轻命令加载引擎），
 *   注册实例、安装 SIGINT/SIGTERM 安全停机钩子与异常退出兜底清理；
 * - 后台模式（daemon）：detached 派生子进程重新执行 `bin/uni.mjs server start`，
 *   stdio 重定向到 ~/.union/logs/，父进程通过轮询 <childPid>.json 确认就绪后立即返回；
 * - 停止：SIGTERM 优雅停机 → 超时 SIGKILL 兜底 → 强制注销注册表；
 * - 端口冲突（EADDRINUSE）自动递增重试。
 */
import { spawn } from 'node:child_process';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServerRegistry, isPidAlive, waitForInstanceFile } from './registry.js';
import type { ServerRegistry } from './registry.js';
import { callGatewayRpc } from './rpcClient.js';
import { managedProfile } from './managed.js';
import { buildInstanceId, expandHome } from './types.js';
import type { InstanceStatusRow, ServerHealth, ServerInstanceMeta } from './types.js';

/** 默认服务端口（Spec §2 发现链兜底端口） */
export const DEFAULT_UNI_PORT = 47290;
/** UniDataEngine 版本（与 packages/uniengine/package.json 保持同步） */
export const UNI_ENGINE_VERSION = '0.1.0';
/** daemon 子进程就绪等待上限（毫秒） */
export const DEFAULT_DAEMON_READY_TIMEOUT_MS = 20_000;
/** 优雅停机等待上限（毫秒），超时升级 SIGKILL */
export const DEFAULT_STOP_TIMEOUT_MS = 8_000;
/** 停机前 system.prepareShutdown 最佳努力 RPC 超时（毫秒） */
export const DEFAULT_PREPARE_SHUTDOWN_TIMEOUT_MS = 2_500;

const UNI_ENGINE_HOST_DEFAULT = '127.0.0.1';

/**
 * 默认 Vault 发现：
 * 优先读取 `~/.config/unimap/vaults.json`（可用环境变量 `UNI_VAULTS_REGISTRY` 覆盖）中
 * `lastOpened` 最近且当前磁盘仍存在的合法目录；若无匹配则返回 `undefined`，交由引擎回落默认 `~/.unimap`。
 */
export function resolveDefaultVaultRoot(vaultsRegistryPath?: string): string | undefined {
  const registryPath =
    vaultsRegistryPath ??
    process.env.UNI_VAULTS_REGISTRY ??
    path.join(os.homedir(), '.config', 'unimap', 'vaults.json');
  try {
    const raw = fsSync.readFileSync(registryPath, 'utf8');
    const parsed = JSON.parse(raw) as { vaults?: Array<{ path?: unknown; lastOpened?: unknown }> };
    if (!parsed || !Array.isArray(parsed.vaults)) return undefined;

    const candidates = parsed.vaults
      .filter((v): v is { path: string; lastOpened?: unknown } => typeof v?.path === 'string' && v.path.trim().length > 0)
      .map((v) => ({
        vaultPath: path.resolve(expandHome(v.path.trim())),
        lastOpened: typeof v.lastOpened === 'number' && Number.isFinite(v.lastOpened) ? v.lastOpened : 0,
      }))
      .sort((a, b) => b.lastOpened - a.lastOpened);

    for (const candidate of candidates) {
      try {
        if (fsSync.statSync(candidate.vaultPath).isDirectory()) {
          return candidate.vaultPath;
        }
      } catch {
        // 跳过不存在或不可访问的历史路径
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export interface StartServerOptions {
  /** 监听地址，默认 127.0.0.1 */
  host?: string;
  /** 请求端口，默认 47290；被占用时自动 +1 重试（含首次最多尝试 maxPortAttempts 次） */
  port?: number;
  /** Vault 根目录（支持 ~ 展开）；缺省由引擎挂载 ~/.unimap */
  vaultRoot?: string;
  /** Workspace 根目录（vaultRoot 语义别名，支持 ~ 展开） */
  workspaceRoot?: string;
  /** 原料库根目录（支持 ~ 展开；缺省为 <workspaceRoot>-materials） */
  materialsRoot?: string;
  /** 非纳管终端产物目录（支持 ~ 展开；缺省为 <workspaceRoot>-product） */
  productRoot?: string;
  /** 鉴权 Token（可选） */
  token?: string;
  /** 自定义实例 ID（默认 inst_<port>_<pid>） */
  name?: string;
  /** 后台分离运行（daemon） */
  daemon?: boolean;
  /** 注册中心注入（默认按 ~/.union 或 UNI_STATE_DIR 创建） */
  registry?: ServerRegistry;
  /** 端口自动递增的最大尝试次数，默认 10 */
  maxPortAttempts?: number;
  /** daemon 就绪等待上限，默认 20s */
  daemonReadyTimeoutMs?: number;
  /** 前台模式是否安装 SIGINT/SIGTERM 停机钩子（默认 true；测试传 false） */
  installSignalHandlers?: boolean;
}

export interface ForegroundServerHandle {
  meta: ServerInstanceMeta;
  /** 优雅停机：dispose 引擎 + 注销注册表（幂等） */
  stop(): Promise<void>;
  /** 服务完全停止后 resolve（供 CLI 前台阻塞等待） */
  stopped: Promise<void>;
}

export interface DaemonServerHandle {
  meta: ServerInstanceMeta;
  /** 后台子进程 PID */
  pid: number;
  /** 子进程 stdout/stderr 日志文件 */
  logFile: string;
}

export interface StopServerOptions {
  /** 传给 system.prepareShutdown 的停机原因 */
  reason?: string;
  /** prepareShutdown RPC 超时上限（毫秒），默认 2500 */
  prepareShutdownTimeoutMs?: number;
}

export interface StopReport {
  /** 已发送停机信号并完成注销的实例 */
  stopped: ServerInstanceMeta[];
  /** 停机前成功触发 system.prepareShutdown 安全落盘与快照保存的实例 PID */
  preparedShutdownPids: number[];
}

// ---------- 前台模式 ----------

function isPortInUseError(e: unknown): boolean {
  return (
    e instanceof Error &&
    ((e as NodeJS.ErrnoException).code === 'EADDRINUSE' || /EADDRINUSE/.test(e.message))
  );
}

function resolveWorkspaceOption(
  workspaceRoot: string | undefined,
  vaultRoot: string | undefined,
  useDefaultRegistry: boolean
): string | undefined {
  const hasWs = workspaceRoot !== undefined && workspaceRoot.length > 0;
  const hasVault = vaultRoot !== undefined && vaultRoot.length > 0;
  if (hasWs && hasVault) {
    const resolvedWs = path.resolve(expandHome(workspaceRoot!));
    const resolvedVault = path.resolve(expandHome(vaultRoot!));
    if (resolvedWs !== resolvedVault) {
      throw new Error(
        `目录配置冲突：--workspace (${resolvedWs}) 与 --vault (${resolvedVault}) 必须一致`
      );
    }
    return resolvedWs;
  }
  if (hasWs) return path.resolve(expandHome(workspaceRoot!));
  if (hasVault) return path.resolve(expandHome(vaultRoot!));
  return useDefaultRegistry ? resolveDefaultVaultRoot() : undefined;
}

function defaultSiblingMaterialsRoot(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  const base = path.basename(resolved);
  if (!base) return path.join(resolved, 'unimap-materials');
  return path.join(path.dirname(resolved), `${base}-materials`);
}

function defaultSiblingProductRoot(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  const base = path.basename(resolved);
  if (!base) return path.join(resolved, 'unimap-product');
  return path.join(path.dirname(resolved), `${base}-product`);
}

export async function startForegroundServer(options: StartServerOptions = {}): Promise<ForegroundServerHandle> {
  const registry = options.registry ?? createServerRegistry();
  const host = options.host ?? UNI_ENGINE_HOST_DEFAULT;
  const basePort = options.port ?? DEFAULT_UNI_PORT;
  const profile = managedProfile(registry.stateDir, host, basePort);
  if ((!profile && process.env.UNI_CLI_REQUIRE_PROFILE === '1') ||
      (profile && options.token !== undefined && options.token !== profile.token)) {
    throw new Error('受管实例缺少配置或凭据不匹配');
  }
  const maxPortAttempts = profile ? 1 : options.maxPortAttempts ?? 10;
  const vaultRoot = resolveWorkspaceOption(options.workspaceRoot, options.vaultRoot, true);
  const rawMaterials = options.materialsRoot ?? (process.env.UNI_MATERIALS_ROOT?.trim() || undefined);
  const materialsRoot = rawMaterials
    ? path.resolve(expandHome(rawMaterials))
    : undefined;
  const productRoot = options.productRoot
    ? path.resolve(expandHome(options.productRoot))
    : undefined;

  // 动态加载引擎：仅真正启停服务的路径才加载全部内核
  const ownerToken = profile?.token ?? options.token ??
    (process.env.UNI_CLI_DAEMON_CHILD === '1' ? process.env.UNI_CLI_OWNER_TOKEN : undefined) ??
    (process.env.UNION_AGENT_GRANTS_FILE ? process.env.UNION_GATEWAY_TOKEN : undefined);
  delete process.env.UNI_CLI_OWNER_TOKEN;
  const { startUniDataEngineServer } = await import('@uni/unidataengine/gateway/server');
  const { getGatewayIdentity } = await import('@uni/unidataengine/gateway');

  let running: Awaited<ReturnType<typeof startUniDataEngineServer>> | undefined;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxPortAttempts; attempt++) {
    const tryPort = basePort + attempt;
    if (attempt && managedProfile(registry.stateDir, host, tryPort)) continue;
    try {
      running = await startUniDataEngineServer({
        host,
        port: tryPort,
        vaultRoot,
        workspaceRoot: vaultRoot,
        materialsRoot,
        productRoot,
        token: ownerToken,
        agentGrantsFile: profile?.grantsFile,
      });
      break;
    } catch (e) {
      lastError = e;
      if (!isPortInUseError(e)) throw e;
    }
  }
  if (!running) {
    throw new Error(
      `端口 ${basePort}~${basePort + maxPortAttempts - 1} 均被占用：${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`
    );
  }

  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  const resolvedVaultRoot =
    running.gateway.services.vault?.root ?? vaultRoot ?? path.join(os.homedir(), '.unimap');
  const resolvedWorkspaceRoot = running.gateway.services.workspaceRoot ?? resolvedVaultRoot;
  const resolvedMaterialsRoot =
    running.gateway.services.materialsRoot ??
    materialsRoot ??
    defaultSiblingMaterialsRoot(resolvedWorkspaceRoot);
  const resolvedProductRoot =
    running.gateway.services.productRoot ??
    productRoot ??
    defaultSiblingProductRoot(resolvedWorkspaceRoot);
  const meta: ServerInstanceMeta = {
    id: options.name ?? buildInstanceId(running.port, process.pid),
    pid: process.pid,
    host,
    port: running.port,
    serverUrl: `http://${displayHost}:${running.port}`,
    wsUrl: `ws://${displayHost}:${running.port}/ws`,
    vaultRoot: resolvedVaultRoot,
    workspaceRoot: resolvedWorkspaceRoot,
    materialsRoot: resolvedMaterialsRoot,
    productRoot: resolvedProductRoot,
    startedAt: new Date().toISOString(),
    ...(ownerToken ? { token: ownerToken } : {}),
    ...(profile ? { managed: true } : {}),
    ...getGatewayIdentity(running.gateway),
    ...(process.env.UNI_CLI_LOG_FILE ? { logFile: process.env.UNI_CLI_LOG_FILE } : {}),
  };
  await registry.registerInstance(meta);

  let stopping = false;
  let resolveStopped!: () => void;
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });

  const disposeEngine = async (): Promise<void> => {
    try {
      await running!.dispose();
    } finally {
      try {
        await running!.gateway.dispose();
      } catch {
        // 引擎已释放/未完全初始化时容忍二次 dispose
      }
    }
  };

  const handleStop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    try {
      await disposeEngine();
    } finally {
      await registry.unregisterInstance(meta.pid);
      resolveStopped();
    }
  };

  // 异常退出兜底：未及优雅停机时同步清理实例文件（活跃指针由后续 prune 自愈）
  const instanceFile = path.join(registry.instancesDir, `${meta.pid}.json`);
  const onExit = (): void => {
    if (stopping) return;
    try {
      fsSync.unlinkSync(instanceFile);
    } catch {
      // 文件可能已被清理
    }
  };
  process.on('exit', onExit);

  const onSignal = (): void => {
    void handleStop().finally(() => process.exit(0));
  };
  if (options.installSignalHandlers !== false) {
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  }

  return {
    meta,
    stop: handleStop,
    stopped,
  };
}

// ---------- 后台模式（daemon） ----------

export async function startDaemonServer(options: StartServerOptions = {}): Promise<DaemonServerHandle> {
  const registry = options.registry ?? createServerRegistry();
  const host = options.host ?? UNI_ENGINE_HOST_DEFAULT;
  const port = options.port ?? DEFAULT_UNI_PORT;
  const profile = managedProfile(registry.stateDir, host, port);
  if (profile && options.token !== undefined && options.token !== profile.token) {
    throw new Error('受管实例不接受其他管理凭据');
  }
  const vaultRoot = resolveWorkspaceOption(options.workspaceRoot, options.vaultRoot, true);
  const rawMaterials = options.materialsRoot ?? (process.env.UNI_MATERIALS_ROOT?.trim() || undefined);
  const materialsRoot = rawMaterials
    ? path.resolve(expandHome(rawMaterials))
    : undefined;
  const productRoot = options.productRoot
    ? path.resolve(expandHome(options.productRoot))
    : undefined;

  const logDir = path.join(registry.stateDir, 'logs');
  await fs.mkdir(logDir, { recursive: true, mode: 0o700 });
  const logFile = path.join(logDir, `server-${options.name ?? `port-${port}`}.log`);
  const logFd = await fs.open(logFile, 'a');

  const cliEntry = fileURLToPath(new URL('../bin/uni.mjs', import.meta.url));
  const args = [cliEntry, 'server', 'start', '--host', host, '--port', String(port)];
  if (vaultRoot) args.push('--vault', vaultRoot);
  if (materialsRoot) args.push('--materials', materialsRoot);
  if (productRoot) args.push('--product', productRoot);
  if (options.name) args.push('--name', options.name);

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ['ignore', logFd.fd, logFd.fd],
    env: {
      ...process.env,
      UNI_STATE_DIR: registry.stateDir,
      UNI_CLI_DAEMON_CHILD: '1',
      ...(profile ? { UNI_CLI_REQUIRE_PROFILE: '1' } : options.token ? { UNI_CLI_OWNER_TOKEN: options.token } : {}),
      UNI_CLI_LOG_FILE: logFile,
    },
  });
  const childPid = child.pid;
  await logFd.close();
  if (childPid === undefined) {
    throw new Error(`后台服务进程派生失败，日志: ${logFile}`);
  }
  child.unref();

  const readyTimeout = options.daemonReadyTimeoutMs ?? DEFAULT_DAEMON_READY_TIMEOUT_MS;
  const deadline = Date.now() + readyTimeout;
  let earlyExit: number | null = null;
  child.once('exit', (code) => {
    earlyExit = code ?? -1;
  });

  // 轮询注册表确认子进程完成注册（子进程内知道自己 pid，写 <childPid>.json）
  while (Date.now() < deadline) {
    if (earlyExit !== null) {
      throw new Error(`后台服务进程启动即退出（exit=${earlyExit}），日志: ${logFile}`);
    }
    const meta = await waitForInstanceFile(registry, childPid, 0, 150);
    if (meta) {
      return { meta, pid: childPid, logFile };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`等待后台服务就绪超时（${readyTimeout}ms），日志: ${logFile}`);
}

// ---------- 统一启动入口 ----------

export async function startServerInstance(
  options: StartServerOptions = {}
): Promise<{ daemon: boolean; foreground?: ForegroundServerHandle; daemonHandle?: DaemonServerHandle }> {
  if (options.daemon) {
    const daemonHandle = await startDaemonServer(options);
    return { daemon: true, daemonHandle };
  }
  const foreground = await startForegroundServer(options);
  return { daemon: false, foreground };
}

// ---------- 停止 ----------

async function terminatePid(pid: number, registry: ServerRegistry): Promise<void> {
  if (pid === process.pid) {
    // 目标即当前进程（理论上仅在进程内嵌套调用时出现）：直接注销
    await registry.unregisterInstance(pid);
    return;
  }
  let alive = true;
  try {
    process.kill(pid, 'SIGTERM');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
    alive = false; // 恰好在列出之后自行退出
  }
  const gracefulDeadline = Date.now() + DEFAULT_STOP_TIMEOUT_MS;
  while (alive && isPidAlive(pid) && Date.now() < gracefulDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (alive && isPidAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 进程恰好在升级信号前退出
    }
    const killDeadline = Date.now() + 3_000;
    while (isPidAlive(pid) && Date.now() < killDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  // 强制注销（子进程通常已自行注销，此处幂等兜底）
  await registry.unregisterInstance(pid);
}

async function bestEffortPrepareShutdown(
  meta: ServerInstanceMeta,
  reason: string,
  timeoutMs = DEFAULT_PREPARE_SHUTDOWN_TIMEOUT_MS
): Promise<boolean> {
  if (meta.pid === process.pid || !meta.serverUrl || !isPidAlive(meta.pid)) {
    return false;
  }
  try {
    await callGatewayRpc(
      meta.serverUrl,
      'system',
      'prepareShutdown',
      { reason },
      meta.token,
      timeoutMs
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * 停止实例。selector：
 * - 'all'：全部实例
 * - 省略/undefined：当前活跃实例（无活跃实例则无操作）
 * - 其他：依次按 实例ID / PID / Port 匹配
 */
export async function stopServerInstances(
  selector: string | undefined,
  registry: ServerRegistry = createServerRegistry(),
  options: StopServerOptions = {}
): Promise<StopReport> {
  const instances = await registry.listInstances();
  let targets: ServerInstanceMeta[];

  if (selector === undefined) {
    const active = await registry.getActiveInstance();
    targets = active ? [active] : [];
  } else if (selector === 'all') {
    targets = instances;
  } else {
    const key = selector.trim();
    const target =
      instances.find((m) => m.id === key) ??
      instances.find((m) => String(m.pid) === key) ??
      instances.find((m) => String(m.port) === key);
    if (!target) {
      throw new Error(`未找到运行中的实例 \`${key}\`（可先执行 uni server list 查看存活实例）`);
    }
    targets = [target];
  }

  const reason = options.reason ?? 'cli-stop';
  const prepareTimeoutMs = options.prepareShutdownTimeoutMs ?? DEFAULT_PREPARE_SHUTDOWN_TIMEOUT_MS;
  const preparedShutdownPids: number[] = [];

  for (const meta of targets) {
    const prepared = await bestEffortPrepareShutdown(meta, reason, prepareTimeoutMs);
    if (prepared) {
      preparedShutdownPids.push(meta.pid);
    }
    await terminatePid(meta.pid, registry);
  }
  return { stopped: targets, preparedShutdownPids };
}

// ---------- 状态聚合 ----------

/** 列表/状态输出行：meta + 实时健康 + 活跃标记 */
export async function collectInstanceRows(registry: ServerRegistry): Promise<InstanceStatusRow[]> {
  const [active, instances] = await Promise.all([
    registry.getActiveInstance(),
    registry.listInstances(),
  ]);
  return Promise.all(
    instances.map(async (meta) => {
      const {token: _private, ...visible} = meta;
      return {
        ...visible,
        health: (await registry.probe(meta)) ? ('UP' as const) : ('DOWN' as const),
        active: active?.pid === meta.pid && active?.id === meta.id,
      };
    })
  );
}

export interface ServerStatusSnapshot {
  active: ServerInstanceMeta | null;
  rows: InstanceStatusRow[];
  activeRow: InstanceStatusRow | null;
}

export async function getServerStatus(registry: ServerRegistry = createServerRegistry()): Promise<ServerStatusSnapshot> {
  const active = await registry.getActiveInstance();
  const rows = await collectInstanceRows(registry);
  const activeRow = active ? rows.find((r) => r.pid === active.pid && r.id === active.id) ?? null : null;
  return { active, rows, activeRow };
}

// ---------- 实例定位 / 重启 / 日志定位 ----------

/** 按选择器（省略=活跃实例，或按 id / port / pid）查找单个运行中实例 */
export async function findInstanceBySelector(
  selector: string | undefined,
  registry: ServerRegistry = createServerRegistry()
): Promise<ServerInstanceMeta | null> {
  if (selector === undefined) {
    return registry.getActiveInstance();
  }
  const instances = await registry.listInstances();
  const key = selector.trim();
  return (
    instances.find((m) => m.id === key) ??
    instances.find((m) => String(m.port) === key) ??
    instances.find((m) => String(m.pid) === key) ??
    null
  );
}

export interface RestartOverrides {
  host?: string;
  port?: number;
  vaultRoot?: string;
  workspaceRoot?: string;
  materialsRoot?: string;
  productRoot?: string;
  token?: string;
  name?: string;
  daemonReadyTimeoutMs?: number;
}

export interface RestartReport {
  previous: ServerInstanceMeta;
  handle: DaemonServerHandle;
  health: ServerHealth;
  preparedShutdown: boolean;
}

const AUTO_INSTANCE_ID_RE = /^inst_\d+_\d+$/;

/**
 * 重启指定或当前活跃实例：
 * 保留既有 host / port / vaultRoot / token（允许命令行覆盖），安全停机后以 daemon 重新拉起。
 */
export async function restartServerInstance(
  selector: string | undefined,
  overrides: RestartOverrides = {},
  registry: ServerRegistry = createServerRegistry()
): Promise<RestartReport> {
  const target = await findInstanceBySelector(selector, registry);
  if (!target) {
    if (selector !== undefined) {
      throw new Error(`未找到运行中的实例 \`${selector.trim()}\`（可先执行 list 查看存活实例）`);
    }
    throw new Error('当前没有活跃的 UniDataEngine 实例，无法重启（请先执行 start）');
  }

  const host = overrides.host ?? target.host;
  const port = overrides.port ?? target.port;
  const workspaceOverride = resolveWorkspaceOption(
    overrides.workspaceRoot,
    overrides.vaultRoot,
    false
  );
  const prevWorkspace = target.workspaceRoot ?? target.vaultRoot;
  const vaultRoot = workspaceOverride ?? prevWorkspace;
  const hadDefaultMaterials =
    !target.materialsRoot ||
    path.resolve(target.materialsRoot) === defaultSiblingMaterialsRoot(prevWorkspace);
  const materialsRoot = overrides.materialsRoot
    ? path.resolve(expandHome(overrides.materialsRoot))
    : workspaceOverride && hadDefaultMaterials
      ? undefined
      : target.materialsRoot;
  const hadDefaultProduct =
    !target.productRoot ||
    path.resolve(target.productRoot) === defaultSiblingProductRoot(prevWorkspace);
  const productRoot = overrides.productRoot
    ? path.resolve(expandHome(overrides.productRoot))
    : workspaceOverride && hadDefaultProduct
      ? undefined
      : target.productRoot;
  const previousProfile = managedProfile(registry.stateDir, target.host, target.port);
  if ((target.managed && !previousProfile) ||
      (previousProfile && (host !== target.host || port !== target.port))) {
    throw new Error('受管实例配置缺失或监听地址不匹配，未停止旧服务');
  }
  const profile = managedProfile(registry.stateDir, host, port);
  if (profile && overrides.token !== undefined && overrides.token !== profile.token) {
    throw new Error('受管实例不接受其他管理凭据');
  }
  const token = profile ? undefined : overrides.token ?? target.token;
  const customName =
    overrides.name ?? (AUTO_INSTANCE_ID_RE.test(target.id) ? undefined : target.id);

  const stopReport = await stopServerInstances(String(target.pid), registry, {
    reason: 'cli-restart',
  });

  const handle = await startDaemonServer({
    host,
    port,
    vaultRoot,
    workspaceRoot: vaultRoot,
    materialsRoot,
    productRoot,
    token,
    name: customName,
    registry,
    daemonReadyTimeoutMs: overrides.daemonReadyTimeoutMs,
  });

  const healthy = await registry.probe(handle.meta);
  return {
    previous: target,
    handle,
    health: healthy ? 'UP' : 'DOWN',
    preparedShutdown: stopReport.preparedShutdownPids.includes(target.pid),
  };
}

export interface ResolvedLogFile {
  logFile: string;
  meta: ServerInstanceMeta | null;
}

/** 定位目标或当前活跃实例的日志文件路径（优先 ~/.union/logs/server-port-<port>.log） */
export async function resolveInstanceLogFile(
  selector: string | undefined,
  registry: ServerRegistry = createServerRegistry()
): Promise<ResolvedLogFile> {
  const logDir = path.join(registry.stateDir, 'logs');
  const meta = await findInstanceBySelector(selector, registry);
  const candidates: string[] = [];

  if (meta) {
    if (meta.logFile) candidates.push(meta.logFile);
    candidates.push(path.join(logDir, `server-port-${meta.port}.log`));
    candidates.push(path.join(logDir, `server-${meta.id}.log`));
  } else if (selector !== undefined) {
    const key = selector.trim();
    candidates.push(path.join(logDir, `server-port-${key}.log`));
    candidates.push(path.join(logDir, `server-${key}.log`));
  } else {
    throw new Error('当前没有活跃的 UniDataEngine 实例（可指定端口/实例 ID 或先执行 start）');
  }

  const deduped = [...new Set(candidates)];
  for (const candidate of deduped) {
    try {
      await fs.access(candidate);
      return { logFile: candidate, meta };
    } catch {
      // 继续尝试下一个候选路径
    }
  }

  throw new Error(`未找到日志文件（已检查: ${deduped.join(', ')}）`);
}
