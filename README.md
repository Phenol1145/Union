<h1 align="center">
  <img src="docs/public/union.svg" width="112" height="112" alt=""><br>
  Union
</h1>

<p align="center"><em>Think and work in a simplest way</em></p>

Union 把资料检索、表格、思维导图、文献批注、间隔复习和计算笔记本带到同一个工作区。日常编辑可以使用 VS Code 扩展，UniMap 也能作为独立 Web 应用运行。

**项目哲学**　让思考和工作尽可能简单。一条公式在表格里写一次，就能从导图引用。交给别人时，把内容一起放进文件里，收件人无需连接你的资料库。

[下载稳定版 2.0.0（Latest）](https://github.com/Phenol1145/Union/releases/tag/v2.0.0) · [架构与功能](https://github.com/Phenol1145/Union/wiki/Architecture-and-Features) · [使用指南 Wiki](https://github.com/Phenol1145/Union/wiki) · [反馈问题或建议](https://github.com/Phenol1145/Union/issues/new/choose) · [协作守则](COLLABORATION.md)

**独立试用 [2.1.0-rc.1](https://github.com/Phenol1145/Union/releases/tag/v2.1.0-rc.1)**　仅限 Apple Silicon Mac（macOS arm64）。请按[试用与回退指南](https://github.com/Phenol1145/Union/wiki/RC-2.1.0-rc.1)使用单独的配置目录和文档副本，保留现有安装。下方安装及构建步骤仍适用于稳定版 2.0.0。

**写在前面**　我是个大学生，Union 是我和 AI 一起做的。平时靠课余时间慢慢改，写代码也还在摸索，所以请别期待频繁的更新或特别精巧的代码。[聊聊我和 AI 是怎么开发 Union 的](https://github.com/Phenol1145/Union/wiki/How-Union-Is-Built)。

> **选择源码版本**　`release/union-2` 是集成分支。复现稳定版时请使用 [v2.0.0 标签](https://github.com/Phenol1145/Union/tree/v2.0.0)。

## 安装 Union 2.0.0

UniGateway 在本机管理两个可分别安装的后端。UniDataEngine 负责数据读写、检索与制品生成，UniFlowEngine 负责获准的联网、代码执行与工作流任务。

1. 在 Apple 芯片 Mac 上，先下载 [UniGateway](https://github.com/Phenol1145/Union/releases/download/v2.0.0/UniGateway-2.0.0-macos-arm64.zip) 和 [SHA256SUMS](https://github.com/Phenol1145/Union/releases/download/v2.0.0/SHA256SUMS)，按[安装指南](https://github.com/Phenol1145/Union/wiki/Installation)核对后解压。包内自带运行时和两个引擎的离线包。启动程序尚未取得 Apple Developer ID 签名或公证。
2. 双击 `UniGateway.command` 或在解压目录运行 `./unigateway serve --open`，保留启动终端。选择“科研计算”安装双引擎，或用“知识管理”和“自动化”分别安装数据端和执行端。在“服务与健康”检查状态。
3. 需要 VS Code 扩展时另行下载 [VS Code 扩展合集](https://github.com/Phenol1145/Union/releases/download/v2.0.0/Union-VSIX-2.0.0.zip)。2.0.0 包含 18 个功能扩展和 1 个聚合包。升级前先备份，离线安装聚合包时先安装它的 13 个成员。原工作区不会自动迁移，请保留已有兼容服务配置，避免把管理页面地址填入扩展的 `serverUrl`。

[扩展清单、升级与回退](https://github.com/Phenol1145/Union/blob/v2.0.0/docs/guide/union-2.md) · [VS Code 日常编辑](https://github.com/Phenol1145/Union/blob/v2.0.0/docs/guide/vscode-editing.md) · [双引擎与 Activepieces](https://github.com/Phenol1145/Union/blob/v2.0.0/deploy/activepieces/transfer.md)

![UniGateway 首次设置](docs/guide/images/union-2-install.png)

[2.0 迁移记录](https://github.com/Phenol1145/Union/issues/1) · [旧版兼容说明](docs/guide/engine-identity.md)

## 版本计划与反馈

**[Union 2.1 里程碑](https://github.com/Phenol1145/Union/milestone/2)**　进度见[实现总览 #63](https://github.com/Phenol1145/Union/issues/63)、[独立验收 #64](https://github.com/Phenol1145/Union/issues/64)及 [Wiki 路线图](https://github.com/Phenol1145/Union/wiki/Roadmap)。

- 在 [UniGateway 首次引导](https://github.com/Phenol1145/Union/issues/112)中可选择[纯命令行](https://github.com/Phenol1145/Union/issues/98)、[网关管理 UI](https://github.com/Phenol1145/Union/issues/99)、[Union 独立工作台](https://github.com/Phenol1145/Union/issues/110)或同时安装两个界面。管理界面负责软件包、授权和健康检查。工作台延续 OneLook 的独立应用定位，让用户无需 VS Code 或管理界面也能编辑文档、使用各个模块。
- 在 **VS Code** 中，候选版用一个 Union 扩展按需加载 18 个子插件。试用时请使用单独的配置和扩展目录。
- [平台适配](https://github.com/Phenol1145/Union/issues/113)按平台分别验收。Intel Mac、Windows 和 Linux 桌面不在本次 RC 试用范围内。[GitHub Actions](https://github.com/Phenol1145/Union/issues/114) 按引擎本体、插件、性能和安全分组记录结果。

**[2.1.1 维护版](https://github.com/Phenol1145/Union/milestone/5)**　跟踪非阻断问题及其复验。按[发行规则](docs/guide/release-policy.md)，RC 发布后继续验收 2.1 正式版。

**[Union 2.2 里程碑](https://github.com/Phenol1145/Union/milestone/1)**　2.1 交付并通过验收后，计划推进下列工作，发布日期待定。

- [UniGateway 前端选择](https://github.com/Phenol1145/Union/issues/193) 将在只装引擎时提供图形前端选择，也可保留纯命令行偏好。
- [UniGateway 凭据管理](https://github.com/Phenol1145/Union/wiki/Gateway-Credentials) 将用自有加密库保存 API Key 和邮件账户凭据。用户可以选择是否使用系统钥匙串快捷解锁。
- 独立可选的 [UniInteractionEngine](https://github.com/Phenol1145/Union/wiki/UniInteractionEngine) 将支持低功耗待命、桌宠、鼠标跟随和语音交互。人格化对话与执行会话分开，停止本机交互和取消指定计算各有入口。最后接入需单独授权的 Computer Use。

**[Union 2.3 里程碑](https://github.com/Phenol1145/Union/milestone/3)**　2.2 交付并通过验收后，计划推进[便携主库与证明内核](https://github.com/Phenol1145/Union/wiki/Portable-Library)。在个人云盘、移动硬盘或 U 盘上先读索引，再按需取回 GraphDB、TensorDB 和证明分片。用户可扩展 Lean 规则，也可为每个库选择独立的默认内核。进度见[实现 #195](https://github.com/Phenol1145/Union/issues/195)和[验收 #196](https://github.com/Phenol1145/Union/issues/196)。

**[Union 2.4 里程碑](https://github.com/Phenol1145/Union/milestone/4)**　2.3 交付并通过验收后，计划推进[分布式工作流与计算资源管理](https://github.com/Phenol1145/Union/wiki/Distributed-Workflows)。先打通本地与 SSH 工作站的计算和写回，再接入远端 UniFlowEngine 和 Slurm。受理、计算完成和入库分别确认，断线后不自动重跑。[Gemini 实现 #228](https://github.com/Phenol1145/Union/issues/228) · [GPT 独立验收 #229](https://github.com/Phenol1145/Union/issues/229)。

Gemini 负责快速开发和首轮自测，GPT / Codex 负责独立验收、修复与复测。维护者决定发行范围和时间。

欢迎[提交 Issue](https://github.com/Phenol1145/Union/issues/new/choose) 反馈故障和需求，也可在[已有议题](https://github.com/Phenol1145/Union/issues)补充复现方法。**目前仅仓库协作者可提交 Pull Request，暂不接受外部 PR。** 反馈前请移除私人文档、令牌和一次性登录链接。详见[反馈指南](CONTRIBUTING.md)。

## 双向工作流试点

在 VS Code 的 UniMap 里右键节点，打开「共享实例」，可以跨导图双向编辑同一份内容、固定版本或保留独立副本。详见[使用方法与旧 Cluster 迁移](docs/guide/unimap-shared.md)。

[数据分层、统一类型编辑与插件联动设计](docs/design/union-forms-and-types.md)涵盖当前实现、隔离复现实验和后续迁移顺序。

用 UniStorage 检索并选择单元格，导出独立的 `.um`。在 UniMap 编辑一个节点，预览后写入另一集合，再按操作号查回。工作台支持单独构建和替换两块视图。可选本地执行或 Activepieces 社区版编排。

[启动、试用与回退](docs/guide/workflow-pilot.md) · [合流验收](docs/guide/workflow-integration.md) · [Medium 基本值与观察记录](docs/guide/medium-types.md) · [独立 SVG](docs/guide/design-medium.md) · [数据约定](docs/superpowers/specs/2026-12-16-three-forms.md) · [双向样例](docs/guide/three-forms.md) · [迁移计划](docs/superpowers/plans/2026-12-16-union-workflow.md)

**插件工作台**　构建工作区包后运行 `pnpm workflow:desk`，打开终端中的本机地址。可用合成资料检索、批注、制卡并下载 CSV，也可保存画板、导出 SVG 和恢复后台任务。[12 个入口、独立构建与回退](docs/guide/workflow-plugins.md) · [研究工作流](docs/guide/research-workflow.md) · [专业工具](docs/guide/professional-workflow.md)

**类型与视图**　[GraphDB、Lean 与 Vue 如何协作](docs/superpowers/specs/2026-12-19-typed-views.md) · [实施与验收计划](docs/superpowers/plans/2026-12-19-typed-views.md) · [15 项验收记录](docs/guide/typed-acceptance.md) · [议题树 #19](https://github.com/Phenol1145/Union/issues/19)

## 从源码构建 v2.0.0

建议使用 Node.js 24 和 pnpm 11。在仓库根目录安装依赖，按依赖顺序构建工作区包，再启动 Web 开发服务器。

```sh
git clone --branch v2.0.0 https://github.com/Phenol1145/Union.git
cd Union
pnpm install --frozen-lockfile
pnpm --filter './packages/*' -r run build
pnpm dev
```

如需构建 VS Code 扩展和桌面前端，在上述工作区包构建结束后执行以下命令。

```sh
pnpm run build:vscode
pnpm --filter './vscode-*' -r run compile
pnpm --filter './vscode-unipapers' run build
pnpm --filter './apps/unimap-desktop' run build
```

UniMap 的编译步骤会从锁定的 Mermaid 依赖生成离线渲染资源。UniPapers 使用独立的 `build` 脚本。扩展包清单仅声明成员，构建源码不会安装扩展或启动服务。

## 查找集成分支中的模块

[扩展包清单](vscode-union/package.json) · [架构说明](DESCRIPTION.md) · [源码导航](CODEBASE_NAVIGATOR.md) · [来源与许可](THIRD_PARTY_NOTICES.md)

| 用途 | 代码入口 |
| --- | --- |
| 导图与编辑 | [UniMap](vscode-unimap)、[UniKeys](vscode-unikeys)、[UniDit](vscode-unidit) |
| 存储与办公 | [UniStorage](vscode-unimaterials)、[UniOffice](vscode-unidoc)、[UniManager](vscode-unimanager)、[UniDesign](vscode-unidesign) |
| 研究与学习 | [UniPapers](vscode-unipapers)、[UniAnki](vscode-unicards)、[UniLab](vscode-unilab)、[UniSearch](vscode-unisearch) |
| 智能体与工具 | [UniAgents](vscode-uniagents)、[UniMCP](vscode-unimcp) |
| 其他独立扩展 | [UniChem](vscode-unichem)、[UniData](vscode-unidataset)、[UniIdentity](vscode-uniidentity)、[UniSkills](vscode-uniskills)、[UniTime](vscode-unitime) |
| 网关与执行端 | [管理台与命令行](packages/gateway-console)、[业务路由](packages/unigateway)、[UniFlowEngine](packages/uniflowengine) |
| 共享运行时 | [UniDataEngine](packages/uniengine)、[导图引擎](packages/unimap-engine)、[网关客户端](packages/gateway-client)、[数据引擎 CLI](packages/uni-cli)、[MCP](packages/uni-mcp) |
| 配套应用 | [Web 与 Webview](src)、[桌面前端](apps/unimap-desktop) |

[Union 2.0.0](vscode-union/package.json) 包含表中前四行的 13 个扩展。其余 5 个可独立构建。工作区还包含 [9 个 DSH 工具插件](packages)，可以用 `node --test scripts/dsh-plugin-matrix.test.mjs` 检查插件清单和 RPC 调用。

## 来源与许可

UniMap 在 [OneLook](https://github.com/QingJ01/onelook) 基础上开发，保留 QingJ 与 Unimap Contributors 的 [MIT 许可](LICENSE)。[引用清单](THIRD_PARTY_NOTICES.md)列出了 Pi、TypeBox、KityMinder 和 Mermaid 的使用位置、改写方式与许可。各子模块的原有声明随源码保留。
