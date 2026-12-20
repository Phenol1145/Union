# Markdown 重复物化与草稿回写

`materializeCategorizedFile` 按文件 Pointer 保存子图摘要。原图未变时复用节点和边，重启后仍有效。文件内容哈希、规范哈希、子图和摘要在同一个 SQLite 事务中更新。

旧库缺少摘要时，只有文件的两种哈希、全部成员的内容与顺序、边的端点和属性都吻合，且能唯一对应，才复用原图。无法确认归属的历史记录可能仍出现在检索结果中。引擎不会按标题或哈希批量删除它们。

更新时只移除上次生成且未经编辑的关系。若旧节点仍有图链接、别名、UniDit 绑定或暂存架引用，则保留它。文件中单独保存的裸 Pointer ID 只有在图中建立引用后才能参与这项检查。

## UniDit 双向绑定

- `pushBack({ bindingId, editedFragment })` 只回写源片段。若磁盘草稿仍是旧版本，绑定标记为 `stale`，保留上次双方一致的快照。此时再次从旧草稿回写会返回 `CONFLICT`。
- 先用 `checkStale({ bindingId })` 核对状态。只有源更新时，调用 `sync({ bindingId })` 刷新草稿。只有草稿修改时，调用 `pushBack({ bindingId })` 提交已保存的修改。
- 双方都修改时，普通同步与回写均保留现场。可用 `sync({ bindingId, dryRun: true })` 比对两侧，先另存草稿再人工合并。`force: true` 会覆盖草稿。版本比较使用片段规范哈希，不能锁住外部编辑器的并发写入。

[隔离回归测试](../../packages/uniengine/test/markdownReplay.test.ts) 覆盖重复执行、数据库重开、旧库升级、外部引用、异常回滚与双向冲突。
