/**
 * @uni/gateway-client - UniGateway 纯前端轻量客户端 SDK
 *
 * 公开内容：
 * - GatewayRemoteClient：fetch(/rpc) + WebSocket(/ws) 双通道远程客户端
 *   （serverUrl 支持 'auto'：自动发现活跃实例并随 uni server use 无缝迁移）
 * - discovery：resolveActiveServerUrl 统一发现链
 *   （UNI_SERVER_URL → ~/.union/active-server.json 探活自愈 → 默认兜底）
 * - 线协议类型与 GatewayClientError（含 NETWORK_ERROR 客户端扩展码）
 * - DEFAULT_UNIGATEWAY_SERVER_URL（http://127.0.0.1:47290）
 */
export * from './types.js';
export {
  GatewayRemoteClient,
  createGatewayRemoteClient,
  isAutoServerUrl,
  DEFAULT_UNIGATEWAY_SERVER_URL,
  DEFAULT_UNIENGINE_SERVER_URL,
  normalizeServerUrl,
  type GatewayRemoteOptions,
  type NormalizedEndpoints,
} from './remoteClient.js';
export {
  ACTIVE_SERVER_FILE,
  DEFAULT_DISCOVERY_PROBE_TIMEOUT_MS,
  INSTANCES_DIR,
  UNI_SERVER_URL_ENV,
  UNI_STATE_DIR_ENV,
  envServerUrl,
  loadActiveServerMeta,
  probeServerHealth,
  discoverActiveServer,
  resolveActiveServer,
  resolveActiveServerUrl,
  resolveDiscoveryStateDir,
  type ActiveServerMetaLike,
  type DiscoveryOptions,
  type DiscoverySource,
  type ResolvedActiveServer,
} from './discovery.js';
export { defaultWsFactory, type WsFactory, type RawWsChannel, type WsChannelHandlers } from './wsChannel.js';

export * from './labTasks.js';
export {
  GatewaySessionBridge,
  ScopedGatewaySession,
  SessionBridgeError,
  createGatewaySessionBridge,
  validateSessionScope,
  sanitizeSessionText,
  sanitizeSessionData,
  sanitizeEndpointForDisplay,
  type EngineId,
  type DualEngineId,
  type SessionEntryPoint,
  type SessionPermission,
  type TokenKind,
  type SessionStatus,
  type EngineStatus,
  type BridgeMode,
  type RouteStatus,
  type EndpointKind,
  type SessionBridgeErrorCode,
  type SessionScope,
  type SessionCallMeta,
  type OperationReconcileSpec,
  type OperationCapabilitySpec,
  type OperationRouteReport,
  type EngineHealthSnapshot,
  type WriteReconciliationState,
  type UnknownWriteRecord,
  type ReconcileSummary,
  type SanitizedLogEntry,
  type WebviewSessionSnapshot,
  type SessionBridgeOptions,
  type SwitchWorkspaceOptions,
  type BridgeStateListener,
} from './sessionBridge.js';
