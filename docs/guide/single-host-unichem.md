# Union 2.1 单宿主按需编辑器试点：UniChem (`#84` / `OPEN-3.a`)

对应 [**#84 (`OPEN-3.a`)**](https://github.com/Phenol1145/Union/issues/84)（母题 [#67](https://github.com/Phenol1145/Union/issues/67)，独立验收 [#73](https://github.com/Phenol1145/Union/issues/73)，衔接 [#80](https://github.com/Phenol1145/Union/issues/80)、[#81](https://github.com/Phenol1145/Union/issues/81)、[#82](https://github.com/Phenol1145/Union/issues/82)）。

## 1. 试点目标与职责边界

在旧版独立扩展形态下，`vscode-unichem` 通过 `onStartupFinished` 在 VS Code 启动后立即激活并创建侧栏、工作台和自定义编辑器。单宿主迁移试点将其拆分为三层，供后续 Waves 3–4 模块（`#85–#90`）直接照用：

1. **静态声明层（`package.single-host.json`）**：由 `#79` 清单合成器静态声明 `unichem.structureEditor`（`*.cif`、`*.vasp`、`*.xyz`、`POSCAR`、`CONTCAR`）、5 条 `unichem.*` 命令、活动栏容器 `unichem-sidebar`（单色矢量图标 `modules/unichem/media/unichem.svg`）及树视图 `unichem.explorer`。
2. **轻量转发代理层（`SingleHostKernel`）**：启动空窗口时仅注册轻量 proxy，**不导入 `builtins/unichem.js`，不初始化任何 3D/晶体场景**（`loadCount === 0`、`sceneInitialized === false`）。
3. **按需真实功能层（`vscode-union/src/builtins/unichem.ts`）**：仅当用户打开晶体文件（`onCustomEditor: unichem.structureEditor`）、展开 `unichem.explorer` 或执行 `unichem.*` 命令时才动态加载并复用同一份 `union.unichem` 模块实例（`loadCount === 1`）：
   - 复用 `@uni/unidataengine/chem` 完成 CIF / VASP POSCAR / XYZ 解析、晶胞分析、配位多面体、晶面、XRD/RDF 模拟、超胞与跨格式导出；
   - 复用 `vscode-unichem/src/viewerHtml.ts` 渲染 VESTA 风格 3D 晶体工作台，并增强遮挡安全拾取、备选原子列表与退化几何保护。

## 2. 3D 遮挡拾取、增量几何测量与退化几何保护

1. **前后遮挡安全拾取与备选原子列表**：
   - `projectAtoms()` 与 Webview 3D 渲染器按相机深度 `z` 从前到后排序，屏幕点击命中优先选择前景原子，同时记录被遮挡的后方候选原子（`occludedCandidates` / `#geom-occluded`）并在备选原子列表（`#fallback-atom-list` + `#inp-atom-filter`）中标注“被遮挡”，支持旋转后重新拾取或直接从列表改选后方原子。
2. **2–4 原子增量几何测量**：
   - 1 原子：输出分数坐标、笛卡尔坐标与最近邻距离；
   - 2 原子：保留并计算直接距离与 PBC MIC 键长（Å）；
   - 3 原子：计算相邻键角（°）；
   - 4 原子：计算有符号二面角（`[-180°, 180°]`）。
3. **退化几何明确提示（零 `NaN`、零崩溃）**：
   - 对重合原子（`d < 1e-5 Å`）、零长度键向量及三原子共线（`sin(θ) < 1e-4`）给出明确 `退化几何提示`（`coincident-atoms` / `zero-length-vector` / `collinear-atoms`），二面角无定义时返回 `value: null` 并在界面高亮警示条，不输出 `NaN`。

## 3. 停用、文本回退与再启用隔离

- 执行 `union.host.setModuleEnabled('unichem', false)` 时：
  - `api.onDispose` 立即释放 `unichem` 打开的 Webview 面板、消息监听与文档变更监听；
  - 后续 `unichem.*` 命令被宿主拦截并返回 `MODULE_DISABLED`；
  - 打开 `.cif`/`.xyz`/`.vasp` 时，宿主返回停用提示页（提示重新启用或使用内置文本编辑器 `default`），不激活 `unichem`；
  - 用户可直接通过 VS Code 内置 `default` 编辑器以纯文本打开和查看晶体文件。
- 执行 `union.host.setModuleEnabled('unichem', true)` 并重开 `.cif` 后，重新挂载 `unichem.structureEditor`，`loadCount` 维持 `1`（无重复加载、无重复自定义编辑器或监听残留）。

## 4. 后续模块迁移对照模板（供 `#85–#90` 复用）

1. 模块入口 `vscode-union/src/builtins/<id>.ts` 禁止在顶层 `import` 阶段访问 `vscode` 或初始化重型视图/引擎，仅在 `setup(api)` 及具体交互触发后按需创建面板状态。
2. 纯逻辑与引擎能力优先复用 `packages/*`（如 `@uni/unidataengine/*`），UI HTML/脚本可复用原有 `vscode-<id>/src/` 中的无 `vscode` 耦合视图渲染器，并通过 `esbuild` 独立打包进 `dist/builtins/<id>.js`。
3. 所有自定义编辑器、Webview `onDidReceiveMessage`、文档监听与定时任务必须登记至 `api.onDispose(...)` 与面板 `onDidDispose(...)`，确保停用/再启用幂等无泄漏。

## 5. 可复现构建与验证命令

```sh
# 1. 构建工作区包
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 独立 vscode-unichem 单测（确保原扩展基线全绿）
(cd vscode-unichem && npm test)

# 3. TypeScript 严格检查
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit
./node_modules/.bin/tsc -p vscode-union/src/services/tsconfig.services.json --noEmit

# 4. 单宿主 UniChem 试点与内核单测
node --test vscode-union/test/unichemPilot.test.mjs vscode-union/test/single-host-kernel.test.mjs

# 5. 打包单宿主 VSIX 并运行真实隔离 VS Code 端到端验证
node vscode-union/scripts/build-vsix.mjs --json
python3 -I -B vscode-union/test/unichem-vscode-e2e.py
python3 -I -B vscode-union/test/vscode-e2e/run-vscode-e2e.py vscode-union/dist/union.union-2.1.0.vsix
```

## 6. 已知限制与回退方法

1. **真实鼠标拖拽交互边界**：`unichem-vscode-e2e.py` 在真实 VS Code Extension Host 中实测了空窗口零加载、`.cif`/`.xyz`/`.vasp` `CustomEditor` 懒加载、侧栏与导出命令以及停用/文本回退/再启用；3D 旋转/遮挡/2–4 原子增量测量与退化几何既通过 `unichem.session` 桥接在真实 VS Code 宿主内实测，又通过 `unichem.test.mjs` 的 `vm.Script` 语法校验及 `unichemPilot.test.mjs` 验证，浏览器级真实 Canvas 点击像素坐标回放可在独立桌面工作台（`#129`/`#133` Playwright）补充交叉覆盖。
2. **跨平台实机范围**：真实 VS Code (`1.151.1`) E2E 已在 `macOS arm64` 实测通过；`Windows x64` 与带图形界面的 `Linux x64` 需在对应桌面/CI 宿主环境验证。
3. **回退方法**：执行 `git revert <commit-sha>` 即可回退 `vscode-union/src/builtins/unichem.ts`、`vscode-unichem/src/{types,viewerHtml}.ts`、`vscode-unichem/tests/unichem.test.mjs`、`vscode-union/test/{unichemPilot.test.mjs,unichem-vscode-e2e.py}` 与本文档，恢复 `#80` 骨架形态。
