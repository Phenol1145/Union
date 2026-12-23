# Union 独立工作台扩展场景、18 模块能力矩阵与备份边界

> 对应议题：#266（Parent #258，Review #273）  
> 适用对象：`apps/unimap-desktop` 独立桌面/浏览器工作台（`union.local-workspace.v1`）

本文档以 `apps/unimap-desktop` 实际代码为唯一事实来源，诚实记录 **18 个模块在独立工作台中的真实可用能力、与 VS Code 宿主的差异、未验证/不支持边界**，以及 **32 MiB 明文工作区备份、协同冲突防护、手动交接与恢复取消** 的安全契约。

---

## 1. 18 模块能力与 VS Code 差异矩阵

代码真源：[`apps/unimap-desktop/desktop/shell/moduleParity.ts`](../../apps/unimap-desktop/desktop/shell/moduleParity.ts)、[`apps/unimap-desktop/desktop/shell/modules.ts`](../../apps/unimap-desktop/desktop/shell/modules.ts)、[`apps/unimap-desktop/desktop/adapters/catalog.ts`](../../apps/unimap-desktop/desktop/adapters/catalog.ts)。

| 模块 | 批次 | 离线模式 | 独立工作台已验证真实能力 | 与 VS Code 宿主差异 | 未验证 / 不支持能力（诚实声明） | 纳入 32 MiB 备份 |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **`unimap`** (`union.unimap`) | `data` | 本地 + 网关同步 | IndexedDB (`OneLookDB`) 导图/流程图/Mermaid 读写重开；File System Access API 本机 `.um` 根节点协同编辑、冲突拦截与手动导出草稿；节点绑定表格与 Revision Pointer | 无编辑器分栏组、无 OS 静态扩展名关联、无任意磁盘扫描 | 不支持 OS 双击 `.um`/`.olook` 启动；本机 `.um` 协同仅原地替换根节点 `text`，不含全图增量合并或多人 CRDT | **是** |
| **`unikeys`** (`union.unikeys`) | `editors` | 完全本地 | `arrows` / `jk` / `off` 三态导航、状态机序列校验；IME/输入框/textarea/表格编辑态/终端防劫持仲裁；配置静态安全分析 | 不接管 VS Code `keybindings.json` 或原生 `when` 上下文 | 不修改浏览器或宿主全局快捷键；配置不写入工作区备份 | 否 |
| **`unidit`** (`union.unidit`) | `data` | 本地 + 网关同步 | 4 种基本类型字段编辑、往返解析校验与 `@rev` 递增；Revision Pointer URI 校验；按工作区隔离持久化 | 无编辑器分栏组、不加载 VS Code TextMate 语法引擎 | 离线不执行远端 Sidecar Cluster 传播与多文件源码重构 | **是** |
| **`unistorage`** (`union.unistorage`) | `data` | 本地 + 网关同步 | 按工作区隔离的单元格检索、Abstract 切片构建、Unique 制品编译与离线重开；写回预览/取消/冲突校验；连网关后支持 Pointer 面板同步 | 无任意磁盘目录扫描与 OS 文件监听 | 离线不可执行远端 Pointer Kernel Cypher/SQL 查询 | **是** |
| **`unioffice`** (`union.unioffice`) | `editors` | 本地 + 网关同步 | 本地解析预览 DOCX/XLSX/PPTX/PDF/MD/CSV/UDOC 结构；文本编辑与离线重开；有损导出（MD/TXT/CSV/JSON/UDOC/HTML）显式二次确认 | 无 OS 自定义编辑器绑定与任意磁盘回写 | 离线无 LibreOffice/原生 Office 忠实排版渲染，不支持二进制 DOCX/XLSX/PPTX 原地回写；模块缓存不入备份 | 否 |
| **`unimanager`** (`union.unimanager`) | `compute` | 执行需网关 | 离线只读展示缓存任务、里程碑与历史；连网关并授权后执行 PRO 建单、状态流转与幂等 `operationId` 对账；冲突保留草稿 | 禁止访问 OS 钥匙串 (`SecretStorage`)、无编辑器分栏组 | 离线禁止创建或修改任务/里程碑；禁止探测管理员凭据；不入工作区备份 | 否 |
| **`unidesign`** (`union.unidesign`) | `editors` | 完全本地 | 受控 SVG 清洗解析与基础矢量图元网格编辑；SHA-256 溯源摘要与离线重开；导出 SVG/JSON/TXT 及有损确认 | 无 OS 自定义编辑器与任意磁盘直接覆写 | 仅通过浏览器下载导出；主动剥离危险 SVG 脚本/滤镜；画板缓存不入备份 | 否 |
| **`unipapers`** (`union.unipapers`) | `research` | 本地 + 网关同步 | 独立文献摘录工作区离线新建、编辑、保存与重开；页码/字符选区锚点、批注并与 UniAnki 制卡溯源跳回 | 无编辑器分栏组与任意本机 PDF 目录扫描 | 离线无法调用 Quote 解析在线 DOI/arXiv 或拉取远程 PDF；未验证完整 PDF.js 二进制批注回写 | **是** |
| **`unianki`** (`union.unianki`) | `research` | 本地 + 网关同步 | 基于 `@uni/unicards` FSRS-5 本地牌组、幂等摘录制卡（Basic/Cloze）、复习评分、撤销快照与原文页码跳回；连网关看 Cards 面板 | 无本机磁盘直接读写 | 未验证 `.apkg` 二进制导入导出与 AnkiConnect 同步；卡片存于 research 模块缓存，不入 32 MiB 备份 | 否 |
| **`unilab`** (`union.unilab`) | `compute` | 执行需网关 | 离线只读预览固定修订代码格；连网关后按固定修订提交 UniFlowEngine 执行并按 `operationId` 跨重开对账与取消 | 无本机交互式终端 (`createTerminal`)、无 TextMate 语法引擎 | 禁止前端执行本机 shell/Python；离线禁用提交按钮；任务记录不入备份 | 否 |
| **`unisearch`** (`union.unisearch`) | `research` | 本地 + 网关同步 | 离线检索当前工作区文献摘录与合成页；连网关后经受控 FlowEngine 检索并记录审计；拦截 `directFetch`/`bypassFlowEngine` 旁路参数 | 无磁盘全文扫描与本机终端 | 离线禁止浏览器直连外网抓取；索引缓存与审计日志不入备份 | 否 |
| **`uniagents`** (`union.uniagents`) | `agents` | 本地 + 网关同步 | 本地协调器展示 Agent 类型声明、Tokens 遥测与脱敏记忆计数；显式 `grantId` 授权下派发受控任务；连网关看 Agents 遥测面板 | 禁止访问 OS 钥匙串与本机终端 | 不直接持有外部 LLM API Key，不启动本机子进程 Agent；离线仅为本地受控模拟协调器；严禁导出至备份 | 否 |
| **`unimcp`** (`union.unimcp`) | `agents` | 执行需网关 | MCP 工具策略查看（只读/命名空间白名单/禁用表）、JSON-RPC 协议分发、显式授权校验与撤权即时阻断 | 禁止访问 OS 钥匙串与本机终端 | 前端不支持拉起本机 stdio MCP 服务器子进程；离线不触发外部工具副作用；不入备份 | 否 |
| **`unichem`** (`union.unichem`) | `editors` | 完全本地 | CIF/XYZ/VASP 懒加载解析预览（含 SrTiO3 等样本）；2-4 原子增量几何测量（键长/最小镜像/键角/二面角）与退化保护；遮挡安全选点 | 无 OS 静态自定义编辑器关联与直接写回磁盘 | 当前为 2D 投影 SVG 画布，未验证 WebGL 重型轨迹或量子化学求解；不入备份 | 否 |
| **`unidata`** (`union.unidata`) | `data` | 本地 + 网关同步 | 独立表格工作区离线新建/编辑/重开（不强建导图）；代码/公式多态单元格、行列重排稳定引用与过时控制器冲突拦截 | 无 OS 自定义编辑器与本机大文件流式挂载 | 不支持本机任意路径 CSV/Parquet 流式直读；离线不同步远端 Vault 修订 | **是** |
| **`uniidentity`** (`union.uniidentity`) | `agents` | 完全本地 | 浏览、排序、组合版本化身份片段 (`SYSTEM.md`/`SOUL.md`/`WORLD.md`) 并计算摘要与 Token 估算；零启动钥匙串探测；选身份绝不自动授工具权 | 禁止访问 OS 钥匙串 (`SecretStorage`) | 禁止读写系统凭据或同步远端 OAuth Token；不入备份 | 否 |
| **`uniskills`** (`union.uniskills`) | `agents` | 本地 + 网关同步 | 本地解析版本化 `SKILL.md` Frontmatter、排序与浏览；显式 `grantId` 授权调用与撤权阻断 | 禁止访问 OS 钥匙串与扫描任意本机磁盘 | 无法扫描本机 `~/.agents/skills` 目录或执行本地 shell 脚本；不入备份 | 否 |
| **`unitime`** (`union.unitime`) | `compute` | 本地 + 网关同步 | 自由/计划分段计时器启动、暂停、结算与离线历史；跨窗口 `settlementId` 单次结算幂等保护；连网关对账 | 无 TextMate `unitime-json` 语法引擎与编辑器分栏组 | 浏览器休眠/关闭标签页后无 OS 常驻守护提醒；计时历史存于 compute 缓存，不入备份 | 否 |

---

## 2. 明文 32 MiB 备份范围与排除边界

代码真源：[`apps/unimap-desktop/desktop/shell/workspaceBackup.ts`](../../apps/unimap-desktop/desktop/shell/workspaceBackup.ts)（`WORKSPACE_BACKUP_BOUNDARY` / `backupLimit = 32 * 1024 * 1024`）。

### 2.1 格式与上限声明
- **格式标识**：`union.local-workspace.v1`
- **编码与加密**：**明文 JSON**（`encoding: 'plaintext-json'`，`encrypted: false`），附带全量 `payload` 的 SHA-256 完整性摘要 `digest`。明文文件不包含加密层，请妥善保管并仅导入可信文件。
- **体积上限**：**严格上限 32 MiB（33,554,432 字节）**。
  - **导出前拦截**：序列化后若 `archive.size > 32 MiB`，立即抛出 `BACKUP_SIZE_EXCEEDED` 并拒绝返回/下载，不写出任何半截备份文件。
  - **导入前拦截**：`parseBackup` 与前端文件选择均在 JSON 解析前检查字节大小，超限立即拒绝。

### 2.2 包含与排除清单

| 类别 | 状态 | 具体数据项 | 校验与保护机制 |
| :--- | :---: | :--- | :--- |
| 已保存导图/流程图/代码切片/图数据/文献 | **包含** | IndexedDB `OneLookDB`（或 `OneLookDB:<ws>`）的 `documents`、`datasets`、`graphs`、`codeSlices`、`literature` | 严格白名单字段校验、ID 去重、图边与张量/表格引用完整性校验 |
| 已保存的数据批表格与类型记录 | **包含** | `localStorage` 中当前工作区对应的 `table` 与 `type` 槽位 | 逐字段往返解析 (`parseTypedFieldInput`) 与 `tensorBinding` 校验 |
| 未提交草稿 (`drafts`) | **排除** | `union:workbench:draft:*`、内存中的 `CoeditFile` 草稿、未保存表单输入 | 导出函数不读取草稿键；导入 Schema 拒绝额外顶层字段 |
| 活跃会话与界面状态 (`active-sessions`) | **排除** | `union:workbench:session:v1`、打开的标签页、抽屉/主题状态、`sessionStorage` | 导出完全不读会话存储；恢复时作为新副本注册 |
| 鉴权与凭据 (`auth-and-credentials`) | **排除** | `gatewayToken`、`gatewayUrl`、Bearer Token、Cookie、私钥、授权记录、`process.env` | 导出不接触任何鉴权源；`validateTree` 递归阻断任何含 `token`/`password`/`credential`/`secret`/`apiKey`/`authorization`/`authHeader`/`bearer`/`cookie`/`gatewayUrl`/`connectionString`/`privateKey`/`grants` 等键名的对象（即使重算摘要也会被拒） |
| 其他工作区与模块缓存 (`other-module-caches`) | **排除** | 非当前工作区数据，以及 `unioffice`/`unidesign`/`unianki`/`unisearch`/`unilab`/`unitime`/`unimanager`/`agents` 独立模块缓存 | 仅读取当前本地工作区的 5 张 IndexedDB 表与 2 个数据批槽位 |

---

## 3. 协同冲突、过时副本、手动交接与恢复取消规则

代码真源：[`apps/unimap-desktop/desktop/shell/coeditFile.ts`](../../apps/unimap-desktop/desktop/shell/coeditFile.ts)、[`apps/unimap-desktop/desktop/shell/workspaceBackup.ts`](../../apps/unimap-desktop/desktop/shell/workspaceBackup.ts)。

1. **目录/工作区重开**：
   - 重新打开已保存工作区时，会话标签页 (`union:workbench:session:v1`)、IndexedDB 文档与按工作区隔离的数据批表格/类型槽位完整恢复，不丢失已保存数据，也不跨工作区串写。
2. **过时副本与并发修改冲突拒绝（绝不静默覆盖）**：
   - `openMap` 记录基线的 `source`、`size`、`lastModified`（mtime）与 SHA-256 `digest`。
   - `saveMap` 在写入前（`pre-write`）、暂存提交前（`pre-commit`）与写入后（`post-write`）三阶段比对底层文件；只要外部修改了内容、大小、摘要或 `lastModified`，立即抛出 `MapConflict`（`code: 'REVISION_CONFLICT'`，附带 `diagnostic`）并调用 `stream.abort()`，外部文件保持原样。
   - UniData 表格控制器同样拒绝过时实例写入（抛出冲突错误）。
3. **手动交接（Manual Handoff）**：
   - 发生冲突或需要人工移交时，通过 `createHandoffDraft` / 界面「导出草稿副本」生成独立的 `<name>-draft.um` 明文副本（含 `content`、`size`、`digest`、`baseDigest`），全程不调用原文件句柄的 `createWritable`，确保原文件字节零改动。
4. **恢复取消（Restore Cancellation）**：
   - 预览备份阶段（`parseBackup`）不向 IndexedDB 或 `localStorage` 写入任何字节；点击取消后零写入。
   - `importWorkspace(copy, session, { signal })` 支持 `AbortSignal`：预先中止立即抛出 `BACKUP_RESTORE_CANCELLED`（零写入）；提交前中止则自动清理已写入的槽位键并删除新建的临时数据库，确保原工作区目录与会话数据**字节完全一致**。
   - 正常恢复也始终创建「`原名 · 副本`」新工作区，永不覆盖原工作区。

---

## 4. 可复现验证命令

在仓库根目录或工作树根目录执行：

```bash
# 1. 构建工作台所需的 monorepo 内部包依赖（首次在全新 worktree 中运行）
pnpm --filter @uni/unicards --filter @uni/subplugin-sdk... --filter @uni/uni-mcp... --filter @uni/uniagents... --filter @uni/uniengine... build

# 2. 运行全部独立工作台单元测试（含本次新增的 extendedBackupBoundaries.test.ts）
cd apps/unimap-desktop && npx vitest run

# 3. 运行 TypeScript / Vue 类型检查与生产构建
cd ../..
pnpm --filter @uni/unimap-desktop run typecheck
pnpm --filter @uni/unimap-desktop run build
```

---

## 5. 已知限制

1. **备份为明文 JSON**：`union.local-workspace.v1` 不提供静态加密，仅依赖 SHA-256 摘要校验完整性与严格字段/密钥黑名单防凭据误入。
2. **仅覆盖核心本地持久化数据**：其余模块缓存（如 `unianki` 复习日志、`unioffice`/`unidesign` 草稿缓存、`unitime` 计时历史）需各自同步至 UniGateway 或单独导出，不在 32 MiB 本地工作区备份内。
3. **本机 `.um` 协同范围**：依赖支持 File System Access API 的浏览器环境，且原地写回仅限根节点 `text` 字段；复杂结构改动应通过手动导出草稿副本并在 VS Code 中合并。
4. **无原生磁盘/钥匙串/终端**：独立工作台在浏览器沙箱边界内运行，所有需要 OS 钥匙串、本机终端或受控计算执行的能力必须经 UniGateway 鉴权后执行。

---

## 6. 回滚步骤

如需回退本次工作台扩展边界加固与文档变更：

```bash
# 查看本次提交 SHA
git log -n 1 --oneline

# 安全生成反向提交（不重写历史）
git revert <commit-sha>

# 重新验证工作台测试与构建
cd apps/unimap-desktop && npx vitest run
pnpm --filter @uni/unimap-desktop run typecheck && pnpm --filter @uni/unimap-desktop run build
```
