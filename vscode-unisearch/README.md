# UniSearch

UniSearch 是 Uni- 家族的编辑器内研究浏览器与 Agent 检索观察薄客户端扩展。

## 功能概览

- **侧边栏 (`unisearch.sidebar`)**：一键打开研究浏览器、快捷检索输入框、实时 Agent 检索动态（最新 5 条）以及书签速览。
- **研究浏览 (`unisearch.openBrowser`)**：多标签页研究浏览、地址/检索一体输入框、卡片式搜索结果、安全 Reader 视图、可折叠页面链接抽屉、书签收藏以及一键剪藏到 Materials。
- **Agent 检索观察 (`unisearch.openObserver`)**：实时监听 UniEngine Gateway `search` 事件流，支持按 `仅 Agent` / `全部` / `仅用户` 筛选，点击任意事件可在右侧检视器查看详情并在浏览器标签页中直接复现打开。

## 架构说明

所有搜索、网页抓取、标签页、书签、事件流与剪藏逻辑均通过 `@uni/gateway-client` 经由 UniEngine Server `search` 命名空间完成；当服务端离线时自动降级展示离线状态。
