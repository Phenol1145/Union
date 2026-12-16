/**
 * Union Engine 实例目录解析与互斥守卫（Materials / Workspace / Product 三目录绑定）
 *
 * 原则：
 * - `materialsRoot`：UniMaterials 原料库物理根目录（默认为 `<workspaceRoot>-materials`）；
 * - `workspaceRoot`（向后兼容别名 `vaultRoot`）：受 Engine 纳管的工作区与知识库根目录；
 * - `productRoot`：非纳管终端产物输出根目录（默认为 `<workspaceRoot>-product`）；
 * - 严格互斥守卫：
 *   1. `materialsRoot`、`workspaceRoot`、`productRoot` 两两不得为同一目录；
 *   2. `workspaceRoot` 不得位于 `materialsRoot` 或 `productRoot` 内部；
 *   3. `materialsRoot` 与 `productRoot` 之间不得互相嵌套；
 *   4. 若 `materialsRoot` 或 `productRoot` 位于 `workspaceRoot` 内部，则分别计算 POSIX 相对路径
 *      `materialsIgnoreRelPath` / `productIgnoreRelPath` 供 VaultKernel 强制硬忽略。
 */
import * as os from 'node:os';
import * as path from 'node:path';

export interface ResolvedInstanceDirectories {
  workspaceRoot: string;
  vaultRoot: string;
  materialsRoot: string;
  productRoot: string;
  materialsIgnoreRelPath: string | null;
  productIgnoreRelPath: string | null;
}

export interface ResolveInstanceDirectoriesInput {
  workspaceRoot?: string;
  vaultRoot?: string;
  materialsRoot?: string;
  productRoot?: string;
}

function isSubPath(parentDir: string, childPath: string): boolean {
  const rel = path.relative(parentDir, childPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 计算默认原料库根目录：`<dirname(workspaceRoot)>/<basename(workspaceRoot)>-materials` */
export function resolveDefaultMaterialsRoot(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  const base = path.basename(resolved);
  if (!base) {
    // 根目录 '/' 兜底处理，避免生成 '/-materials'
    return path.join(resolved, 'unimap-materials');
  }
  return path.join(path.dirname(resolved), `${base}-materials`);
}

/** 计算默认非纳管产物目录：`<dirname(workspaceRoot)>/<basename(workspaceRoot)>-product` */
export function resolveDefaultProductRoot(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  const base = path.basename(resolved);
  if (!base) {
    // 根目录 '/' 兜底处理，避免生成 '/-product'
    return path.join(resolved, 'unimap-product');
  }
  return path.join(path.dirname(resolved), `${base}-product`);
}

/** 解析并校验 materialsRoot / workspaceRoot / vaultRoot / productRoot 实例目录边界 */
export function resolveInstanceDirectories(
  input: ResolveInstanceDirectoriesInput = {}
): ResolvedInstanceDirectories {
  const hasWorkspace = input.workspaceRoot !== undefined && input.workspaceRoot !== '';
  const hasVault = input.vaultRoot !== undefined && input.vaultRoot !== '';

  if (hasWorkspace && hasVault) {
    const resolvedWs = path.resolve(input.workspaceRoot!);
    const resolvedVault = path.resolve(input.vaultRoot!);
    if (resolvedWs !== resolvedVault) {
      throw new Error(
        `目录配置冲突：workspaceRoot (${resolvedWs}) 与 vaultRoot (${resolvedVault}) 必须一致`
      );
    }
  }

  const rawWorkspace = hasWorkspace
    ? input.workspaceRoot!
    : hasVault
      ? input.vaultRoot!
      : path.join(os.homedir(), '.unimap');
  const workspaceRoot = path.resolve(rawWorkspace);

  const materialsRoot =
    input.materialsRoot !== undefined && input.materialsRoot !== ''
      ? path.resolve(input.materialsRoot)
      : resolveDefaultMaterialsRoot(workspaceRoot);

  const productRoot =
    input.productRoot !== undefined && input.productRoot !== ''
      ? path.resolve(input.productRoot)
      : resolveDefaultProductRoot(workspaceRoot);

  if (materialsRoot === workspaceRoot) {
    throw new Error(
      `目录互斥校验失败：materialsRoot (${materialsRoot}) 与 workspaceRoot (${workspaceRoot}) 不能为同一目录`
    );
  }

  if (productRoot === workspaceRoot) {
    throw new Error(
      `目录互斥校验失败：productRoot (${productRoot}) 与 workspaceRoot (${workspaceRoot}) 不能为同一目录`
    );
  }

  if (materialsRoot === productRoot) {
    throw new Error(
      `目录互斥校验失败：materialsRoot (${materialsRoot}) 与 productRoot (${productRoot}) 不能为同一目录`
    );
  }

  if (isSubPath(materialsRoot, workspaceRoot)) {
    throw new Error(
      `目录互斥校验失败：workspaceRoot (${workspaceRoot}) 不能位于 materialsRoot (${materialsRoot}) 内部`
    );
  }

  if (isSubPath(productRoot, workspaceRoot)) {
    throw new Error(
      `目录互斥校验失败：workspaceRoot (${workspaceRoot}) 不能位于 productRoot (${productRoot}) 内部`
    );
  }

  if (isSubPath(materialsRoot, productRoot) || isSubPath(productRoot, materialsRoot)) {
    throw new Error(
      `目录互斥校验失败：materialsRoot (${materialsRoot}) 与 productRoot (${productRoot}) 不能互相嵌套`
    );
  }

  let materialsIgnoreRelPath: string | null = null;
  if (isSubPath(workspaceRoot, materialsRoot)) {
    materialsIgnoreRelPath = path.relative(workspaceRoot, materialsRoot).split(path.sep).join('/');
  }

  let productIgnoreRelPath: string | null = null;
  if (isSubPath(workspaceRoot, productRoot)) {
    productIgnoreRelPath = path.relative(workspaceRoot, productRoot).split(path.sep).join('/');
  }

  return {
    workspaceRoot,
    vaultRoot: workspaceRoot,
    materialsRoot,
    productRoot,
    materialsIgnoreRelPath,
    productIgnoreRelPath,
  };
}
