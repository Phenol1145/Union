# Union 2.1 单宿主批量迁移：UniKeys、UniOffice 与 UniDesign (`#87` / `OPEN-4.a`)

对应 [**#87 (`OPEN-4.a`)**](https://github.com/Phenol1145/Union/issues/87)（母题 [#68](https://github.com/Phenol1145/Union/issues/68)，独立验收 [#74](https://github.com/Phenol1145/Union/issues/74)，衔接 [#84](https://github.com/Phenol1145/Union/issues/84)、[#80](https://github.com/Phenol1145/Union/issues/80)、[#81](https://github.com/Phenol1145/Union/issues/81)）。

## 1. 迁移目标与模块职责

按照 `#84`（UniChem 试点）确立的三层单宿主模式，将 `UniKeys`、`UniOffice` 与 `UniDesign` 接入 `SingleHostKernel`（`@uni/subplugin-sdk` + `FrontendHostServicesBundle`）：

1. **空窗零加载**：启动空窗口时，`unikeys`、`unioffice`、`unidesign` 均仅在清单层注册轻量代理，`loadCount === 0`、`setupCount === 0`，不加载任何 `dist/builtins/*.js`、不探测个人键位文件或钥匙串。
2. **按需激活与模块隔离**：仅在触发命令、视图、CustomEditor 时加载对应模块并复用单一实例；通过 `resolveConfinedResourcePath(api.resourceRoot, ...)` 隔离三方同名资源（`media/*`），任何跨目录 `../` 或绝对路径访问均被 `BOUNDARY_VIOLATION` 拦截。
3. **跨模块同窗切换围栏**：通过 `union.documents` 与 `union.webviewFence` 按 `(workspaceId, docKey, moduleId)` 隔离活跃文档与草稿恢复，在同窗切换 `UniOffice` 文档与 `UniDesign` 画板时，过期的异步预览请求返回 `STALE_DOCUMENT`，不会写回错误文件或串用资源。

## 2. 三大模块能力与边界设计

### 2.1 UniKeys (`vscode-union/src/builtins/unikeys.ts` & `vscode-unikeys/`)

- **临时隔离配置与 `.unikeys-bak` 安全备份**：
  - `resolveUserKeybindingsPath`、`readUserKeybindings` 与 `globalUnikeysPath` 支持 `UNI_KEYBINDINGS_PATH`、`UNI_STATE_DIR` 及 `globalStorageFsPath` 隔离定位，单宿主运行时使用临时隔离目录，**严禁回退读取或写入用户真实 `Code/User/keybindings.json`**。
  - `backupUserKeybindings` 在首次修改前生成 `keybindings.json.unikeys-bak`；连续切换多套方案（如 `unimap-chords` / `vim-navigation`）时保留原始纯净备份，不覆盖为带 `_unikeys` 标记的文件；`detectKeybindingConflicts` 检测用户键位与方案内冲突；`restoreBackup` 与 `cleanUnikeysFromVSCode` 可完整还原用户原键位。
  - 写入前校验文件可写性，只读目标返回 `READ_ONLY_PATH` 拒绝修改。
- **输入框 / 表格编辑态零劫持**：
  - 向 `union.keybindings`（`KeybindingPriorityService`）注册快捷键时显式设置 `allowInInput: false` 与 `allowInTableEditing: false`，保证 IME 组合输入、终端、`input` / `textarea` / `contenteditable` 与 `table-cell-editing` 聚焦时 100% 放行原生按键和选字。
- **停用零残留**：
  - 停用 `unikeys`（`setModuleEnabled('unikeys', false)`）时，`api.onDispose` 与宿主清理钩子销毁所有面板、焦点订阅与按键绑定，使 `keybindings.listByModule('union.unikeys').length === 0`、`resolveKeyPress` 回到 `passthrough`。

### 2.2 UniOffice (`vscode-union/src/builtins/unioffice.ts` & `vscode-unidoc/src/office/officeSafety.ts`)

- **多格式安全预览与无外部字体依赖**：
  - 支持 `.docx`、`.xlsx`、`.pptx`、`.pdf`、`.md`、`.udoc`、`.csv` 统一预览渲染（`renderOfficePreview` / `parsePdfPreview`），严格执行 HTML/XSS 转义与 `nonce` CSP，使用本地/系统字体（`font-src 'self' data:`），无外部 CDN 字体请求。
- **合成表格导出显式确认与重开验证**：
  - `executeConfirmedOfficeExport` 在执行导出前生成确认计划（含多工作表缩减为单表、公式退化为文本等有损提示）；未确认（`confirmed !== true`）返回 `CONFIRMATION_REQUIRED` 且零落盘；确认后原子写出并可通过 `unidoc.officeViewer` CustomEditor 正常重开验证。
- **不可写/越界路径拒绝与草稿保留**：
  - `assertWritableOutputPath` 拦截只读文件（`READ_ONLY_PATH`）、只读目录、符号链接与越界/穿越路径（`UNSAFE_PATH`）；保存失败时通过 `union.documents`（`DraftRecoveryService`）保留未保存草稿内容以便恢复。
- **停用优雅回退**：
  - 停用 `unioffice` 后，已打开面板立即销毁，命令被拦截为 `MODULE_DISABLED`，`unidoc.officeViewer` / `unidoc.editor` 返回宿主停用提示页（不激活模块），用户可通过 VS Code 内置 `default` 编辑器打开文本文件。

### 2.3 UniDesign (`vscode-union/src/builtins/unidesign.ts` & `vscode-unidesign/src/{designHelpers,designProvenance}.ts`)

- **SVG XSS 净化与 `sourceSha256` 溯源**：
  - `sanitizeSvgMarkup` 清理 `<script>`、`<foreignObject>`、`<iframe>`、`<object>`、`<embed>`、`<applet>`、`<meta>`、`<link>`、`<base>`、内联 `on*` 事件属性、`javascript:`/`vbscript:`/`data:text/html` URI 与 CSS `expression()`。
  - `computeSvgProvenance` 同时记录输入源码的 `sourceSha256` 与净化后输出的 `sanitizedSha256`。
- **受约束编辑与不可写路径保护**：
  - `applyConstrainedBoardEdit` 对坐标/宽高网格吸附、透明度 `[0,1]`、旋转角 `[-360,360]` 与安全画笔色（hex/`none`/`transparent`/`currentColor`）执行严格约束校验（非法输入抛出 `CONSTRAINT_VIOLATION`）。
  - `assertWritableDesignPath` 拒绝只读路径（`READ_ONLY_PATH`）与越界路径（`UNSAFE_PATH`），保存失败时通过 `union.documents` 保留未保存编辑草稿。
  - 侧栏 `unidesign.sidebar` 与 `unidesign.studio` 使用严格 `nonce` CSP 及单色 `media/unidesign.svg` 图标。

## 3. 可复现构建与验证命令

```sh
# 1. 构建工作区包
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 运行三个子模块各自单测
pnpm --filter unikeys test
pnpm --filter unioffice test
pnpm --filter unidesign test

# 3. TypeScript 严格类型检查
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit

# 4. 单宿主 #87 集成单测与内核单测
node --test vscode-union/test/batchEditors87.test.mjs vscode-union/test/single-host-kernel.test.mjs

# 5. 构建并校验单宿主 VSIX
node vscode-union/scripts/build-vsix.mjs --json
```

## 4. 已知限制与回退方法

1. **真实桌面 UI 交互范围**：当前在 Node v24.14.1 + `SingleHostKernel` mock VS Code 适配器与三个独立子模块单测（含 `vm.Script` Webview DOM 交互）中完整验证了启停、键盘优先级、预览/导出确认、XSS 净化、溯源摘要与只读拒绝；真实 VS Code Extension Host 窗口全量交互将在 `#96`/`#97` 集成演练中交叉复验，LibreOffice 桌面进程拉起仍依赖宿主系统安装的 `soffice`。
2. **回退方法**：执行 `git revert <commit-sha>` 即可回退 `vscode-union/src/builtins/{unikeys,unioffice,unidesign}.ts`、`vscode-unikeys/`、`vscode-unidoc/`、`vscode-unidesign/`、`vscode-union/test/batchEditors87.test.mjs` 与本文档，恢复 `#80` 骨架形态。
