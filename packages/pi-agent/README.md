# @uni/pi-agent

本地可自编译的 pi agent 运行时源码包（vendored from [earendil-works/pi](https://github.com/earendil-works/pi) @ [v1.5.2](https://github.com/earendil-works/pi/tree/v1.5.2)，[MIT](LICENSE)）。
格式校验和转换使用了源自 [TypeBox](https://github.com/sinclairzx81/typebox) 的代码，见 [授权声明](THIRD_PARTY_NOTICES/typebox-LICENSE) 和 [来源清单](../../THIRD_PARTY_NOTICES.md)。

目标是支撑「有选择的裁剪与增改」：不再依赖静态打包产物，全部源码可在本仓库内直接修改、编译、测试。

## 源码构成

| 目录 | 来源（上游） | 说明 |
| --- | --- | --- |
| `src/agent/` | `packages/agent/src`（@earendil-works/pi-agent-core 1.5.2） | 接入 `Agent`、agent-loop、stream-fn 默认注入和相关类型，省略未使用的代理传输模块 |
| `src/ai/` | `packages/ai/src` 的轻量子集（@earendil-works/pi-ai 1.5.2） | `types.ts` 全量类型、event-stream、transcript、identity（裁剪掉 `Models` 注册表耦合）、validation、streaming-json、diagnostics、compat/model schema |
| `src/schema/` | `packages/schema/src`（@earendil-works/pi-schema 1.5.2，零依赖） | 完整搬移：JSON Schema 2020-12/7 编译校验器 + formats（工具参数校验核心） |

上游的 `@earendil-works/pi-ai`、`@earendil-works/pi-schema`、`@earendil-works/pi-telemetry` 私有包依赖已全部解除：
- `pi-schema` 整体并入 `src/schema/`（本身零依赖）；
- `pi-ai` 仅保留 agent 运行所需的类型与抽象，provider API 实现 / 模型目录 / OAuth / `Models` 注册表均不纳入；
- `pi-telemetry` 仅出现在类型位置，收敛为本地不透明 `TelemetrySpan` 别名。

保留的第三方运行时依赖（均为公有 npm 包）：`typebox`（工具参数 schema 构建，根入口透出 `Type`）、`partial-json`（截断 JSON 挽救解析）。

## 相对上游的源码级改动

1. 所有 `.ts` import 扩展名重写为 `.js`（NodeNext 规范，脱离 TS 5.7 的 `rewriteRelativeImportExtensions` 依赖）；
2. `src/agent/*` 与 `src/ai/*` 的 `@earendil-works/*` 包导入改写为包内相对路径；
3. `src/ai/types.ts`：删除 `src/api/*` provider 选项类型依赖（`ApiOptionsMap` 收敛为通用 `ApiStreamOptions` 形状，运行时透传不受影响）；`TelemetrySpan` 本地化；
4. `src/ai/identity.ts`：裁剪依赖 `models.ts` 的 `withClientIdentity`（重模型注册表包装器，agent 运行时不需要）。

## 构建 / 测试

```bash
npm run build   # tsc -p tsconfig.json → dist/（含 .d.ts 与 sourcemap）
npm test        # 先构建，再 node --test 跑全部自证测试（离线确定性）
```

## 入口

- `.` — agent 全量表面 + ai 精选导出（`Agent`、`StreamFn`、`AssistantMessageEventStream`、`Type`、`validateToolArguments` …）；
- `./agent` / `./ai` / `./schema`（`./schema/formats`）— 分层子入口。

注意：根入口的 `ThinkingLevel` 是 agent 循环档位（含 `"off"`）；pi-ai 目录侧的同名类型（不含 `"off"`）以 `ModelThinkingLevel` 提供。
