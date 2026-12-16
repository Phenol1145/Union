# UniAnki (间隔重复记忆卡)

对标 Anki 的 VSCode 薄客户端扩展（基于原生 Anki 引擎 + FSRS-5）：牌组、笔记、FSRS-5 调度、`.apkg` 导入导出与复习统计全部经
UniEngine Gateway（`POST /rpc` + `WS /ws`）远端存取，宿主零本地业务计算，
配置 `unianki.serverUrl`（自动回落 `unicards.serverUrl` -> `unimap.serverUrl` -> `'auto'`）即可跨机访问同一记忆卡库。

## 功能

- **牌组与队列侧边栏**（ActivityBar → UniAnki）：`Parent::Child` 层级树，
  实时显示 `新 N · 学 L · 复 D`（父牌组自动 rollup 子牌组计数），单击即复习。
- **复习会话**：FSRS-5 四档评分（Again/Hard/Good/Easy + 间隔预览）、
  撤销（Z）、埋藏（B）、暂停（S）、旗帜 0-7、编辑笔记（E）、来源指针跳转；
  Space/Enter 翻面、1-4 评分全键盘操作；Cloze `[空位]` → 翻面高亮揭示。
- **卡片浏览器 + 快速笔记工作室**：Anki 检索 DSL
  （`deck:"Parent::Child"` / `tag:math` / `is:due` / `is:new` / `is:suspended` /
  `is:leech` / `flag:1` / `-否定` / 裸文本）+ 快捷 chips；
  表格列含状态/间隔/稳定性/失误/旗帜；抽屉编辑器支持 Basic /
  Basic (and reversed) / Cloze，`包裹完形填空 {{c1::…}}`（⌘⇧C）助手、
  标签、sourcePointer、正反面实时预览、⌘S 保存。
- **.apkg 原生导入导出与引擎状态**：支持选择 `.apkg` 牌组包导入、将单牌组或全部牌组导出至交付产物区（`productRoot`），以及查看 `anki-native` 引擎版本、FSRS 开关与 `collection.anki2` 路径。
- **学习统计**：今日复习、30 天保留率、总/活跃卡片 KPI +
  近 30 天复习热力图（SVG）+ 状态分布条。
- **跨客户端联动**：监听 `cards` / `anki` 命名空间 WS 广播，其他客户端的变更自动刷新
  树视图与打开的面板。

## 命令

| 命令 | 说明 |
| --- | --- |
| `UniAnki: 开始复习牌组` | 复习选中牌组（树内联按钮 / 单击牌组；命令面板执行则选择牌组，取消 = 复习全部） |
| `UniAnki: 新建牌组` | 名称支持 `Parent::Child` 层级 |
| `UniAnki: 删除牌组` | 连同笔记与卡片一并删除（revlog 历史保留） |
| `UniAnki: 新建记忆卡 / 笔记` | 打开浏览器面板并进入空白编辑器 |
| `UniAnki: 打开卡片浏览器` | 检索 + 管理全部卡片 |
| `UniAnki: 打开编辑模式` | 定位到牌组并直接打开编辑器 |
| `UniAnki: 查看学习统计` | KPI + 热力图 + 分布 |
| `UniAnki: 查看卡片跨模态血缘溯源 (Pointer Lineage)` | 通过 Pointer Kernel 查看卡片来源与血缘 |
| `UniAnki: 导入演示牌组` | 首次使用一键导入演示牌组与样本笔记 |
| `UniAnki: 导入 .apkg 牌组包` | 选择本地 `.apkg` 文件经 `anki.importApkg` 导入 |
| `UniAnki: 导出 .apkg 至交付产物区` | 导出指定牌组或全部牌组为 `.apkg` 至 `productRoot` |
| `UniAnki: 查看 Anki 原生引擎状态` | 查看 `engine`（`anki-native`）、版本、FSRS 状态与集合路径 |
| `UniAnki: 刷新牌组列表` | 重新拉取牌组树 |
| `UniAnki: 重连 UniEngine Server` | 健康探测与重连 |
| `UniAnki: 配置 UniEngine Server 地址` | 显式远端地址或 `auto`（自动发现） |

## 服务端数据布局

卡片库持久化在 Vault 根 `.unimap/cards/` 下（服务端侧）：

```
.unimap/cards/
├── anki/collection.anki2  # Anki 原生数据库（anki-native）
├── decks.json             # 兜底/兼容牌组结构
├── models.json            # 笔记类型（basic / basic-reversed / cloze）
├── notes.json             # 笔记（字段 + 标签 + sourcePointer）
├── cards.json             # 卡片（FSRS 状态机）
├── revlog.jsonl           # 复习日志
└── undo.json              # 撤销栈
```

## 快速开始

1. 启动 UniEngine Server：`uni server start`（或 `node packages/uni-cli/bin/uni.mjs server start --port 47290 --vault <你的 Vault>`）。
2. 在 VSCode 侧边栏打开 UniAnki → 执行「导入演示牌组」或「导入 .apkg 牌组包」。
3. 单击任一牌组开始复习；`Space` 翻面，`1-4` 评分。

## 架构与演进

- 领域内核（FSRS-5 调度 / Cloze 渲染 / 检索 DSL）位于 `packages/unicards`
  （`@uni/unicards`，纯 TypeScript 零原生依赖），服务端原生引擎由 `packages/uniengine` 提供；本扩展仅做展示与交互。
- 服务端 `cards.*` 与 `anki.*` 命名空间由 `packages/uniengine` 的
  `mountThinClientNamespaces` 挂载，随 `vault.switchVault` 自动切换数据目录。
