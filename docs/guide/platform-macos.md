# Union 2.1 · macOS 运行时、入口与升级指南（Apple Silicon & Intel）

本文档对应 Union 2.1 任务 **#142**（`OPEN-12.b`，独立验收 **#116**），并对齐 [`packages/platform-contracts/src/platformMatrix.ts`](../../packages/platform-contracts/src/platformMatrix.ts) 与 [`docs/guide/platform-matrix.md`](./platform-matrix.md) 中的 macOS 契约。

---

## 1. 目标架构、运行环境与真实验证边界

| 平台目标 | 运行时格式 | 支持分级 | CI Runner | 本地实际验证状态 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `macos-arm64` | `Mach-O-arm64`（Node `24.14.1+`） | `primary` | `macos-latest` | **`real-tested`**（Apple Silicon 原生实测） | 校验原生 `arm64` Mach-O 切片，覆盖安装、无终端重开、守护进程、休眠重连、双实例锁、中文/空格路径、无 Lean 降级、升级中断与回退。 |
| `macos-x64` | `Mach-O-x86_64`（Node `24.14.1+`） | `secondary-unverified-ci` | `null`（未入默认 CI） | **原生 Intel 硬件：`unverified`**；若宿主提供通用二进制与 Rosetta 2，可附带 `rosetta2-translated` 实测（`arch -x86_64`） | **严禁将 `arm64` 二进制改名冒充 `macos-x64`**。缺失 `x86_64` 切片或 Rosetta 2 时标为 `not-run`；即使 Rosetta 2 通过，原生 Intel x86_64 硬件与 CI runner 仍明确标为未验证。 |

### 1.1 运行时来源与防伪校验

- 使用 `scripts/platform/targets/macos/runtime-probe.mjs` 中的 `inspectMachOBinary`、`extractThinMachOSlice` 与 `verifyMacosBinaryProvenance`：
  - 通过 `/usr/bin/file` 与 `/usr/bin/lipo -archs` 核对二进制真实切片（拒绝用单架构 `arm64` 二进制改名为 `macos-x64`，违者触发 `ARCH_MISMATCH`）。
  - 对照 `@uni/platform-contracts` 的 `validatePlatformTarget` 与 `validateRuntimeProvenance` 检查最低 macOS 版本（`13.0.0+` / `Darwin 22.0.0+`）、Node 24 主版本、SHA-256 摘要与 Ed25519 离线目录签名。

---

## 2. 用户目录安装、无终端重开与目录权限

### 2.1 非特权用户目录布局（无个人目录 / 钥匙串依赖）

- 业务与引擎状态根目录：`~/.union`（可通过 `UNI_STATE_DIR` 隔离）
- UniGateway 管理状态目录：`~/.union/console`（可通过 `UNI_CONSOLE_STATE_DIR` 隔离）
- 独立工作台用户数据：`~/Library/Application Support/Union`
- 用户桌面入口目录：`~/Applications`（不要求写入系统 `/Applications` 或提权）
- **零系统钥匙串依赖**：`keychainDependency: 'never-required'`，启动与隔离测试不探测 `Keychain`。
- **POSIX 权限模型**：私有目录 `0o700`、私有凭据/发现/配置 `0o600`（`console.json`、`console.pid`、`console.lock`、`config.json`）、可执行启动器 `0o755`；权限放宽至 `0o644` 时管理请求直接拒绝（`UNSAFE_STATE`）。

### 2.2 无终端双击 / 重开与打开失败降级

- `./unigateway` 与 `./UniGateway.command` 均使用严格加引号的 POSIX 路径解析（`ROOT="$(CDPATH= cd -P -- "$(/usr/bin/dirname -- "$0")" && pwd)"`），支持路径中包含**空格与中文字符**（如 `测试 目录/工作区/Union 运行时`）。
- **首次无终端启动**：`UniGateway.command` 在无控制终端情况下启动 `detached` 后台管理守护进程（`console.mjs start`），父外壳退出后进程保持存活。
- **重复打开 / 重开**：再次执行 `UniGateway.command` 时先探测同一状态根上的 `console.json` 与 `/health`，**直接复用正在运行的守护进程（同 `pid` 与 `instanceId`）**，绝不拉起第二个实例。
- **URL 打开降级**：若系统 `/usr/bin/open` 失败或无桌面会话，回退打印本地回环 JSON/URL（`print-loopback-json-url`），不崩溃守护进程，且不在 `logs/console.log` 记录 `console.json` 密钥或一次性启动 `#nonce`。

---

## 3. 生命周期、双实例锁、休眠重连与降级策略

### 3.1 单实例锁与异常清理

- 由 `@uni/gateway-console` (`daemon.mjs`) 维护每状态根排他锁 `console.lock`（原子写入 + PID 探活）：
  - 同状态根并发或重复 `start`/`startConsole` 拒绝为 `ALREADY_RUNNING`，不干扰已运行服务。
  - 不同 `UNI_CONSOLE_STATE_DIR` 状态根可并行运行。
  - `SIGKILL` 异常退出后遗留陈旧 `console.lock` / `console.pid` / `console.json` 时，仅清理自身过期锁与失效 `instances/<deadPid>.json`，完整保留 `<stateDir>/data/`。

### 3.2 休眠 / 唤醒重连（Sleep / Wake）

- **进程挂起恢复（App Nap / 系统休眠模拟）**：对守护进程发送 `SIGSTOP` 模拟休眠期间，`GatewayRemoteClient.ping` 在超时窗口内以 `TIMEOUT` / `NETWORK_ERROR` 快速失败而不无限挂起；发送 `SIGCONT` 唤醒后，原 `pid` 与 `instanceId` 立即恢复响应。
- **端口变更与自愈发现**：唤醒后若服务端重启至新回环端口且 `active-server.json` 仍指向旧端口，`resolveActiveServer` 扫描 `instances/<pid>.json` 探活自愈（`healed: true`），`GatewayRemoteClient({ serverUrl: 'auto' })` 无缝迁移到新端点。

### 3.3 中文/空格路径、APFS 大小写与无 Lean 降级

- **路径与编码**：验证 `测试 目录/工作区` 下的配置、SQLite 数据库、包槽位与启动脚本读写；结合 `validatePlatformPath('macos-arm64', ...)` 拦截 APFS 大小写不敏感碰撞（`CASE_COLLISION`）。
- **无 Lean 降级**：在隔离 `PATH`（无 `lean` / `elan`）运行 `unidataengine` 时，`probe` 清晰返回 `capabilities.library.available = true`、`capabilities.lean = { available: false, recovery: '检查已配置的 Lean 工具链及其可执行权限。' }`，`/health` 呈 `status: 'degraded'`；核心存储读写与检索继续正常执行，依赖 Lean 的操作（如 `graph.verifyTorsion`）返回 `NOT_FOUND` 而不崩溃内核或网关。

### 3.4 升级中断恢复与版本回退

- 使用 `@uni/gateway-packages`（`recover.mjs`：`beginUpdate` / `recoverLocal`）与 `@uni/gateway-console`：
  - 升级中断（`pending_update` 未提交且工作区数据库被破坏）时，`recover.mjs` 自动将 `recovery/<planId>/before.sqlite` 逐字节还原至 `data.sqlite`，同时保留 `interrupted-<uuid>.sqlite` 副本供排查；若备份校验被篡改则拒绝恢复（`BACKUP_CHANGED`）。
  - 完成升级（`1.0.0 -> 2.0.0`）后支持 `plan rollback` 回到 `1.0.0`；无上一槽位时拒绝为 `NO_PREVIOUS`。

---

## 4. 代码签名、公证与 Gatekeeper 说明

- **上游 Node 运行时**：官方发布的通用二进制（例如 `/usr/local/bin/node`）带有 Apple Developer ID 签名（`Authority=Developer ID Application: Node.js Foundation (HX7739G8FX)`）。
- **Union 发行目录与测试产物**：Union 2.1 便携目录及包装脚本（`unigateway`、`UniGateway.command`、`offline.json`）**未进行 Apple Developer ID 代码签名或 Apple 公证（`codeSigned: false`, `notarized: false`）**，应用层完整性由 **Ed25519 离线目录签名 + `SHA256SUMS`** 保障。
- **策略合规**：测试与演练脚本**不使用正式签名密钥**、**不禁用 Gatekeeper（`spctl --master-disable`）**、**不绕过系统隔离策略**；若用户从浏览器直接下载压缩包触发 macOS Quarantine 策略，应核对 `SHA256SUMS` 并按本机软件安全策略显式确认后再运行。

---

## 5. 可复现验证命令与回退指引

```sh
# 1. 构建工作区依赖包
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 运行 macOS 目标平台自动化测试（全部在隔离临时目录执行）
node --test scripts/platform/targets/macos/*.test.mjs

# 3. 运行完整 macOS 目标平台演练并输出 JSON 报告（示例输出到临时目录）
node scripts/platform/targets/macos/rehearsal.mjs --out /tmp/union-macos-142 --json
```

### 回退方法

若需撤销本次 macOS 平台演练与文档改动，可在集成分支执行：

```sh
git revert <commit-sha>
```

所有测试均在 `tmpdir()` 隔离目录执行，不会修改用户真实 `~/.union`、`~/Applications` 或系统配置。
