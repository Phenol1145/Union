# 独立工作台 · 资料检索与复习批（UniSearch、UniPapers、UniAnki）

对应实现单：**#130**（`[OPEN-10.f]`） · 独立验收：**#111**（`[R1.10 Review]`） · 依赖：**#126**、**#127**、`@uni/unicards`。

## 1. 目标与边界

在无 VS Code 宿主、无 UniGateway 管理 UI 的独立工作台内，按工作区隔离完成以下连续闭环：

```text
UniSearch（离线本地索引 / 受控 FlowEngine 联网检索）
  └─► UniPapers（合成 PDF 页码阅读 / 原文选区 / 来源血缘 / 幂等批注）
        └─► UniAnki（@uni/unicards 制卡、幂等去重、FSRS-5 复习调度与重启恢复）
              └─► 原文跳回（docId + page + anchor + digest + expectedPath 校验）
```

### 安全与隔离约束

1. **禁止未授权直连旁路**：`UniSearchService.searchWebControlled` 只允许通过注入的 `FlowEngineSearchTransport` 发起联网请求，并强制检查：
   - `#127` 子插件能力策略已授予 `gateway.client`（缺失时返回 `CAPABILITY_DENIED`）；
   - `#126` 业务会话（`WorkbenchBusinessSession`）处于有效状态且持有 `business-session` 令牌与 `network` 权限（未连接/撤权/登出/无权限时返回 `UNAUTHORIZED` / `SESSION_INVALIDATED` / `FORBIDDEN`）；
   - `uniflowengine` 健康状态为 `healthy` 且 `available === true`（离线时返回 `FLOW_ENGINE_OFFLINE`）；
   - 拒绝任何 `bypassFlowEngine`、`directFetch`、`rawFetch`、`fetchFn`、`externalUrl`、`unproxied` 参数（返回 `DIRECT_NETWORK_BYPASS_FORBIDDEN`）；
   - 请求途中发生会话撤权或切换工作区时丢弃过时结果（`SESSION_INVALIDATED` / `WORKSPACE_SWITCHED`）。
2. **离线本地索引可用**：断网、FlowEngine 离线或未授权时，`UniSearchService.searchOffline` 仍可检索工作区本地索引；工作台不连接个人 Zotero、个人 Vault 或系统钥匙串。
3. **来源血缘与幂等性**：
   - `UniPapersService.selectPassage` 生成包含 `(docId, page, anchor, digest, sourcePath, sourceUri)` 的确定性选区血缘（SHA-256）；
   - `UniPapersService.annotateSelection` 与 `UniAnkiService.generateCardFromSelection` 均执行基于内容与来源摘要的幂等去重（含并发调用与重启后再次触发）；
   - 若原文献被移动（`movePaper` / `markPaperMoved`）、删除（`deletePaper`）或页面文本发生篡改，跳回原文献与后续基于旧选区的写入将明确返回 `PAPER_SOURCE_MOVED`、`PAPER_SOURCE_MISSING` 或 `STALE_SOURCE`。
4. **重启恢复与工作区隔离**：所有索引、文献、批注、牌组、卡片、`ReviewLog`、撤销栈与来源血缘按工作区 ID 哈希隔离持久化；重启工作台后使用 `@uni/unicards` 恢复全部 FSRS-5 调度状态（`state`、`due`、`intervalDays`、`stability`、`difficulty`、`reps`）。

## 2. 模块文件清单

- `apps/unimap-desktop/desktop/modules/research/types.ts`：错误码、来源血缘、检索/文献/卡片契约类型。
- `apps/unimap-desktop/desktop/modules/research/store.ts`：按工作区隔离的持久化存储与合成 PDF 演示夹具（无 `node:*` / `vscode` 依赖）。
- `apps/unimap-desktop/desktop/modules/research/unisearch.ts`：`UniSearchService`（离线索引 + 受控 FlowEngine 联网检索 + 采集入库）与 `createUniSearchSubplugin`。
- `apps/unimap-desktop/desktop/modules/research/unipapers.ts`：`UniPapersService`（合成 PDF 页阅读、选区血缘、幂等批注、移动/删除检测与原文跳回校验）与 `createUniPapersSubplugin`。
- `apps/unimap-desktop/desktop/modules/research/unianki.ts`：`UniAnkiService`（集成 `@uni/unicards` FSRS-5、Cloze/Basic 渲染、Anki DSL 过滤、幂等制卡、撤销与跳回原文）与 `createUniAnkiSubplugin`。
- `apps/unimap-desktop/desktop/modules/research/runtime.ts`：`createResearchWorkbenchBatch` 与 `#127` 适配器运行时绑定入口（`createLoaderFactory` / `bindToRuntime`）。
- `apps/unimap-desktop/desktop/modules/research/ResearchWorkbenchPanel.vue`：独立工作台便携视图组件（供 `#133` 统一挂载）。
- `tests/workbenchBatch130.test.ts`：端到端正反例测试套件。

## 3. 复现与验证命令

```sh
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
pnpm --filter @uni/unimap-desktop typecheck
pnpm --filter @uni/unimap-desktop build
pnpm exec vitest run tests/workbenchBatch130.test.ts
pnpm exec vitest run --maxWorkers=3
```

## 4. 限制与回退

- **限制**：当前 Wave 3 交付模块适配器、运行时与便携面板组件；将工作台主导航与全局面板注册表（`DesktopShell.vue`、`panels/registry.ts`）把 `unisearch` 从 `adapter-pending` 切换为统一集成态由 Wave 4 **#133** 承接。PDF 页面当前采用工作区合成文本分页模型验证血缘、锚点与摘要校验，不引入外部二进制 PDF 解析器或联网下载个人文献。
- **回退**：`git revert <commit-sha>`（新增文件位于 `apps/unimap-desktop/desktop/modules/research/`、`tests/workbenchBatch130.test.ts`、`docs/guide/workbench-research.md`，清理浏览器 `localStorage` 中以 `union:workbench:research:v1:` 为前缀的隔离键即可）。
