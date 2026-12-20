import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'

export default defineConfig({
  base: './',
  plugins: [vue()],
  define: {
    __UNION_DESKTOP_STANDALONE__: JSON.stringify(true),
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, '../../src'),
      // 通用数据契约源码直连（纯类型 + 纯函数，无 Node 依赖）
      '@uni/unidataset/shelf': resolve(__dirname, '../../packages/unidataset/src/shelf/index.ts'),
      '@uni/unidataset/pointer': resolve(__dirname, '../../packages/unidataset/src/pointer/index.ts'),
      '@uni/unidataset/medium': resolve(__dirname, '../../packages/unidataset/src/medium/index.ts'),
      // 导图引擎源码直连（纯类型 + 纯函数，无 Node 依赖）
      '@uni/unimap-engine/sdk': resolve(__dirname, '../../packages/unimap-engine/src/sdk/index.ts'),
      '@uni/unimap-engine/codec': resolve(__dirname, '../../packages/unimap-engine/src/codec/index.ts'),
      '@uni/unimap-engine/model': resolve(__dirname, '../../packages/unimap-engine/src/model/index.ts'),
      '@uni/unimap-engine': resolve(__dirname, '../../packages/unimap-engine/src/index.ts'),
    },
  },
  server: {
    fs: {
      allow: [resolve(__dirname, '../..')],
    },
  },
})
