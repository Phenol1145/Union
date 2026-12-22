# 四种安装组合与 `v2.0.0` 升级全矩阵核验（`#137` · 验收 `#103`）

本文档说明 Union 2.1（母题 `#100`、拆分打包 `#135`、独立生命周期 `#136`、图形化首开 `#140`、本单 `#137` / `OPEN-9.d`）在同一候选提交（`candidateSha`）上对全部 **8 个矩阵单元**（4 种空白首装组合 + 4 种 `v2.0.0` 升级组合）的端到端验证方案、兼容矩阵、正反例要求与回退方法。

---

## 1. 统一候选构建与三项拆分制品

在每次全矩阵核验中，[`scripts/platform/split-packages/combos-matrix.mjs`](../../scripts/platform/split-packages/combos-matrix.mjs) 基于同一候选提交 `candidateSha`（40 位 Git 提交 SHA）调用 [`pack-split.mjs`](../../scripts/platform/split-packages/pack-split.mjs) 确定性打包并以同一 Ed25519 发布者密钥签名产出 3 个独立归档：

| 归档文件 | 组件标识 (`id`) | 类型 (`kind`) | 首发下载 | 兼容约束 | 归属与隔离边界 |
| --- | --- | --- | --- | --- | --- |
| `unigateway-cli.tar.gz` | `unigateway.cli` | `cli-gateway` | **是** | `management-api >=1 <2`、`business-rpc >=1 <2`、宿主 `>=2.1.0 <3.0.0` | **零 UI / 工作台资产**（无 `dist-ui/`、`public/`、`apps/unimap-desktop/dist/`）；不占用 `uni`/`ue`/`unidataengine`/`uniengine` |
| `unigateway-ui.tar.gz` | `unigateway.management-ui` | `management-ui` | 否（按需安装） | `management-api >=1 <2` (`supportedVersions: [1]`)、宿主 `>=2.1.0 <3.0.0` | 仅挂载本机管理通道；浏览器令牌禁止越权执行 `local-cli-only` 动作 |
| `union-workbench.tar.gz` | `union.workbench` | `workbench-ui` | 否（按需安装） | `business-rpc >=1 <2` (`@uni/gateway-client`)、双引擎 `>=2.0.0 <3.0.0`、宿主 `>=2.1.0 <3.0.0` | 仅限业务权限（`['read', 'write']`, `forbidsManagementPrivileges: true`）；保留 OneLook MIT 署名与 `LICENSE`；无需 VS Code |

每次运行都会生成：
- 3 项制品的 `archiveSha256`、`archiveSize` 与 `bundleDigest`；
- Ed25519 签名来源信息（`publisher`、`algorithm: 'ed25519'`、`keyId`、`publicKeyPem`）；
- 机读兼容矩阵（`compatMatrix`）与回退命令清单（`rollbackInstructions`）。

---

## 2. 八单元全矩阵（4 种空白首装 + 4 种 `v2.0.0` 升级）

所有单元均在隔离临时目录（`HOME`、`TMPDIR`、`UNI_CONSOLE_STATE_DIR`、不含 `code`/VS Code 的隔离 `PATH`）中执行，绝不修改用户个人目录或强制安装 VS Code：

| 单元编号 | 起点状态 | 组合 (`combination`) | 安装组件 | 实测内容 |
| --- | --- | --- | --- | --- |
| `1` | 空白首装 (`blank`) | `cli-only` | `unigateway.cli` | 无头双引擎安装、`probe --strict`、普通 `0600` 客户端业务 RPC、撤销 `g-revoke-me`、`GET /` 返回 `404`、`link` 返回 `UI_NOT_ATTACHED`、`SIGKILL` 异常退出后锁清理与重连、组合切换（临时装 UI 再移除回到 `cli-only`） |
| `2` | 空白首装 (`blank`) | `cli+ui` | `unigateway.cli` + `unigateway.management-ui` | 独立安装管理 UI、一次性 `#nonce` 登录、Playwright Chromium 实测连接态与授权视图（不含已撤销 `g-revoke-me`）、`browser-ui` 越权拦截（`403 LOCAL_CLI_ONLY`）、`SIGKILL` 恢复、移除再重装数据保全 |
| `3` | 空白首装 (`blank`) | `cli+workbench` | `unigateway.cli` + `union.workbench` | 独立安装 Union 工作台、保持无管理 UI（`GET /` `404`）、业务令牌访问 `/manage` 返回 `403`、Playwright Chromium 实测首开引导、OneLook 署名、表格/文献标签创建与重载恢复、`SIGKILL` 恢复、移除再重装工作区数据保全 |
| `4` | 空白首装 (`blank`) | `cli+ui+workbench` | 全部 3 项制品 | 三件套完整联测、Playwright 双端真实渲染（管理 UI + 独立工作台）、`SIGKILL` 崩溃恢复、全部卸载后在无头 CLI 继续读写并重装找回 |
| `5` | `v2.0.0` 升级 (`v2.0.0-upgrade`) | `cli-only` | `unigateway.cli` | 基于 `#134` 合成 `v2.0.0`（`existing-workspace-data`）状态执行升级：保留 `data.sqlite`（`storage_resource_receipts`）、`jobs.sqlite`（`flow_jobs` / `flow_audit`）、`workspace/` 原字节（含 CRLF）与 `shortcuts/bin/{uni,ue,unidataengine,uniengine}`；清理过期临时授权；验证升级失败回退（`rollback unidataengine` 与 `preserveAndRollback`）字节级还原且不复活已撤销授权 |
| `6` | `v2.0.0` 升级 (`v2.0.0-upgrade`) | `cli+ui` | `unigateway.cli` + `unigateway.management-ui` | 同上 `v2.0.0` 数据与收据继承 + 升级后挂载管理 UI（Playwright 验证）+ 异常退出/组合切换/回退演练 |
| `7` | `v2.0.0` 升级 (`v2.0.0-upgrade`) | `cli+workbench` | `unigateway.cli` + `union.workbench` | 同上 `v2.0.0` 数据与收据继承 + 挂载独立工作台（Playwright 渲染与标签重载恢复）+ 异常退出/组合切换/回退演练 |
| `8` | `v2.0.0` 升级 (`v2.0.0-upgrade`) | `cli+ui+workbench` | 全部 3 项制品 | 同上 `v2.0.0` 数据与收据继承 + 三件套全量联测（Playwright 双端渲染）+ 异常退出/组合切换/回退演练 |

---

## 3. CLI 首开入口接线（`quickstart --wizard` / `--gui`）

[`packages/gateway-console/bin/console.mjs`](../../packages/gateway-console/bin/console.mjs) 与 [`packages/gateway-console/src/index.mjs`](../../packages/gateway-console/src/index.mjs) 已将 `#139`（终端向导 [`onboardingWizard.mjs`](../../packages/gateway-console/src/onboardingWizard.mjs)）与 `#140`（图形化首开 [`guiOnboarding.mjs`](../../packages/gateway-console/src/guiOnboarding.mjs)）接入 `quickstart` 命令，同时完整保留 `#106` 既有无交互参数与退出码语义：

- `unigateway-console quickstart --profile ... --yes --json`：保持原有 `#106` 无头快装行为不变。
- `unigateway-console quickstart --wizard`（或 `--cli`）：接入 `#139` 终端引导向导与可恢复检查点，`--no`/`--cancel` 退出码 `6`（`CANCELLED`），`--dry-run` 零写入预览。
- `unigateway-console quickstart --gui [--no-browser] [--auto-fallback-cli]`：接入 `#140` 内置图形首开入口（不依赖可选 `dist-ui`）；在无图形显示环境（`DISPLAY=""`）下返回确定性退出码 `12`（`GUI_DISPLAY_UNAVAILABLE`）并给出 `./unigateway quickstart --cli` 回退指引，传入 `--auto-fallback-cli` 时自动切换终端向导完成安装。

---

## 4. 反例校验清单

矩阵与自动化测试覆盖以下必需反例，全部稳定拦截：

1. **混用不同候选 SHA（`CANDIDATE_SHA_MISMATCH`）**：将不同 `candidateSha` 构建的 `unigateway-ui` 混入发布目录时，`verifySplitRelease` 直接拒绝。
2. **禁止复活已撤销授权**：
   - `v2.0.0` 过期临时授权禁止在升级时继承（`simulateUpgrade(..., { attemptInheritExpiredGrants: true })` 抛出 `EXPIRED_GRANT_MUST_NOT_INHERIT`；真实升级后 `grants` 列表中不存在）；
   - `2.1.0` 已撤销授权 `g-revoke-me` 在安装、升级、`SIGKILL` 重启、组合切换与回退全周期中均保持撤销，业务 RPC 持续返回 `FORBIDDEN`，管理界面不显示已撤销授权。
3. **篡改制品摘要与伪造签名（`DIGEST_MISMATCH` / `BAD_SIGNATURE`）**：篡改归档 SHA-256 或使用非受信 Ed25519 私钥签名时直接拒绝。
4. **接口版本不兼容（`UNSUPPORTED_API_VERSION`）**：管理接口 `v2` 与业务 RPC `v2` 均在校验阶段被拒绝；纯 CLI 下尝试 `--with-ui` 返回退出码 `8`（`UI_ASSETS_MISSING`）。

---

## 5. 可复现验证命令与回退指引

### 5.1 构建与验证命令

```sh
# 1. 构建工作区包与 Union 独立工作台前端产物
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
pnpm --filter @uni/unimap-desktop build

# 2. 运行拆分交付基础测试、独立生命周期测试与 8 单元组合矩阵测试
node --test scripts/platform/split-packages/*.test.mjs

# 3. 直接以 CLI 运行 8 单元组合矩阵并输出包含摘要、签名来源、兼容矩阵与回退命令的 JSON 报告
node scripts/platform/split-packages/combos-matrix.mjs --json

# 4. 运行 @uni/gateway-console 全量测试（含 #106、#139、#140 与 quickstart --wizard/--gui 接线）
npm --prefix packages/gateway-console test
```

### 5.2 回退方法

- **代码提交回退**：执行 `git revert <commit-sha>` 即可回退本单改动。
- **运行态组件与 `v2.0.0` 基线回退**：
  - 引擎槽位回退：`./unigateway rollback <unidataengine|uniflowengine> --yes`（保留 `data.sqlite` / `jobs.sqlite` 数据）
  - 管理 UI 回退或移除：`./unigateway ui rollback --yes` 或 `./unigateway ui remove --yes`
  - 独立工作台恢复与回退：`recoverWorkbench(stateDir, { hostCompat })` -> `rollbackWorkbench({ stateDir, hostCompat })` 或 `removeWorkbench({ stateDir })`（完整保留 `workbench/data/`）
  - `v2.0.0` 完整目录级回退：先通过 `preserveAndRollback` 将升级后新增内容归档至 `retained/`，再从已验签 `baseline/` 还原 `v2.0.0` 全量状态至全新目标目录 `restored/`（严禁就地覆盖现网数据目录）。
