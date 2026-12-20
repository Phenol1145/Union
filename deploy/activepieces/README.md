# 用 Activepieces 社区版读一条 Union 合成任务

[#10](https://github.com/Phenol1145/Union/issues/10) 验证 Webhook → HTTP → 返回响应。运行时无需 VS Code 或前端插件。默认环境只允许工作进程通过示例接口读取临时项目，不挂载主机 Vault，也不需要网关令牌。

## 双向试点

[摄入与生产](../../docs/guide/workflow-pilot.md) 用单独的启动脚本、工作台和临时数据库。试点只向编排服务传递短期任务编号。下述合成任务示例仍保留原有的独立验证路径。

## 一次性复验

使用 Node.js 24、pnpm 11 和支持 `docker compose up --wait` 的 Docker Compose。首次运行需要联网拉取镜像、同步组件目录和安装官方组件。在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter '@uni/uniengine...' --filter @uni/gateway-client -r run build
node deploy/activepieces/smoke.mjs
```

[验证脚本](smoke.mjs) 在本机选取空闲端口，为本次运行生成随机项目名、密钥与一次性本地账号。它启动空数据卷，核对组件版本，导入并启用 [flow.json](flow.json)。直接运行脚本会重新打包适配器，修改引擎或客户端后请先重新构建工作区依赖。脚本只清理本次启动的 Compose 项目及其卷。首次同步组件可能需要几分钟。

| 输入或操作 | 必须验证的结果 |
| --- | --- |
| `{"identifier":"FLOW-1"}` | 同步 Webhook 返回 HTTP 200 和 `{"identifier":"FLOW-1","title":"Union sample"}`。运行记录为 `SUCCEEDED`。 |
| `{"identifier":"OTHER-1"}` | 适配器拒绝跨项目读取，HTTP 节点报 403 和 `WRONG_TARGET`。同步 Webhook 返回 500，运行记录为 `FAILED`。超时不算通过。 |
| 同时重启两个容器 | 重新登录后可查询原成功记录，原流程仍可触发。重复两种请求，核对新的运行记录。 |

### 写入恢复复验

只有一次性脚本叠加 [replay-test.yaml](replay-test.yaml)，在合成项目上额外开放查询版本、创建与对账。脚本复用相同模板，在临时实例中生成三个测试流程。第一次写入得到 FLOW-2，随后仅重启 Activepieces。通过 Webhook 查询操作回执并重投，返回的编号与第一次一致。复用 ID 改标题、新 ID 沿用旧版本都必须失败。最后核对项目版本没有再次变化。

Activepieces 使用单机 PGLite 和内存队列。重启两端时，适配器的合成数据会重建。持久数据库的跨进程重启、并发、提交中断和删除后的对账由 [#11 恢复测试](../../scripts/workflow/recovery.test.mjs) 单独验证。不要在手动环境叠加测试配置。

## 手动启动与回退

需要查看编辑器时，先完成上面的依赖安装和编译。在仓库根目录执行下列命令，新环境只生成一次密钥。请在仓库外的安全位置保管它们，复用同一数据卷时必须沿用相同值。

```sh
node deploy/activepieces/build.mjs
cd deploy/activepieces
export AP_ENCRYPTION_KEY="$(node -p "require('node:crypto').randomBytes(16).toString('hex')")"
export AP_JWT_SECRET="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
docker compose -p union-ap-dev up -d --wait
```

在 [本机编辑器](http://127.0.0.1:18379) 创建开发账号、导入 `flow.json`、发布。复制流程的正式 Webhook URL，在其末尾附加 `/sync` 并用 POST 发送上表的 JSON。不要使用线上数据或凭据。自动验证脚本会独立创建首个账号，只适用于空环境。

- `docker compose -p union-ap-dev restart` 重启两个服务。示例的临时项目会重建。`docker compose -p union-ap-dev down` 停止环境并保留 Activepieces 数据卷。
- 回退时停掉开发环境，恢复已验证的配置与镜像摘要，重新打包适配器。升级前先停止实例并备份卷与密钥。若数据格式已升级，使用匹配版本的备份或新项目名建立空环境后重新导入模板。
- 手动环境与自动测试默认使用同一子网，顺序运行即可。若子网或端口冲突，可一起配置 `UNION_FLOW_SUBNET` 和该子网内的 `UNION_ADAPTER_IP`。手动端口可通过 `UNION_AP_PORT` 修改。

## 运行边界与来源

- [Compose 配置](compose.yaml) 固定 Activepieces CE [0.95.0](https://github.com/activepieces/activepieces/releases/tag/0.95.0) 和 Node 24.14.1 的镜像摘要。只向宿主机的 `127.0.0.1` 发布 Activepieces 端口。按[单容器说明](https://www.activepieces.com/docs/install/options/docker)使用 PGLite 和内存队列，适于单用户开发。
- 工作进程在[严格网络模式](https://www.activepieces.com/docs/install/architecture/network-security)中只为适配器地址添加私网例外。Activepieces 仍需访问公网组件源。`http://adapter:8787/v1/issues/read` 仅在内部网络可达。适配器容器只读挂载生成的脚本，用临时目录创建合成数据。网关在该容器内部的回环地址随机监听。
- [示例入口](sample.mjs) 默认仅对固定的合成项目代持只读授权。通用 RPC 一律不对工作流开放。该入口和示例 Webhook 没有用户认证，不可对公网开放或接入真实数据。正式服务需按[适配器契约](../../scripts/workflow/README.md)独立授予每项权限。
- [流程导入脚本](flow-api.mjs) 参照该版本的 [benchmark/setup.ts](https://github.com/activepieces/activepieces/blob/0.95.0/benchmark/setup.ts) 和 [smoke-test](https://github.com/activepieces/activepieces/blob/0.95.0/smoke-test/verify-graceful-stop.sh) 编写，使用本地用户会话。模板采用 schema 17，导入时由本版本迁移。只用官方 Webhook 0.3.1 和 HTTP 0.13.8。更换平台版本时需要重新核验会话接口、组件元数据和模板迁移。
- [上游许可](https://github.com/activepieces/activepieces/blob/0.95.0/LICENSE) 对社区核心采用 MIT，企业功能另有许可。本例使用上游独立镜像及公开组件，不使用企业嵌入、私有组件、授权密钥或上游代码副本。镜像、依赖、构建产物及数据卷不进入 Git。
