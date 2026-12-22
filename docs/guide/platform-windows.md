# Union 2.1 Windows x64 运行时、ACL 与恢复指南

本文档对应 **#143**（`[OPEN-12.c]` Windows · 用户安装、后台服务、权限和更新，验收单 **#116**），定义并验证不依赖类 Unix Shell（`/bin/sh`、Git Bash、WSL）的 Windows x64 原生入口、路径规范、进程树清理、NTFS ACL 凭据隔离及文件占用/SQLite WAL 恢复机制。

所有实现与测试位于：
- `scripts/platform/targets/windows/paths.mjs`
- `scripts/platform/targets/windows/launcher.mjs`
- `scripts/platform/targets/windows/acl.mjs`
- `scripts/platform/targets/windows/process.mjs`
- `scripts/platform/targets/windows/recovery.mjs`
- `scripts/platform/targets/windows/index.mjs`
- `scripts/platform/targets/windows/windows.test.mjs`

---

## 1. 基线问题与非 POSIX 入口设计

对照 `packages/platform-contracts/src/platformMatrix.ts`（`#141`）及 `v2.0.0` 基线：

| 基线限制 | Windows x64 解决方案（`scripts/platform/targets/windows/`） |
| --- | --- |
| `package-release.mjs` 生成 `#!/bin/sh` 包装脚本 | `launcher.mjs` 生成原生 CRLF `.cmd` / `.ps1` 入口（`unigateway.cmd`、`unigateway.ps1`、`UniGateway-UI.cmd`、`UniGateway-UI.ps1`），通过 `%~dp0` / `$MyInvocation.MyCommand.Path` 定位 `runtime\node.exe` 与 `bin\console.mjs`，`auditNonPosixScript` 静态禁止 `/bin/sh`、`chmod`、`kill -9`、`/usr/bin/open`、`CDPATH=`、`exec "$@"`。 |
| `gateway-supervisor/src/process.mjs` 仅透传 `{ PATH }` | `buildWindowsWorkerEnv` 显式保留 `PATH`、`SystemRoot`、`COMSPEC`、`WINDIR`、`TEMP`、`TMP`，防止 Windows Winsock 与 `cmd.exe` 初始化失败，同时剥离 `GH_TOKEN`、`NODE_OPTIONS` 等敏感或调试变量。 |
| `gateway-console/src/daemon.mjs` 使用 `SIGTERM`/`SIGKILL` | `process.mjs` 优先通过管理回环端点发送优雅 `daemon.stop`，超时后调用 `taskkill.exe /PID <pid> /T` 与 `/F` 清理整棵进程树（禁止 `kill -9`），后台派生使用 `detached: true` + `windowsHide: true`。 |
| POSIX `chmod 0o600` 在 NTFS 不生效 | `acl.mjs` 使用 `icacls.exe /inheritance:r /grant:r *<SID>:F /remove <foreign>` 将凭据文件与私有目录锁定为当前用户 SID 独占；调用 `validatePermissionAssertion('windows-x64', { kind: 'posix-mode', ... })` 必抛 `NOT_APPLICABLE_ASSERTION`。 |
| `recover.mjs` 对只读 fd 调用 `fsyncSync` 在 Windows 抛 `EPERM` | `recovery.mjs` 中的 `durableCopyWindowsSafe` 使用 `'r+'`（读写句柄）执行 `fsyncSync`；`recoverWindowsWorkspace` 在排空写入者后执行 `PRAGMA wal_checkpoint(TRUNCATE)` 与 `BEGIN EXCLUSIVE`，遇占用或未释放句柄时**安全中止（`BUSY`）**，待重启释放后先保存含新数据的 `interrupted-<uuid>.sqlite` 再回退 `before.sqlite`。 |

---

## 2. 路径编码、保留字与长路径策略

`paths.mjs` 与 `@uni/platform-contracts` 对齐：

1. **空格与非 ASCII 路径**：全量支持如 `C:\Users\测试 用户\AppData\Local\Union`、`\\fileserver\union share\工作区` 的路径（NFC 归一化），并在含空格与中文字符的临时目录中完成真实守护进程启停与 SQLite 恢复测试。
2. **大小写不敏感碰撞检测**：`normalizeWindowsPathForComparison` 统一斜杠、去除 `\\?\` 前缀并按小写比较，阻断如 `Bin/Entry.mjs` 与 `bin/entry.mjs` 或 `Console.JSON` 与 `console.json` 的 `CASE_COLLISION`。
3. **保留设备名与非法字符拦截**：拒绝 `CON`、`PRN`、`AUX`、`NUL`、`COM0`–`COM9`、`LPT0`–`LPT9`（含带扩展名形式如 `nul.json`、`LPT1.log`），拒绝尾部点号/空格、`<>:"|?*`、NUL 字节、控制字符及孤立 UTF-16 代理对。
4. **Win32 `MAX_PATH` 与 `\\?\` 扩展前缀**：
   - 相对制品路径上限 240 字符。
   - 用户路径超过 259 字符且未启用 `LongPathsEnabled` 或 `\\?\` 前缀时抛出 `PATH_TOO_LONG_WITHOUT_EXTENDED_PREFIX`；可通过 `toExtendedLengthWindowsPath` 转为 `\\?\C:\...` 或 `\\?\UNC\...`（转换前禁止含 `..` 遍历段）。

---

## 3. 运行时来源与防伪校验

`inspectPeBinaryFormat` 与 `verifyWindowsRuntimeProvenance` 直接解析二进制文件头：

- 要求 `MZ` DOS 头 + `PE\0\0` 签名 + COFF Machine `0x8664`（`PE32+-x86_64`），同时校验 Node `24.x`、`sha256`、`ed25519` 签名与 `UNION_NODE_LICENSE`。
- 拒绝将 `Mach-O`、`ELF`、`PE32+-arm64`（`0xAA64`）或 `PE32-x86`（`0x014C`）改名为 `node.exe` 冒充（`ARCH_MISMATCH`）。

---

## 4. ACL 凭据隔离与独立账户拒绝

- `protectCredentialFileWindows`：通过临时文件原子替换（`flag: 'wx'` + `renameSync`）写入 `console.json` 等凭据后，执行 `icacls.exe /inheritance:r` 禁用继承并移除 `BUILTIN\Users`、`NT AUTHORITY\Authenticated Users`、`Everyone` 等外源主体。
- `assertWindowsAclCompliant`：基于 `validatePermissionAssertion('windows-x64', ...)` 强制校验 `ownerMatchesCurrentUser === true`、`inheritanceDisabled === true`、`foreignPrincipalsCount === 0`。
- `checkIsolatedAccountAccess`：验证另一本地账户 SID（如 `WIN-TEST\bob`）及 `BUILTIN\Users` 被 DACL 明确拒绝（`ACCESS_DENIED`）。

---

## 5. 文件占用、SQLite WAL 恢复与回退

1. **句柄未释放时的安全中止（Fail-Closed）**：若工作区 SQLite 存在未提交排他事务、活跃 WAL 写入者或 Windows 强制文件锁（`EBUSY` / `EPERM` / `EACCES`），`recoverWindowsWorkspace` 返回 `BUSY`，**不删除 `pending_update`、不删除 `before.sqlite`、不覆盖当前数据库**。
2. **重启恢复不丢失新数据**：占用句柄释放后再次运行 `recoverWindowsWorkspace`：
   - 先通过 `snapshotSqliteWindowsSafe` 将当前数据库（含升级后写入的新数据，如 `new-draft`）完整快照到 `recovery/<planId>/interrupted-<uuid>.sqlite`；
   - 再校验 `before.sqlite` SHA-256 并原子替换回退至升级前版本（同时清理残留 `-wal`/`-shm`）；
   - 重试运行保持幂等（返回 `{ restored: false }`）。
3. **退役槽位占用清理**：`pruneRetiredSlotWindowsSafe` 遇到被进程锁定的旧槽位文件时保留文件并返回 `retainedFiles`，不阻塞已提交的注册表或破坏活动版本。

---

## 6. 环境覆盖矩阵与可复现命令

> **诚实标注原则**：在 `macOS arm64`（或 `linux-x64`）宿主上执行的跨平台纯逻辑、真实 SQLite WAL 锁、真实守护进程启停与 Mock ACL 检查**不能代替原生 Windows x64 (`win32`) 实机/CI 执行**；`windows.test.mjs` 对原生 `cmd.exe`、`icacls.exe` 与 `taskkill.exe` 用例在非 `win32` 宿主显式标记为 `SKIP`，仅在 `windows-latest` CI 或真实 Windows x64 硬件上执行并通过。

| 检查类别 | `macOS arm64` 本地状态 | `windows-latest` CI / Windows x64 实机要求 |
| --- | --- | --- |
| 平台契约与防假绿校验 | **已实测通过** | 必跑 |
| 非 POSIX `.cmd`/`.ps1` 生成与静态审计 | **已实测通过** | 必跑 |
| `PE32+-x86_64` 头文件校验与防改名冒充 | **已实测通过** | 必跑 |
| 大小写碰撞、中文/空格路径、保留设备名、`\\?\` 长路径 | **已实测通过** | 必跑 |
| 守护进程（含中文/空格状态目录）脱离启动、单实例锁、重启、停服 | **已实测通过** | 必跑 |
| Mock `icacls`/`whoami` 解析、继承拦截与孤立账户拒绝 | **已实测通过（Mocked）** | 必跑（补充验证解析器） |
| 真实 SQLite `BEGIN EXCLUSIVE` / WAL 未释放阻断、重启恢复与新数据保留 | **已实测通过** | 必跑 |
| 原生 `cmd.exe /d /c unigateway.cmd` 实跑 | **SKIP（非 `win32` 宿主）** | **需 `windows-latest` CI / Windows x64 实机** |
| 原生 `icacls.exe` + `whoami.exe` NTFS ACL 实锁与检验 | **SKIP（非 `win32` 宿主）** | **需 `windows-latest` CI / Windows x64 实机** |
| 原生 `taskkill.exe /PID /T /F` 实杀父子进程树 | **SKIP（非 `win32` 宿主）** | **需 `windows-latest` CI / Windows x64 实机** |

### 复现命令

```sh
# 1. 构建前置契约包
pnpm --filter @uni/platform-contracts build

# 2. 运行 Windows 目标适配层单元测试（含跨平台逻辑、SQLite 锁恢复与非 win32 显式 SKIP）
node --test scripts/platform/targets/windows/windows.test.mjs

# 3. 验证网关控制台基线回归
npm --prefix packages/gateway-console test
```

### 回退方法

```sh
git revert <commit-sha>
```

变更严格隔离在 `scripts/platform/targets/windows/` 与 `docs/guide/platform-windows.md`，不影响 `packages/gateway-supervisor/`、`packages/gateway-packages/`、`scripts/platform/package-release.mjs` 与 `scripts/ci/groups.json`。
