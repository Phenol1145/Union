# Union

Union 将思维导图、文献批注、间隔复习和计算笔记本接入同一个 VS Code 工作区。Union 2 由 UniGateway 统一管理 UniDataEngine 与 UniFlowEngine，可单独安装和启动两个后端。参见[迁移进度](https://github.com/Phenol1145/Union/issues/1)与[旧版兼容说明](docs/guide/engine-identity.md)。UniMap 的前端也可以作为独立 Web 应用运行。

[VS Code 日常编辑](docs/guide/vscode-editing.md) · [扩展包清单](vscode-union/package.json) · [架构说明](DESCRIPTION.md) · [源码导航](CODEBASE_NAVIGATOR.md) · [来源与许可](THIRD_PARTY_NOTICES.md)

## 安装 Union 2

[下载 v2.0.0](https://github.com/Phenol1145/Union/releases/tag/v2.0.0) · [18 个功能扩展、升级和回退](docs/guide/union-2.md) · [双引擎与真实 Activepieces](deploy/activepieces/transfer.md)

Apple 芯片 Mac 用户可先下载 `UniGateway-2.0.0-macos-arm64.zip`。核对校验和后解压，在目录内运行 `./unigateway serve --open`。选择“科研计算”可安装两个引擎。管理台默认仅在本机运行。需要 VS Code 扩展时，另行下载 `Union-VSIX-2.0.0.zip`。兼容入口保留，现有工作区不会自动迁移。

![UniGateway 首次设置](docs/guide/images/union-2-install.png)

## 双向工作流试点

[数据分层、统一类型编辑与插件联动设计](docs/design/union-forms-and-types.md)涵盖当前实现、隔离复现实验和后续迁移顺序。

用 UniStorage 检索并选择单元格，导出独立的 `.um`。在 UniMap 编辑一个节点，预览后写入另一集合，再按操作号查回。工作台支持单独构建和替换两块视图。可选本地执行或 Activepieces 社区版编排。

[启动、试用与回退](docs/guide/workflow-pilot.md) · [合流验收](docs/guide/workflow-integration.md) · [Medium 基本值与观察记录](docs/guide/medium-types.md) · [独立 SVG](docs/guide/design-medium.md) · [数据约定](docs/superpowers/specs/2026-12-16-three-forms.md) · [双向样例](docs/guide/three-forms.md) · [迁移计划](docs/superpowers/plans/2026-12-16-union-workflow.md)

**插件工作台**　构建工作区包后运行 `pnpm workflow:desk`，打开终端中的本机地址。可用合成资料检索、批注、制卡并下载 CSV，也可保存画板、导出 SVG 和恢复后台任务。[12 个入口、独立构建与回退](docs/guide/workflow-plugins.md) · [研究工作流](docs/guide/research-workflow.md) · [专业工具](docs/guide/professional-workflow.md)

**类型与视图**　[GraphDB、Lean 与 Vue 如何协作](docs/superpowers/specs/2026-12-19-typed-views.md) · [实施与验收计划](docs/superpowers/plans/2026-12-19-typed-views.md) · [15 项验收记录](docs/guide/typed-acceptance.md) · [议题树 #19](https://github.com/Phenol1145/Union/issues/19)

## 从源码构建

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

## 查找模块

| 用途 | 代码入口 |
| --- | --- |
| 导图与编辑 | [UniMap](vscode-unimap)、[UniKeys](vscode-unikeys)、[UniDit](vscode-unidit) |
| 存储与办公 | [UniStorage](vscode-unimaterials)、[UniOffice](vscode-unidoc)、[UniManager](vscode-unimanager)、[UniDesign](vscode-unidesign) |
| 研究与学习 | [UniPapers](vscode-unipapers)、[UniAnki](vscode-unicards)、[UniLab](vscode-unilab)、[UniSearch](vscode-unisearch) |
| 智能体与工具 | [UniAgents](vscode-uniagents)、[UniMCP](vscode-unimcp) |
| 其他独立扩展 | [UniChem](vscode-unichem)、[UniData](vscode-unidataset)、[UniIdentity](vscode-uniidentity)、[UniSkills](vscode-uniskills)、[UniTime](vscode-unitime) |
| 共享运行时 | [UniDataEngine](packages/uniengine)、[导图引擎](packages/unimap-engine)、[网关客户端](packages/gateway-client)、[CLI](packages/uni-cli)、[MCP](packages/uni-mcp) |
| 配套应用 | [Web 与 Webview](src)、[桌面前端](apps/unimap-desktop) |

[Union 2.0.0](vscode-union/package.json) 包含表中前四行的 13 个扩展。其余 5 个可独立构建。工作区还包含 [9 个 DSH 工具插件](packages)，可以用 `node --test scripts/dsh-plugin-matrix.test.mjs` 检查插件清单和 RPC 调用。

## 来源与许可

UniMap 在 [OneLook](https://github.com/QingJ01/onelook) 基础上开发，保留 QingJ 与 Unimap Contributors 的 [MIT 许可](LICENSE)。[引用清单](THIRD_PARTY_NOTICES.md)列出了 Pi、TypeBox、KityMinder 和 Mermaid 的使用位置、改写方式与许可。各子模块的原有声明随源码保留。
