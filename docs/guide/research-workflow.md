# 从一条摘录到批注、卡片和独立 CSV

[#16](https://github.com/Phenol1145/Union/issues/16) 第一批接入 UniData、UniDit、UniKeys，第二批接入 UniSearch、UniPapers、UniAnki 和 UniOffice。独立构建、授权挂载和原扩展入口见[插件对照表](./workflow-plugins.md)。

在已构建的仓库根目录运行 `pnpm workflow:desk`，打开终端打印的本机地址。工作台只使用两篇合成资料。默认库在服务正常退出时清除，下载的 CSV 可以保留。

需要跨重启查回时，用 `pnpm workflow:desk --data-dir <专用目录>` 指定一个新的专用目录。停止服务后用同一条命令重开。第二次启动保留已有记录，不重复生成样本。请勿指定个人 Vault 或现有项目目录。

## 操作与验收

1. 在 UniSearch 或 UniData 检索“光合作用”。应有两条命中。选第 8 页，确认摘录为“叶绿素吸收红光和蓝光。”。在 UniDit 查看题名、摘录和页码，两项为文本，页码为整数，三项各出现一次。
2. 在 UniKeys 选择 K、J 并应用。焦点位于上述两个页面的结果列表时，用 K、J 移动，回车选择。在检索框、批注框或独立视图中输入 J，结果列表的选择应保持不变。可在 UniKeys 恢复方向键或停用绑定。
3. 在 UniPapers 输入“比较叶片颜色”并保存。也可在 UniAnki 填写正面“叶绿素吸收哪些颜色的光？”，核对背面再确认。两种操作分别生成结果，原摘录保持不变。
4. 在 UniOffice 以“比较叶片”或“哪些颜色”重查。选择一条结果，查看原件位置和转换损失，再下载 CSV。用表格程序按 UTF-8、逗号分隔、文本列打开文件。即使服务已经停止，正文和来源仍在。
5. 使用专用目录时，重启服务后再次检索成果。旧选择随进程关闭失效，创建新批注或卡片前需要重新选择摘录。

## 原件与转换边界

当次选择的原件在专用目录的 `research/research.sqlite`。例如，第 8 页的 URI 是 `unidataset://literature/leaves#clip=leaves-8`，定位到 `datasets` 表中 `literature/leaves` 的单条摘录。默认临时库清除后，URI 只记录历史来源。

| 处理 | 保留 | 损失与限制 |
| --- | --- | --- |
| 原件选区 | 题名、页码、摘录、片段 URI、来源修订 | 只读取索引允许的片段，其他摘录、私有备注与页面布局不进入选区 |
| 保存批注或制卡 | 单条摘录、来源及用户提交的旁注或问答 | 去除用户输入首尾空白。制卡使用本地 Basic 模板，批注与卡片分别保存 |
| 下载 CSV | 一行结果，包括正文、页码、原件 URI、来源修订及损失说明 | 表格列使用文本表示，无法恢复类型约束、原库写入关联、卡片模板和复习进度。疑似公式的文本会加单引号前缀 |

CSV 无须原库即可阅读。文件中的历史 URI 和摘要不授权写入。此流程未启用互联网检索、个人 Zotero、PDF 页面标记、原生 Anki 同步或 `.apkg` 导出。

## 后台接口

[研究工作流](../../scripts/workflow/research.mjs)以 `openResearch({directory, seed})` 打开独立库。宿主传入研究子目录，首次试用传 `seed: true`。方法返回可序列化的对象，`makeCard` 需要等待异步结果。

| 方法 | 读取与写入 |
| --- | --- |
| `search(query)` | [UniSearch](../../packages/uniengine/src/search/store.ts) 保存本地收藏和检索事件。[UniData](../../packages/uniengine/src/dataset/store.ts) 的 `tables/research-clips` 将收藏绑定到精确的文献片段。仅按题名和摘录做子串匹配 |
| `select({id, version})` | 从最近一次检索的命中里选一条，核对收藏、原件和指针。[UniDit](../../packages/uniengine/src/unidit/typeRegistry.ts) 校验各字段。返回带来源的[选区 Medium](medium-types.md)、字段约束和短期选择令牌 |
| `annotate({selection, text})` | [UniPapers 的 Quote 服务](../../packages/uniengine/src/quote/index.ts)创建摘录节点，保留原文、页码、批注和定位 |
| `makeCard({selection, front, back})` | [UniAnki 的 TypeScript 卡片库](../../packages/uniengine/src/cards/index.ts)创建笔记、卡片和指向原摘录的 `DERIVED_FROM` 边 |
| `lookup(query)` | 重新读取批注节点或卡片库，并核对回执。可按题名、原文、批注、问题、答案和原件 URI 查找 |
| `export({id, version})` | 使用成果的标识与版本，经 [UniOffice 编解码器](../../packages/uniengine/src/office/parsers/index.ts)序列化并复读。返回正文、固定规则生成的文件名和 SHA-256 摘要 |
| `close()` | 关闭数据库，撤销选择 |

一个工作台实例只有一个当前选择，多个浏览器页签共享它。重新检索原文、切换摘录、超过五分钟或重开实例后，旧令牌失效。检索成果不改变当前选择。检索词最多 256 个 UTF-16 码元，每次最多返回 100 条。每个输入字段最多 8192 个码元。

在专用库中修改数据集、收藏或 UniDit 类型后，先前的选区一律需要重选。提交时在 SQLite 写锁内再次核对选区。相同来源修订、操作类型和内容只生成一条记录。卡片排队期间换源、目标写入失败或回执校验失败会使这次事务回滚。重试若发现原结果已被删除或改写，会拒绝覆盖。

## 复验与回退

以下测试使用临时目录，HTTP 测试需要允许监听本机回环地址。

```sh
node --test scripts/workflow/research.test.mjs scripts/workflow/workbench.test.mjs
```

[研究测试](../../scripts/workflow/research.test.mjs)覆盖选择范围、跨连接重复提交、改写后撤销、排队期间换源、重开查回和移走 SQLite 文件后读取 CSV。[工作台测试](../../scripts/workflow/workbench.test.mjs)检查跨源请求、越权字段、非法请求体及正常交付。

回退时停止工作台，保留需要的 CSV 和专用目录，继续使用原扩展入口。专用库会以明文保存检索词、摘录、批注和卡片，按本地资料管理。工作台不会自动将其合并到个人库。
