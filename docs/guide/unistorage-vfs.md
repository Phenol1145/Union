# 用 UniStorage 整理导图、数据表和图谱

**每座资料库只有一棵导图目录。** UniMap 默认打开「全部文件」（`all-files`）。「课程」「研究」等视图负责筛选导图，共享目录、文件名和移出状态。TableDB 和 GraphDB 继续按视图分别整理。

| 操作 | UniMap 导图 | TableDB 和 GraphDB |
| --- | --- | --- |
| 移动或修改显示名 | 所有筛选同步生效 | 只影响当前数据集视图 |
| 移出条目 | 所有导图筛选都隐藏该引用 | 只从当前数据集视图隐藏 |
| 删除自定义视图 | 移除筛选，保留导图目录 | 同时清理该视图的表和图目录 |
| 整理对原件的影响 | 不改磁盘路径和内容 | 不改数据集、镜像、张量或图关系 |

## 整理 UniMap 导图

**新建导图**在「全部文件」列表顶部，导图标题栏右侧也有带加号的纸张图标。右键文件夹可选「在此新建思维导图」。命令面板可搜索 `UniMap: 新建思维导图`。筛选期间请先返回「全部文件」。

例如，原件是 `A/signal.um`。在「课程」筛选中把它拖进「信号与系统」，并改名为「导论.um」。现在「全部文件」显示 `信号与系统/导论.um`。只要它还符合「研究」的条件，在「研究」中也会看到相同的名称和位置。若某个筛选依据旧名称或旧目录查找，条目可能从该筛选中消失。点击树顶的「返回全部文件」即可核对。

1. **选择筛选。** 在 UniStorage 的「逻辑视图」中点击视图旁边的树形图标，或运行命令 **UniMap: 选择 UniStorage 逻辑视图**。可选视图的来源需要包含 Workspace。同一 VS Code 工作区会记住这座资料库的筛选。首次使用或原筛选不可用时打开「全部文件」。
2. **新建。** 在「全部文件」中选择目标位置，新建导图或 Mermaid 流程图。输入文件名即可。筛选期间请先点击「返回全部文件」。新建逻辑文件夹可以直接在筛选中进行，空文件夹也会保留。
3. **移动。** 把条目拖到目标目录，拖到另一张导图上表示移入它所在的目录，拖到树的空白处表示移到根目录。也可以用 `Cmd+X`、`Cmd+V`，Windows 和 Linux 使用 `Ctrl`。按 `Esc` 取消待移动状态。若文件夹含有被筛掉的导图，系统会阻止整夹移动或改名。请回到「全部文件」核对后再操作。
4. **修改显示名称。** 保留文件扩展名，同一目录内不能重名。移动或改名后可点击通知中的「撤销」。切换筛选或目录版本更新后，旧撤销请求会失效。
5. **移出和恢复。** 确认「移出目录」后，磁盘原件仍然保留。点击「恢复已移出的导图…」可把引用放回共享根目录。如果当前筛选找不到它，先返回「全部文件」。只能移除空的逻辑文件夹。

单宿主和资料库服务都需要支持统一目录。UniMap 不再提供「原件列表」入口。连接失败时请检查服务版本并重新连接，目录操作不会回退到移动、改名或删除磁盘文件。

## 整理 TableDB 和 GraphDB

1. 在 UniStorage 的「逻辑视图」中，找到来源包含 Workspace 的视图，点击旁边的数据库图标。也可以在「数据表与图谱」顶部或命令面板运行 **UniStorage: 选择数据表与图谱的逻辑视图**。如果按扩展名筛选，记得包含 `ustd` 和 `usgd`。
2. 第一次打开时，展开 `UniMaterials/tables` 和 `UniMaterials/graphs`。悬停可以核对原件路径。表和图可以放进同一个逻辑文件夹。
3. 例如，在「课程」中把「测量.ustd」和「装置.usgd」拖进「实验一」，再选择「修改显示名称」，把「测量.ustd」改成「第一次测量.ustd」。这个名称只用于「课程」。打开条目仍能看到原件名，编辑保存才会写入数据集。
4. 选择「从逻辑视图移除」可以隐藏引用。在树顶恢复时，条目回到该数据集视图的根目录。需要管理原件或查看系统表时，仍可切换到「原件列表」。

数据集树只收录已登记、有稳定指针且与工作区镜像一致的可编辑表和图。未登记的独立文件、系统表、旧版索引、链接、只读固定引用和内容不一致的镜像不会自动导入或覆盖。遇到缺项，先检查原件列表、视图来源与筛选条件，再核对镜像。

## 文件、引用和保存

导图目录收录 Workspace 中符合条件的普通 `.um`、`.olook`、`.mmd`、`.mermaid` 文件，排除外部挂载、原料库、产物库、链接和只读固定引用。已存在的导图首次登记时按原路径建立目录项。之后以逻辑目录为准。普通 UniStorage 文件查询仍可以按原件记录工作。

| 信息 | 保存位置与用途 |
| --- | --- |
| 视图定义 | `.usv` 和 `storage_views` 保存来源、筛选条件、布局、插件、引用和可写目录 |
| 逻辑目录 | SQLite 的 `storage_vfs_views` 和 `storage_vfs_entries` 保存版本、父目录、显示名和移出状态。导图使用 `all-files`，数据集使用 `datasets:<viewId>` |
| 导图身份 | `storage_vfs_resources` 关联资源 ID、工作区定位键和本机文件身份。迁移后的旧定位键通过 `.unimap/map-objects.json` 映射到物理文件 |
| 导图原件 | 新建时由 `storage.vfs.createMap` 写入 `UniMap/<资源 UUID>.<扩展名>`。用户选择的名称和父目录决定逻辑路径，磁盘上不创建对应的目录层级。旧文件保留原位，除非显式运行下方迁移 |
| 数据集 | 原始指针、资料库数据库及 `UniMaterials/tables/<id>.ustd`、`UniMaterials/graphs/<id>.usgd` 继续管理内容 |

打开导图时，UniMap 核对资料库、目录项和资源 ID。保存时还会核对文件身份和读取时的内容摘要。逻辑移动前打开的编辑器仍能保存。旧编辑器地址缺少资源 ID 时，`storage.vfs.locate` 仅在能确认唯一身份时升级地址。外部工具替换文件、跨设备复制或恢复备份可能改变本机身份。遇到冲突请先另存未保存的修改，再刷新目录并核对原件。

数据集从视图打开后仍绑定原资料库和原始指针，保存时核对内容摘要和镜像。单元格链接 `unidataset://tables/lab#cell=r1:c1` 和图谱链接 `unidataset://graphs/lab` 继续使用原有分类、数据集 ID 和元素 ID。改显示名、换目录或移出视图都不会重写这些链接。

## 按需离线扁平化已有导图

日常使用统一目录无需迁移。只有希望把旧导图原件也集中到 `UniMap/` 时才运行 `scripts/migrate-unimap-flat.py`。**这一步会改变操作系统中的实际路径。** Union 通过映射保留旧的工作区定位键，例如 `A/signal.um`。外部软件、脚本、系统书签和普通文件链接无法使用该映射，需另行核对。请勿用旧版服务打开迁移后的资料库。

### 准备

- 在仓库根目录使用 Node.js 24 和 Python 3.12 或更新版本，确保命令行能找到 `node`。下例使用兼容 POSIX 的 shell。
- 先用新版服务打开 UniMap 的「全部文件」并刷新，确认要迁移的每张导图都已登记。核对旧视图中需要保留的名称和位置，提前整理到「全部文件」。迁移以这棵树为准，旧视图的独立导图目录只保留在迁移记录与备份中。筛选定义和数据集目录保留。
- 工作区根目录必须有真实的 `UniMap/` 目录和 `.unimap/kernels.db`。脚本会扫描整个工作区，包括 `UniMap/` 外的导图。所有候选导图必须与 `all-files` 的登记记录一一对应。仅支持同卷、单一链接的普通文件，文件系统须支持硬链接。身份不符、目标路径冲突或已有对象索引等情况会中止迁移。
- 保存文档，停止使用该工作区的资料库服务、编辑器写入和同步程序。先独立备份整个工作区及数据库。迁移记录目录必须在工作区之外，父目录已存在，记录目录尚未创建。请预留足够空间并保护好记录，其中含有原件副本和数据库。

### 生成并核对计划

将示例路径替换为实际路径。`plan` 只读工作区，并在外部记录目录生成 `plan.json`。

```sh
ROOT='/path/to/Workspace'
JOB='/path/to/backups/unimap-job-01'
SCRIPT='scripts/migrate-unimap-flat.py'
python3 -I -B "$SCRIPT" plan "$ROOT" "$JOB"
```

核对输出中的导图数量和 `plan.json` 中的工作区、旧路径、资源 ID 与目录。每个目标路径由 `UniMap/`、资源 ID 和原扩展名组成。已按该 UUID 登记并存放在目标路径的文件无需再移动。如计划有误，请先排查原因，再换一个全新的记录目录重新生成计划。

### 确认执行并立即验收

只有确认计划正确且所有写入都已停止，才将上一步输出的 `plan` 字段原样填入 `DIGEST`。`--stopped` 是操作者的停写确认，脚本不会代为停止进程。若 `apply` 报错，保持停写并核对错误和备份，先不要启动服务。

```sh
DIGEST='把这里替换为已核对的 SHA-256 摘要（64 个十六进制字符）'
python3 -I -B "$SCRIPT" apply "$ROOT" "$JOB" --stopped --expect "$DIGEST" &&
  python3 -I -B "$SCRIPT" verify "$ROOT" "$JOB"
```

`apply` 会复核计划，在 `$JOB/backup/` 备份 SQLite 数据库和导图原件，校验后才移动文件。它会写入对象索引、保留已有逻辑目录项、补齐 `UniMap/` 下的空目录并清理已搬空的物理子目录。其他类型的文件保留原位。

保持停写，在重新启动服务前运行 `verify`，核对对象索引、文件身份、内容摘要、数据库完整性和逻辑目录。确认通过后再恢复使用。保留整个记录目录。日常备份需要同时保存原件、数据库、对象索引和视图定义，单独复制 `.usv` 无法恢复整理结果。

### 需要撤回时

`rollback` 只用于撤回本次迁移，需保留同一份计划、备份与摘要。保持停写，确认要恢复旧布局后单独执行。

```sh
python3 -I -B "$SCRIPT" rollback "$ROOT" "$JOB" --stopped --expect "$DIGEST"
```

回退前会核对迁移记录、目录和文件。若期间修改过导图、替换过文件或整理过目录，回退可能被拒绝。请保留当前状态及全部备份进行核对，避免强行覆盖修改。`verify` 验证的是迁移后的状态，成功回退后请按旧布局核对。

## 隔离复测

构建 `packages/uniengine` 和单宿主 VSIX 后，在仓库根目录运行以下测试。迁移脚本测试使用合成库。真实编辑器测试使用临时资料库、独立 VS Code 配置和临时测试扩展。

```sh
python3 -I -B scripts/test-map-flatten.py
node --test packages/uniengine/test/storageVfs*.test.ts packages/uniengine/test/storageDatasetVfs.test.ts packages/uniengine/test/storageViews.test.ts packages/uniengine/test/mapObjects.test.ts
node --test vscode-union/test/uniMapLogicalTree.test.mjs vscode-union/test/unimapVaultFs.test.mjs vscode-union/test/uniMapVault.test.mjs
node --test vscode-union/test/uniStorageLogicalTree.test.mjs vscode-union/test/datasetVfsSession.test.mjs
python3 -I -B vscode-union/test/uniStorageViews-vscode-e2e.py /path/to/union.union-2.1.0.vsix
python3 -I -B vscode-union/test/uniMapViews-vscode-e2e.py /path/to/union.union-2.1.0.vsix
python3 -I -B vscode-union/test/uniMapDrag-vscode-e2e.py /path/to/union.union-2.1.0.vsix --original
python3 -I -B vscode-union/test/uniMapDrag-vscode-e2e.py /path/to/union.union-2.1.0.vsix
```

最后两项需要 Python Playwright。保留的 `--original` 参数现在从「全部文件」开始，另一项从已选筛选开始。两项均在临时 VS Code 窗口中执行鼠标拖放，并核对文件内容、修改时间和标识。
