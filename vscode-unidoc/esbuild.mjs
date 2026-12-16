import { build, context } from 'esbuild'

/** 薄客户端单文件打包：@uni/gateway-client SDK 内联进 dist/extension.js（零运行时依赖） */
const config = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: 'dist/extension.js',
  external: ['vscode'],
  minify: true,
  sourcemap: true,
  logLevel: 'info',
}

if (process.argv.includes('--watch')) {
  const ctx = await context(config)
  await ctx.watch()
  console.log('[esbuild] watching for changes...')
} else {
  await build(config)
}
