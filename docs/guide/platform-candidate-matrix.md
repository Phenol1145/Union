# Union 2.1 跨平台真实候选包与首次引导验证矩阵

本文档对应 Union 2.1 任务 **#145**（`[OPEN-12.e]` 按平台运行真实候选包和首次引导矩阵，独立验收 **#116**，汇总消费 **#117**），说明如何对**同一候选提交（`candidateSha`）**下的 CLI、可选管理 UI（`unigateway-ui`）、可选独立工作台（`union-workbench`）与各平台目标适配层进行合并复验，并严格区分**本地实测（`tested`）**、**容器实测（`container-tested`）**与**未覆盖（`uncovered`）**状态。

---

## 1. 设计原则与防假绿约束

1. **同一候选、三包同源**：
   - `scripts/platform/targets/matrix-runner.mjs` 从同一 `candidateSha` 打包并校验三件拆包制品（`unigateway-cli`、`unigateway-ui`、`union-workbench`），所有制品共享相同 40 位 `candidateSha` 与 Ed25519 签名来源。
2. **禁止仅生成压缩包或用模拟替身冒充通过**：
   - `macos-arm64:desktop` 执行真实本地目标演练（`scripts/platform/targets/macos/rehearsal.mjs`）、8 格组合与 v2.0.0 升级矩阵（`scripts/platform/split-packages/combos-matrix.mjs`）、CLI/GUI 首次引导（`onboardingWizard` + `guiOnboarding`）以及拆包验证（`split-packages.test.mjs`）。
   - `linux-x64:headless` 在真实 `docker --platform linux/amd64`（`node:24.14.1-bookworm-slim`、`DISPLAY=""`、非 root 用户 `node`）中执行 `linux.test.mjs`、`onboardingWizard.test.mjs`、`lifecycle.mjs`、`verify-split.mjs` 以及解压后 `unigateway` CLI 的无头 `quickstart` / `update` / `rollback` / `stop`。
3. **诚实区分 `tested` / `container-tested` / `uncovered`**：
   - `windows-x64:desktop`：在 macOS/Linux 宿主仅运行跨平台纯逻辑、非 POSIX 脚本审计、PE32+ 校验与 SQLite WAL 恢复测试；原生 `win32` 用例（`cmd.exe`、`icacls.exe`、`taskkill.exe`）显式标记为 `skipped`（`passed: false`，`reason: "requires windows-latest CI or Windows x64 hardware"`），整体状态为 `uncovered`。
   - `macos-x64:desktop`：Apple Silicon 上即使触发 Rosetta 2（`rosetta2-translated`），`nativeIntelHardware` 仍必须标记为 `unverified-native-intel`（`passed: false`、`uncovered`），**严禁将 `macos-arm64` 或 Rosetta 2 结果伪造为原生 `macos-x64` 通过**。
   - `linux-x64:desktop`：在无 X11/Wayland/Xvfb 图形显示会话的环境下，明确标记为 `unverified-linux-desktop-gui`（`passed: false`、`uncovered`），不得以无头容器结果冒充图形桌面通过。
4. **语义强制校验**：
   - 所有 CI 能力项经 `@uni/platform-contracts` 的 `assertCiResultSemantics` 校验；整份矩阵报告经 `validateMatrixReportSemantics` 校验，任何 `skipped` / `not_applicable` / `unsupported` 若伴随 `passed: true` 一律抛出 `FALSE_GREEN_STATUS`，跨架构冒充抛出 `ARCH_MISMATCH`。

---

## 2. 跨平台覆盖分层表

| 环境 ID | OS / Arch | 显示模式 | 覆盖分类 | 运行载体 | 运行时格式与授权状态 | 实测范围与明确未覆盖项 |
| --- | --- | --- | --- | --- | --- | --- |
| `macos-arm64:desktop` | `darwin` / `arm64` | `desktop` | `tested` | 本机 Apple Silicon | `Mach-O-arm64`；零系统钥匙串依赖；发行包未签名/未公证（Ed25519 + SHA-256） | macOS 目标全套演练、8 格 `combos-matrix`（4 空白 + 4 v2.0.0 升级，含 Playwright）、CLI+GUI 首次引导、`split-packages` 全量通过。 |
| `linux-x64:headless` | `linux` / `x64` | `headless` | `container-tested` | Docker `linux/amd64` (`node:24.14.1-bookworm-slim`, `DISPLAY=""`) | `ELF64-x86_64`、`glibc 2.36`；`0700`/`0600` POSIX 权限；Ed25519 校验 | 容器内实跑 `linux.test.mjs`、`onboardingWizard.test.mjs`、`lifecycle.mjs`、`verify-split.mjs` 及解压 CLI 无头 `quickstart`/`update`/`rollback`/`stop`。注：`split-packages.test.mjs` 打包步骤因容器挂载 macOS `node_modules` 缺 `@esbuild/linux-x64` 与 `git` 而在宿主机打包、容器内验包并运行 CLI。 |
| `windows-x64:desktop` | `win32` / `x64` | `desktop` | `uncovered` | macOS 跨平台逻辑 + `windows-latest` CI 缺口 | `PE32+-x86_64`；Windows NTFS ACL（不适用 POSIX `0o600`） | 本地已验非 POSIX `.cmd`/`.ps1` 生成、PE32+ 防伪、路径/长路径、Mock ACL、SQLite WAL 恢复；原生 `cmd.exe`、`icacls.exe`、`taskkill.exe` 标记 `skipped`（需 `windows-latest` CI 或 Windows x64 硬件）。 |
| `macos-x64:desktop` | `darwin` / `x64` | `desktop` | `uncovered` | Rosetta 2 探针（若可用） | `Mach-O-x86_64`；无原生 Intel CI/硬件 | 仅在通用二进制与 Rosetta 2 可用时运行 `rosetta2-translated` 探针；原生 Intel 硬件显式标为 `unverified-native-intel`（`passed: false`）。 |
| `linux-x64:desktop` | `linux` / `x64` | `desktop` | `uncovered` | 需 `ubuntu-latest` Xvfb/X11/Wayland | `ELF64-x86_64` | 容器已验证 `.desktop` 生成/校验/回退及 `xdg-open` 失败回退逻辑；真实图形窗口、浏览器与桌面打开标记为 `unverified-linux-desktop-gui`（`passed: false`）。 |

---

## 3. 旧版 `v2.0.0` 兼容数据导入与原生升级适用性（同步记录至 `#116` 与 `#117`）

鉴于 `v2.0.0` 基线（`eb591d9`）仅提供 POSIX `package-release.mjs` 打包目录，尚未覆盖全平台拆包与桌面入口：

| 环境 ID | `v2.0.0` 对应原生发行包 | 兼容数据导入（`compatibleDataImport`） | 原生原位升级（`nativeInPlaceUpgrade`） |
| --- | --- | --- | --- |
| `macos-arm64:desktop` | 有（POSIX `package-release.mjs`） | **`applicable`**（导入兼容工作区数据、SQLite 与回执，保留旧副本） | **`applicable`**（已在 `combos-matrix` 4 格 v2.0.0 升级场景实测通过） |
| `macos-x64:desktop` | 无独立 CI 验证包 | **`unverified`**（结构同 macOS，缺原生 Intel 硬件实测） | **`unverified`**（缺原生 Intel 2.0.0/2.1 硬件实测） |
| `windows-x64:desktop` | 无（`v2.0.0` 为 `/bin/sh` 包装） | **`applicable`**（可跨平台导入工作区数据/SQLite；原生 Windows 验证需 CI） | **`not_applicable`**（旧包无法在原生 cmd/PowerShell 运行，须兼容导入后全新安装 2.1 原生 `.cmd`/`.ps1`） |
| `linux-x64:desktop` | 无（`v2.0.0` 无 `.desktop` 拆包） | **`applicable`**（可导入兼容工作区数据与 XDG 状态目录） | **`partial`**（无头 CLI 状态可迁移；桌面 GUI 入口与工作台窗口需 X11/Xvfb CI） |
| `linux-x64:headless` | 无独立拆包 | **`applicable`**（已在 `linux/amd64` 容器验证无头导入、离线升级与回退） | **`not_applicable`**（无 2.0.0 Linux 拆包；适用兼容数据导入 + 2.1 split CLI 升级/回退） |

---

## 4. 可复现验证命令

```sh
# 1. 构建全部工作区包与独立工作台
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
pnpm --filter @uni/unimap-desktop build

# 2. 运行平台矩阵单元测试（含防假绿、防跨架构冒充与真实跨平台执行）
node --test scripts/platform/targets/matrix-runner.test.mjs

# 3. 运行统一候选跨平台矩阵并输出 JSON 报告与 SHA-256
node scripts/platform/targets/matrix-runner.mjs --json --out /tmp/matrix-145/report.json

# 4. 运行所有目标平台适配器测试套件
node --test scripts/platform/targets/*/*.test.mjs
```

---

## 5. 回退方法

若需撤销 `#145` 矩阵运行器与文档变更，在集成分支执行：

```sh
git revert <commit-sha>
```

所有运行均使用 `tmpdir()` 与容器 `/tmp` 隔离状态目录，不读写用户真实 `~/.union`、系统钥匙串或个人 VS Code 配置。
