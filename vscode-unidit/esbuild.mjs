import { createRequire } from 'node:module'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

function loadEsbuild() {
  try {
    return require('esbuild')
  } catch {
    const dir = path.dirname(fileURLToPath(import.meta.url))
    return require(path.resolve(dir, '../node_modules/.pnpm/node_modules/esbuild'))
  }
}

const { build } = loadEsbuild()

/** 薄客户端单文件打包：@uni/gateway-client SDK 内联进 out/src/extension.js（零运行时依赖） */
await build({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: 'out/src/extension.js',
  external: ['vscode'],
  minify: true,
  sourcemap: false,
  logLevel: 'info',
})
