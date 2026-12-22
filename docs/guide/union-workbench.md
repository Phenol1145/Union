# Union 独立工作台外壳（Union Workbench · `#125`）

Union Workbench 延续 [OneLook](https://github.com/QingJ01/onelook)（MIT License · QingJ 与 Unimap Contributors，见 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)）的独立桌面前端定位，将原有“常驻思维导图 + 右侧抽屉”外壳升级为模块平级的独立工作台外壳。

## 核心能力（Wave 1 `#125`）

1. **纯静态独立构建与离线运行**：
   - `apps/unimap-desktop` 生产构建产物（`apps/unimap-desktop/dist/`）不依赖 Vite 开发服务器、VS Code 宿主或 UniGateway 管理界面。
   - 移除外部 Google Fonts CDN 依赖，默认使用系统字体与本地打包资源。
2. **首次启动交接、空状态与最近工作区/文档**：
   - 首次启动展示工作台交接横幅，说明离线 IndexedDB 模式与可选 UniGateway 接入方式；确认后状态持久化至 `localStorage`。
   - 空状态与工作区切换器支持新建、切换和移除多个本地工作区，按工作区隔离保存打开标签与最近文档列表。
3. **直开多类型文档与本地样本（不强制创建导图）**：
   - 从首页、标签栏菜单或命令面板可直接新建或打开本地样本：**思维导图 (`UniMap`)**、**结构化表格 (`UniData`)**、**文献摘录 (`UniPapers`)**。
   - 打开表格或文献样本时按需挂载独立编辑器工作区（`TableDocWorkspace` / `LiteratureDocWorkspace`），不会强制挂载导图画布或在 IndexedDB 创建导图文档。
4. **模块平级导航、命令面板、文档标签、选区与任务区**：
   - 左侧导航栏（`Ctrl/Cmd+B` 折叠）提供核心模块平级入口与全部 18 个 Union 模块目录。
   - 顶部命令面板（`Ctrl/Cmd+K` / `F1`）统一检索导航、新建、样本、工作区、主题与模块入口。
   - 底部状态条实时展示工作台选区上下文与任务活动抽屉（`Ctrl/Cmd+J`）。
5. **模块缺失 / 禁用提示与关闭重开持久化**：
   - 访问尚未在独立外壳挂载适配器的模块（如 `union.unichem` 等 Wave 2/3 模块）或本地手动禁用的模块时，显示清晰的缺失提示与恢复/替代入口。
   - 会话状态（工作区、打开标签、当前激活标签、最近文档、禁用模块、主题）随操作同步落盘，关闭重开后完整恢复；引用文档已被移除时给出恢复提示而非崩溃。

## 键盘快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl/Cmd + K` 或 `F1` | 打开 / 关闭工作台命令面板 |
| `Ctrl/Cmd + B` | 展开 / 收起左侧模块导航栏 |
| `Ctrl/Cmd + J` | 展开 / 收起底部选区与任务区 |
| `Alt + H` | 返回工作台首页 |
| `Alt + 1..9` | 切换到第 1–9 个文档标签 |
| `Ctrl + Alt + ← / →` | 切换到上 / 下一个文档标签 |
| `Alt + W` | 关闭当前文档标签 |
| `↑ / ↓ / ← / →` | 导航栏与标签栏焦点移动 |
| `Esc` | 按优先级关闭弹窗、菜单或抽屉 |

## 构建与验收命令

```sh
# 1. 类型检查与生产构建
pnpm --filter @uni/unimap-desktop typecheck
pnpm --filter @uni/unimap-desktop build

# 2. 单元测试
pnpm exec vitest run apps/unimap-desktop/test/workbenchShell.test.ts

# 3. 真实 Chromium 无头浏览器复验（静态托管 dist/）
python3 -I -B apps/unimap-desktop/test/browser_check.py
```

## 当前范围边界（Wave 1）

- 完整业务会话管理、`.olook` / `.um` 离线迁移与多窗修订冲突对账将在 Wave 2 `#126` 完成；
- 复用 `@uni/subplugin-sdk` 并在 18 个模块中挂载独立业务适配器将在 Wave 2 `#127` 与 Wave 3 `#128–#132` 完成；未挂载适配器的模块在当前阶段统一显示清晰缺失提示与替代入口。
