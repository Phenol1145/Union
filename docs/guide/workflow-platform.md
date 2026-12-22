# 十二个工作台视图接入双引擎

[#61](https://github.com/Phenol1145/Union/issues/61) 延续 [#16、#17 的十二个视图](workflow-plugins.md)。本页登记可选的工作台操作和复验范围。原扩展 ID、原命令及视图包都保留。原 VS Code 命令仍走原入口，本次接入没有批量改写其后端地址。

## 包、操作和授权

独立构建键取每行扩展 ID 的最后一段。视图包 ID 为 `union.<键>.workflow`。表中 `desk.*` 均为 UniDataEngine 的 Cordis 插件；同一行操作 ID 为 `<键>.<方法>.v1`。表中另写的完整 ID 直接使用。三入口指 [VS Code 命令、工作流节点、UniMCP 工具](../../packages/operation-entries/README.md)，均需获准才可用。UniMCP 的策略可以进一步隐藏操作。所有业务调用经过 UniGateway。

| 扩展 ID | 插件包 | 方法及权限 | 入口和服务归属 |
| --- | --- | --- | --- |
| union.unidata | desk.unidata | import 读写、rows 读 | 三入口。数据端按 Storage 修订导入所选网页 |
| union.unidit | desk.unidit | fields 读 | 三入口。数据端检查字段、数量与修订 |
| union.unikeys | union.unikeys.workflow | 仅选取导航方式 | 本地前端确认，工作流和 MCP 不适用，无网关权限 |
| union.unisearch | desk.unisearch、storage.resources、union.flow.network | query 写与联网、capture 读写与联网、storage.resources.search 读 | 主动检索和抓取仅工作流，数据端委托执行端 flow.network.request.v1。三入口均可检索离线内容 |
| union.unipapers | desk.unipapers | annotate 读写 | 三入口。数据端将批注关联所选摘录 |
| union.unianki | desk.unianki | card 读写 | 三入口。数据端核对并保存卡片和来源 |
| union.unioffice | desk.unioffice | csv 读 | 三入口。数据端生成所选记录的 CSV，下载位置由本机决定 |
| union.unidesign | desk.unidesign | save 写、svg 读 | 三入口。数据端保存和导出固定画板 |
| union.unichem | desk.unichem | measure 读写 | 三入口。数据端内置样本测距并保存回执 |
| union.unilab | union.flow.jobs、abstract.tensor、lab.results | flow.submit.v1 和 flow.cancel.v1 写、flow.status.v1 和 flow.reconcile.v1 读、lab.findResult.v1 读 | 以上均为三入口。仅受信工作流工人持有 flow.runCell.v1 的读、写、执行，委托 tensor.resolve.v1 读、lab.saveResult.v1 写 |
| union.unitime | desk.unitime | start 和 cancel 写、status 读 | 三入口。数据端维护活动时钟，无脚本权限 |
| union.unimanager | desk.unimanager | create 写 | 三入口。数据端对本机 PRO 项目按操作号写入 |

### 存储位置和边界

每个目录对应一个受信任用户、工作区和任务。Storage 列说明读写的物理资源，Abstract 列说明参与操作的结构化数据，Unique 列说明插件自有状态和领域逻辑。旧产品使用的类型与专用表仍按原格式保存。没有做类型升级的项目已注明。

| 构建键 | Storage | Abstract | Unique |
| --- | --- | --- | --- |
| unidata | 读 storage_resource_snapshots，写 research.sqlite | 读带修订的字段选区，写 literature 和 research-clips 表 | research_imports 保存资源 ID、修订到摘录指针的对应关系 |
| unidit | 读 research.sqlite | 读 title、quote、page 三个槽及版本化选区 | 检查 unidit_types 约束并分发临时选区 |
| unikeys | 无 | 无 | 宿主页签内的键盘选择，离开即释放 |
| unisearch | 写 captures.sqlite、网页快照和 Storage 索引 | 读资源 ID 与修订供后续选取 | search 查询事件、用户选页、来源与快照 |
| unipapers | 写 research.sqlite | 读所选原文与版本，写引用节点 | quote.excerpt 与批注回执 |
| unianki | 写 research.sqlite | 读选区，写 DERIVED_FROM | cards_notes、cards_cards 及制卡回执 |
| unioffice | 读原记录，生成可独立保存的 CSV | 读取摘录 URI 和修订，按列投影 | 公式防护、转换损失、重新解析核对 |
| unidesign | 写 professional.sqlite，读回并生成 SVG | 读取旧画板节点，没有转为通用图对象 | studio / cards 下按操作号保存画板 |
| unichem | 读随附样本，写 professional.sqlite | 读原始晶格坐标和站点序号，没有导入通用张量 | 排除边界镜像后测距，保存专业回执 |
| unilab | 数据库保存代码和 lab_results，执行端 jobs.sqlite 保存任务 | 按 tensorId、elementId、revision 精确读取 | 执行端受限 JavaScript 内核，数据端单独审批写回 |
| unitime | 写 professional.sqlite 下 time_active_session、time_entries | 旧活动记录，没有通用表迁移 | 单活动时钟、到期结算和取消 |
| unimanager | 写 professional.sqlite 中项目、事项及回执 | 保留原项目对象和节点关系 | 固定项目 ID 与键，按操作号去重 |

### 真实入口和回退

每行的原命令都在 [VS Code 宿主用例](../../scripts/workflow/native-host/run.py) 中登记。运行该用例在独立配置下启动原扩展，不能用命令表检查代替真实桌面验收。新增 [Node 联测](../../scripts/platform/workflow-plugins.test.mjs) 核对原清单、扩展 ID 和命令，使用 VS Code 注册器替身、实际工作流节点及 UniMCP 分发器。另有 [Chromium 用例](../../scripts/platform/workflow-plugins.browser.py) 独立构建每个原视图，在真实沙箱内分别挂载两次并检查卸载时释放任务订阅。这些用例分别覆盖界面与新路由，尚未让原桌面所有命令直接走新路由。

回退时先核对原操作号与写入回执，释放入口、订阅和视图，关闭会话，停用对应试点插件，保留专用数据库和已导出制品。需要原功能时运行同一行的命令。不会自动在两套数据库间复制资料。

| 构建键 | 原入口及桌面验证 | 本次范围和回退注意事项 |
| --- | --- | --- |
| unidata | unidataset.openQueryConsole 查询 | 仅批准的摘录表。按原入口恢复 SQL 控制台 |
| unidit | unidit.extractAndBind 编辑器绑定 | 只读字段验证，文档绑定在原扩展 |
| unikeys | unikeys.hintJump 跳转 | 页内列表导航。用 unikeys.hintExit 退出后恢复正文输入 |
| unisearch | unisearch.openBrowser 查询与读取 | 受控搜索源、指定结果和离线快照。完整浏览器保留在原入口 |
| unipapers | unipapers.insertExcerptToEditor 插入摘录 | 网页摘录按第一页处理，最多取前 4000 个 UTF-16 单元，PDF 批注在原入口 |
| unianki | unianki.openBrowser 新建和查询 | Basic 模板，原生同步不在试点中 |
| unioffice | unidoc.openOfficeFile 编辑 CSV 和 XLSX | 每次导出一条，缺少模板、排版、复习进度。LibreOffice 转换未测 |
| unidesign | unidesign.openStudio 读写画板 | 单一固定图层，保留数据库再导出 SVG。静态制品不含任务历史 |
| unichem | unichem.openWorkbench 样本分析 | 仅内置样本测距。完整三维交互和谱图留在原入口 |
| unilab | unilab.openWorkbench 追踪和统计 | 原视图保留统计草稿。代码执行使用新单元格引用及独立工作流会话。退回前查结果，未知状态先对账 |
| unitime | unitime.openWorkbench 事项树和时钟 | 一库单时钟。停用前完成或取消，卸载视图不会取消 |
| unimanager | unimanager.openWorkbench 项目与事项列表 | 仅本机 PRO，按原号查重。看板及远程同步不在试点中 |

## 装配与复验

[工作台适配器](../../scripts/platform/workflow-plugins.mjs) 导出 approved、delegations 和 mountViewEntry。后端从 [提供者模块](../../scripts/platform/workflow-providers.mjs) 导入 viewManifests、viewDelegations、createViewPlugins。按清单合并已有的 Storage、Tensor、Lab 结果和 Flow 插件，避免重复装载。专用目录放在数据根下。宿主负责关闭 research、professional 和数据库。检索配置仅传 search 的 origin 和 prefix，授权与密钥留在 UniFlowEngine。网关按用户、工作区、任务及具体操作签发权限。测试样例给临时主体统一授权用于覆盖验证，部署时应按场景缩小。没有启用双引擎工作台时，旧入口继续可用。

```sh
node --test scripts/platform/workflow-plugins.test.mjs
python3 scripts/platform/workflow-plugins.browser.py
node --test scripts/workflow/{research,professional}.test.mjs
node --test packages/uniflowengine/test/{network,lab}.test.mjs
python3 scripts/workflow/workbench.browser.py
python3 scripts/workflow/native-host/run.py
```

联测在受控回环站点检索并采集网页，停掉执行端后用同一修订导入摘录、批注、制卡、回读 CSV。代码单元格使用独立工作流会话执行，前端断连后用原任务号取回结果。排队取消后不再写入。运行中取消、编辑与超时由 [执行服务测试](../../packages/uniflowengine/test/lab.test.mjs) 单列覆盖。另验证了 SVG 重解析、NaCl 测距、计时取消与到期，以及项目写入重投去重。没有访问互联网或个人库。原桌面测试的环境要求和未覆盖范围见[宿主说明](../../scripts/workflow/native-host/README.md)。
