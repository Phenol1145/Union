# 引导边缘故障与远端恢复演练指南（`#267` / `#274`）

本文档记录 Union 2.1（`M1.7`）中 `@uni/gateway-console` 引导流程（CLI 终端向导、无人值守脚本、GUI 首次启动服务）及远端网关接入在边缘故障下的预期诊断、退出码、脱敏边界、零残留进程保证与可复现演练命令。

相关实现：
- [`packages/gateway-console/src/onboardingWizard.mjs`](../../packages/gateway-console/src/onboardingWizard.mjs)
- [`packages/gateway-console/src/guiOnboarding.mjs`](../../packages/gateway-console/src/guiOnboarding.mjs)
- [`packages/gateway-console/src/remote.mjs`](../../packages/gateway-console/src/remote.mjs)
- [`packages/gateway-console/bin/console.mjs`](../../packages/gateway-console/bin/console.mjs)
- [`packages/gateway-console/test/onboardingEdgeRecovery.test.mjs`](../../packages/gateway-console/test/onboardingEdgeRecovery.test.mjs)

---

## 1. 故障演练矩阵与预期诊断

| 场景 | 触发方式 / 演练手段 | 预期错误码 | CLI 退出码 | 状态与清理保证 | 恢复路径 |
| --- | --- | --- | --- | --- | --- |
| 磁盘配额/空间不足（预检） | `probeOverrides.availableDiskBytes` 小于所需空间 + 安全缓冲 | `DISK_SPACE_INSUFFICIENT` | `12` (`DEGRADED`) | 零目录/文件写入；相邻遗留 Vault 数据字节不变 | 释放磁盘空间或更换 `--state-dir` 后重试 |
| 磁盘写满（执行期 `ENOSPC` / `EDQUOT`） | 写入阶段注入 `ENOSPC`（**严禁填满真实系统磁盘**） | `DISK_SPACE_INSUFFICIENT` | `12` (`DEGRADED`) | 清理 `.tmp-*` 暂存文件、不落盘半成品 `onboarding-state.json`、`saveCheckpoint` 二次失败不掩盖原错误、停止本次新拉起的守护进程 | 释放空间后重新执行或清理状态目录重试 |
| 远端中途断连（Socket Drop） | 本地回环模拟远端直接 `socket.destroy()` | 引导：`REMOTE_UNREACHABLE`；RPC：`UNREACHABLE` | `12` (`DEGRADED`) / `3` (`NOT_RUNNING`) | 零误报成功、不写入完成态 `onboarding-state.json` | 远端恢复后直接重试即幂等成功 |
| 远端返回 `503` / 截断 JSON | 模拟远端返回 HTTP `503` 或截断非 JSON 载荷 | 引导：`REMOTE_UNREACHABLE`；RPC：`UNREACHABLE` | `12` (`DEGRADED`) | 拒绝不完整或异常健康载荷，绝不标记 `reachable: true` | 远端恢复健康后重试 |
| 远端请求超时 | 模拟远端挂起超过 `remoteTimeoutMs` / `timeoutMs` | 引导：`REMOTE_UNREACHABLE`；RPC：`TIMEOUT` | `12` (`DEGRADED`) | `AbortSignal.timeout` 及时中止，不挂死进程 | 网络/远端恢复后重试 |
| 引导中途取消（CLI / AbortSignal） | `applyOnboardingPlan` 收到 `hooks.signal.abort()` 或 `--no`/`--cancel` | `CANCELLED` | `6` (`CANCELLED`) | 清理 `.tmp-*` 暂存文件、移除活跃检查点与恢复上下文、**停止本次新启动的守护进程**（不停止预先存在的健康实例） | 重新发起引导或确认新计划 |
| GUI 引导取消（`/api/cancel`） | 上传离线包并生成计划后调用 `POST /api/cancel` | `CANCELLED`（重放旧计划返回 HTTP `409` `PLAN_CONFLICT`） | `6` (`CANCELLED`) | 清空内存暂存包 `stagedBundles` 与待确认计划 `pendingPlans`，零磁盘写入 | 重新生成计划并确认 |
| 重复启动 / 重复 `quickstart` | 对同一 `stateDir` 连续两次执行 `runNonInteractiveOnboarding` 或 `quickstart --yes` | 无错误（幂等复用） | `0` (`OK`) | 复用同一 `pid` 与 `instanceId` 的健康单实例，不产生重复守护进程，不覆写 `console.json` 与已有引擎数据 | 直接继续使用 |
| 远端重连与业务转发恢复 | 远端故障后恢复，再次执行 `remote-attach` 或业务 `gw.invoke` | 故障期明确报错，恢复后 `ok: true` | `0` (`OK`) | 本地已有引擎与遗留数据不受影响 | 远端恢复后重试 |

---

## 2. 凭据脱敏、零残留进程与遗留数据保护保证

1. **凭据与日志脱敏（Auth & Log Redaction）**：
   - `sanitizeText`（`onboardingWizard.mjs`）与 `sanitizeDiagnostic`（`bin/console.mjs`）统一脱敏以下模式：
     - `Bearer <token>` -> `Bearer [REDACTED]`
     - 一次性启动链接片段 `/#<nonce>` / `#<20+ chars>` -> `/#[REDACTED]` / `#[REDACTED]`
     - URL 内嵌明文凭据 `http(s)://user:pass@host` -> `http(s)://[REDACTED]:[REDACTED]@host`（同时 `verifyRemoteEndpoint` 主动拒绝含 `username`/`password` 的远端 URL）
     - URL 查询参数敏感字段（`token`、`access_token`、`secret`、`password`、`auth`、`api_key`、`apiKey`、`key`、`nonce`）
     - JSON 敏感键与明文 `key=value` 敏感字段（`secret`、`token`、`authorization`、`password`、`remoteToken`、`apiKey`、`accessToken`）
   - `remote.mjs` 的 `attachRemote` 转发故障仅返回固定脱敏错误消息，绝不回显远端 `token`。
   - `onboarding-state.json`、`onboarding-checkpoint.json`、`onboarding-resume-context.json`、`logs/console.log` 与 CLI `logs` 输出绝不包含 `console.json` secret、一次性链接或远端令牌。

2. **零残留进程（Zero Lingering Processes）**：
   - 引导中途因 `CANCELLED` 或 `DISK_SPACE_INSUFFICIENT`（`ENOSPC`）失败时，若本次运行期间新拉起了守护进程（`startedDaemonThisRun === true`），会自动调用 `stopDaemon(paths.root)` 终止该进程，避免留下孤儿守护进程。
   - 若 `stateDir` 在本次引导前已有运行中的健康实例，则绝不会误杀既有实例。

3. **遗留数据字节级保护（Legacy Data Preservation）**：
   - 所有故障演练（磁盘满、网络中断、中途取消、重复启动、远端重连）均严格隔离在目标 `stateDir` 内，相邻/遗留 Vault 目录与已有引擎数据目录内的用户文件全程保持字节一致（SHA-256 不变）。

---

## 3. 可复现演练命令

```sh
# 1. 构建工作区依赖（首次在干净 worktree 中执行）
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
pnpm --filter @uni/unimap-desktop build

# 2. 单独运行引导边缘故障与远端恢复演练测试套件
cd packages/gateway-console
node --test test/onboardingEdgeRecovery.test.mjs

# 3. 运行 @uni/gateway-console 全量回归测试（含 CLI、Headless、GUI Playwright E2E 与边缘恢复演练）
npm run test
```

---

## 4. 已知限制与回退步骤

### 已知限制
- **磁盘写满模拟边界**：测试与演练通过 `probeOverrides.availableDiskBytes` 与注入式 `ENOSPC` 写钩子验证行为，不实际消耗宿主磁盘空间；若操作系统在 SQLite 事务提交底层触发真实 `ENOSPC`，依赖 SQLite 自身的回滚日志保护与 `recoverLocal()` 修复机制。
- **远端模拟范围**：演练使用本机回环 HTTP 服务器模拟 Socket Drop / `503` / 超时 / 截断 JSON，不依赖外网或自签名 TLS 证书链；生产环境非回环远端仍强制要求 HTTPS。

### 回退步骤
若需回退本次边缘故障加固与演练变更：

```sh
git revert <commit-sha>
cd packages/gateway-console && npm run test
```
