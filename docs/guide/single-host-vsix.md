# Union 2.1 单宿主 VSIX 骨架与按需懒加载验证指南

对应 [**#80 (`OPEN-1.d`)**](https://github.com/Phenol1145/Union/issues/80)（母题 [#65](https://github.com/Phenol1145/Union/issues/65)，独立验收 [#71](https://github.com/Phenol1145/Union/issues/71)，衔接 [#77](https://github.com/Phenol1145/Union/issues/77)、[#78](https://github.com/Phenol1145/Union/issues/78)、[#79](https://github.com/Phenol1145/Union/issues/79)、[#81](https://github.com/Phenol1145/Union/issues/81)、[#82](https://github.com/Phenol1145/Union/issues/82)、[#94](https://github.com/Phenol1145/Union/issues/94)、[#95](https://github.com/Phenol1145/Union/issues/95)）。

## 1. 单宿主架构与文件布局

单宿主 `union.union` 将原纯 `extensionPack` 聚合包升级为带 `main` 入口的真实 VS Code 前端宿主，同时保持旧版 19-VSIX 基线入口（`vscode-union/package.json`、`scripts/platform/vsix/pack.py` 与 `test_pack.py`）完整无损：

| 组件 | 路径 | 职责 |
| --- | --- | --- |
| 扩展入口 | `vscode-union/src/extension.ts` | VS Code `activate`/`deactivate` 轻量入口，创建并启动 `SingleHostKernel`，绝不急切加载功能模块 |
| 宿主内核 | `vscode-union/src/host/kernel.ts` | 桥接 `@uni/subplugin-sdk`（`createFrontendHost`）、`#81` `frontendServices`、`#82` `sessionBridge`、`#94`/`#95` hooks 与轻量命令/视图/编辑器/语言代理 |
| 懒加载注册表 | `vscode-union/src/host/builtinRegistry.ts` | 基于 `#79` `manifest-report.json#moduleRegistry` 注册 18 个内置子插件描述符，按需 `require()` 独立编译的 `dist/builtins/<id>.js` |
| 业务会话门面 | `vscode-union/src/host/sessionHostService.ts` | 将 `#82` `GatewaySessionBridge` 封装为受 `gateway.client` 能力门控的 `union.sessionBridge` 宿主服务（零禁用管理字段） |
| 迁移与隔离钩子 | `vscode-union/src/host/migrationHooks.ts` | `#94` 非破坏性旧扩展共存检测、`workspaceState` 按工作区启停持久化、`#95` `(userId, workspaceId, moduleId)` 隔离状态路由及零启动钥匙串探测 |
| 18 模块骨架入口 | `vscode-union/src/builtins/*.ts` + `_skeleton.ts` | 18 个独立编译的 `SubpluginModule` 入口（Waves 3–4 将逐个替换 `_skeleton` 为完整模块实现） |
| 单宿主构建器 | `vscode-union/scripts/build-vsix.mjs` | 在隔离暂存目录合成单宿主 `package.json`、编译 `dist/extension.js` 与 18 个独立 `dist/builtins/<id>.js`、打包 `union.union-2.1.0.vsix`、执行 ZIP/安全/清单自检并生成 `.sha256` |

## 2. 按需加载、并发去重与故障隔离机制

1. **空窗口零功能模块加载**：
   - `extension.ts` 仅初始化轻量宿主内核、同步 `union.module.<id>.disabled` 上下文键并注册轻量代理（`registerCommand`、`createTreeView`/`registerWebviewViewProvider`、`registerCustomEditorProvider`、`onDidOpenTextDocument`）。
   - 启动完成时 `activatedModules === []`、`totalLoadCount === 0`、`loadedBuiltinFiles === []`、`startupSecretProbeCount === 0`。
2. **四类触发器精确按需激活**：
   - **命令（`onCommand`）**：调用声明命令或 `#79` 映射的运行时别名（如 `unidataset.newDataset` → `unistorage`）时仅加载目标模块及其声明依赖。
   - **视图（`onView`）**：聚焦/展开 `TreeView` 或解析 `WebviewView` 时仅加载归属模块。
   - **自定义编辑器 / 文件恢复（`onCustomEditor`）**：打开或恢复绑定文件（如 `.cif` → `unichem.structureEditor`）时仅加载归属模块。
   - **语言文件（`onLanguage`）**：打开对应语言文件（如 `.utp` → `unitime-plan`）时仅加载归属模块。
3. **重复与并发去重**：
   - `SingleHostKernel` 与 `@uni/subplugin-sdk` 双重并发去重，保证首次并发或重复触发均只执行一次模块加载与初始化（`loadCount === 1`、`setupCount === 1`）。
4. **按工作区启停与故障隔离**：
   - 停用状态持久化在 `context.workspaceState`（`union.host.disabledModules`），工作区 A 与 B 互不串用；停用模块的命令与自定义编辑器被宿主拦截并展示回退提示（提供重新启用或使用内置文本编辑器打开）。
   - 任意模块在 `load()` 或 `setup()` 抛错时立即回收部分资源并进入 `failed` 状态，错误文本自动脱敏，绝不崩溃宿主或阻断兄弟模块，故障排除后可通过 `retryModule` 干净恢复。

## 3. 构建与可复现验证命令

### 3.1 编译、单测与单宿主 VSIX 打包

```sh
# 1. 构建工作区基础包
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. TypeScript 严格类型检查
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit
./node_modules/.bin/tsc -p vscode-union/src/services/tsconfig.services.json --noEmit

# 3. 打包单宿主 union.union-2.1.0.vsix 并校验 SHA-256
node vscode-union/scripts/build-vsix.mjs --json

# 4. 运行单宿主内核正反例单测（7/7）
node --test vscode-union/test/single-host-kernel.test.mjs
```

### 3.2 隔离真实 VS Code 离线安装与加载轨迹验证

```sh
# 使用隔离 --user-data-dir / --extensions-dir / HOME / TMPDIR 与阻断代理离线安装并实测
python3 -I -B vscode-union/test/vscode-e2e/run-vscode-e2e.py \
  vscode-union/dist/union.union-2.1.0.vsix \
  --trace-out /tmp/union-80-host-trace.jsonl
```

### 3.3 旧版 19-VSIX 基线与 CI 插件组回归验证

```sh
python3 -I -B scripts/platform/vsix/test_pack.py
node scripts/platform/single-host/inventory.mjs --check
node --test scripts/platform/single-host/synthesize-manifest.test.mjs
node scripts/ci/run-group.mjs --group basic/plugins --out /tmp/plugins-80
```

## 4. 已知限制与回退方法

1. **模块实现范围**：当前 Wave 2 (`#80`) 交付单宿主内核、18 个独立编译的按需加载骨架模块与离线 VSIX 打包器；各业务模块的完整界面与编辑器迁移由 Wave 3 (`#83`、`#84`) 与 Wave 4 (`#85–#90`) 承接。
2. **传统入口兼容**：为保持 `scripts/platform/vsix/pack.py` 与 `basic/plugins` 持续绿灯，`vscode-union/package.json` 保留 `v2.0.0` `extensionPack` 基线形态，单宿主清单在 `build-vsix.mjs` 隔离暂存目录内合成打包（Wave 6 `#96` 统一切换最终发布形态）。
3. **跨平台实机覆盖**：真实 VS Code 宿主 E2E 已在 `macOS arm64`（VS Code `1.151.1`）实测通过；`Windows x64` 与带图形显示的 `Linux x64` 真实 VS Code 桌面实测需在对应 CI runner / 桌面环境补跑。
4. **回退方法**：执行 `git revert <commit-sha>` 即可完整回退 `vscode-union/src/{builtins,host,extension.ts}`、`vscode-union/scripts/build-vsix.mjs`、`vscode-union/test/`、`vscode-union/tsconfig.json` 与本文档，不影响既有 18 扩展或 `v2.0.0` 基线。
