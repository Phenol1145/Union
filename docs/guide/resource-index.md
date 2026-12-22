# UniStorage 资源索引、快照与选区

[DE1 #50](https://github.com/Phenol1145/Union/issues/50) · [三种 Form](../superpowers/specs/2026-12-16-three-forms.md) · [测试](../../packages/uniengine/test/resourceIndex.test.ts)

## 从授权范围开始

从 `@uni/unidataengine/storage` 导入 `ResourceIndex`、`createStoragePlugin` 和 `storageManifest`。用 `new ResourceIndex({ db, workspace, vaultRoot, authorize })` 创建一个工作区实例。宿主提供 DbKernel、工作区 ID、可选本地目录和同步授权回调。回调按操作、用户、工作区、任务、资源、修订及选区明确返回 `true` 才放行。管理端将同一个 `storageManifest` 分别加入 UniGateway 和 UniDataEngine 宿主的 `approved`，再调用 `host.mount([createStoragePlugin(index)])`。

即使插件具备读取能力，用户仍需对应的操作授权。命名空间为 `storage.resources`，操作 ID 由命名空间、点号和方法名组成。网关会话提供用户和工作区，任务和幂等键也来自调用上下文。不要把这些信息放到参数中。直接调用索引则把 `{ userId, workspaceId, taskId?, idempotencyKey? }` 作为第一个参数，业务输入为第二个参数。

| 方法 | 输入与可见结果 |
| --- | --- |
| `ingestWeb` | 接受已获取的 `{ url, html, expectedRevision? }`，返回资源摘要。可用请求顶层的 `idempotencyKey` 保证迟到重投不会覆盖较新的成功页面 |
| `search` | 用 `{ query }` 检索当前已存标题、摘要和正文，结果只含获准资源的 `id, revision, kind, title, digest, status` |
| `snapshot` | 按 `{ id, revision }` 读取原件、解析字段、取得时间及来源。仅授予允许查看整份原件的用户。对外的网页来源去掉查询串，本地来源仅为 Vault 相对位置 |
| `select` | 按 `{ id, revision, fields }` 选择正文 `body`、标题 `title` 或摘要 `description`。返回固定修订的 v1 引用 `reference` 及有序文本值 `values`。禁止重复、空选区、未知字段或已过期的头修订 |
| `storeText` | 按 `{ key, title, body, expectedRevision }` 写入受管文本资源。空版本字符串用于新增，更新需传当前版本。上游须先预览并确认，提交时提供顶层幂等键。此操作不接受文件系统路径 |
| `receipt` | 用 `{ key }` 查询原幂等键对应的提交结果。范围限定在当前用户、工作区和任务内。同号换内容、目标或预期版本会冲突 |
| `refresh` | 核对指定网页修订后返回 `FLOW_UNAVAILABLE`，已有内容仍可本地检索。主动网络获取由 UniFlowEngine 承担 |
| `rebuild` | 仅本机管理端可用。按工作区内原始快照重建派生索引，保留资源版本、回执、图、张量和已交付制品 |

授权检索、整页查看与片段选择须分别配置。检索权限允许通过正文命中资源，若用户无权从正文检索，应拒绝该资源的 `search`。原 HTML 是不可信原始资料，阅读器应以文本查看或另行净化。解析器跳过脚本、样式和显式隐藏内容，不执行浏览器脚本或 CSS。凭据不应放入 URL 或正文。

## 身份、修订和回退

- 同一工作区内规范化 URL 后忽略片段，保留查询参数。相同内容重复摄入复用版本，变更追加修订，历史快照仍可追溯。即使两个资源的 SHA-256 内容摘要相同，身份仍可不同。索引丢失时可从原文重建。
- 受信本地入口 `indexFile(actor, { path })` 只读已批准目录内的 UTF-8 文本、Markdown、HTML、导图和 TableDB 文件，单件上限 8 MiB。路径相对于配置根，拒绝越界、链接、数据库文件与非普通文件。再次登记改名后的文件时按设备、文件编号及创建时间保留身份并追加来源修订。再次登记已移除的旧路径会标为 `missing`，仍保留最近快照。跨设备复制会被视为新资源。
- 对 `.ustd` v1，使用 `selectTable(actor, { id, revision, rows, columns })`。保留原文件和每版完整备份，按稳定行列 ID 输出选区引用、快照和已选单元格的代码或公式格式。兼容强类型数据集、扁平行和旧编辑器单元格对象。失去稳定行列 ID 时保留原件并拒绝猜测顺序。
- 写入资源、修订、索引和幂等回执共用 SQLite 事务并读回核对。响应丢失后可用原号对账。若索引或回执落库失败，先处理故障，再按原请求重投。停用插件时保留原数据库，旧入口与旧表无需转换。

## 复验

Node 24.14.1 在构建好工作区依赖后运行。首条测试使用临时目录、固定 HTML 与实际 Cordis / UniGateway 内存调用，不需向外发起请求。旧表回归还需允许本机文件监听。

```sh
pnpm --filter @uni/unidataengine... --filter @uni/engine-host... -r run build
node --test packages/uniengine/test/resourceIndex.test.ts
HOME="$(mktemp -d)" node --test --test-force-exit packages/uniengine/test/typedGraph.test.ts packages/uniengine/test/typedSelection.test.ts \
  packages/uniengine/test/storageSystemTablesAndDbFiles.test.ts packages/uniengine/test/tableCellPointers.test.ts
```

本轮资源索引单独运行 10 项通过。旧表套件在受限环境出现文件监听错误，允许本机监听后断言通过，进程仍未自动退出。使用 Node 的 `--test-force-exit` 在断言结束后退出，合并资源与四组回归共 44 项通过。此结果没有验证旧套件能自行释放所有监听句柄。
