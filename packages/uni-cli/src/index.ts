/**
 * @uni/uni-cli 入口：注册中心 / 服务管理器 / 运行态 RPC 客户端 / CLI 运行器统一再导出
 */
export * from './types.js';
export {
  DEFAULT_HEALTH_PROBE_TIMEOUT_MS,
  createServerRegistry,
  defaultStateDir,
  getDefaultRegistry,
  isPidAlive,
  probeHttpHealth,
} from './registry.js';
export type { HealthProbe, RegistryOptions, ServerRegistry } from './registry.js';
export {
  DEFAULT_DAEMON_READY_TIMEOUT_MS,
  DEFAULT_STOP_TIMEOUT_MS,
  DEFAULT_UNI_PORT,
  UNI_ENGINE_VERSION,
  collectInstanceRows,
  findInstanceBySelector,
  getServerStatus,
  resolveDefaultVaultRoot,
  resolveInstanceLogFile,
  restartServerInstance,
  startDaemonServer,
  startForegroundServer,
  startServerInstance,
  stopServerInstances,
} from './serverManager.js';
export type {
  DaemonServerHandle,
  ForegroundServerHandle,
  ResolvedLogFile,
  RestartOverrides,
  RestartReport,
  StartServerOptions,
  StopReport,
  ServerStatusSnapshot,
} from './serverManager.js';
export {
  callGatewayRpc,
  fetchHealth,
  formatAsciiTable,
  normalizeServerUrl,
  resolveConnectionTarget,
} from './rpcClient.js';
export type { ConnectionTarget, GatewayRpcResponse, HealthCheckResponse } from './rpcClient.js';
export { UNI_CLI_VERSION, buildUsage, parseArgs, runCli } from './cli.js';
export type { CliIo, ParsedArgs } from './cli.js';
export {
  DSH_UPDATE_AVAILABLE_EXIT,
  buildDshUsage,
  readActiveSlot,
  resolveDshExecCommand,
  resolveDshHome,
} from './dshCli.js';
export type { DshSpawnFn } from './dshCli.js';
