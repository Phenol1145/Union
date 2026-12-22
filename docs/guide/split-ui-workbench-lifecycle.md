# 管理 UI 与 Union 独立工作台的独立更新、移除与失败回退（`#136` · 验收 `#103`）

本文档说明 Union 2.1（母题 `#100`、拆分交付 `#135`、本单 `#136` / `OPEN-9.c`）中 **UniGateway Management UI (`unigateway.management-ui`)** 与 **Union Standalone Workbench (`union.workbench`)** 在同一隔离状态目录下如何独立安装、交叉升级（`v2.1.0 -> v2.1.1`）、故障隔离、移除与回退，同时保证 `unigateway-cli`、双引擎运行时、工作区资料与授权撤销边界不被破坏。

---

## 1. 独立状态槽位与版本约束矩阵

两套前端拥有各自独立的状态根目录、签名/摘要校验链与兼容性约束，**不要求同步升级**：

| 组件 (`id`) | 状态路径 | 签名与摘要校验 | 独立兼容约束 | 越权与隔离边界 |
| --- | --- | --- | --- | --- |
| `unigateway.cli` | `<stateDir>/{console.json,packages/,data/}` | `split-manifest.sig.json` (Ed25519) + `offline.json` | 宿主 `>=2.1.0 <3.0.0` | 零前端资产；守护进程与业务 RPC 持续在线 |
| `unigateway.management-ui` | `<stateDir>/ui/{state.json,slots/<uuid>/}` | `uiInstall.mjs` (`verifyUiBundle` / `verifySignedUiBundle`) + `readVerifiedUiAsset` | `unigateway-management-api >=1 <2`（`supportedVersions: [1]`）、宿主 `>=2.1.0 <3.0.0` | 仅可在本机管理通道挂载；浏览器令牌禁止调用 `local-cli-only` 高危动作；严禁内嵌工作台资产 |
| `union.workbench` | `<stateDir>/workbench/{state.json,journal.json,slots/<uuid>/,data/}` | `verifySignedWorkbenchArtifact` + `verifyWorkbenchPayload` + 静态读取逐文件 SHA-256 | `unigateway-business-rpc >=1 <2`（`@uni/gateway-client`）、双引擎 `>=2.0.0 <3.0.0`、宿主 `>=2.1.0 <3.0.0` | 仅限业务权限（`['read', 'write']`, `forbidsManagementPrivileges: true`）；严禁声明 `local-admin`/`management:*` 或访问 `console.json` |

### 版本不兼容时的约束与回退方法

1. **接口不兼容拦截**：
   - 当 `unigateway.management-ui` 声明超出服务端 `SUPPORTED_MANAGEMENT_API_VERSIONS`（如 `v2`）时，`uiInstall.mjs` 与 `bin/console.mjs` 直接拒绝安装并返回 `UNSUPPORTED_API_VERSION`，旧版本槽位与浏览器会话不受影响。
   - 当 `union.workbench` 声明超出 `supportedBusinessRpcVersions`（如 `v2`）或宿主版本范围（如 `hostApiCompat.minVersion: '3.0.0'`）时，`verifyWorkbenchPayload` / `assertCompatibility` 返回 `UNSUPPORTED_API_VERSION` 或 `INCOMPATIBLE_HOST_VERSION`，拒绝切换槽位。
2. **回退命令与步骤**：
   - **Management UI 回退**：执行 `./unigateway ui rollback --yes`（或通过 `packages/gateway-packages/src/uiInstall.mjs` 的 `rollbackUi({ stateDir })`），校验 `previous` 槽位 SHA-256 与 `bundleDigest` 通过后原子切回 `v2.1.0`，同时清空所有旧版浏览器会话与一次性 `#nonce`。若 `previous` 槽位也已损坏，需先通过 `./unigateway ui install <verified-v2.1.0>/payload --yes` 重新安装已验签副本。
   - **Union Workbench 回退**：先执行 `recoverWorkbench(stateDir)` 清理中断升级残留 `journal.json` 与孤儿暂存槽位，再执行 `rollbackWorkbench({ stateDir })` 校验 `previous` 槽位并切回 `v2.1.0`，完整保留 `<stateDir>/workbench/data/` 及浏览器 `localStorage` / `IndexedDB` 工作区内容。

---

## 2. 关键安全与连续性不变量

1. **已撤销授权绝不恢复（Revoked Grants Never Restored）**：
   - 在安装、升级（`v2.1.0 -> v2.1.1`）、回退（`v2.1.1 -> v2.1.0`）、损坏恢复、移除与重新安装任一前端的过程中，此前通过 `unigateway revoke <grantId>` 撤销的授权**绝不会**被回滚或重装恢复；业务 RPC 持续返回 `FORBIDDEN`，管理界面“权限”页仅展示仍有效的授权。
2. **失效会话与启动链接不泄漏**：
   - Management UI 每次安装、升级、回退、停用、移除或检测到运行期磁盘篡改时，`server.mjs` 立即调用 `invalidateUiSessions()` 使所有已签发浏览器会话与未使用 `#nonce` 返回 `401 UNAUTHORIZED`。
   - 仅升级或移除 `union.workbench` 时，不会误伤运行中的 `unigateway.management-ui` 会话、引擎进程或业务 RPC 连接。
3. **运行期损坏安全降级（`403 DIGEST_MISMATCH`）**：
   - Management UI 槽位在运行期被篡改时，`GET /app.js` 返回 `403 {"error":"DIGEST_MISMATCH"}` 并自动卸载受损 UI 退回 `mode: "headless"`（后续 `GET /` 返回 `404`），引擎与 CLI 管理功能保持可用。
   - Union Workbench 槽位在运行期被篡改时，静态校验服务拒绝返回篡改文件并返回 `403 {"error":"DIGEST_MISMATCH"}`，经 `rollbackWorkbench` 或重新安装后恢复正常渲染。
4. **移除与重装保留工作区资料**：
   - 分别移除 `unigateway.management-ui` 或 `union.workbench` 后，`unigateway-cli` 与双引擎持续可用（甚至在无 UI 模式下继续写入新数据）；重新安装任一组件后，升级前旧内容与期间新增内容均可完整找回。

---

## 3. 可复现演练与自动化测试命令

需先完成工作区包与 `@uni/unimap-desktop` 生产构建，再执行自动化测试与完整交叉演练：

```sh
# 1. 构建工作区包与独立工作台生产产物
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
pnpm --filter @uni/unimap-desktop build

# 2. 运行拆分交付基础正反例（#135）
node --test scripts/platform/split-packages/split-packages.test.mjs

# 3. 运行独立 UI / 工作台生命周期与 Playwright 真实浏览器复验（#136）
node --test scripts/platform/split-packages/lifecycle-rehearsal.test.mjs

# 4. 可选：直接以 CLI 方式运行单次交叉演练并输出 JSON 报告（使用临时状态目录）
node scripts/platform/split-packages/lifecycle-rehearsal.mjs --json
```

---

## 4. 正反例覆盖摘要

- **正例覆盖**：
  - 纯无头 `unigateway-cli` 启动并完成双引擎离线安装与业务 RPC 写入，随后先撤销测试授权 `g-revoke-me`。
  - 分别独立安装 `unigateway.management-ui@2.1.0` 与 `union.workbench@2.1.0`，互不干扰。
  - 仅升级 `unigateway.management-ui`（`2.1.0 -> 2.1.1`），随后回退至 `2.1.0`；验证 `union.workbench` 保持 `2.1.0`，双引擎与 CLI `instanceId`/`pid` 不变，旧会话返回 `401`，`g-revoke-me` 保持撤销。
  - 仅升级 `union.workbench`（`2.1.0 -> 2.1.1`），在 `v2.1.1` 新增工作区内容后回退至 `2.1.0`；验证 `unigateway.management-ui` 会话不受影响，新旧文档均保留。
  - 分别独立移除 `unigateway.management-ui` 与 `union.workbench` 并重新安装 `v2.1.0`，在无 UI 阶段通过业务 RPC 新增记录并在重装后全部找回，`g-revoke-me` 保持撤销。
  - 真实 Playwright Chromium 验证：恢复后的 Management UI 连接态正常显示引擎与有效授权 `storage.resources.storeText`（不含已撤销 `g-revoke-me` / `storage.resources.snapshot`）；恢复后的 Workbench 在同一源恢复升级前 `table` 与升级期新增 `literature` 标签，零控制台报错与零外部请求。
- **反例覆盖**：
  - 篡改安装包与运行期槽位磁盘篡改（`DIGEST_MISMATCH`、`403 DIGEST_MISMATCH` 安全降级）。
  - 伪造 Ed25519 发布者签名（`BAD_SIGNATURE`）。
  - 备份 `previous` 槽位损坏时拒绝回退（`DIGEST_MISMATCH`）并保持当前有效槽位运行。
  - 管理接口 `v2` / 业务 RPC `v2` / 宿主版本 `3.0.0` 不兼容拒绝（`UNSUPPORTED_API_VERSION`、`INCOMPATIBLE_HOST_VERSION`）。
  - 权限越权与跨包混装拒绝（`UNTRUSTED_UI_PACKAGE`、`OWNERSHIP_VIOLATION`、`LOCAL_CLI_ONLY`、`BUSINESS_RPC_FORBIDDEN`、`UI_ASSETS_MISSING`）。
  - 升级中断恢复（不完整暂存包拒绝 + Workbench `INSTALL_INTERRUPTED` 中断日志与孤儿槽位清理 `recoverWorkbench`）。

---

## 5. 已知限制与代码回退方式

- **已知限制**：
  - 演练中的 `v2.1.1` 升级候选包基于当前仓库真实构建产物 `packages/gateway-console/dist-ui/` 与 `apps/unimap-desktop/dist/` 确定性生成并签名（用于在单一候选提交上验证跨版本升级、回退与兼容约束），不引入额外硬编码构建产物。
  - 自动化测试全部在隔离临时目录（`mkdtempSync`）、合成工作区数据与临时 Ed25519 密钥下执行，不触碰用户个人 `~/.union` 或真实发行密钥；Playwright 检查依赖本机 Python 3 与已安装的 Chromium 浏览器（CLI 工具支持传入 `--no-playwright` 跳过浏览器段）。
  - 未修改 `scripts/ci/groups.json`、`packages/gateway-console/`、`apps/unimap-desktop/` 或 `pnpm-lock.yaml`。
- **代码回退方式**：
  - 执行 `git revert <commit-sha>` 即可完整回退 `scripts/platform/split-packages/lifecycle-rehearsal.mjs`、`scripts/platform/split-packages/lifecycle-rehearsal.test.mjs` 与本文档，不影响既有 `pack-split.mjs`、`verify-split.mjs` 或核心运行包。
