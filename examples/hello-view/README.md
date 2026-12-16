# 独立筛选视图

将本目录复制到任意空目录，在副本中使用 Node.js 24 执行 `node build.mjs`。无需安装依赖或编译工作台。构建输出为 `dist/manifest.json` 和 `dist/view.js`。构建工具计算摘要，浏览器入口只使用 Web API。

1. 在 `manifest.json` 填写唯一插件 ID、版本及所需权限。
2. 在 `src/view.js` 实现同步的 `window.mountUnionView(root, input, api)`，返回清理函数。例子通过 `textContent` 展示标签，使用 `api.select(id)` 上报选择，使用 `api.observeTask(listener)` 订阅任务状态。
3. 将两个构建产物交给宿主管理员核准。宿主负责提供经过筛选的候选列表和单一任务的观察接口。卸载后任务继续运行。

示例是供宿主挂载的普通 JS 脚本。集成示例与 Chromium 测试见 Union 仓库中的 [视图 SDK](../../packages/view-sdk/README.md)。
