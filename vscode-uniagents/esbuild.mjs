import { build } from 'esbuild'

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
