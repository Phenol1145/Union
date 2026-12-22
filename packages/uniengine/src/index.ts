/**
 * @uni/unidataengine - UniDataEngine 数据后端与旧版接口
 *
 * 聚合全生态核心计算逻辑（零 VSCode 宿主依赖）：
 * - map: 导图 AST 模型、6大布局算法、雷达几何与编解码
 * - dataset: 全生态公共真理层、UniPointer 万物指针、In-Flight 写入自抑网关
 * - agents: 自主专家生产集群、Entity 声明引擎、Skill Vault、Memory 表库与遥测采集
 * - ptc: 8类正交执行切片与常驻会话池
 * - fsm: 全键盘有限状态机引擎
 * - pointer: 万物指针映射服务（六大协议规范编解码、实体双向映射、锚点自愈与反查）
 * - cache: 全局分级缓存（L1 内存热池 / L2 关系索引 / L3 离线快照与统计遥测）
 * - vault: Obsidian 风格导图仓库纳管（原子读写/重命名自愈/冲突副本/树图互转调度）
 * - db: 强模式 Table/Graph-DB 与通信记忆库统管（WriteSuppressor 自写抑制）
 * - gateway: UniGateway 统一访问网关（API Hub + 客户端 SDK，Direct/IPC 双模）
 * - server: 轻量级独立 Server 运行时（原生 http + CORS + JSON-RPC 2.0 /health）
 */
export * as MapEngine from './map/index.js';
export * as DatasetEngine from './dataset/index.js';
export * as AgentsEngine from './agents/index.js';
export * as PtcEngine from './ptc/index.js';
export * as FsmCore from './fsm/index.js';
export * as PointerService from './pointer/index.js';
export * as CacheService from './cache/index.js';
export * as VaultCore from './vault/index.js';
export * as CardsCore from './cards/index.js';
export * as DbCore from './db/index.js';
export * as OfficeCore from './office/index.js';
export * as GatewayCore from './gateway/index.js';
export * as GatewayServer from './gateway/server.js';
export * as GatewayThinClient from './gateway/extend.js';
export * as ServerRuntime from './server/index.js';
export * as Kernels from './kernels/index.js';
export * as QuoteCore from './quote/index.js';
export * as ProductCore from './product/index.js';
export * as UniditCore from './unidit/index.js';
export * as MaterialsCore from './materials/index.js';
export * as LabCore from './lab/index.js';
export * as DesignCore from './design/index.js';
export * as ManagerCore from './manager/index.js';
export * as StorageCore from './storage/index.js';
export * as SearchCore from './search/index.js';
export * as TimeCore from './time/index.js';
export * as ChemCore from './chem/index.js';

// 展平核心常用符号导出
export * from './map/index.js';
export * from './dataset/index.js';
export * from './agents/index.js';
export * from './ptc/index.js';
export * from './fsm/index.js';
export * from './pointer/index.js';
export * from './cache/index.js';
export * from './vault/index.js';
export * from './cards/index.js';
export * from './db/index.js';
export * from './office/index.js';
export * from './gateway/index.js';
export * from './server/index.js';
export * from './kernels/index.js';
export type { PolymorphicProjection } from './kernels/index.js';
export * from './quote/index.js';
export * from './product/index.js';
export * from './unidit/index.js';
export * from './materials/index.js';
export * from './lab/index.js';
export * from './design/index.js';
export * from './manager/index.js';
export * from './storage/index.js';
export * from './search/index.js';
export * from './time/index.js';
export * from './chem/index.js';
export {
  assertSafeProductRelPath,
  type ProductFileWriteResult,
  type ProductFileWriter,
} from './materials/index.js';
