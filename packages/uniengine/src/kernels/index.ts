/**
 * Union Engine — 基础设施与效应层（四大 Kernel 统一出口与装配工厂）
 *
 * - DB Kernel（SQLite + openCypher 子集双范式索引）
 * - Pointer Kernel（全局唯一寻址 ptr:<ulid> + compose / decompose DAG 抽象）
 * - Vault Kernel（原子文件系统 + 目录/文件/文件内三层 Pointer 对齐与重命名自愈）
 * - Web Kernel（可注入 transport + 超时 + 重试 + 策略拦截 + TTL 缓存）
 */
import * as path from 'node:path';
import { DbKernel } from './db/index.js';
import { PointerKernel } from './pointer/index.js';
import { VaultKernel } from './vault/index.js';
import { WebKernel } from './web/index.js';
import type { WebKernelOptions } from './web/index.js';

export * from './db/index.js';
export * from './pointer/index.js';
export * from './vault/index.js';
export * from './web/index.js';
export * from './cdpBrowser.js';

export interface EngineKernelsOptions {
  /** SQLite 数据库路径或 ':memory:'（默认 ':memory:'） */
  dbPath?: string;
  /** 本地 Vault 根目录绝对路径 */
  vaultRoot?: string;
  /** 本地 Workspace 根目录绝对路径（vaultRoot 语义别名） */
  workspaceRoot?: string;
  /** Vault Kernel 额外硬忽略相对路径（例如位于 workspaceRoot 内的 productRoot） */
  vaultExtraIgnore?: string[];
  /** Web Kernel 策略与传输配置 */
  webPolicy?: WebKernelOptions;
}

export interface EngineKernels {
  readonly db: DbKernel;
  readonly pointer: PointerKernel;
  readonly vault: VaultKernel;
  readonly web: WebKernel;
  dispose(): void;
}

/** 装配 Union Engine 四大 Kernel（DB → Pointer → Vault + Web） */
export function createEngineKernels(options: EngineKernelsOptions): EngineKernels {
  const hasWorkspace = options.workspaceRoot !== undefined && options.workspaceRoot !== '';
  const hasVault = options.vaultRoot !== undefined && options.vaultRoot !== '';
  if (hasWorkspace && hasVault) {
    if (path.resolve(options.workspaceRoot!) !== path.resolve(options.vaultRoot!)) {
      throw new Error(
        `createEngineKernels: workspaceRoot (${options.workspaceRoot}) 与 vaultRoot (${options.vaultRoot}) 冲突`
      );
    }
  }
  const resolvedVaultRoot = hasWorkspace ? options.workspaceRoot! : hasVault ? options.vaultRoot! : '';
  if (!resolvedVaultRoot) {
    throw new Error('createEngineKernels: 必须提供 vaultRoot 或 workspaceRoot');
  }

  const db = new DbKernel({ path: options.dbPath ?? ':memory:' });
  const pointer = new PointerKernel(db);
  const vault = new VaultKernel({
    vaultRoot: resolvedVaultRoot,
    pointer,
    extraIgnore: options.vaultExtraIgnore,
  });
  const web = new WebKernel(options.webPolicy);

  return {
    db,
    pointer,
    vault,
    web,
    dispose() {
      void web.stopBrowser();
      db.close();
    },
  };
}
