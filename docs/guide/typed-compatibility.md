# 类型与视图的插件兼容清单

**建议维持原发布入口。** 在停写的合成副本上，可按工作区、类型和目标试用新功能。当前证据覆盖共享编辑器、测量校验、四种离线格式和一条受限的导图回写流程。独立面板和真实编排验证见[工作流合流验收](workflow-integration.md)。全套扩展的发布验收仍待完成。

后续 #16 和 #17 的[插件工作台验收](workflow-plugins.md)补充了 12 个独立视图和对应的[原扩展实测](../../scripts/workflow/native-host/README.md)。下表保留原类型与视图专题的基线。

开关、导出损失、演练和切换条件见[回退指南](typed-views.md)。

## 扩展与旧入口

以 [8bed2b7](https://github.com/Phenol1145/Union/commit/8bed2b7075bb1f5d62f0ae906dda3a688d0fc385) 为对照。下表的名称和版本来自各目录的清单，旧入口列说明原功能。只有 UniMap 和 UniDit 有本专题的桌面扩展联调记录。其余各行区分了引擎或文件级验证与仍待实测的扩展。版本号不能代替构建提交或安装包摘要。

| 功能扩展及清单 | 旧入口 | 本专题的证据和待验范围 |
| --- | --- | --- |
| [UniMap 0.6.8](../../vscode-unimap/package.json) | 导图、`.umt` 节点类型 | `unimap.editNodeTypes` 打开共享编辑器。表格、围栏与代码切片有独立的[内容块测试](typed-blocks.md) |
| [UniDit 0.5.2](../../vscode-unidit/package.json) | 类型目录、字段编辑、`.ud` | `unidit.types.edit` 可转到同一页。提取模板只改草稿，登记构造方法需单独确认 |
| [UniAnki 0.5.2](../../vscode-unicards/package.json) | 模板工坊、复习 | 在恢复件读取 `.uat`，核对字段映射、问答面与样式。未验证复习流程迁移 |
| [UniData 0.3.2](../../vscode-unidataset/package.json) | TableDB、GraphDB、查询 | 引擎按行列 ID 冻结选区。未验证查询面板替换 |
| [UniStorage 0.6.5](../../vscode-unimaterials/package.json) | 集合、检索与工作台 | 合成库通过六种值的单元格选择，独立选择器在工作台挂载。原扩展的整体替换待验 |
| [UniManager 0.4.0](../../vscode-unimanager/package.json) | 项目、任务和看板 | 正式网关与 Activepieces 临时项目已验证重启重放和冲突。看板操作待验 |
| [UniOffice 0.4.0](../../vscode-unidoc/package.json) | 办公文档与数据集桥接 | 独立阅读器读回 DOCX。插件导入、编辑后回写待验 |
| [UniDesign 0.1.4](../../vscode-unidesign/package.json) | SVG 画布与制品导出 | 文档树可生成静态 SVG。画布组件往返待验 |
| [UniChem 0.1.0](../../vscode-unichem/package.json) | 晶体查看、几何分析 | 样例校验晶体修订和角度范围。坐标重算、三维交互待验 |
| [UniPapers 1.3.3](../../vscode-unipapers/package.json) | PDF 阅读、批注 | 报告 PDF 已独立读回。批注映射待验 |
| [UniSearch 0.3.3](../../vscode-unisearch/package.json) | 研究浏览器与摘录 | 网页摘录授权和来源绑定待验 |
| [UniLab 0.2.4](../../vscode-unilab/package.json) | IPython 和调用记录 | 代码块按原文展示。执行授权与会话迁移待验 |
| [UniTime 0.2.1](../../vscode-unitime/package.json) | 计时、活动与计划 | 活动记录的版本和恢复待验 |
| [UniKeys 0.4.2](../../vscode-unikeys/package.json) | 快捷键配置 | 共享编辑器验证了焦点切换。扩展键位配置兼容性待验 |
| [UniIdentity 0.1.0](../../vscode-uniidentity/package.json) | 身份与提示片段 | 身份隔离和授权变更待验 |
| [UniSkills 0.1.0](../../vscode-uniskills/package.json) | 技能包与外部挂载 | 外挂资源的读取边界与卸载待验 |
| [UniAgents 0.7.1](../../vscode-uniagents/package.json) | 会话与任务控制台 | 后台任务授权与恢复待验 |
| [UniConsole 0.6.0](../../vscode-unimcp/package.json) | RPC 监控与 MCP 桥接 | 监控脱敏与桥接权限待验 |

[Union 0.2.8](../../vscode-union/package.json) 是单独的聚合包。`extensionPack` 列有 13 个 ID。上表的 UniData、UniChem、UniTime、UniIdentity 和 UniSkills 需要另行核对安装与回退。聚合包的安装结果只能覆盖它实际声明的组合。

## 十五项实施结论

各项实现提交、正反例、复验命令和回退结果见[#19 整体验收](typed-acceptance.md#逐项记录)。下表链接到对应的使用指南。结论只适用于注明的输入与宿主。

| 议题 | 结论与范围 |
| --- | --- |
| [#24 · G1](typed-medium.md) | Medium v1 往返通过。文本 007、整数 0、空值、缺项和待填项各自保留 |
| [#25 · G2](typed-graph.md) | 同一修订可按两个位置反查。更新一处保留另一处及历史，结构环与过期头被拒绝 |
| [#26 · G3](typed-selection.md) | 授权选区按原顺序冻结。未知片段、断源、撤权均停止，禁止扩大到整表 |
| [#27 · T1](type-kernel.md) | 固定 Lean 进程检查声明的类型与角度范围。进程异常不生成有效证据 |
| [#28 · T2](typed-construction.md) | 候选按授权过滤，提交复核依赖、请求与草稿。迟到回执被拒绝，原证据可重放 |
| [#29 · T3](typed-abstraction.md) | 确认后重放正反例，登记定义与构造方法，第三条观测可复用。预览和取消零新增 |
| [#30 · V1](presentation.md) | 受限 JSON 模板生成可序列化的 Vue 文档树。切换主题不改语义 |
| [#31 · V2](typed-blocks.md) | 表格与源码块保留顺序和原文。SDK v2 在隔离浏览器验证撤权和重挂，工作台接入另验 |
| [#32 · V3](doc-export.md) | HTML 与 SVG 已断源重开。降级须确认，失败保留上次文件 |
| [#33 · V4](paged-export.md) | PDF 跨页与 DOCX 编辑读回通过。阅读器可改变页数 |
| [#34 · I0](legacy-inventory.md) | 合成副本盘点未改动原件，独立还原后旧接口可读。歧义保留待核对 |
| [#35 · I1](typed-views-demo.md) | 报告和卡片共用同一固定修订。仅升级卡片后，先前导出的文件仍保留原值 |
| [#36 · I2](shared-type-editor.md) | 隔离桌面 VS Code 实测两个命令共用草稿，覆盖关闭写入、强退恢复和文件重试 |
| [#37 · I3](typed-roundtrip.md) | 正式 #11 方法与 HTTP 回环测试通过。工作台和任务入口通过独立导图交换信息，各自校验授权 |
| [#38 · I4](../superpowers/plans/2026-12-19-typed-views.md#i4) | 旧引擎已重开恢复副本，新增实例、草稿和 HTML 已单独读回。正式切换仍由 #18 逐项决定 |
