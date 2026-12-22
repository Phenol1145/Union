import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'

export default defineConfig(({ mode }) => ({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      // 缓存引用通用数据契约（packages/unidataset 子路径源码直连：纯类型 + 纯函数，无 Node 依赖）
      '@uni/unidataset/shelf': resolve(__dirname, 'packages/unidataset/src/shelf/index.ts'),
      // UniPointer 通用指针契约（源码直连，同上）
      '@uni/unidataset/pointer': resolve(__dirname, 'packages/unidataset/src/pointer/index.ts'),
      '@uni/unidataset/medium': resolve(__dirname, 'packages/unidataset/src/medium/index.ts'),
      // Both package names must resolve to the same module in web builds.
      '@uni/unidataengine': resolve(__dirname, 'packages/uniengine/src/index.ts'),
      '@uni/uniengine': resolve(__dirname, 'packages/uniengine/src/index.ts'),
      // 导图引擎（源码直连：纯类型 + 纯函数，无 Node 依赖）
      '@uni/unimap-engine/sdk': resolve(__dirname, 'packages/unimap-engine/src/sdk/index.ts'),
      '@uni/unimap-engine': resolve(__dirname, 'packages/unimap-engine/src/index.ts'),
    },
  },
  server: {
    port: 3000,
    open: true,
  },
  // build:vscode 和离线打包时附加侧边栏入口并输出到 vscode-unimap/media/webview；普通 web 构建不受影响
  ...(mode === 'vscode' || process.env.UNIMAP_SIDEBAR === '1'
    ? {
        base: './',
        build: {
          outDir: 'vscode-unimap/media/webview',
          emptyOutDir: true,
          rollupOptions: {
            input: {
              index: resolve(__dirname, 'index.html'),
              sidebar: resolve(__dirname, 'sidebar.html'),
            },
          },
        },
      }
    : {}),
}))
