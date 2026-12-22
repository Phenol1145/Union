import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

export default defineConfig({
  resolve: {
    alias: {
      '@': resolve(__dirname, '../../src'),
      '@uni/unidataset/shelf': resolve(__dirname, '../../packages/unidataset/src/shelf/index.ts'),
      '@uni/unidataset/pointer': resolve(__dirname, '../../packages/unidataset/src/pointer/index.ts'),
      '@uni/unidataset/medium': resolve(__dirname, '../../packages/unidataset/src/medium/index.ts'),
      '@uni/unimap-engine/sdk': resolve(__dirname, '../../packages/unimap-engine/src/sdk/index.ts'),
      '@uni/unimap-engine/codec': resolve(__dirname, '../../packages/unimap-engine/src/codec/index.ts'),
      '@uni/unimap-engine/model': resolve(__dirname, '../../packages/unimap-engine/src/model/index.ts'),
      '@uni/unimap-engine': resolve(__dirname, '../../packages/unimap-engine/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
})
