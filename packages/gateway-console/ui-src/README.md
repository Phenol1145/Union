# UniGateway Standalone Management UI (`ui-src`)

本目录包含从 `packages/gateway-console/public` 提取并重构的独立 UniGateway 本机管理 UI 源码、零外部依赖的确定性构建脚本与自动化验证测试。

## 构建与校验

```sh
node packages/gateway-console/ui-src/build.mjs
node --check packages/gateway-console/dist-ui/app.js
node packages/gateway-console/ui-src/build.mjs --check
```

构建产物输出至 `packages/gateway-console/dist-ui/`，包含：
- `index.html`、`app.js`、`style.css`（纯静态资源，零源码树/开发服务器/VS Code/CDN 依赖）
- `manifest.json`（含 `id`、`version`、`managementApiCompat`、`assets` SHA-256 与 `bundleDigest`）
- `LICENSE` 与 `THIRD_PARTY_NOTICES.md`

## 测试

```sh
node --test packages/gateway-console/ui-src/test/ui-state.test.mjs
python3 -I -B packages/gateway-console/ui-src/test/browser.py
```
