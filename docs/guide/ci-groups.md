# 分组 CI 测试入口与平台矩阵指南

对应实现议题 [#121](https://github.com/Phenol1145/Union/issues/121)（母题 [#114](https://github.com/Phenol1145/Union/issues/114)，复验口径 [#117](https://github.com/Phenol1145/Union/issues/117)）。本机制仅负责**分组测试编排、按变更选组、跨平台执行与可验证结果汇总**，不涉及任何发布、签名或仓库写入动作。

## 分组定义（`scripts/ci/groups.json`）

| 分组键 | 类型 | 当前状态 | 跟踪议题 | 说明 |
| --- | --- | --- | --- | --- |
| `basic/core` | 叶子组 | `implemented` | [#123](https://github.com/Phenol1145/Union/issues/123) | 核心引擎、网关、契约、数据/流内核与包生命周期确定性单测 |
| `basic/plugins` | 叶子组 | `implemented` | [#124](https://github.com/Phenol1145/Union/issues/124) | 插件清单、DSH 协议矩阵、View SDK、操作入口、智能体操作与客户端 SDK 单测 |
| `basic` | 组合别名 | `implemented` | [#118](https://github.com/Phenol1145/Union/issues/118) | 展开为 `basic/core` + `basic/plugins` |
| `performance` | 叶子组 | `pending` | [#119](https://github.com/Phenol1145/Union/issues/119) | 性能基线与候选对比测试（尚未实现，**永不记为通过**） |
| `security` | 叶子组 | `pending` | [#120](https://github.com/Phenol1145/Union/issues/120) | 权限边界、凭据保护、包校验与故障恢复测试（尚未实现，**永不记为通过**） |
| `all` | 组合别名 | `partial` | [#114](https://github.com/Phenol1145/Union/issues/114) | 展开为全部四个叶子组（已实现组执行核验，待实现组显式标为 `pending`） |

### 已纳入的确定性检查清单

#### `basic/core`（#123）

- **全平台（`linux-x64`、`macos-arm64`、`windows-x64`）**：
  - `platform-contracts`：`packages/platform-contracts/test/{authorization,legacy,manifest,operations}.test.mjs`
  - `engine-host`：`packages/engine-host/test/{host,tasks}.test.mjs`
  - `unigateway`：`packages/unigateway/test/{router,transport}.test.mjs`
  - `gateway-packages`：`packages/gateway-packages/test/{install,rollback}.test.mjs`
  - `uniflowengine-lab`：`packages/uniflowengine/test/lab.test.mjs`
  - `unidataset`：`packages/unidataset/test/*.test.ts`（10 项）
  - `unimap-engine`：`packages/unimap-engine/test/*.test.ts`（10 项）
  - `uniengine-core`：`packages/uniengine/test/{gateway,gatewayServer,unimanager,uniengine}.test.ts`
- **仅 POSIX（`linux-x64`、`macos-arm64`；在 `windows-x64` 显式标记为 `not_applicable` 并附原因，不计作通过）**：
  - `engine-host-posix-signals`：`packages/engine-host/test/example.test.mjs`（断言 POSIX `SIGTERM` 优雅退出码 `[0, null]`）
  - `gateway-packages-posix-recovery`：`packages/gateway-packages/test/update.test.mjs`（`recover.mjs` 对只读 fd 调用 `fsyncSync`，在 Windows `FlushFileBuffers` 下返回 `EPERM`）
  - `gateway-supervisor-posix`：`packages/gateway-supervisor/test/{health,remote,supervisor,updates}.test.mjs`（受管子进程使用剥离后的 `{ PATH }` 环境，Windows 下缺少 `SystemRoot` 会破坏 Winsock 初始化）
  - `gateway-console-posix`：`packages/gateway-console/test/{console,management,trace}.test.mjs`（断言 POSIX 权限位 `mode & 0o077 === 0` 与 `chmodSync(0o644)`）
  - `uniflowengine-posix-supervisor`：`packages/uniflowengine/test/{jobs,network}.test.mjs`（通过 `gateway-supervisor` 启动剥离环境子进程并进行信号/套接字测试）

#### `basic/plugins`（#124）

- **全平台（`linux-x64`、`macos-arm64`、`windows-x64`）**：
  - `dsh-plugin-matrix`：`scripts/dsh-plugin-matrix.test.mjs`
  - `dsh-plugins`：`packages/dsh-plugin-*/tests/*.test.mjs`（全部 9 个插件）
  - `view-sdk`：`packages/view-sdk/test/{contracts,forms,typedBlocks}.test.mjs`
  - `operation-entries-types`：`packages/operation-entries/src/{index,mcp,view}.mjs` 语法校验 + `src/{index,mcp,view}.d.mts` 严格类型校验
  - `operation-entries-adapters`：`packages/operation-entries/test/adapters.test.mjs`
  - `agent-operations`：`packages/agent-operations/test/{catalog,execution}.test.mjs`
  - `gateway-client`：`packages/gateway-client/test/{client,discovery}.test.mjs`
  - `presentation`：`packages/presentation/test/{blocks,docx,renderer}.test.ts`
  - `pi-agent`：`packages/pi-agent/test/{agent,streaming,transcript,validation}.test.ts`
- **仅 POSIX（`linux-x64`、`macos-arm64`；在 `windows-x64` 显式标记为 `not_applicable` 并附原因）**：
  - `operation-entries-standalone-posix`：`packages/operation-entries/test/standalone.test.mjs`（创建 `type: 'dir'` 目录符号链接，Windows 非特权环境下受权限限制）

## 平台矩阵与运行模式

| 平台标识 | OS / Arch | GitHub Runner | POSIX 专属检查 |
| --- | --- | --- | --- |
| `linux-x64` | Linux x64 | `ubuntu-latest` | 适用 |
| `macos-arm64` | macOS arm64 | `macos-latest` | 适用 |
| `windows-x64` | Windows x64 | `windows-latest` | 显式标注 `not_applicable` |

| 模式 | 触发方式 | 默认平台范围 | 自动取消旧任务 |
| --- | --- | --- | --- |
| `diff` | `push` / `pull_request`（目标 `release/union-2`） | `linux-x64` | 是 |
| `manual` | `workflow_dispatch`（`mode=manual`） | 可选单平台或 `all` | 是（按 `ref + event + group + platform + mode` 隔离） |
| `schedule` | 每周一 UTC 03:00 定时任务 | 全部 3 平台 | **否** |
| `candidate` | `workflow_dispatch`（`mode=candidate`） | 全部 3 平台（或指定平台） | **否** |

## 按变更选组规则（`scripts/ci/select-groups.mjs`）

在 `diff` 模式下，按以下有序规则对变更路径分类并输出可审计的 `reasons`：

1. **共享契约与编排路径扩展**（`shared-contract-or-orchestration-change` → `basic/core` + `basic/plugins`）：
   - `packages/platform-contracts/**`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`package.json`、`tsconfig*.json`、`vitest.config.ts`、`vite.config.ts`、`.github/workflows/**`、`scripts/ci/**`、`scripts/platform/**`、`scripts/workflow/**`。
2. **核心引擎与网关路径**（`core-engine-or-gateway-change` → `basic/core`）：
   - `packages/{unigateway,gateway-console,gateway-packages,gateway-supervisor,engine-host,uniengine,uniengine-compat,uniflowengine,unidataset,type-kernel,uni-cli,uni-mcp,unicards,unimap-engine}/**`。
3. **插件、视图与 SDK 路径**（`plugin-or-sdk-change` → `basic/plugins`）：
   - `vscode-*/**`、`packages/dsh-plugin-*/**`、`packages/{view-sdk,presentation,operation-entries,agent-operations,gateway-client,uniagents,pi-agent,subplugin-sdk}/**`、`apps/**`、`src/**`、`tests/**`、`examples/**`、`scripts/dsh-plugin-matrix.test.mjs`。
4. **文档与元数据变更**（`docs/**`、`*.md`、`.github/ISSUE_TEMPLATE/**`、`LICENSE`、`THIRD_PARTY_NOTICES/**`）：
   - 与代码变更同时出现时不额外拉入无关组；若全部变更仅为文档/元数据，则回落到最小门禁 `basic/core`（`docs-only-minimal-core-gate`），避免“零任务执行却标绿”。
5. **未知路径与缺失差异保守扩展**：
   - 任何未命中已知规则的新路径触发 `unknown-path-conservative`，空差异或基准 SHA 缺失触发 `missing-diff-conservative`，均保守扩展至 `basic/core` + `basic/plugins`。

## 默认分支与 `release/union-2` 触发说明

- `.github/workflows/ci-groups.yml` 仅监听 `release/union-2` 分支上的 `push` 和 `pull_request`，**不会修改或触发仓库默认分支 `main`**。
- **GitHub Actions 平台限制**：`workflow_dispatch`（手动触发）与 `schedule`（定时任务）仅在工作流文件存在于仓库**默认分支**后才会出现在 Actions 页面或由 GitHub 自动调度。在合入默认分支之前：
  - 推送或向 `release/union-2` 提交 PR 会直接触发 `push` / `pull_request` 工作流执行；
  - 任意分支的本地复现、单组单平台重跑和候选全矩阵校验均可通过下方本地 CLI 1:1 复现。

## 安全与结果核验约束

- **最小权限**：工作流顶层固定 `permissions: { contents: read }`，无任何写权限、发布密钥或 Release 步骤。
- **依赖冻结与缓存隔离**：统一使用 `pnpm install --frozen-lockfile --ignore-scripts`，缓存键按 `runner.os + runner.arch + group + hashFiles('pnpm-lock.yaml')` 隔离，禁止跨组污染。
- **并行与失败保留**：矩阵固定 `fail-fast: false` 与 `max-parallel: 3`，单组或单平台失败不会取消兄弟组证据采集。
- **防假绿校验（`scripts/ci/summarize.mjs`）**：
  - 每个报告自动脱敏用户家目录路径与类密钥文本，并写入规范化 JSON 的 `reportSha256` 摘要和 `commitSha`；
  - 汇总阶段逐一核对全部预期已实现任务：任一必需任务若为失败、跳过、取消、缺报告、摘要篡改、提交 SHA 不符，或待实现组被篡改标记为通过，汇总脚本均以非零码退出；
  - `performance`（#119）与 `security`（#120）以及 Windows 上的 POSIX 专属检查均单独列明原因，永不计入通过数。

## 本地复现命令

```sh
# 1. 运行 CI 选组、校验与实跑回归测试
node --test scripts/ci/select-groups.test.mjs

# 2. 按变更文件模拟选组并生成执行计划
node scripts/ci/select-groups.mjs \
  --event pull_request --mode diff \
  --files vscode-unichem/src/extension.ts \
  --out /tmp/ci-trial/plan.json

# 3. 手动运行单个分组并输出带 SHA-256 摘要的报告（如需先编译工作区包，追加 --build）
node scripts/ci/run-group.mjs --group basic/core --out /tmp/ci-trial
node scripts/ci/run-group.mjs --group basic/plugins --out /tmp/ci-trial

# 4. 生成全量计划并执行严格防假绿汇总核验
node scripts/ci/select-groups.mjs --event workflow_dispatch --mode manual --group basic --platform macos-arm64 --out /tmp/ci-trial/plan.json
node scripts/ci/summarize.mjs --plan /tmp/ci-trial/plan.json --reports-dir /tmp/ci-trial --markdown-out /tmp/ci-trial/summary.md
```

## 后续路线图（Pending 组与汇总演进）

- [#119](https://github.com/Phenol1145/Union/issues/119)（`performance`）：接入可比环境下的基线/候选性能基准测试，完成后将 `groups.json` 中 `performance.status` 切换为 `implemented` 并在工作流中挂载对应任务。
- [#120](https://github.com/Phenol1145/Union/issues/120)（`security`）：接入权限边界、凭据脱敏、包完整性与故障恢复测试套件。
- [#122](https://github.com/Phenol1145/Union/issues/122)：统一结构化验收报告与证据归档格式，可直接消费 `scripts/ci/run-group.mjs` 与 `scripts/ci/summarize.mjs` 输出的 JSON 与 SHA-256 摘要。

## 已知限制与回退方式

- **已知限制**：
  - 当前基础组仅纳入无需外部二进制（Lean 4、Chromium、LibreOffice、VS Code 宿主）和无需实时外网的确定性测试；涉及浏览器、真实 VS Code 宿主或完整发行包签名的重型回归仍按 [`docs/guide/union-2.md`](./union-2.md) 独立复验。
  - Windows 上因上游 `packages/*` 中部分测试直接断言 POSIX 权限位或信号语义，对应 6 项检查在 `windows-x64` 显式标为 `not_applicable`（已在报告中逐项列出原因，不计作通过）。
  - `workflow_dispatch` 与 `schedule` 在 GitHub Actions 界面中的生效依赖工作流文件进入仓库默认分支。
- **回退方式**：
  - 本次改动完全隔离于 `.github/workflows/ci-groups.yml`、`scripts/ci/` 和 `docs/guide/ci-groups.md`，未修改 `package.json`、`pnpm-lock.yaml` 或任何运行时包。
  - 如需停用或回退，直接执行 `git revert <commit-sha>` 或删除上述文件即可，不影响任何引擎、网关或插件构建与运行。
