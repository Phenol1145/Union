# UniFlowEngine 联网边界

`createNetworkPlugin({providers,timeoutMs,maxBytes})` 仅安装在 UniFlowEngine。网关批准 `networkManifest`，为指定用户、工作区和任务授权 `flow.network.request.v1` 的 `network` 权限。受管进程的 `createPlugins` 接受 `options.network`。数据端用公开的路由映射创建 `createFlowTransport`，注入 `webPolicy.transport`。每次传输独立打开同一身份的短期工作会话，取消时关闭该会话。

```js
const routes = { catalog: {origin:'https://example.invalid', prefix:'/catalog/'} }
const scope = { userId:'operator', workspaceId:'docs', taskId:'review' }
const network = {
  providers:{catalog:{...routes.catalog,...scope,methods:['GET'],headers:executorHeaders}},
  timeoutMs:5000,maxBytes:1024*1024,
}
// 在执行端装配 createNetworkPlugin(network)，只把 routes 交给数据端。
const transport = createFlowTransport({routes,open:()=>gateway.open({...scope,entry:'workflow'})})
```

部署者只允许可信、已审核的具体来源。每个项目需显式指定来源和路径前缀，检索 API 与用户选中的页面若属于不同站点，需分别批准。默认只允许 GET，按需增加 POST 或 PATCH。只允许 HTTPS 或显式的回环 HTTP。最多三次同源、同范围的 GET 重定向，写操作不自动重试或跟随重定向。响应有时限和字节上限，忽略 Set-Cookie 等响应头，拒绝直接反射凭据的内容。认证头只在执行端配置，业务端的认证头不会转交。凭据不能拼进 URL、请求正文、项目配置或日志。来源白名单不代替系统出口管控，部署者还需限制目标 DNS 与可达网络。内置传输完整缓冲后返回，流式模型的分段回调会延后。

| 业务入口 | 提供者与授权 | 未部署时 |
| --- | --- | --- |
| UniSearch query、fetch、capture | SearXNG 搜索路径、DuckDuckGo HTML 路径和获准页面分别授权 GET | searchStored、readStored 仍可使用 |
| UniPapers、UniQuote、素材采集 | Crossref、arXiv、获准素材来源、Zotero Local API 分别授权 GET | 已存材料和本地导入保持可用，前端不直连 |
| UniManager Plane、UniDesign Penpot | 工作区和 API 前缀分别授权，写入需另开 POST 或 PATCH，出站密钥由执行端注入 | 本地项目和设计保留。入站 webhook 仍由原验证器验签 |
| 代理模型、DSH 模型探测 | 模型端点 POST、模型清单 GET，受 WebKernel 传输约束 | 无显式网络传输时拒绝。未让外部 DSH 或第三方 CLI 代发请求 |
| CDP | 原生启动与 WebSocket 回退关闭。仅接受显式宿主适配器，未部署浏览器提供者 | 内嵌浏览器不可用，仍可使用页面解析 |
| UniGateway | 独立发行下载、受管健康探测、客户端 RPC、WebSocket 与本地工作台通信 | 仅管理与宿主间通信，不暴露网页代理 |

在获准结果中选中 URL 后，用 `search.capture({eventId,url})` 登记。数据库按 URL 唯一，Markdown 投影路径取 URL 摘要。再次获取之前的成功页面不覆盖快照。查询 `search.searchStored({query})` 和 `search.readStored({url})` 只读本地 SQLite。浏览器显式打开外部链接及用户自行启动的第三方程序属于用户操作，宿主不会用它们绕开没有授权的采集接口。旧版配置中的密钥未迁移，更新配置时会丢弃 Plane 和 Penpot 的旧出站密钥字段。

复验命令为 `node --test packages/uniflowengine/test/network.test.mjs`。用合成 HTTP 服务检查范围、重定向、超时、取消、响应上限和凭据反射。最后一项禁用主进程 fetch，通过受管子进程完成查询、页面获取和合成文献 API 探测，再停掉该子进程确认没有直接外连。
