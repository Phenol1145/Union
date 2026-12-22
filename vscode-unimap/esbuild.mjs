import { build } from 'esbuild'
import { copyFile, mkdir, rm } from 'node:fs/promises'

// Offline webview assets come from the workspace's locked Mermaid dependency.
// Source and license details are in ../THIRD_PARTY_NOTICES.md.
const mermaid = new URL('../node_modules/mermaid/', import.meta.url)
const media = new URL('./media/mermaid/', import.meta.url)
await mkdir(media, { recursive: true })
await copyFile(new URL('dist/mermaid.min.js', mermaid), new URL('mermaid.min.js', media))
await copyFile(new URL('LICENSE', mermaid), new URL('LICENSE', media))

/** 薄客户端单文件打包：@uni/gateway-client SDK 内联进 out/extension.js（零运行时依赖） */
await rm(new URL('./out/', import.meta.url), { recursive: true, force: true })
await build({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: 'out/extension.js',
  external: ['vscode'],
  minify: true,
  sourcemap: false,
  logLevel: 'info',
})
