# Union 2.1 Linux x64 运行支持（无头与桌面）

本文档说明 Union 2.1（**#144** / `OPEN-12.d`，验收单 **#116**）在 **Linux x64** 平台上的受支持发行版、运行时来源、无头服务路径、桌面 `.desktop` 入口与 XDG 用户目录规范、非 root 权限与锁清理、失败回退机制及可复验验证记录。

契约定义与平台矩阵以 [`packages/platform-contracts/src/platformMatrix.ts`](../../packages/platform-contracts/src/platformMatrix.ts) 及 [`docs/guide/platform-matrix.md`](./platform-matrix.md) 为准。

---

## 1. 受支持发行版、运行时与架构约束

| 项目 | `linux-x64:headless`（无头默认） | `linux-x64:desktop`（图形桌面） |
| --- | --- | --- |
| **目标架构** | `x86_64` (`x64`)，`ELF64-x86_64` | `x86_64` (`x64`)，`ELF64-x86_64` |
| **首批受支持发行版** | Debian 11+ / Ubuntu 20.04+（含 `bookworm-slim` 等无桌面容器/SSH 服务器） | Debian 11+ / Ubuntu 20.04+（GNOME / KDE / XFCE / Xvfb 会话） |
| **最低内核与运行库** | Linux Kernel `>= 5.4.0`、`glibc >= 2.31` | Linux Kernel `>= 5.4.0`、`glibc >= 2.31` |
| **Node.js 运行时** | `v24.0.0+`（便携打包随附 `ELF64-x86_64` Node 24 + `licenses/Node.txt`） | `v24.0.0+`（同左） |
| **图形/系统服务依赖** | **不依赖** `DISPLAY`、`WAYLAND_DISPLAY`、浏览器、`xdg-open`、`desktop-file-validate` 或 `systemd` | `xdg-open`（可选 `desktop-file-validate`）；缺失或失败时自动回退输出回环 URL |
| **不支持架构** | 明确拒绝 `linux-arm64`、`linux-ia32`、`linux-riscv64` 及跨架构改名伪装（`UNSUPPORTED_ARCHITECTURE` / `ARCH_MISMATCH`） | 同左 |

> **防伪校验（`scripts/platform/targets/linux/runtime.mjs`）**：`parseExecutableBinaryHeader` 与 `probeLinuxRuntime` 直接读取二进制魔数与 ELF64 `e_machine` 字段（区分 `ELF64-x86_64` `0x3e`、`ELF64-aarch64` `0xb7`、Mach-O、PE），绝不允许用其他架构或系统二进制改名冒充 `linux-x64`；在非 `linux-x64` 宿主（如 `darwin-arm64`）上运行探针会如实返回 `applicable: false`、`passed: false`（`not_applicable`），绝不伪造通过。

---

## 2. XDG 用户目录复用与非 root 权限模型

`scripts/platform/targets/linux/xdg.mjs` 为普通非 root 用户解析并复用以下目录（全部支持含**空格与非 ASCII/中文**路径，同时拒绝相对路径、`..` 穿越、NUL 字节、符号链接越权及 `/usr/share/applications`、`/etc/union`、`/var/lib/union` 等 root 系统目录）：

| 用途 | 解析规则与环境变量优先级 | POSIX 权限要求 |
| --- | --- | --- |
| 业务与引擎状态根目录 | `UNI_STATE_DIR` → `~/.union` | 目录 `0700`（当前用户 UID 独占） |
| UniGateway 管理状态目录 | `UNI_CONSOLE_STATE_DIR` → `$UNI_STATE_DIR/console` | 目录 `0700`；`console.lock` / `console.pid` / `console.json` / `logs/console.log` 为 `0600` |
| 独立工作台用户数据 | `$XDG_DATA_HOME/union`（默认 `~/.local/share/union`） | 目录 `0700` |
| 配置 / 运行状态 / 缓存 | `$XDG_CONFIG_HOME/union`、`XDG_STATE_HOME/union`、`XDG_CACHE_HOME/union` | 目录 `0700`，状态文件 `0600` |
| 桌面入口目录（仅 `desktop`） | `$XDG_DATA_HOME/applications`（默认 `~/.local/share/applications`；`headless` 为 `null`） | 目录 `0700`，`.desktop` 文件 `0600`，启动脚本 `0700` |

- **单实例状态根复用**：`verifyLinuxUserDirReuse` 与 `launchOrReuseDaemon` 对同一 `stateDir` 与 XDG 根目录做幂等解析；当守护进程已在运行时，桌面或 CLI 入口复用既有 PID 与 `instanceId`（并按需签发新的一次性 `#nonce` 链接），绝不静默创建第二个状态根或重复拉起服务。

---

## 3. 无头运行路径（Headless）与自愈恢复

当 `DISPLAY=""`、`WAYLAND_DISPLAY=""` 且系统无 `xdg-open`、浏览器与 `systemd` 时：

1. **脱离终端后台守护进程**：`unigateway-console start` / `serve --daemon` 以 `mode: 'headless'`、`uiAttached: false` 启动，暴露受回环 `Host`/`Origin` 校验的 `GET /health`（返回经 `validateManagementStatusPayload` 校验的 JSON，不含任何密钥或启动 nonce），静态网页与 `/session` 保持 `404`。
2. **完整离线生命周期**：普通用户仅用 CLI 即可完成签名离线包 `import` / `plan` / `apply`、`probe`、`update`、`plan rollback`、`logs`（自动脱敏）、`stop`（优雅停服）与 `restart`。
3. **信号退出与陈旧锁清理**：
   - 前台 `serve` 接收 `SIGTERM` / `SIGINT` 后按 `[0, null]` 优雅退出并释放自身 `console.lock` / `console.pid` / `console.json`；
   - 进程因 `SIGKILL` 崩溃或遗留不可达的 `console.json` / `instances/<deadPid>.json` 时，`cleanupStaleState` 自动清理死 PID 对应的过期锁与发现记录，**绝不误删 `data/`、`packages/`、`trace/` 数据及并发隔离实例**；
   - 更新中途断电/崩溃后可通过 `@uni/gateway-packages/update` 的 `recoverLocal` 从 `installed.sqlite` 的 `pending_update` 日志与 `recovery/<planId>` 快照自动恢复至旧版可用槽位。

---

## 4. 桌面 `.desktop` 入口、校验、回退与回退恢复

`scripts/platform/targets/linux/desktop.mjs` 提供符合 Freedesktop Desktop Entry 规范的用户级入口生成、校验与回退：

- **生成与引号转义（`buildDesktopEntryContent` / `installDesktopEntry`）**：
  - 自动对包含空格与中文路径的 `Exec=` 参数按 Freedesktop 双引号规则转义，拒绝换行符、NUL 及未加引号的 Shell 元字符（`;`、`&`、`|`、`$()` 等）；
  - 目录强制 `0700`、`.desktop` 文件强制 `0600`、用户启动脚本强制 `0700`；非 root 安装严禁写入 `/usr/share/applications`（抛出 `ROOT_DIR_FORBIDDEN`）。
- **静态与运行期校验（`validateDesktopEntry`）**：
  - 校验常规单链接文件（拒绝符号链接 `UNSAFE_STATE`）、UID 归属、`0700`/`0600` 权限（拒绝 `0644` 等过宽权限 `INSECURE_PERMISSIONS`）、`[Desktop Entry]` 字段完整性、`TryExec`/`Exec` 可执行位；若系统装有 `desktop-file-validate` 则支持附带调用，缺失时不误报失败。
- **打开句柄与失败回退（`openDesktopUrl`）**：
  - 在 `DISPLAY` / `WAYLAND_DISPLAY` 就绪且存在 `xdg-open` 时调用 `xdg-open <url>`；
  - 若处于无头环境（`NO_DISPLAY`）、缺失 `xdg-open`（`XDG_OPEN_MISSING`）或 `xdg-open` 返回非零退出码（`OPEN_COMMAND_FAILED`），均安全降级为 `{ opened: false, fallback: 'print-loopback-json-url', url }`，绝不导致守护进程崩溃。
- **桌面入口回退（`rollbackDesktopInstall`）**：
  - 安装前若传入 `backupDir`，会自动记录带 SHA-256 摘要的回退清单（`desktop-rollback.json`）；执行回退时，覆盖场景按字节恢复旧版 `.desktop`/脚本，全新安装场景仅移除 Union 创建的入口并保留同目录下其他用户 `.desktop` 文件。

---

## 5. 可复现验证命令与环境实测边界

### 5.1 本地与容器验证命令

```sh
# 1. 构建工作区包（包含 @uni/platform-contracts、@uni/gateway-console、@uni/gateway-packages）
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 在当前宿主运行 Linux 目标模块单元测试
node --test scripts/platform/targets/linux/*.test.mjs

# 3. 运行 Linux 目标端到端校验器（JSON 报告）
node scripts/platform/targets/linux/lifecycle.mjs --json

# 4. 在真实 linux-x64 无头非 root 容器中执行完整测试（需要 Docker）
docker run --rm --platform linux/amd64 --user node \
  -v "$(pwd)":/workspace:ro -w /workspace \
  -e HOME=/tmp/union-home -e TMPDIR=/tmp -e DISPLAY="" -e WAYLAND_DISPLAY="" \
  node:24.14.1-bookworm-slim \
  sh -c 'mkdir -p /tmp/union-home && node --test scripts/platform/targets/linux/*.test.mjs && node scripts/platform/targets/linux/lifecycle.mjs --json'
```

### 5.2 运行库依赖与未覆盖边界说明

- **容器与 CI 运行库**：在 `node:24.14.1-bookworm-slim`（Debian 12 x86_64、`glibc 2.36`、Kernel `6.12.76`、`uid=1000(node)` 非 root、`DISPLAY=""`、`WAYLAND_DISPLAY=""`、无 `xdg-open`/`systemctl`）以及 GitHub Actions `ubuntu-latest` 上可直接验证完整 `linux-x64:headless` 路径与 `.desktop` 生成/权限校验/模拟 `xdg-open` 复用与失败回退。
- **桌面 GUI 边界**：`bookworm-slim` 无头容器不包含真实 X11/Wayland 显示服务器、`xdg-utils`（`xdg-open`）、`desktop-file-utils`（`desktop-file-validate`）或完整桌面浏览器；因此真实图形窗口点击与系统 `desktop-file-validate` 在无头容器下通过显式 `not_applicable` / 模拟 `xdg-open` 替身验证，真实浏览器图形渲染与 VS Code 宿主在桌面环境或 Xvfb（`#124` / `#145`）单独覆盖。

---

## 6. 回退指引

1. **回退桌面入口变更**（仅用户目录内 `.desktop` 与启动脚本）：
   ```js
   import { rollbackDesktopInstall } from './scripts/platform/targets/linux/index.mjs'
   rollbackDesktopInstall({ manifestPath: '/path/to/backup/desktop-rollback.json' })
   ```
   或直接删除 `~/.local/share/applications/union-*.desktop`（不会影响 `~/.union/console/data` 业务数据）。
2. **回退受管引擎版本**：使用 CLI 执行 `unigateway-console plan rollback <engineId>` 并确认 `apply <planId>`。
3. **回退代码提交**：
   ```sh
   git revert <commit-sha>
   ```
