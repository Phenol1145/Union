# 独立动态子插件示例 (`dynamic-hello-view`)

本目录演示一个**在宿主构建之外独立生成**的受限动态子插件包，对应议题 `#92`（`[OPEN-5.a]`）。

## 独立构建（零工作区依赖）

可将本目录完整复制到任意空白临时目录，在副本中直接使用 Node.js 24 构建（无需 `pnpm install`、无需编译 Union 工作台或 VS Code 宿主）：

```sh
node build.mjs
```

构建产物输出至 `dist/`：
- `dist/manifest.json`：包含 `schemaVersion`、`id`、`issuer`、`version`、`hostApiRange`、入口 `sha256`、`assets` 描述符、`requiredPermissions`、`visibleSelection`、`outputTypes` 与 `activationTriggers`。
- `dist/view.js`：纯浏览器 Web API 实现的 `window.mountUnionView(root, input, api)`，不访问 Node、VS Code API、管理令牌或跨视图状态。

## 权限与输入输出边界

- **允许操作**：`view.render`、`selection.emit`、`edit.propose`、`task.observe`、`ui.notify`。
- **可见选区**：仅限 `catalog.v1` 中的 `id` 与 `label`（上限 50 项、256 字符）。
- **输出契约**：`render.v1`、`selection.v1`、`edit.v1`、`notification.v1`。
- **签名目录接入**：可由发行方使用 Ed25519 私钥封入 `@uni/gateway-packages` 兼容的签名目录（`{ publisher, payload, signature }`），通过 `@uni/view-sdk` 的 `verifySignedDynamicCatalog`、`authorizeDynamicPackage` 与 `RestrictedViewBridge` 校验与挂载。
