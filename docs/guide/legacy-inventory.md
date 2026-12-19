# 旧格式盘点与备份还原

对应 [I0 · #34](https://github.com/Phenol1145/Union/issues/34) 与[迁移方案](../superpowers/specs/2026-12-19-typed-views.md)。本轮使用**已停止写入的合成工作区副本**。不连接个人库、网关或日常编辑器，不启用格式迁移。脚本适用于可完整放入本机的离线测试资料，不能用来对运行中的数据库做在线备份。

## 复验

从仓库根目录使用 Node.js 24.14 和 pnpm 11。先按[开工基线](../superpowers/plans/2026-12-19-typed-views.md)安装锁定依赖，再执行以下命令。

```sh
pnpm --filter './packages/*' -r run build
node --test scripts/workflow/inspect-legacy.test.mjs
```

测试创建临时副本，用真实的注册表、图内核、卡片读取器和导图编解码器演练。盘点前后比对所有文件的字节摘要和目录清单，包括 SQLite 数据库与空目录。备份恢复到**新目录**，先比对文件和报告，再在恢复件上用旧入口核对角色、映射、颜色、问答模板、源码、未归类子节点和剩余的图引用。旧入口可能产生默认文件，因此只在恢复件上调用。

也可对另行准备的合成副本运行。示例中的 `./sample` 是包含 `UniMap` 等目录的工作区根，`./backup` 和 `./restored` 须为尚不存在的独立目录。不要把备份或带有原文的测试资料提交到仓库。

```sh
node scripts/workflow/inspect-legacy.mjs inspect ./sample
node scripts/workflow/inspect-legacy.mjs backup ./sample ./backup
node scripts/workflow/inspect-legacy.mjs restore ./backup ./restored
node scripts/workflow/inspect-legacy.mjs inspect ./restored
```

`inspectLegacy(root)`、`backupLegacy(root, destination)` 和 `restoreLegacy(backup, destination)` 也可从[脚本](../../scripts/workflow/inspect-legacy.mjs)导入。盘点命令输出 JSON。退出成功仅表示完成读取，迁移前还需核对报告。备份和恢复只返回文件数、目录数与核对结果。

## 格式与兼容边界

| 来源 | 盘点内容 | 需核对的差异 |
| --- | --- | --- |
| `UniDit/types/*.ud` | 类型、角色、顺序、目标类型与数量 | 中立定义不含插件样式，不能用它覆盖插件配置 |
| `UniMap/node-types.umt` | 目录状态、各类型的槽位与样式是否存在 | 区分缺失、损坏、合法空目录与非空目录。不调用可能初始化目录的 `getUmtConfig` |
| `UniAnki/templates/*.uat` | 来源类型、字段顺序、问答模板数量、CSS 与扩展字段 `sourceSlots` 是否存在 | 只核对公开契约中注册表的显式 `ankiField`。去掉首尾空格后重名的字段标记为损坏，缺少映射时不由显示名推断，未知扩展字段随原件保留 |
| `*.um` | 通过旧解析器统计类型化节点、代码块与 `sorry` 容器直接收纳的子节点 | 解析器可能改变缩进、空行或换行符。还原用原始文件，绝不从统计结果重建 |
| `.unimap/kernels.db` | `unidit_types` 的语义与卡片投影，图节点数、包含关系、显式角色与顺序 | SQLite 只打开临时目录中的只读拷贝。检查没有子边的类型化节点。无角色的边保留位置并记为 null，不从别的字段猜测旧角色 |

## 解释报告

- `catalog` 的四种状态为 `missing`、`damaged`、`empty` 和 `populated`。`missing` 列表表示相应文件类别或数据库表不存在。存在但格式异常的项目进入 `review`。扫描会包含工作区内其他位置的同类扩展名文件。
- `types`、`templates`、`maps` 与 `graph` 使用本次扫描内的匿名编号。`T` 表示类型，`R` 表示角色，`F` 表示卡片字段，`N` 表示图节点，`A` 和 `D` 分别表示文件与注册表条目。报告不输出路径、原始 ID、正文、CSS 或源码。编号根据排序后首次出现的次序分配，不能跨不同工作区作为身份依据。
- `review` 记录待确认项。`TYPE_DIVERGENCE` 表示同 ID 的名称、说明或槽位定义不同。比较时将 `one` 与 `1`、`many` 与 `*` 视为等价，报告仍保留原拼写。`FIELD_MAPPING_REVIEW` 表示卡片字段映射不完整，`MISSING_ROLE` 表示已知类型的图结构缺少必填角色。均不自动修复。
- `irreversible` 列出无法仅从图推断原状的位置。`AMBIGUOUS_POSITION` 可由旧的重复引用覆盖引起，也可能只是显式稀疏排序。没有异常信号也不能证明从未丢边，判定要核对原始资料。
- 工作区存在 `.db`、`.sqlite` 或 `.sqlite3` 的 `-wal`、`-shm`、`-journal` 文件时，报告 `DATABASE_SIDECAR`，跳过数据库并拒绝备份。先用原应用正常关闭并取得完整的静止副本。不要手动删掉日志。

## 恢复与回退

[备份模块](../../scripts/workflow/inspect-legacy-copy.mjs)将完整目录放入 `snapshot/`，在 `manifest.json` 中保存相对路径、空目录和文件 SHA-256。两者含有原始资料或文件名，只能在受控本机保存。清单用于发现意外变化，不提供加密、来源认证或抵抗文件与清单同时被替换的能力。按内容和目录比对，不保留时间戳、扩展属性或原文件权限。

脚本拒绝符号链接、特殊条目、输入内的目标目录和已有目标。核对失败时保留输入，停止交付，避免在原件上试错。需要回退时保留备份并选择新的还原目录，先验证清单与旧入口，再决定是否切换。正式工作区切换与新增内容保全由 [#38](https://github.com/Phenol1145/Union/issues/38) 另行验收。
