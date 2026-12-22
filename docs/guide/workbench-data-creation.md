# Union 独立工作台数据与创作模块（#128 · UniStorage / UniData / UniMap / UniDit）

本指南说明 Union 2.1 独立工作台数据与创作批次（Issue **#128**，`OPEN-10.d`，对应验收 **#111**）的架构边界、核心流程与验证方法。

## 1. 模块范围与宿主边界

独立工作台在无 VS Code 扩展宿主、无管理 UI、无开发服务器的条件下运行以下 4 个内置模块（源码位于 `apps/unimap-desktop/desktop/modules/data/`）：

| 模块 | 扩展 ID | 核心职责 | 离线回退与限制 |
| --- | --- | --- | --- |
| **UniStorage** | `union.unistorage` | 张量单元格检索、选区（多行代码 / KaTeX 公式 / 标量）与 `Storage → Abstract → Unique` 导出 | 断开 UniGateway 时检索本地缓存数据集，独立 `.um` 制品可纯离线重开 |
| **UniData** | `union.unidata` | 结构化表格编辑、行列重排（保留 `elementId`）、写回预览、修订冲突拦截与取消保稿 | 离线写入本地状态，通过 `CrossWindowRevisionCoordinator` 防静默覆盖 |
| **UniMap** | `union.unimap` | 导图节点与 `tableView` / `pointerRef` 绑定，区分实时 (`@rev:live`) 与固定 (`@rev:<n>`) 修订指针 | 无 VS Code `tabGroups`，源切片仅工作台内预览 |
| **UniDit** | `union.unidit` | 共享类型会话与七类字段编辑器（`string` / `int` / `real` / `bool` / `date` / `null` / `pointer`） | 断开网关时回退内置 4 套类型模板（`concept`/`argument`/`paper-note`/`task`） |

Wave 4（`#133`）将把本批次与其他 4 个功能批次（`#129–#132`）统一接入 `apps/unimap-desktop/desktop/panels/registry.ts` 与 `DesktopShell.vue`。

## 2. `Storage → Abstract → Unique` 端到端链路

1. **Storage 检索与选区**（`searchStorageCells`）：
   - 按关键词检索张量单元格，支持多行源码（逐字保留 `\r\n` / `\n` 与语言标记）、KaTeX 数学公式（`cellTypes.kind === 'formula'`）与 6 类基本标量（`text`、`integer`、`number`、`boolean`、`date`、`null`）。
   - 每个单元格同时携带实时引用（`@rev:live`）与固定修订引用（`@rev:<n>`）。
2. **Abstract 切片构建**（`buildAbstractSlice`）：
   - 经 `@uni/unidataset/medium`（`readSelectionMedium`）与 `@uni/unidataset/pointer` 校验选区值类型与指针 URI。
   - 禁止在同一实时切片中混用同一张量的不同修订号（否则抛出 `STALE_CELL`）。
3. **Unique 制品编译与降级确认**（`compileUniqueArtifact`）：
   - `.um` 目标采用与 `@uni/unidataengine/product` 完全一致的确定性标识算法（`unique-<sha256(JSON.stringify(root))>`），无损保留多行代码与 KaTeX 公式。
   - `html` / `svg` 静态目标遇到公式单元格时默认抛出 `LOSS_NOT_CONFIRMED`（`formula.source`），需用户显式勾选/传入 `acceptedLosses` 确认后才生成制品。
4. **断源离线重开**（`openUniqueArtifact`）：
   - 断开 UniGateway 连接并清空源张量后，仍可仅凭 `.um` 字节流（及 `OfflineDocumentMirror`）完成 SHA-256 完整性校验与只读重开；篡改制品字节将被 `READBACK_FAILED` 拒绝。

## 3. 实时与固定修订指针（`@rev:live` / `@rev:<n>`）

- **实时指针**（`unidataset://tables/<id>#cell=<row>:<col>&element=<el>@rev:live`）：随源单元格更新自动同步；行列重排时依托稳定 `elementId` 精确跟踪，绝不因元素被替换或删除而静默绑定至其它单元格（`broken`）。
- **固定指针**（`@rev:<n>`）：在导图 `tableView` 与 `OfflineDocumentMirror` 中冻结至指定修订，源数据后续更新至新修订时继续保留原修订快照（`frozen-cached`），需用户显式重绑后才更新修订。

## 4. 写回预览、冲突检测与用户取消

1. 从编辑后的 Unique 制品节点发起写回预览（`prepareWritebackPreview`），绑定 `operationId` 与目标 `baseRevision`。
2. **用户取消**（`cancelWriteback`）：对目标数据集执行 0 次写入，原数据保持不变，并将拟写回草稿保存至 `CrossWindowRevisionCoordinator`（状态为 `unsaved`）。
3. **修订冲突**（`commitWriteback`）：若预览后目标修订已被其它窗口或操作推进，立即拒绝覆盖并抛出 `WritebackConflictError`（`REVISION_CONFLICT`），同时保留冲突草稿（状态为 `conflict`）供用户核对或显式确认覆盖（`overwriteRevision`）。

## 5. UniDit 七类字段编辑与无强制类型转换

`parseTypedFieldInput` 严格校验 7 类字段（拒绝静默类型转换）：

- `string`：非空白 UTF-8 文本（不含 NUL / 孤立代理项）
- `int`：安全整数（拒绝小数、前导零如 `01`）
- `real`：有限实数（拒绝 `NaN` / 非数字文本）
- `bool`：仅接受 `true` / `false`
- `date`：合法 `YYYY-MM-DD` 公历日期（拒绝 `2023-02-29` 等无效日期）
- `null`：严格字面量 `null`（不可留空）
- `pointer`：合法 UniPointer URI（可选 `@rev:live` 或正整数 `@rev:<n>`）

## 6. 复现与自证命令

```sh
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
pnpm --filter @uni/unimap-desktop typecheck && pnpm --filter @uni/unimap-desktop build
pnpm exec vitest run tests/workbenchBatch128.test.ts
pnpm exec vitest run --maxWorkers=3
```
