# Union 2.1 合并 UniMap 与 UniDit 的共享类型编辑会话 (`#85` / `OPEN-3.b`)

要为类型设置默认显示、绑定字段或在单个节点切换公式与表格，请参阅[实体与显示方式](entity-views.md)。

对应 [**#85 (`OPEN-3.b`)**](https://github.com/Phenol1145/Union/issues/85)（母题 [#67](https://github.com/Phenol1145/Union/issues/67)，独立验收 [#73](https://github.com/Phenol1145/Union/issues/73)，衔接 [#81](https://github.com/Phenol1145/Union/issues/81)、[#84](https://github.com/Phenol1145/Union/issues/84)）。

## 1. 架构与宿主服务替代旧扩展 ID 探测

在旧版独立扩展模式下，`vscode-unidit` 与 `vscode-unimap` 分别通过 `vscode.extensions.getExtension('union.unimap')` / `vscode.extensions.getExtension('union.unidit')` 探测对方是否安装。迁移至 Union 2.1 单宿主（`union.union`）后：

1. **零启动 eager 初始化**：打开空窗口时 `unimap` 与 `unidit` 均不加载（`loadCount === 0`、`setupCount === 0`），零监听、零草稿盘探针、零 Webview 创建。
2. **宿主能力发现（`union.capabilities`）**：
   - `vscode-union/src/builtins/unidit.ts` 与 `vscode-union/src/builtins/unimap.ts` 均通过 `api.hostService('union.capabilities').getModule(...)` 判定对方模块在当前工作区的启用与活跃状态。
   - `vscode-unidit/src/extension.ts` 在保留独立扩展测试兼容性的同时，优先读取单宿主 `union.union` 导出的工作区模块开关，不再硬编码依赖旧扩展 ID。
3. **单一共享类型编辑会话（`union.typeEditor` + `union.contextBus` + `union.commands`）**：
   - 无论从 `unimap.editNodeTypes` 还是从 `unidit.types.{edit,create,addSlot,editSlot}` 进入，双方均通过共享命令 `union.sharedTypePanel.openOrFocus` 复用同一个 `unimap.sharedTypeEditor` Webview 面板，重复进入只聚焦/切换选中项而不重复开窗。
   - 目录、选中项（`union.selection`）、未保存草稿（`DraftRecoveryService`）、并发冲突、待修复状态与保存回执均由宿主服务 `SharedTypeEditorService` 统一协调。

## 2. 停用回退与隔离清理

- **停用 UniDit (`setModuleEnabled('unidit', false)`)**：
  - `api.onDispose` 与 `ModuleCapabilityRegistry` 立即清理 `union.unidit` 注册的所有命令、`typeEditor` 订阅、工作区监听与在途操作围栏（`bus.getListenerCount('union.unidit') === 0`、`fence.inflightCountForModule('union.unidit') === 0`）。
  - `unimap.editNodeTypes` 自动切换为显式 `local-fallback` 模式（`providerMode: 'local-fallback'`、`fallbackReason: 'UNIDIT_DISABLED'`），在面板顶部明确展示回退横幅并保留基本类型/槽位编辑与 `.umt` 源码打开（`unimap.openNodeTypesConfig`）。
- **停用 UniMap (`setModuleEnabled('unimap', false)`)**：
  - `unidit` 检测到 `union.unimap` 停用后，不转发 `unimap.editNodeTypes`，而是显式切换为 UniDit 本地回退编辑路径（`fallbackReason: 'UNIMAP_DISABLED'`）。
- **再启用**：重新启用后可恢复共享会话，且按需模块复用同一份加载实例（`loadCount === 1`）。

## 3. 基本值校验、显式空值、独立指针与组合类型往返

`vscode-unidit/src/types/sharedTypeModel.ts` 为双方提供无 `vscode` 耦合的零隐式转换校验与无损往返：

| 字段类型 | 约束标识 | 严格校验规则（零隐式转换） |
| --- | --- | --- |
| 文本 | `text` | 禁止孤立 UTF-16 代理项与 NUL；`"007"`、`"true"` 保持字符串 |
| 整数 | `integer` | 匹配 `/^-?(?:0\|[1-9]\d*)$/` 且为安全整数；拒绝 `"007"`、`"1.5"`、`"true"` |
| 实数 | `number` | 匹配有限小数/科学计数且不发生非零下溢清零；拒绝 `"00.5"`、`NaN`、`Infinity` |
| 布尔 | `boolean` | 仅接受字面量 `"true"` / `"false"`；拒绝 `"1"`、`"0"`、`"yes"` |
| 日期 | `date` | 严格 `YYYY-MM-DD` 有效公历日期，拒绝 `"2026-02-30"`、`"0000-01-01"`；与同名领域类型 `targetType: "date"` 保持独立 |
| 显式空值 | `null` | 仅接受字面量 `"null"`（`valueType: "null"`），与未填缺省项（`hole` / `undefined`）严格区分 |
| 独立指针 | `input.kind === 'ref'` | 支持 `ptr:...`、`vault://`、`unimap://`、`unidataset://` 与已授权实例 `id@revision`；核对目标类型 `targetType` 与 `valueType` 兼容性 |

同时完整保留组合组件（`component`）、提取模板（`template`）、槽位顺序、错误定位（按 `slotIndex` / `role` / `code` 返回字段级错误）以及工作区实例复用。

## 4. 切换文档、刷新、保存失败与恢复草稿安全边界

1. **切换文档与异步围栏**：切换文档（`A -> B -> A`）时，`WebviewOperationFence` 拦截过期文档预览响应（`STALE_DOCUMENT` / `STALE_EPOCH`），同时保持类型编辑器草稿不受影响。
2. **侧栏刷新**：调用 `unidit.types.refresh` 仅刷新目录视图，不覆盖未保存的类型草稿。
3. **保存失败与冲突**：校验失败、保存抛出异常（如 `EACCES` / `SAVE_FAILED`）或修订冲突（`CONFLICT`）均保留本地磁盘草稿与其它文档草稿。
4. **崩溃恢复与版本匹配清理**：异常退出重启后可从宿主恢复目录重新挂接未保存草稿；仅当收到 `status: 'saved'` 且磁盘 `draftVersion` 与本次提交版本一致时才删除草稿（若保存期间有新输入提升 `draftVersion`，新版草稿继续保留）。

## 5. 可复现构建与验证命令

```sh
# 1. 构建工作区包
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 运行 vscode-unidit 编译与单测
(cd vscode-unidit && npm run compile && npm test)

# 3. TypeScript 严格检查
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit
./node_modules/.bin/tsc -p vscode-union/src/services/tsconfig.services.json --noEmit

# 4. 单宿主共享类型编辑会话与内核单测
node --test vscode-union/test/uniditSession.test.mjs vscode-union/test/single-host-kernel.test.mjs

# 5. 构建并校验单宿主 VSIX
node vscode-union/scripts/build-vsix.mjs --json
```

## 6. 已知限制与回退方法

- **已知限制**：`uniditSession.test.mjs` 在 Node 24 下通过 `SingleHostKernel` + 模拟 VS Code 宿主适配器与 `vm.Script` 校验实际编译后的 `builtins/{unimap,unidit}.js`、Webview 脚本及 `DraftRecoveryService` 磁盘恢复；真实桌面 VS Code 窗口点击与网关持久化联调将在下游 `#91`（跨模块双向引用联测）与 `#96`/`#97` 全量候选包中覆盖。
- **回退方法**：在目标分支执行 `git revert <commit-sha>` 即可回退 `vscode-union/src/builtins/{unimap,unidit}.ts`、`vscode-unidit/` 增量改动、`vscode-union/test/uniditSession.test.mjs` 与本文档，恢复至 `#80` 骨架形态。
