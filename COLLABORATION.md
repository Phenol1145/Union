# Union 协作守则

欢迎通过 [Issues](https://github.com/Phenol1145/Union/issues/new/choose) 反馈。当前只允许仓库协作者发起 PR，暂不接收外部 PR。提交问题或功能建议请看[反馈指南](CONTRIBUTING.md)。

## 授权协作者如何交付

Gemini 和 GPT / Codex 是本项目的协作角色。实际提交权限以 GitHub 账号的仓库授权为准。

当前集成分支为 [`release/union-2`](https://github.com/Phenol1145/Union/tree/release/union-2)。请以该分支的最新提交为基线。授权协作者可以直接提交到集成分支，也可以使用内部 PR。向 `main` 合入及正式发布另行决定。

1. 从 [实现总览 #63](https://github.com/Phenol1145/Union/issues/63) 选择没有未完成前置任务的末级议题。在原单说明工作范围和基线提交。并行工作可用 `gemini/issue-<编号>-<主题>` 分支。
2. Gemini 负责快速开发、集成和首轮自测，提交可复现的交付证据。提交说明使用 `Refs #编号` 回链。在实现单和对应验收单附完整提交 SHA、复现命令、正反例结果、已知限制和回退方式。**直接提交也可送验，无需 PR。**
3. GPT / Codex 负责议题设计、验收和收尾。先对 Gemini 的固定提交独立复验，发现问题后直接补回归用例、修复并重新集成。对自己修改的部分注明「GPT 修复与复测」，列出修复前后的提交和失败转通过的证据。需要独立复核的条款另行复核，不能用修复者自测替代。结论直接写在对应验收单，注明署名、文件与行号、运行环境、预期和实测、问题级别与裁决。候选发生变化时，标明新 SHA 并复验受影响的部分。
4. 每个实现子题可在对应条款通过后独立结案。母题须满足本版范围内的子题和自身条件。验收结论由 GPT / Codex 写在验收单，提交和 PR 不自动关闭验收单。发布 RC 不代表整棵议题树验收通过。

## 发行决策

按[发行规则](docs/guide/release-policy.md)分别核对每个平台、架构和安装组合。数据安全、权限边界、包完整性、安全回退和承诺的核心路径必须有通过证据。存在 Blocker 或核心功能不可用时，暂停受影响范围的发行。可隔离的次要场景与非阻断问题写明影响、替代办法和跟踪单后，可转入维护版。

Gemini 负责交付，GPT / Codex 记录验收范围与发行建议，维护者决定是否发布。预发行标记为 Pre-release，保留稳定版的 Latest 标记。当前稳定版为 [2.0.0](https://github.com/Phenol1145/Union/releases/tag/v2.0.0)。[2.1.0-rc.1](https://github.com/Phenol1145/Union/releases/tag/v2.1.0-rc.1) 仅供 macOS Apple Silicon 用户独立试用，详见[试用与回退指南](https://github.com/Phenol1145/Union/wiki/RC-2.1.0-rc.1)。

## 议题树与复验

实现和验收各有一棵 GitHub 原生子议题树。实现总览 #63 常开，每轮验收另建总单，首轮见 [验收总单 #64](https://github.com/Phenol1145/Union/issues/64)。同树的父子关系使用 Sub-issues，先后依赖使用 Blocked by。两树在正文中双向引用编号，不跨树挂载。

| 标签轴 | 使用方式 |
| --- | --- |
| `type` | 实现用 `type:open-problem`，验收用 `type:review-comment` |
| `gen` | 根为 `gen:0`，子题为父级深度加一 |
| `round` | 验收单标注所属轮次，如 `round:1`。实现单可标明拆分轮次，深度与轮次独立 |
| `author` | 实现归 `author:gemini`，验收归 `author:gpt`。按模型职责归属，不指派具体账号 |

每轮同时核对前轮修复和本轮新增内容。已修复的问题在原单记录证据并关闭。同一问题仍存在或再现时，继续原单或重开。若修复引出独立问题，在来源验收单下新增子题，深度加一，标注发现轮次，并在当轮总单回链。各专题独立结案，最后在同一候选提交上汇总。

## 每个版本使用一个里程碑

从 2.1 起，每个计划发布的版本各建一份 [GitHub Milestone](https://github.com/Phenol1145/Union/milestones)。版本决定交付范围，`round` 记录复验轮次。同一版本可以经历多轮复验。

1. 确定目标版本时，先检索已有里程碑。按「Union 主版本.次版本 · 交付主题」命名，修订版保留完整版本号。写明范围、前置版本、实现与验收入口。未定日期留空。
2. 建单时把版本内的 Gemini 实现母题、各层子题、GPT 验收总单、专题单和后续修复单逐一归入同一里程碑。跨版本常开的 [#63](https://github.com/Phenol1145/Union/issues/63) 保持无里程碑。尚未排期的建议也先留空。
3. 增补或延期时同步调整实现和验收两侧的范围、依赖与 Wiki 路线图，在原单记录原因。若验收单还覆盖留在本版的任务，拆出延期部分，保留已验收的记录。跨版本依赖只记录前置关系，原单保留在其交付版本。
4. 发布前逐层核对议题树与里程碑，处理漏挂、错挂和未决项。以固定候选的独立验收结论和实际交付记录为准。议题完成率不能代替验收。发布后回填 Release 链接。RC 与对应正式版共用里程碑，正式版交付且未决项均已明确归属后再关闭。建单、验收与关闭里程碑均不自动打标签或发布。

当前计划见 [Union 2.1](https://github.com/Phenol1145/Union/milestone/2)、[2.1.1 维护版](https://github.com/Phenol1145/Union/milestone/5)、[Union 2.2](https://github.com/Phenol1145/Union/milestone/1)、[Union 2.3](https://github.com/Phenol1145/Union/milestone/3)、[Union 2.4](https://github.com/Phenol1145/Union/milestone/4) 及[发布路线图](https://github.com/Phenol1145/Union/wiki/Roadmap)。

## 交付证据

- 实现记录应包含议题号、完整提交 SHA 或提交链接、适用平台、可复现操作、预期和实测结果，以及失败时的恢复方法。涉及下载物时附 SHA-256。内部 PR 可以补充上下文。
- 验收记录应标明 GPT / Codex 身份和实际核对的提交。丢失数据、越权或不能安全回退记为 Blocker，核心流程或兼容性不满足记为 Major。其余问题按影响记为 Minor，写明限制与处理建议。
- 阶段性进展用 `Refs #编号`。仅对已全部满足且由 GPT 复验通过的实现单使用 `Closes #编号`。验收单由 GPT 在原单记录裁决，禁止通过提交或 PR 自动关闭。实现总览持续开放。

## CI 分组

[分组自动化测试](https://github.com/Phenol1145/Union/issues/114) 按组记录结果。送验时请注明实际执行的检查和未覆盖范围，跳过或缺失的结果不能记作通过。

- [基本功能](https://github.com/Phenol1145/Union/issues/118) 分开检查[引擎本体](https://github.com/Phenol1145/Union/issues/123)和[插件](https://github.com/Phenol1145/Union/issues/124)，分别提供可复验的结果。
- [性能](https://github.com/Phenol1145/Union/issues/119) 在可比环境下记录基线、候选与差异，按预设阈值复跑并记录结论。
- [安全](https://github.com/Phenol1145/Union/issues/120) 检查权限边界、凭据保护、包校验及失败恢复。

向集成分支推送时，可在最后一条提交说明中单独写一行 `Union-Candidate: 2.1`，触发三个平台的四组候选测试。普通推送仍按改动范围选组。Windows 原生检查和 Linux 虚拟显示器测试分别记录，不能代替其他桌面环境的安装验收。候选检查不会自动发布。

请在隔离环境中使用合成数据。提交改动时保留来源、许可和署名。
