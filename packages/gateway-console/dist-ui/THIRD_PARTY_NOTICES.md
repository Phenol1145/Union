# UniGateway Management UI · 第三方依赖与许可声明

- 组件标识：`unigateway.management-ui`
- 组件版本：`2.1.0`
- 协议兼容：`unigateway-management-api` (>=1 <2)

## 运行时第三方依赖

- 外部 npm 运行时依赖数：**0**（纯原生浏览器 ES2022 模块 + CSS + HTML，无打包进任何外部第三方包或 CDN 资源）。
- 构建脚本仅使用 Node.js 内置标准库（`node:fs`、`node:path`、`node:crypto`、`node:url`、`node:util`）。

## 上游署名与许可

| 来源 | 用途 | 署名与许可 |
| --- | --- | --- |
| Union / UniGateway (`packages/gateway-console/public`) | 独立拆分并扩展状态模型、兼容协商与长任务/键盘/窄屏交互的管理台界面 | Union Contributors · MIT (`LICENSE`) |
| OneLook (`QingJ01/onelook`) | 延续原管理台视觉与布局基线风格 | QingJ 与 Unimap Contributors · MIT (`LICENSE`) |
