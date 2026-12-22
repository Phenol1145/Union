# Union 2.1 多平台契约与支持矩阵

本文档定义 Union 2.1（`#113`、`#141`、`#116`）的**受支持平台与运行环境契约**、**不受支持架构拦截规则**，以及供 `#114` CI 分组编排（`scripts/ci/groups.json`、`select-groups.mjs`、`run-group.mjs`、`summarize.mjs`）消费的**机器可读必测 / 不适用 / 不支持矩阵**。

所有机器可校验常量、类型与校验函数均冻结在 [`packages/platform-contracts/src/platformMatrix.ts`](../../packages/platform-contracts/src/platformMatrix.ts)。

> **集成说明**：为避免与并行分支 `#138` 产生公共入口合并冲突，`packages/platform-contracts/src/index.ts` 与 `test/public-types.ts` 的重导出将在 Wave 1 合并后的串行集成提交中统一注册；`scripts/ci/groups.json` 亦在独立集成阶段按本矩阵对齐维护。

---

## 1. 目标支持矩阵与最小环境要求

Union 2.1 显式区分 **4 个目标平台** 与 **5 个运行环境配置（`PLATFORM_ENVIRONMENT_PROFILES`）**。未列入该矩阵的操作系统或 CPU 架构一律拒绝（`UNSUPPORTED_PLATFORM` / `UNSUPPORTED_ARCHITECTURE`），未获得真实原生构建与测试证据前绝不宣称支持，**严禁将另一架构制品改名冒充**。

| 环境 ID | 平台 ID | OS / Arch | 显示模式 | 支持分级 | CI Runner | 最低 OS / 内核要求 | 运行时与二进制格式 | 验证 caveats |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `macos-arm64:desktop` | `macos-arm64` | `darwin` / `arm64` | `desktop` | `primary` | `macos-latest` | macOS 13.0+ (`Darwin 22.0.0`) | Node 24 (`24.0.0+`), `Mach-O-arm64` | 已接入 CI `macos-latest` 与本机 arm64 实测；签名/公证状态在 `#142` 单独标明 |
| `macos-x64:desktop` | `macos-x64` | `darwin` / `x64` | `desktop` | `secondary-unverified-ci` | `null`（未入默认 CI） | macOS 13.0+ (`Darwin 22.0.0`) | Node 24 (`24.0.0+`), `Mach-O-x86_64` | **未接入默认 CI 矩阵**；缺少 Intel macOS 实机时必须标为未验证，严禁用 `arm64` 二进制改名替代 |
| `windows-x64:desktop` | `windows-x64` | `win32` / `x64` | `desktop` | `primary` | `windows-latest` | Windows 10 21H2+ / Windows 11 (`NT 10.0.19044`) | Node 24 (`24.0.0+`), `PE32+-x86_64` | 通过 CI `windows-latest` 实测；无本地 Windows 宿主时需明确区分 CI 已验与本地未覆盖项 |
| `linux-x64:desktop` | `linux-x64` | `linux` / `x64` | `desktop` | `primary` | `ubuntu-latest` | Linux 5.4+ / `glibc >= 2.31` (Ubuntu 20.04+ / Debian 11+) | Node 24 (`24.0.0+`), `ELF64-x86_64` | 覆盖图形桌面（`.desktop` / `xdg-open` / 工作台窗口） |
| `linux-x64:headless` | `linux-x64` | `linux` / `x64` | `headless` | `primary` | `ubuntu-latest` | Linux 5.4+ / `glibc >= 2.31`（无需 `DISPLAY` / `WAYLAND_DISPLAY` / `systemd`） | Node 24 (`24.0.0+`), `ELF64-x86_64` | 覆盖无头容器/SSH 场景（`mode: headless`，无图形依赖） |

### 1.1 明确不支持的架构与平台（`UNSUPPORTED_PLATFORM_CATALOG`）

以下架构/系统默认标记为 `unsupported`，`validatePlatformTarget` 与 `classifyCiCapability` 会直接拒绝：

- `linux-arm64`、`linux-ia32`、`linux-riscv64` 等非 `linux-x64` 架构
- `windows-arm64`、`windows-ia32`
- `macos-ia32`
- `freebsd-x64` 及其他非 `darwin` / `win32` / `linux` 系统

---

## 2. 运行时来源、目录布局与跨平台契约

### 2.1 运行时来源与防伪校验（`runtimeProvenance` + `validateRuntimeProvenance`）

- 支持两种运行时来源：`portable-bundled-node24`（由 `scripts/platform/package-release.mjs` 打包 `runtime/node` + `licenses/Node.txt`）与 `workspace-node24`。
- **强校验不变量**：
  - `archMatchRequired: true`、`allowBinaryRenameSpoof: false`：必须校验可执行文件真实格式（`Mach-O-arm64` / `Mach-O-x86_64` / `PE32+-x86_64` / `ELF64-x86_64`）与目标架构一致，不匹配抛出 `ARCH_MISMATCH`。
  - 便携发行包必须具备合法 64 位小写 SHA-256 摘要、`ed25519` 目录签名验证（`signatureVerified: true`）以及 `UNION_NODE_LICENSE`（`licenses/Node.txt`）。
  - 缺失或非 Node 24 主版本抛出 `MISSING_RUNTIME`。

### 2.2 状态、数据、日志与安装目录契约（`directories` & `loggingContract`）

| 逻辑路径 | POSIX（`macos-*` / `linux-x64`） | Windows（`windows-x64`） | 环境变量 / 说明 |
| --- | --- | --- | --- |
| 业务与引擎状态根目录 | `~/.union` | `%USERPROFILE%\.union` | `UNI_STATE_DIR`（测试必须隔离为临时目录） |
| UniGateway 管理状态目录 | `~/.union/console` | `%USERPROFILE%\.union\console` | `UNI_CONSOLE_STATE_DIR`（严禁与 `active-server.json` 混用） |
| 受管引擎数据目录 | `~/.union/console/data/<engineId>` | `%USERPROFILE%\.union\console\data\<engineId>` | 每个引擎独立隔离 |
| 受管包与槽位仓库 | `~/.union/console/packages` | `%USERPROFILE%\.union\console\packages` | 含 `objects/<uuid>`、`installed.sqlite`、`recovery/<planId>` |
| 日志与调用链追踪目录 | `~/.union/logs` 与 `~/.union/console/trace` | `%USERPROFILE%\.union\logs` 与 `%USERPROFILE%\.union\console\trace` | `UNI_CLI_LOG_FILE`；强制 UTF-8、脱敏路径/令牌、不记录启动 nonce |
| 独立工作台用户数据目录 | macOS: `~/Library/Application Support/Union`<br>Linux: `$XDG_DATA_HOME/union` | `%LOCALAPPDATA%\Union` | 独立桌面壳持久化目录 |
| 桌面入口目录 | macOS: `~/Applications`<br>Linux desktop: `$XDG_DATA_HOME/applications`<br>Linux headless: `null` | `%APPDATA%\Microsoft\Windows\Start Menu\Programs` | 无头 Linux 不生成桌面入口 |
| 临时目录环境变量 | `TMPDIR` | `TEMP`、`TMP` | 测试隔离禁止读取真实用户目录 |

### 2.3 服务生命周期与基线差异（`lifecycle`）

- **POSIX（`macos-*` / `linux-x64`）**：具备 `/bin/sh`，包装脚本为 `./unigateway`（macOS 另含 `./UniGateway.command`）；优雅停止信号为 `SIGTERM`，强制终止为 `SIGKILL`；子进程派生仅需 `PATH`。
- **Windows（`windows-x64`）**：`posixShellAvailable: false`，必须提供非 POSIX 原生入口（`.\unigateway.cmd` / `.\unigateway.exe`，禁止依赖 `/bin/sh` 或 WSL/Git Bash）；子进程退出依赖 IPC shutdown + `TerminateProcess`；`gateway-supervisor` 派生子进程必须保留 `PATH`、`SystemRoot`、`COMSPEC`、`WINDIR`（否则 Winsock 初始化失败）。
- **单实例锁**：所有平台统一使用原子写（`flag: 'wx'`）+ PID 探活（`process.kill(pid, 0)` / `EPERM`）清理陈旧锁。

### 2.4 系统 URL / 文件打开方式（`openHandler`）

- `macos-*`：`/usr/bin/open` + `Info.plist` / LaunchServices。
- `windows-x64`：`cmd.exe /c start ""` + `HKCU\Software\Classes`。
- `linux-x64:desktop`：`xdg-open` + `.desktop` / `xdg-mime`。
- `linux-x64:headless`：`supported: false`（不依赖 `DISPLAY` 或浏览器）。
- **统一降级策略（`fallbackBehavior: 'print-loopback-json-url'`）**：当桌面打开命令失败或处于无头环境时，打印本地回环 JSON/URL，绝不崩溃守护进程。

### 2.5 路径编码与大小写敏感性（`pathContract` + `validatePlatformPath`）

- 所有平台均要求支持包含**空格与非 ASCII（如中文）字符**的临时用户路径。
- 拒绝 NUL 字节、控制字符、非法 UTF-16 代理对、绝对路径/盘符穿越（对制品相对路径）、`..`、尾部点号/空格，以及跨平台统一拦截 Windows 保留设备名（`CON`、`PRN`、`AUX`、`NUL`、`COM0-9`、`LPT0-9`）。
- macOS（APFS 默认大小写不敏感、NFD）与 Windows（NTFS 大小写不敏感）要求**全平台制品目录统一执行大小写不敏感唯一性检查**（`CASE_COLLISION`）。

### 2.6 文件权限、ACL 与钥匙串隔离（`permissionsContract` + `validatePermissionAssertion`）

- **POSIX（`macos-*` / `linux-x64`）**：私有目录 `0o700`、私有凭据文件 `0o600`、可执行文件 `0o755`，使用 `(mode & 0o077) === 0` 校验。
- **Windows（`windows-x64`）**：`posixMaskAssertionApplicable: false`——**禁止把 POSIX `chmod 0o600` 当作 Windows 安全校验**（调用会抛出 `NOT_APPLICABLE_ASSERTION`）；必须改用 Windows NTFS ACL（当前用户 SID 独占、禁用继承、零外部主体 ACE）。
- **零钥匙串依赖**：`keychainDependency: 'never-required'`，启动与隔离测试严禁探测系统钥匙串。

### 2.7 回退与恢复接口（`rollbackContract`）

- 统一使用 `packages/gateway-packages/src/recover.mjs`（`beginUpdate` / `recoverLocal`）与 `packages/gateway-packages/src/index.mjs`（`planRollback`），基于 `installed.sqlite` 单调 `generation` + `pending_update` 触发器 + `objects/<uuid>` + `recovery/<planId>/before.sqlite`。
- Windows 差异点：`readOnlyFdFsyncSupported: false`（`fsyncSync` 作用于只读 fd 在 Windows `FlushFileBuffers` 会抛 `EPERM`）；恢复阶段必须先排空写入者并在句柄占用时 `BUSY` 快速失败回退。

---

## 3. `#114` CI 必测 / 不适用 / 不支持分类与防假绿规则

`buildCiGroupsPlatformMatrix()`、`classifyCiCapability(capabilityId, envOrPlatform)` 与 `assertCiResultSemantics(result)` 提供与 `scripts/ci/groups.json` 对齐的机器可读分类：

| 能力 / 检查 ID | CI 分组 | `macos-arm64:desktop` | `macos-x64:desktop` | `windows-x64:desktop` | `linux-x64:desktop` | `linux-x64:headless` | 非受支持架构（如 `linux-arm64`） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `platform-contracts` | `basic/core` | `required` | `required` | `required` | `required` | `required` | `unsupported` |
| `unigateway-headless-daemon` | `basic/core` | `required` | `required` | `required` | `required` | `required` | `unsupported` |
| `engine-host-posix-signals` | `basic/core` | `required` | `required` | `not_applicable` → 见 `windows-nonposix-process-lifecycle` | `required` | `required` | `unsupported` |
| `gateway-packages-posix-recovery` | `basic/core` | `required` | `required` | `not_applicable` → 见 `windows-locked-file-recovery` | `required` | `required` | `unsupported` |
| `gateway-console-posix-mode-bits` | `basic/core` | `required` | `required` | `not_applicable` → 见 `windows-acl-credential-isolation` | `required` | `required` | `unsupported` |
| `operation-entries-standalone-posix` | `basic/plugins` | `required` | `required` | `not_applicable` | `required` | `required` | `unsupported` |
| `windows-nonposix-process-lifecycle` | `multi-platform` | `not_applicable` | `not_applicable` | `required` | `not_applicable` | `not_applicable` | `unsupported` |
| `windows-acl-credential-isolation` | `security` | `not_applicable` | `not_applicable` | `required` | `not_applicable` | `not_applicable` | `unsupported` |
| `windows-locked-file-recovery` | `multi-platform` | `not_applicable` | `not_applicable` | `required` | `not_applicable` | `not_applicable` | `unsupported` |
| `gui-open-handler-and-desktop-entry` | `basic/plugins` | `required` | `required` | `required` | `required` | `not_applicable` | `unsupported` |
| `desktop-workbench-gui-window` | `basic/plugins` | `required` | `required` | `required` | `required` | `not_applicable` | `unsupported` |
| `non-ascii-and-space-paths` | `multi-platform` | `required` | `required` | `required` | `required` | `required` | `unsupported` |
| `native-runtime-provenance-check` | `security` | `required` | `required` | `required` | `required` | `required` | `unsupported` |

### 防假绿约束（`assertCiResultSemantics`）

- 任何状态为 `not_applicable`、`unsupported`、`pending`、`skipped`、`cancelled` 或 `failed` 的记录若出现 `passed: true`，一律抛出 `FALSE_GREEN_STATUS` 或 `UNSUPPORTED_PLATFORM`。
- `not_applicable`、`unsupported`、`skipped`、`pending` 必须提供非空 `reason`。

---

## 4. 可复现验证命令与回退指引

```sh
# 1. 编译平台契约包
pnpm --filter @uni/platform-contracts build

# 2. 运行平台矩阵正/负例与仓库一致性测试
node --test packages/platform-contracts/test/platformMatrix.test.mjs

# 3. 运行 @uni/platform-contracts 全量构建、类型测试与单测
cd packages/platform-contracts && npm run test
```

若集成后发现矩阵定义或校验规则需回退，可执行：

```sh
git revert <commit-sha>
```
