# 分组 CI 测试入口与平台矩阵指南

对应实现议题 [#121](https://github.com/Phenol1145/Union/issues/121)（母题 [#114](https://github.com/Phenol1145/Union/issues/114)，复验口径 [#117](https://github.com/Phenol1145/Union/issues/117)）。本机制仅负责**分组测试编排、按变更选组、跨平台执行与可验证结果汇总**，不涉及任何发布、签名或仓库写入动作。

## 分组定义（`scripts/ci/groups.json`）

| 分组键 | 类型 | 当前状态 | 跟踪议题 | 说明 |
| --- | --- | --- | --- | --- |
| `basic/core` | 叶子组 | `implemented` | [#123](https://github.com/Phenol1145/Union/issues/123) | 核心引擎、网关、契约、数据/流内核与包生命周期确定性单测 |
| `basic/plugins` | 叶子组 | `implemented` | [#124](https://github.com/Phenol1145/Union/issues/124) | 插件清单、DSH 协议矩阵、View SDK、操作入口、智能体操作与客户端 SDK 单测 |
| `basic` | 组合别名 | `implemented` | [#118](https://github.com/Phenol1145/Union/issues/118) | 展开为 `basic/core` + `basic/plugins` |
| `performance` | 叶子组 | `implemented` | [#119](https://github.com/Phenol1145/Union/issues/119) | 在同一台运行器上比较固定提交和候选 |
| `security` | 叶子组 | `implemented` | [#120](https://github.com/Phenol1145/Union/issues/120) | 权限边界、凭据保护、包校验与故障恢复测试 |
| `all` | 组合别名 | `implemented` | [#114](https://github.com/Phenol1145/Union/issues/114) | 展开为全部四个叶子组 |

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
| `candidate` | `workflow_dispatch`（`mode=candidate`）或集成分支提交信息中单独一行 `Union-Candidate: 2.1` | 全部 4 组 × 3 平台，忽略手动范围 | **否** |

## 按变更选组规则（`scripts/ci/select-groups.mjs`）

在 `diff` 模式下，按以下有序规则对变更路径分类并输出可审计的 `reasons`：

1. `scripts/ci/perf/**` 和 `scripts/ci/security/**` 分别只选性能和安全组。其他 `scripts/ci/**` 与 `.github/workflows/**` 选两个基本组和安全组。
2. **共享契约与编排路径扩展**（`shared-contract-or-orchestration-change` → `basic/core` + `basic/plugins`）：
   - `packages/platform-contracts/**`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`package.json`、`tsconfig*.json`、`vitest.config.ts`、`vite.config.ts`、`scripts/platform/**`、`scripts/workflow/**`。
3. **核心引擎与网关路径**（`core-engine-or-gateway-change` → `basic/core`）：
   - `packages/{unigateway,gateway-console,gateway-packages,gateway-supervisor,engine-host,uniengine,uniengine-compat,uniflowengine,unidataset,type-kernel,uni-cli,uni-mcp,unicards,unimap-engine}/**`。
4. **插件、视图与 SDK 路径**（`plugin-or-sdk-change` → `basic/plugins`）：
   - `vscode-*/**`、`packages/dsh-plugin-*/**`、`packages/{view-sdk,presentation,operation-entries,agent-operations,gateway-client,uniagents,pi-agent,subplugin-sdk}/**`、`apps/**`、`src/**`、`tests/**`、`examples/**`、`scripts/dsh-plugin-matrix.test.mjs`。
5. **文档与元数据变更**（`docs/**`、`*.md`、`.github/ISSUE_TEMPLATE/**`、`LICENSE`、`THIRD_PARTY_NOTICES/**`）：
   - 与代码变更同时出现时不额外拉入无关组；若全部变更仅为文档/元数据，则回落到最小门禁 `basic/core`（`docs-only-minimal-core-gate`），避免“零任务执行却标绿”。
6. **未知路径与缺失差异保守扩展**：
   - 任何未命中已知规则的新路径触发 `unknown-path-conservative`，空差异或基准 SHA 缺失触发 `missing-diff-conservative`，均保守扩展至 `basic/core` + `basic/plugins`。

## 默认分支与 `release/union-2` 触发说明

集成分支 `release/union-2` 上的直接提交和以它为目标的内部 PR 分别使用推送前提交和 PR 基准提交计算差异。PR 报告绑定实际检出的合并 SHA。集成分支推送带有候选标记时执行完整矩阵。工作流不会写入 `main`。在默认分支收录工作流之前，`workflow_dispatch` 和 `schedule` 暂不可用。

### 单组单平台远端重跑

有推送权限的维护者可以将已集成的提交推送到专用分支 `gpt/ci-check/<组名>/<平台>`。组名可选 `basic-core`、`basic-plugins`、`performance` 或 `security`。例如在确认本地远程跟踪分支已更新后，为集成分支当前提交单独复跑 macOS arm64 安全组，可执行以下命令。

```sh
git push origin refs/remotes/origin/release/union-2:refs/heads/gpt/ci-check/security/macos-arm64
```

工作流用 Git 校验该 SHA 已在集成分支历史中，拒绝未知组、未知平台和未集成提交。计划记录 `event=push`、`mode=manual` 与一个必测单元。相同 SHA 已存在于这个分支时，可在 Actions 中重跑原作业。专用分支不改变集成分支 push 或 PR 的必测范围。验收时分别保留单项重跑与全量候选的运行链接。

## 安全与结果核验约束

- **最小权限**：工作流顶层固定 `permissions: { contents: read }`，所有检出都关闭凭据持久化，无任何写权限、发布密钥或 Release 步骤。
- **依赖冻结与缓存隔离**：统一使用 `pnpm install --frozen-lockfile --ignore-scripts`，缓存键按 `runner.os + runner.arch + group + hashFiles('pnpm-lock.yaml')` 隔离，禁止跨组污染。
- **并行与失败保留**：矩阵固定 `fail-fast: false` 与 `max-parallel: 3`，单组或单平台失败不会取消兄弟组证据采集。
- **防假绿校验（`scripts/ci/summarize.mjs`）**：
  - 每个报告自动脱敏用户家目录路径与类密钥文本，并写入规范化 JSON 的 `reportSha256` 摘要和 `commitSha`；
  - 汇总阶段逐一核对全部预期已实现任务：任一必需任务若为失败、跳过、取消、缺报告、摘要篡改、提交 SHA 不符，或待实现组被篡改标记为通过，汇总脚本均以非零码退出；
  - 性能作业在同一运行器的两个并列目录中构建基线和候选，复用 Node、Python 和 Chromium，并核对基线 SHA 与两份原始记录的摘要。缺少可比基线时保留 `unjudged` 趋势，不能满足必测项。Windows 上的 POSIX 专属检查仍逐项列出排除原因。
  - 失败时作业摘要仍保留错误码、分组与平台。完整候选固定为 12 个单元，手动计划或截短的 `--full-plan` 无法缩小验收范围。
  - 在线汇总会同时下载 `ci-report-*` 和 `ci-perf-evidence-*`。离线复验时将两类产物解包到同一个 `--reports-dir` 下，可保留各自子目录。每轮复跑使用单独的 `--rerun-dir`，并附上该轮自己的原始文件。每个平台必须恰有一份 `perf-benchmark-<平台>.json`，汇总会重算候选与内嵌基线的摘要，核对提交和运行环境，再用原始指标及复跑样本重新判定。缺件、重复、内容或裁决不符均报 `PERFORMANCE_EVIDENCE_INVALID`。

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

[完整候选验证指南](./ci-candidate-acceptance.md) 包含本地配对性能检查、复跑与证据汇总命令。单独验证编排与错误注入时可执行 `node --test --test-skip-pattern="live local execution" scripts/ci/select-groups.test.mjs scripts/ci/candidate-gate.test.mjs`，这会跳过实际运行四组的较慢用例。

## 已知限制与回退方式

- **已知限制**：
  - 当前基础组仅纳入无需外部二进制（Lean 4、Chromium、LibreOffice、VS Code 宿主）和无需实时外网的确定性测试；涉及浏览器、真实 VS Code 宿主或完整发行包签名的重型回归仍按 [`docs/guide/union-2.md`](./union-2.md) 独立复验。
  - Windows 上因上游 `packages/*` 中部分测试直接断言 POSIX 权限位或信号语义，对应 6 项检查在 `windows-x64` 显式标为 `not_applicable`（已在报告中逐项列出原因，不计作通过）。
  - `workflow_dispatch` 与 `schedule` 在 GitHub Actions 界面中的生效依赖工作流文件进入仓库默认分支。
- **回退方式**：
  - 本次改动完全隔离于 `.github/workflows/ci-groups.yml`、`scripts/ci/` 和 `docs/guide/ci-groups.md`，未修改 `package.json`、`pnpm-lock.yaml` 或任何运行时包。
  - 如需停用或回退，直接执行 `git revert <commit-sha>` 或删除上述文件即可，不影响任何引擎、网关或插件构建与运行。

三平台的 `basic/plugins` 包含 `dynamic-gateway`，运行单宿主动态视图的 #256 回归测试。完整 VSIX 的真实宿主安装和重启另见[单宿主动态视图](./single-host-dynamic-views.md)。
