import { build } from 'esbuild'
import { tableRendererDefines } from './scripts/tableRenderer.mjs'

/** 薄客户端单文件打包：@uni/gateway-client SDK 内联进 dist/extension.js（零运行时依赖） */
await build({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: 'dist/extension.js',
  external: ['vscode'],
  define: await tableRendererDefines(),
  minify: true,
  sourcemap: false,
  logLevel: 'info',
})
