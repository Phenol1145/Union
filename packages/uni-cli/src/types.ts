/**
 * Uni-cli 类型契约（Spec: docs/superpowers/specs/2026-11-13-uni-cli-server-plane.md §3.2）
 *
 * ServerInstanceMeta 是实例发现协议的线格式：
 * - 写入 `~/.union/instances/<pid>.json`
 * - 活跃指针整体写入 `~/.union/active-server.json`
 */
import * as os from 'node:os';
import * as path from 'node:path';
import type { GatewayIdentity } from '@uni/unidataengine/gateway';

/** 实例状态描述（注册表线格式，字段增删需保持向后兼容） */
export interface ServerInstanceMeta extends Partial<GatewayIdentity> {
  /** 唯一实例 ID（默认 inst_<port>_<pid>，可通过 --name 自定义） */
  id: string;
  /** 服务进程 PID（注册表文件即以 <pid>.json 命名） */
  pid: number;
  /** 监听 Host（如 127.0.0.1 / 0.0.0.0） */
  host: string;
  /** 监听 Port（如 47290） */
  port: number;
  /** 访问入口 URL（http://127.0.0.1:47290） */
  serverUrl: string;
  /** WebSocket 事件通道（ws://127.0.0.1:47290/ws） */
  wsUrl: string;
  /** 当前挂载的物理 Vault 根目录 */
  vaultRoot: string;
  /** 当前挂载的 Workspace 根目录（向后兼容 vaultRoot） */
  workspaceRoot?: string;
  /** UniMaterials 原料库根目录 */
  materialsRoot?: string;
  /** 非纳管终端产物根目录 */
  productRoot?: string;
  /** 启动时间（ISO 8601） */
  startedAt: string;
  /** 鉴权 Token（可选） */
  token?: string;
  managed?: boolean;
  /** UniDataEngine 版本 */
  version: string;
  /** 后台进程日志文件路径（可选，向后兼容） */
  logFile?: string;
}

/** 实例健康状态 */
export type ServerHealth = 'UP' | 'DOWN';

/** `uni server list` / `status` 输出行（meta + 运行时探测结果） */
export interface InstanceStatusRow extends ServerInstanceMeta {
  health: ServerHealth;
  /** 是否为当前全局活跃实例（active-server.json 指向） */
  active: boolean;
}

/** 默认实例 ID 构造：inst_<port>_<pid> */
export function buildInstanceId(port: number, pid: number): string {
  return `inst_${port}_${pid}`;
}

/** 展开 `~/` 前缀为用户主目录 */
export function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}
