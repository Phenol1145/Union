# 算法题库

[图对象](abstract-graph.md) · [有序张量](ordered-tensors.md) · [共享类型的多种显示](entity-views.md) · [UniMap 查询节点](query-nodes.md)

从站点题单开始时，先决定两条收录是否确实对应同一题。示例将 [Codeforces 4A](https://codeforces.com/problemset/problem/4/A) 和[洛谷 CF4A](https://www.luogu.com.cn/problem/CF4A) 显式关联到 Watermelon，再加入 [LeetCode 1](https://leetcode.com/problems/two-sum/) 的 Two Sum。跨站共两题，按站点查有三条收录。示例只包含题号、题名、链接等元数据。分类和练习记录用于演示。

## 题目与收录

| 共享类型 | 如何标识 | 记录内容 |
|---|---|---|
| `AlgorithmProblem` | 工作区内稳定的题目 ID | 标题、可选的题意和输入输出、约束、多条主题引用、可选的原题引用 |
| `Topic` | 主题 ID | 可复用的主题名 |
| `Listing` | 收录 ID，另要求站点与站内题号的组合唯一 | 题目引用、原题 URL、本站难度与赛事 |
| `Progress` | 账号 ID 与收录 ID 的组合 | 练习状态、待复习标记和可选笔记 |
| `Submission` | 工作区内唯一的提交 ID | 账号、收录、时间、评测结果、可选的语言和源码引用 |

站内题号保留字符串及前导零。标题和题号相同都不足以合并两道题。若约束变化影响解法，给变式分配新 ID，并通过 `variantOf` 引用原题。导入前由数据提供方确认同题关系。更改标题不改变身份。已有收录禁止改绑题目或更换站内身份，已有提交禁止改绑账号、收录和时间。

## 在 UniStorage 查看题库

在「全部文件」中展开「算法题库」，或者从原件列表的图谱和表格分类进入。选择题目关系图后，可按站点、题号、标题、分类或分组查题。选中一行可查看这道题关联的主题和站点收录。其余三个入口按主题、站内难度和赛事分别浏览张量中的元素。同一题有多个主题或多条收录时，索引行数可能超过题数。

四个入口是当前资料库的只读视图。它们不占用物理文件路径，也不加入自定义筛选目录。题目来自当前图修订，只有与该修订一致的已发布张量才会出现在目录中。个人进度、提交、笔记和源码不会随视图公开。

扩展可通过 `algorithm.datasets` 读取目录，或在 `dataset.list` 与「全部文件」的 `storage.vfs.list` 数据集投影中指定 `includeVirtual: true`。将所选条目的 `id`、目录的 `vaultScope` 和 `revision` 分别作为 `id`、`expectedVaultScope` 和 `expectedRevision` 传给 `algorithm.dataset`，附带从 0 开始的 `offset` 和 1 至 100 的 `limit`。切换资料库或版本后需重新读取目录。

## 批量导入公开题录

在工作区构建完成后，使用 Node 24 运行离线导入器。命令行只创建新目录，所有输入都来自本地 JSON 文件。每个文件是一个数组，每行描述一条站点收录，可同时传入多份文件。

```sh
node scripts/workflow/algorithm-import.mjs ./new-vault ./rows.json
```

```json
[
  {
    "site": "codeforces",
    "externalId": "4A",
    "title": "Watermelon",
    "url": "https://codeforces.com/problemset/problem/4/A",
    "contest": "4",
    "difficulty": 800,
    "topics": [{"id": "codeforces:math", "name": "math"}]
  }
]
```

| 站点 | 题号与来源 | 查询示例 |
| --- | --- | --- |
| `codeforces` | [官方题单](https://codeforces.com/apiHelp/methods#problemset.problems)的赛事号和原始索引拼接。保留数字索引的前导零，另填 `contest` | 数值难度 `800`，主题 `codeforces:math` |
| `leetcode` | 英文站展示题号和原题链接。导入前应校对同一份目录的题号、链接和版本 | 文本难度 `Easy`，主题 `leetcode:array` |
| `luogu` | [洛谷导出说明](https://docs.lgapi.cn/open/judge/)中的主站题号，或单独核对的 CF 镜像号 | 文本难度 `入门`，主题 `luogu:1` |

站点题号必须是字符串，主题 ID 使用对应站点前缀。导入器只接受公开元数据，题面、解答和账号字段会使整批输入被拒绝。遇到重复的站内身份或相互矛盾的归属时会停止。只有明确的洛谷 CF 镜像题号使用对应 Codeforces 题目的身份。先核对镜像来源，不要按名称猜测镜像。主题挂在共享题目上，难度和赛事挂在具体收录上。

对已获授权的现有库，可由本地受信任宿主调用 [`importRows(db, workspace, rows, expectedRevision)`](../../scripts/workflow/algorithm-import.mjs)。`workspace` 使用引擎实际的资料库根路径。先备份并核对目标与修订号。增量导入保留已有 ID、标题、题面、非缺省难度、赛事、笔记和提交历史，只添加缺失的字段、主题关联与收录。图修订与三个公共张量在同一事务内提交。相同输入重放不增加修订号。个人进度索引由有权访问该账号的宿主另行重建。

打开[查询节点](query-nodes.md)时，资料库服务按当前图修订建立公共查询索引。同一资料库的后续筛选会复用索引，切换工作区或提交新修订后重新构建。节点可点击「刷新」读取最新结果。

## 一次写入与查询

构建工作区后，使用 Node 24 运行离线示例。它只打开内存 SQLite，向标准输出写入样例快照、查询结果和四个张量。

```sh
node scripts/workflow/algorithm-catalog.mjs
```

宿主可以在具备访问权限的工作区使用以下接口。`db` 是当前工作区的 DbKernel，`patch` 是包含一个或多个集合的普通数据对象。字段格式见[类型定义](../../packages/uniengine/src/algorithms/model.ts)和[三站样例](../../scripts/workflow/algorithm-catalog.mjs)。

```js
import { AlgorithmCatalog, AlgorithmTensorStore } from '@uni/unidataengine/algorithms'

const catalog = new AlgorithmCatalog(db, workspace)
const tensors = new AlgorithmTensorStore(db, workspace, authorizedAccountId)
const saved = catalog.apply(patch, expectedRevision)
const { query } = tensors.rebuild(saved.revision)
const common = query({ allTopicIds: ['math', 'parity'] })
const review = query({ site: 'codeforces', state: 'accepted', review: true })
```

- 首次写入以 0 为预期修订，后续使用编辑开始时的修订。`apply` 按身份整条新增或替换，修改记录要带回希望保留的可选字段，例如笔记。省略整个集合或其他身份会保留旧值。相同输入重放不会新增修订。当前接口不删除记录。
- 提交前检查字段、引用目标、变式环、标识、时间、URL 和难度。图记录与版本清单在同一事务发布，历史快照可通过 `catalog.read(revision)` 重读。过期写入会得到 `STALE_HEAD`。
- 先在同一收录上取条件交集，再按题目 ID 去重。结果保留匹配的 `listingIds`。难度数值和字符串分别保存，按具体难度或赛事查找时指定站点。缺少进度记录为 `unknown`，只在明确标记后才算 `unattempted`。提交历史和当前进度分别更新。
- `catalog.read()` 包含全部账号的记录，仅供受信任的宿主使用。宿主负责核验操作、工作区与账号权限，并限制图对象及单元格的读取范围。匿名索引仅包含公共信息。账号筛选本身不承担鉴权。不得直接将全量快照暴露给客户端。

## 可重建的多维索引

| 视图 | 稀疏张量的轴 | 每一项指向 |
|---|---|---|
| `topic` | 站点 × 主题 × 收录 | 题目修订 |
| `difficulty` | 站点 × 站内难度 × 收录 | 收录修订 |
| `contest` | 站点 × 赛事 × 收录 | 收录修订 |
| `progress` | 状态 × 待复习 × 收录，每账号一份 | 收录修订 |

`rebuild` 从一个固定的正数图修订完整生成索引，在同一事务中写入独立的 `algorithm_tensor_versions` 表。索引使用现有 `OrderedTensor` 格式，保留稳定的元素 ID。它们不占用可编辑 TableDB 表的名称和位置。当前查询用内存倒排表，持久化的四组张量支持重开后切片与引用解析。宿主也可以用 `buildAlgorithmIndex(snapshot, accountId)` 临时查询。

`tensors.read('topic')` 只读取当前图修订。新图已经提交、索引尚未更新或生成失败时，实时引用暂不可用。修复后可以重新构建。指定修订的历史引用仍可读取。将 `tensors.resolve` 作为图服务的单元格读取函数，配合宿主授权后，可由 `abstract.graph.followCell` 回到具体题目。

## 类型、证明与接入范围

`@uni/unidataengine/algorithms` 导出有依赖顺序的 `algorithmTemplates`。测试在临时库中逐个通过共享编辑器保存，重开后核对 `.umt`、`.ud`、引用目标和实例值。算法题支持摘要、详情表格和题意 Markdown。当前版本不自动向用户库注册模板，也不自动采集网站、绑定真实账号或改写 UniMap 的查询节点。

[Lean 模型](../../packages/type-kernel/Union/AlgorithmProblem.lean)在一个工作区快照内证明了更新后的进度可读回、其他账号和其他收录的进度保持不变、跨站进度隔离，以及题目投影精确且无重复。跨站结论以每个收录 ID 唯一归属一个站点为前提。六项定理编译时检查公理依赖。运行时格式校验和 TypeScript 实现由测试覆盖，尚未证明实现与模型等价。

```sh
node --test packages/uniengine/test/algorithm*.test.ts scripts/workflow/algorithm-*.test.mjs packages/type-kernel/test/algorithmProblem.test.ts
```
