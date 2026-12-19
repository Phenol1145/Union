import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

export default defineConfig({
    resolve: {
        alias: {
            '@': resolve(__dirname, '../src'),
            '@uni/unimap-engine/sdk': resolve(__dirname, '../packages/unimap-engine/src/sdk/index.ts'),
            '@uni/unimap-engine/codec': resolve(__dirname, '../packages/unimap-engine/src/codec/index.ts'),
            '@uni/unimap-engine/model': resolve(__dirname, '../packages/unimap-engine/src/model/index.ts'),
            '@uni/unimap-engine': resolve(__dirname, '../packages/unimap-engine/src/index.ts'),
        },
    },
    test: {
        environment: 'node',
        include: ['test/**/*.test.ts'],
    },
})
